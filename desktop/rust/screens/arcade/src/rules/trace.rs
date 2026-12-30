//! Trace: a pulse leaves the battery and has to find wire all the way to the lamp. The wire can only run through the
//! lesson's steps in the order they happen, so laying it means knowing what comes next. The learner works ahead of the
//! pulse; a wrong step, or a pulse that meets a loose end, blows one of the circuit's three fuses. When a circuit is
//! finished, lit or dark, its whole path is on the board to read.

use std::{collections::HashSet, rc::Rc};

use keating_contracts::text;
use serde::Serialize;

use super::{
    content::{Content, Format, Item, Sequence, Skill, What, quoted},
    rng::Rng,
    session::{
        Answers, Check, Difficulty, GameId, Hud, Pip, READING_PACE, Summary, answer_points, plain_length, reading_ms,
        round,
    },
};

pub const FUSES: u32 = 3;
/// Circuits in a session, before anything comes round again.
pub const CIRCUITS: usize = 4;
const LEAST_CIRCUITS: usize = 3;
/// Missed circuits that come round once more at the end.
const SECOND_GOES: usize = 2;
/// A board holds this many steps. A longer sequence is played as stretches that overlap.
pub const MOST_STEPS: usize = 6;
const MOST_NODES: usize = 8;
/// By level: how long the pulse takes over one hop before its words are counted, and the steps that do not belong.
const HOP_MS: [f64; 6] = [0.0, 6800.0, 5600.0, 4600.0, 3800.0, 3100.0];
const DECOYS: [usize; 6] = [0, 0, 1, 2, 2, 3];
/// A pulse this close to a loose end is worth a warning.
const WARN_MS: f64 = 2600.0;
/// After a short the battery needs this long before it sends another pulse.
const RECHARGE_MS: f64 = 3200.0;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Node {
    pub id: usize,
    pub text: String,
    /// Its place in the order that is being wired. Nothing for a step that does not belong.
    pub step: Option<usize>,
}

/// A stretch of a sequence.
#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    pub item: Rc<Item>,
    pub offset: usize,
    pub length: usize,
    /// Wired from the last step to the first: what had to happen before this?
    pub back: bool,
}

impl Run {
    fn is_same_path(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.item, &other.item) && self.offset == other.offset && self.back == other.back
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Circuit {
    pub item: Rc<Item>,
    pub back: bool,
    pub offset: usize,
    /// The steps in the order they are wired.
    pub steps: Vec<String>,
    /// In the order they lie on the board.
    pub nodes: Vec<Node>,
    /// Steps at the start that arrive already wired.
    pub given: usize,
    /// Before the pulse leaves: time to read the board.
    pub lead_ms: f64,
    pub hop_ms: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Event {
    Start,
    Wire {
        node: usize,
        combo: u32,
        points: u32,
    },
    /// A fuse blew: by a wrong pick, or by the pulse when there is no node.
    Short {
        cause: Cause,
        #[serde(skip_serializing_if = "Option::is_none")]
        node: Option<usize>,
        fuses: u32,
    },
    Hint {
        node: usize,
    },
    Warning,
    Lit {
        clean: bool,
        bonus: u32,
    },
    Dark,
    Deal {
        back: bool,
        again: bool,
    },
    Won,
    Lost,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Cause {
    Pick,
    Pulse,
}

/// How a circuit stands: `Clean` when every step was right the first time, `Late` when a dark lamp was lit on the
/// second go.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Clean,
    Lit,
    Late,
    Dark,
}

/// `Lit` and `Dark` hold a finished circuit on the board until [`Trace::go_on`].
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Play,
    Lit,
    Dark,
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Follows {
    Next,
    Again,
    End,
}

/// The first miss of a circuit: the hop it happened at and what was picked, or nothing when the pulse was faster.
#[derive(Clone, Debug, PartialEq)]
struct Slip {
    hop: usize,
    text: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Trace {
    content: Rc<Content>,
    seed: u32,
    /// Without the clock the pulse waits in the battery, and only a wrong step blows a fuse.
    pub is_timed: bool,
    /// The circuits of this session, fixed at the start.
    pub runs: Vec<Run>,
    /// The one on the board, by its place in `runs`.
    pub index: usize,
    /// Nothing while every circuit has its first go; then the ones that still come round once more.
    again: Option<Vec<usize>>,
    /// Circuits dealt so far, the one on the board included.
    pub dealt: usize,
    pub circuit: Circuit,
    pub phase: Phase,
    /// The lamp of the circuit on the board, `Play` while it is off.
    pub lamp: Phase,
    /// Nodes from the battery outward, the given ones included.
    pub wired: Vec<usize>,
    /// Wrong picks at the hop in play.
    pub tried: Vec<usize>,
    /// The node to point at after two wrong tries at one hop.
    pub hint: Option<usize>,
    slip: Option<Slip>,
    pub missed_hops: usize,
    is_hop_fresh: bool,
    /// Until the pulse leaves the battery.
    pub wait_ms: f64,
    /// Where the pulse is, in hops along the wire. The loose end is at `wired.len()`.
    pub pulse: f64,
    total_ms: f64,
    pub is_warned: bool,
    pub fuses: u32,
    pub outcomes: Vec<Outcome>,
    answers: Answers,
    pub score: u32,
    pub combo: u32,
    best_combo: u32,
    pub difficulty: Difficulty,
    pub checks: Vec<Check>,
    won: bool,
    /// What the last action caused, for sound and effects.
    pub events: Vec<Event>,
}

pub fn is_ready(content: &Content) -> bool {
    content.sequences().next().is_some()
}

fn sequence(item: &Item) -> &Sequence {
    if let What::Sequence(sequence) = &item.what { sequence } else { unreachable!("Trace plays sequences only") }
}

/// Every stretch once forwards, and then again backwards until the session is full. One short sequence is no session
/// yet, so it goes forwards a last time, by then against a quicker pulse.
fn plan(content: &Content, seed: u32) -> Vec<Run> {
    let items: Vec<_> = content.sequences().map(|(item, _)| item.clone()).collect();
    let mut forward = Vec::new();
    for item in Rng::of_round(seed, -1).shuffled(&items) {
        let hops = sequence(&item).steps.len() - 1;
        let each = hops.div_ceil(hops.div_ceil(MOST_STEPS - 1));
        for offset in (0..hops).step_by(each) {
            forward.push(Run { item: item.clone(), offset, length: each.min(hops - offset) + 1, back: false });
        }
    }
    let back = forward.iter().map(|run| Run { back: true, ..run.clone() });
    let mut runs: Vec<_> = forward.iter().cloned().chain(back).collect();
    if runs.len() < LEAST_CIRCUITS {
        runs.extend(forward);
    }
    runs.truncate(CIRCUITS);
    runs
}

fn deal(content: &Content, seed: u32, run: &Run, dealt: usize, level: u8) -> Circuit {
    let Run { item, offset, length, back } = run;
    let all = sequence(item);
    let mut rng = Rng::of_round(seed, dealt as i64);
    let mut steps = all.steps[*offset..offset + length].to_vec();
    if *back {
        steps.reverse();
    }
    let key = |words: &str| text::trim(words).to_lowercase();
    let mut taken: HashSet<_> = all.steps.iter().map(|step| key(step)).collect();
    let others = content.sequences().filter(|(other, _)| !Rc::ptr_eq(other, item) && other.format == item.format);
    let strays: Vec<_> = others.flat_map(|(_, other)| other.steps.iter().cloned()).collect();
    let strays = rng.shuffled(&strays);
    let level_at = usize::from(level);
    let decoys = all.decoys.iter().chain(&strays).filter(|words| taken.insert(key(words)));
    let decoys = decoys.take(DECOYS[level_at].min(MOST_NODES - steps.len()));
    let nodes: Vec<_> = steps
        .iter()
        .enumerate()
        .map(|(step, words)| (words.clone(), Some(step)))
        .chain(decoys.map(|words| (words.clone(), None)))
        .collect();
    let nodes = rng.scrambled(&nodes).into_iter().enumerate();
    let nodes: Vec<_> = nodes.map(|(id, (text, step))| Node { id, text, step }).collect();
    let letters: usize = nodes.iter().map(|node| plain_length(&node.text)).sum();
    let words = nodes.iter().map(|node| node.text.as_str()).collect::<Vec<_>>().join(" ");
    Circuit {
        item: item.clone(),
        back: *back,
        offset: *offset,
        steps,
        // Running back, or starting in the middle, the first step has to be shown. The gentlest level always shows it.
        given: usize::from(*back || *offset > 0 || level == 1),
        // Finding the first step takes reading most of the board, so there is time for all of it.
        lead_ms: 3000.0 + reading_ms(&words, READING_PACE[level_at]),
        hop_ms: HOP_MS[level_at] + round(letters as f64 / nodes.len() as f64) * 15.0,
        nodes,
    }
}

impl Circuit {
    fn node_at(&self, step: usize) -> usize {
        self.nodes.iter().find(|node| node.step == Some(step)).expect("every step lies on the board").id
    }

    pub fn text_of(&self, node: usize) -> &str {
        &self.nodes[node].text
    }

    pub fn prompt(&self) -> &str {
        &sequence(&self.item).prompt
    }

    /// The place of a step in the lesson's own order, from 1.
    pub fn place(&self, step: usize) -> usize {
        if self.back { self.offset + self.steps.len() - step } else { self.offset + step + 1 }
    }

    pub fn format(&self) -> Format {
        self.item.format.unwrap_or_default()
    }

    fn hops(&self) -> usize {
        self.steps.len() - self.given
    }
}

impl Trace {
    /// Nothing when the content has no steps in an order.
    pub fn new(content: Rc<Content>, seed: u32, level: u8, is_timed: bool) -> Option<Self> {
        let difficulty = Difficulty::new(level);
        let runs = plan(&content, seed);
        let circuit = deal(&content, seed, runs.first()?, 0, difficulty.level);
        let mut trace = Self {
            wired: Vec::new(),
            wait_ms: 0.0,
            content,
            seed,
            is_timed,
            runs,
            index: 0,
            again: None,
            dealt: 1,
            circuit: circuit.clone(),
            phase: Phase::Play,
            lamp: Phase::Play,
            tried: Vec::new(),
            hint: None,
            slip: None,
            missed_hops: 0,
            is_hop_fresh: true,
            pulse: 0.0,
            total_ms: 0.0,
            is_warned: false,
            fuses: FUSES,
            outcomes: Vec::new(),
            answers: Answers { right: 0, of: 0 },
            score: 0,
            combo: 0,
            best_combo: 0,
            difficulty,
            checks: Vec::new(),
            won: false,
            events: vec![Event::Start],
        };
        trace.lay(circuit);
        Some(trace)
    }

    fn lay(&mut self, circuit: Circuit) {
        self.wired = (0..circuit.given).map(|step| circuit.node_at(step)).collect();
        (self.phase, self.lamp, self.hint, self.slip) = (Phase::Play, Phase::Play, None, None);
        (self.missed_hops, self.is_hop_fresh, self.fuses) = (0, true, FUSES);
        (self.wait_ms, self.pulse, self.is_warned) = (circuit.lead_ms, 0.0, false);
        self.tried.clear();
        self.circuit = circuit;
    }

    pub fn is_again(&self) -> bool {
        self.again.is_some()
    }

    /// How long until the pulse meets the loose end, as the wire lies now.
    pub fn time_left(&self) -> f64 {
        self.wait_ms + (self.wired.len() as f64 - self.pulse).max(0.0) * self.circuit.hop_ms
    }

    fn check(&self) -> Check {
        let circuit = &self.circuit;
        let (item, all) = (&circuit.item, sequence(&circuit.item));
        let id = if circuit.offset > 0 { format!("{}@{}", item.id, circuit.offset) } else { item.id.clone() };
        // What the steps are the order of may be a sentence of its own.
        let about = all.prompt.trim_end_matches(|letter| matches!(letter, '.' | ':' | '?') || text::is_space(letter));
        let check = |prompt: String, right: String, picked: Option<String>, credit: f64| Check {
            item_id: id.clone(),
            skill: Skill::Ordering,
            kind: Some("order".into()),
            prompt,
            right,
            picked,
            ok: self.slip.is_none(),
            credit,
            source: item.source.clone(),
            format: item.format,
        };
        let Some(slip) = &self.slip else {
            let mut steps = circuit.steps.clone();
            if circuit.back {
                steps.reverse();
            }
            let order = steps.join(" → ");
            return check(format!("{about}: put the steps in order."), order.clone(), Some(order), 1.0);
        };
        let prompt = match slip.hop {
            0 => format!("{about}: what comes first?"),
            hop => {
                let way = if circuit.back { "before" } else { "after" };
                format!("{about}: what comes right {way} {}?", quoted(&circuit.steps[hop - 1]))
            }
        };
        let hops = circuit.hops();
        let credit = hops.saturating_sub(self.missed_hops) as f64 / hops as f64;
        let mut check = check(prompt, circuit.steps[slip.hop].clone(), slip.text.clone(), credit);
        if let Some(Some(source)) = all.step_sources.get(circuit.place(slip.hop) - 1) {
            check.source = Some(source.clone());
        }
        check
    }

    /// One check for each stretch, whichever way it was wired: both ways round it is the same thing to know. The first
    /// go counts, and missing it later still shows.
    fn add_check(&mut self) {
        let check = self.check();
        match self.checks.iter_mut().find(|old| old.item_id == check.item_id) {
            None => self.checks.push(check),
            Some(old) if check.ok || !old.ok => {}
            Some(old) => *old = Check { credit: f64::midpoint(old.credit, check.credit), ..check },
        }
    }

    /// The circuit is over. Only the first go at it is judged; a second one can still light a lamp that went dark.
    fn finish(&mut self, lamp: Phase) {
        (self.phase, self.lamp) = (lamp, lamp);
        if self.is_again() {
            if lamp == Phase::Lit && self.outcomes[self.index] == Outcome::Dark {
                self.outcomes[self.index] = Outcome::Late;
            }
            return;
        }
        let hops = self.circuit.hops();
        self.outcomes.push(match lamp {
            Phase::Dark => Outcome::Dark,
            _ if self.missed_hops > 0 => Outcome::Lit,
            _ => Outcome::Clean,
        });
        self.answers.right += (hops - self.missed_hops) as u32;
        self.answers.of += hops as u32;
        self.add_check();
    }

    /// One fuse less, by a wrong pick or by the pulse. A second miss at the same hop points at the step; the third fuse
    /// ends the circuit with its path laid out to read.
    fn blow(&mut self, words: Option<String>, event: Event) {
        let (hop, was_fresh) = (self.wired.len(), self.is_hop_fresh);
        self.fuses -= 1;
        self.combo = 0;
        self.slip.get_or_insert(Slip { hop, text: words });
        self.is_hop_fresh = false;
        if was_fresh {
            self.missed_hops += 1;
            self.difficulty = self.difficulty.adapt(false);
        }
        self.events = vec![event];
        if self.fuses > 0 {
            if !was_fresh {
                let node = self.circuit.node_at(hop);
                self.hint = Some(node);
                self.events.push(Event::Hint { node });
            }
            return;
        }
        self.missed_hops += self.circuit.steps.len() - hop - 1;
        self.finish(Phase::Dark);
        self.hint = None;
        self.tried.clear();
        self.wired = (0..self.circuit.steps.len()).map(|step| self.circuit.node_at(step)).collect();
        self.events.push(Event::Dark);
    }

    /// The learner chose a node as the next step. False when that changes nothing.
    pub fn pick(&mut self, node: usize) -> bool {
        let Some(picked) = self.circuit.nodes.get(node).filter(|_| self.phase == Phase::Play) else { return false };
        if self.wired.contains(&node) || self.tried.contains(&node) {
            return false;
        }
        if picked.step != Some(self.wired.len()) {
            let words = picked.text.clone();
            self.tried.push(node);
            self.blow(Some(words), Event::Short { cause: Cause::Pick, node: Some(node), fuses: self.fuses - 1 });
            return true;
        }
        // Only a step that is right first time, on the first go at its circuit, pays in full: a miss never leads to
        // more points.
        let (counts, was_fresh) = (self.is_hop_fresh && !self.is_again(), self.is_hop_fresh);
        self.combo = if counts { self.combo + 1 } else { 0 };
        // Two hops in hand is as quick as it pays to be.
        let quickness = if self.is_timed { self.time_left() / (self.circuit.hop_ms * 2.0) } else { 0.0 };
        let points = if counts { answer_points(self.combo, self.difficulty.level, quickness) } else { 25 };
        self.wired.push(node);
        self.tried.clear();
        (self.hint, self.is_hop_fresh, self.is_warned) = (None, true, false);
        self.best_combo = self.best_combo.max(self.combo);
        self.score += points;
        if was_fresh {
            self.difficulty = self.difficulty.adapt(true);
        }
        self.events = vec![Event::Wire { node, combo: self.combo, points }];
        if self.wired.len() == self.circuit.steps.len() {
            let clean = self.missed_hops == 0;
            let bonus = if self.is_again() { 50 } else { self.fuses * 50 + if clean { 100 } else { 0 } };
            self.finish(Phase::Lit);
            self.score += bonus;
            self.events.push(Event::Lit { clean, bonus });
        }
        true
    }

    /// The session clock moved on by so many milliseconds of play. Time in a pause is never passed in.
    pub fn advance(&mut self, ms: f64) {
        if self.phase != Phase::Play || ms <= 0.0 {
            return;
        }
        self.events.clear();
        self.total_ms += ms;
        if !self.is_timed {
            return;
        }
        let waited = ms.min(self.wait_ms);
        self.wait_ms -= waited;
        self.pulse += (ms - waited) / self.circuit.hop_ms;
        if self.wait_ms <= 0.0 && self.pulse >= self.wired.len() as f64 {
            // The wire laid so far stays. The pulse has to come all the way from the battery again.
            (self.pulse, self.wait_ms, self.is_warned) = (0.0, RECHARGE_MS, false);
            self.blow(None, Event::Short { cause: Cause::Pulse, node: None, fuses: self.fuses - 1 });
        } else if !self.is_warned && self.time_left() <= WARN_MS {
            self.is_warned = true;
            self.events.push(Event::Warning);
        }
    }

    /// Circuits worth a second go: each path whose last go was missed, those that are still dark before the ones that
    /// cost a fuse.
    fn second_goes(&self) -> Vec<usize> {
        let is_last = |index: &usize| {
            let run = &self.runs[*index];
            !self.runs[index + 1..].iter().any(|other| other.is_same_path(run))
        };
        let last: Vec<_> = (0..self.runs.len()).filter(is_last).collect();
        let with = |outcome| last.iter().copied().filter(move |index| self.outcomes.get(*index) == Some(&outcome));
        with(Outcome::Dark).chain(with(Outcome::Lit)).take(SECOND_GOES).collect()
    }

    /// What follows the circuit on the board.
    pub fn follows(&self) -> Follows {
        match &self.again {
            None if self.index + 1 < self.runs.len() => Follows::Next,
            None if !self.second_goes().is_empty() => Follows::Again,
            Some(left) if !left.is_empty() => Follows::Again,
            _ => Follows::End,
        }
    }

    /// Leaves a finished circuit: deals the next one, or ends the session.
    pub fn go_on(&mut self) {
        if !matches!(self.phase, Phase::Lit | Phase::Dark) {
            return;
        }
        let follows = self.follows();
        match follows {
            Follows::End => {
                let dark = self.outcomes.iter().filter(|outcome| **outcome == Outcome::Dark).count();
                self.won = self.outcomes.len() - dark > dark;
                self.phase = Phase::Done;
                self.events = vec![if self.won { Event::Won } else { Event::Lost }];
                return;
            }
            Follows::Next => self.index += 1,
            Follows::Again => {
                let mut left = self.again.take().unwrap_or_else(|| self.second_goes());
                self.index = left.remove(0);
                self.again = Some(left);
            }
        }
        let run = &self.runs[self.index];
        let circuit = deal(&self.content, self.seed, run, self.dealt, self.difficulty.level);
        self.events = vec![Event::Deal { back: circuit.back, again: follows == Follows::Again }];
        self.dealt += 1;
        self.lay(circuit);
    }

    pub fn hud(&self) -> Hud {
        let pip = |index: usize| match self.outcomes.get(index) {
            _ if index == self.index && self.phase == Phase::Play => Pip::Now,
            None => Pip::Next,
            Some(Outcome::Dark) => Pip::Lost,
            Some(_) => Pip::Won,
        };
        Hud {
            score: self.score,
            combo: self.combo,
            lives: self.fuses,
            max_lives: FUSES,
            round: self.index + 1,
            rounds: self.runs.len(),
            pips: (0..self.runs.len()).map(pip).collect(),
            urgent: self.phase == Phase::Play && self.is_warned,
            level: self.difficulty.level,
        }
    }

    /// The record of the session. `quits` is for a learner who leaves before the last circuit has ended.
    pub fn summary(&self, quits: bool) -> Summary {
        let count = |outcome| self.outcomes.iter().filter(|other| **other == outcome).count();
        let lamps = self.outcomes.len();
        let of = if lamps > 0 { lamps } else { self.runs.len() };
        let mut notes = vec![format!("{} of {of} lamps lit", lamps - count(Outcome::Dark))];
        if count(Outcome::Late) > 0 {
            notes.push(format!("{} on the second go", count(Outcome::Late)));
        }
        Summary {
            game: GameId::Trace,
            content_id: self.content.id.clone(),
            topic: self.content.topic.clone(),
            seed: self.seed,
            won: self.phase == Phase::Done && self.won,
            quit: quits && self.phase != Phase::Done,
            score: self.score,
            best_combo: self.best_combo,
            level: self.difficulty.level,
            duration_ms: round(self.total_ms),
            checks: self.checks.clone(),
            answers: Some(self.answers),
            notes,
        }
    }
}
