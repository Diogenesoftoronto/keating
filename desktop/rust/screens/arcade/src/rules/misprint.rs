//! Misprint: the lesson is on the press and some of its lines have come out wrong. In an edition the paper moves up a
//! line at a time; a misprint has to be struck before it goes under the roller, and a true line has to be left alone.
//! Between editions comes a page proof: a listing with exactly one wrong line. What was missed returns in the late
//! edition, and a statement seen wrong comes back right, so what has to be remembered is the idea and never the
//! sentence.

use std::{collections::HashSet, rc::Rc, sync::LazyLock};

use keating_contracts::text;
use regex::{Captures, Regex};
use serde::Serialize;

use super::{
    content::{Choice, Content, Format, Item, Skill, Source, What, quoted, statement_key},
    rng::Rng,
    session::{
        Check, Difficulty, GameId, Hud, Pip, READING_PACE, Summary, answer_points, plain_length, reading_ms, round,
    },
};

/// Mistakes that the red pencil survives.
pub const INK: u32 = 5;
/// Lines on the paper before the oldest goes under the roller.
pub const PAPER: usize = 4;
/// Clean strikes in a row that win a drop of ink back.
pub const INK_STREAK: u32 = 5;
const EDITION_LINES: usize = 6;
const PROOF_LINES: usize = 4;
/// On top of reading: time to decide.
const DECIDE_MS: f64 = 1300.0;
/// With nothing new to read, the paper moves on at this pace.
const TAIL_MS: f64 = 1700.0;
const LONGEST_LINE: usize = 190;

/// One statement that the press can print right or wrong.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Print {
    pub item_id: String,
    pub skill: Skill,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
    /// The question that a line answers, printed above it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lead: Option<String>,
    pub right: String,
    pub wrongs: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mark {
    Open,
    Struck,
    /// It was right, and stays.
    Stet,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    /// One of its own in the session: a statement can be printed more than once.
    pub key: usize,
    /// The statement, by its place in [`Misprint::prints`].
    pub print: usize,
    pub text: String,
    pub is_misprint: bool,
    /// How often the paper has moved since it was printed.
    pub age: u32,
    pub mark: Mark,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProofLine {
    pub lead: Option<String>,
    pub text: String,
}

/// Lines of which exactly one is wrong.
#[derive(Clone, Debug, PartialEq)]
pub struct Proof {
    item_id: String,
    kind: Option<String>,
    pub source: Option<Source>,
    pub prompt: String,
    pub lines: Vec<ProofLine>,
    pub wrong: usize,
    pub fix: String,
    pub format: Format,
    /// The number of the first line, for code from a file.
    pub first_line: Option<u32>,
    pub budget_ms: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Sheet {
    Edition { lines: usize, late: bool },
    Proof,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    Start,
    Sheet(Sheet),
    Feed,
    Print { key: usize },
    Strike { key: usize, combo: u32, points: u32 },
    Stet { key: usize, ink: u32 },
    Slip { line: Line, ink: u32 },
    Pass { line: Line },
    Found { combo: u32, points: u32 },
    WrongLine { line: usize, ink: u32 },
    Shown { ink: u32 },
    Ink { ink: u32 },
    Warning,
    Won,
    Lost,
}

/// `Rest` is an edition that has run out and `Proved` a finished proof. Both hold until [`Misprint::go_on`].
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Edition,
    Rest,
    Proof,
    Proved,
    Done,
}

/// A statement that waits to be printed, by its place in `prints`.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Queued {
    print: usize,
    is_misprint: bool,
    is_again: bool,
}

#[derive(Clone, Debug)]
pub struct Misprint {
    content: Rc<Content>,
    seed: u32,
    /// Without the clock the paper moves only when the learner feeds it, and a proof waits.
    pub is_timed: bool,
    pub prints: Vec<Print>,
    /// Listings from the lesson that are still to be set as proofs.
    faults: Vec<Rc<Item>>,
    /// The session's sheets, fixed at the start.
    pub sheets: Vec<Sheet>,
    pub index: usize,
    pub phase: Phase,
    queue: Vec<Queued>,
    /// Lines that are still to be printed in this edition.
    pub left: usize,
    /// On the paper, the oldest first.
    pub paper: Vec<Line>,
    next_key: usize,
    /// Until the paper moves by itself, and how long that wait was when it began.
    pub feed_ms: f64,
    pub wait_ms: f64,
    pub proof: Option<Proof>,
    /// Right lines of the proof that were struck.
    pub tried: Vec<usize>,
    pub proof_ms: f64,
    pub is_warned: bool,
    pub ink: u32,
    /// Misprints that were caught, and misprints that went to print.
    pub caught: u32,
    pub missed: u32,
    /// Whether each finished sheet was free of mistakes, in order.
    pub outcomes: Vec<bool>,
    is_sheet_clean: bool,
    pub score: u32,
    pub combo: u32,
    best_combo: u32,
    pub difficulty: Difficulty,
    pub checks: Vec<Check>,
    won: bool,
    total_ms: f64,
    pub events: Vec<Event>,
}

/// Kinds whose question and answer read as a statement. Orderings belong to Trace, and "which was not listed" has no
/// true line to print.
const PRINTABLE: [&str; 9] =
    ["cloze", "name", "formula", "meaning", "compare", "apply", "example", "correction", "why"];

static BLANK: LazyLock<Regex> = LazyLock::new(|| Regex::new("_{3,}").unwrap());
static OPENS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"^[*_“"]*_{3,}"#).unwrap());

/// Whether there is a blank in these words, and whether they begin with one.
pub(crate) fn has_blank(words: &str) -> bool {
    BLANK.is_match(words)
}

pub(crate) fn blanks(words: &str) -> usize {
    BLANK.find_iter(words).count()
}

pub(crate) fn opens_with_blank(words: &str) -> bool {
    OPENS.is_match(words)
}

pub(crate) fn fill_blank(words: &str, with: &str) -> String {
    BLANK.replace(words, regex::NoExpand(with)).into_owned()
}

/// The sentence of a question, without "Fill in:" and without the quotation marks around all of it.
pub(crate) fn sentence_of(prompt: &str) -> &str {
    static FILL_IN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\s*Fill in:\s*").unwrap());
    let frame = &prompt[FILL_IN.find(prompt).map_or(0, |found| found.end())..];
    frame.strip_prefix('“').and_then(|frame| frame.strip_suffix('”')).unwrap_or(frame)
}

/// The "n" of "an" in front of these words. A word that its letter does not settle, such as "hour" or a formula, keeps
/// what was there.
fn article_n<'a>(words: &str, was: &'a str) -> &'a str {
    let mut letters = words.chars().skip_while(|letter| matches!(letter, '*' | '_' | '“' | '"'));
    let (first, second) = (letters.next(), letters.next());
    match first.map(|letter| letter.to_ascii_lowercase()) {
        Some('a' | 'e' | 'i' | 'o') => "n",
        Some(letter)
            if letter.is_ascii_alphabetic()
                && !matches!(letter, 'h' | 'u')
                && second.is_some_and(|next| next.is_ascii_alphabetic()) =>
        {
            ""
        }
        _ => was,
    }
}

fn capital(words: &str) -> String {
    static FIRST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"^([*_“"]*)(\p{Ll})"#).unwrap());
    FIRST.replace(words, |found: &Captures<'_>| format!("{}{}", &found[1], found[2].to_uppercase())).into_owned()
}

/// Puts an answer where the blank was, and mends the article in front of it.
fn fill(frame: &str, answer: &str) -> String {
    static ARTICLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(\b[Aa])(n?)(\s+[*“"]*)_{3,}|_{3,}"#).unwrap());
    let line = ARTICLE.replace(frame, |found: &Captures<'_>| match found.get(3) {
        Some(gap) => format!("{}{}{}{answer}", &found[1], article_n(answer, &found[2]), gap.as_str()),
        None => answer.to_owned(),
    });
    if opens_with_blank(frame) { capital(&line) } else { line.into_owned() }
}

/// A question as something that can be printed: its sentence filled in, or its answer under it.
fn print_of(item: &Item, choice: &Choice) -> Option<Print> {
    if item.is_code() || choice.kind.as_deref().is_some_and(|kind| !PRINTABLE.contains(&kind)) {
        return None;
    }
    let print = |lead: Option<&String>, right: String, wrongs: Vec<String>| Print {
        item_id: item.id.clone(),
        skill: item.skill,
        kind: choice.kind.clone(),
        source: item.source.clone(),
        lead: lead.cloned(),
        right,
        wrongs,
    };
    if !has_blank(&choice.prompt) {
        return Some(print(Some(&choice.prompt), choice.answer.clone(), choice.distractors.clone()));
    }
    let frame = sentence_of(&choice.prompt);
    if blanks(frame) != 1 {
        return None;
    }
    // "The Fritz Fischer turned a quarrel into a war" is caught by its grammar, so a name stands in for a word only
    // when nothing else can.
    let is_name = |words: &str| {
        let first = words.chars().find(|letter| !matches!(letter, '*' | '_' | '`' | '$'));
        first.is_some_and(char::is_uppercase)
    };
    let is_like = |words: &&String| is_name(words) == is_name(&choice.answer);
    let has_alike = choice.distractors.iter().any(|words| is_like(&words));
    let wrongs = choice.distractors.iter().filter(|words| !has_alike || is_like(words));
    Some(print(None, fill(frame, &choice.answer), wrongs.map(|words| fill(frame, words)).collect()))
}

/// Everything that the press can print: the content's claims, then the questions that do not repeat one.
pub fn prints(content: &Content) -> Vec<Print> {
    let claims = content.claims().filter(|(item, _)| !item.is_code()).map(|(item, claim)| Print {
        item_id: item.id.clone(),
        skill: item.skill,
        kind: None,
        source: item.source.clone(),
        lead: None,
        right: claim.truth.clone(),
        wrongs: claim.falsehoods.clone(),
    });
    let questions = content.choices().filter_map(|(item, choice)| print_of(item, choice));
    let (mut out, mut seen): (Vec<Print>, Vec<String>) = (Vec::new(), Vec::new());
    for print in claims.chain(questions) {
        let whole = format!("{} {}", print.lead.as_deref().unwrap_or_default(), print.right);
        let key = statement_key(&whole);
        let is_known = seen.iter().any(|other| other.contains(&key) || key.contains(other.as_str()));
        if plain_length(&whole) <= LONGEST_LINE && !is_known {
            seen.push(key);
            out.push(print);
        }
    }
    out
}

/// Four statements fill a short session, and so do listings with a wrong line.
pub fn is_ready(content: &Content) -> bool {
    prints(content).len() >= PROOF_LINES || content.faults().count() >= 3
}

fn plan_sheets(prints: usize, faults: usize) -> Vec<Sheet> {
    if prints < PROOF_LINES {
        return vec![Sheet::Proof; faults.min(5)];
    }
    // A statement is printed at most twice, so a short lesson gets shorter editions.
    let lines = (prints * 2 / 3).clamp(PROOF_LINES, EDITION_LINES);
    let (edition, late, proof) =
        (Sheet::Edition { lines, late: false }, Sheet::Edition { lines, late: true }, Sheet::Proof);
    match () {
        () if faults >= 3 => vec![edition, proof, proof, edition, proof, late],
        () if prints < 6 => vec![edition, proof, late],
        () => vec![edition, proof, edition, proof, late],
    }
}

/// Every statement once, half of them wrong, and then all of them again the other way round.
fn plan_queue(count: usize, mut rng: Rng) -> Vec<Queued> {
    let flip = rng.below(2);
    let all: Vec<_> = (0..count).collect();
    let once = rng.shuffled(&all).into_iter().enumerate();
    let once: Vec<_> =
        once.map(|(place, print)| Queued { print, is_misprint: place % 2 == flip, is_again: false }).collect();
    // Shuffled four at a time, right and wrong neither alternate nor run long.
    let first: Vec<_> = once.chunks(4).flat_map(|four| rng.shuffled(four)).collect();
    let recent: HashSet<_> = first.iter().rev().take(PAPER).map(|line| line.print).collect();
    let other: Vec<_> = first.iter().map(|line| Queued { is_misprint: !line.is_misprint, ..*line }).collect();
    let (near, far): (Vec<_>, Vec<_>) = rng.shuffled(&other).into_iter().partition(|line| recent.contains(&line.print));
    // Two versions of one statement must never share the paper: each would give the other away.
    first.into_iter().chain(far).chain(near).collect()
}

/// The first wrong version of a statement is the closest one. Gentler levels print a plainer mistake as often.
fn wrong_text(print: &Print, level: u8, rng: &mut Rng) -> String {
    let at = if level >= 4 { 0 } else { rng.below(print.wrongs.len()) };
    print.wrongs[at].clone()
}

/// What to call lines that arrive without a name.
fn page_name(item: &Item) -> String {
    match item.source.as_ref().and_then(|source| source.path.as_ref()) {
        _ if !item.is_code() => "One of these lines is wrong".into(),
        Some(path) => format!("`{path}`"),
        None => "A listing from the lesson".into(),
    }
}

fn asked(lead: Option<&str>, words: &str) -> String {
    let lead = lead.map(|lead| format!("{lead} ")).unwrap_or_default();
    format!("Right, or a misprint? {}", quoted(&format!("{lead}{words}")))
}

fn should_read(right: &str) -> String {
    format!("A misprint. It should read: {right}")
}

impl Misprint {
    /// Nothing when the content has too little to print.
    pub fn new(content: Rc<Content>, seed: u32, level: u8, is_timed: bool) -> Option<Self> {
        if !is_ready(&content) {
            return None;
        }
        let prints = prints(&content);
        let faults: Vec<_> = content.faults().map(|(item, _)| item.clone()).collect();
        let faults = Rng::of_round(seed, -2).shuffled(&faults);
        let mut press = Self {
            sheets: plan_sheets(prints.len(), faults.len()),
            queue: plan_queue(prints.len(), Rng::of_round(seed, -1)),
            content,
            seed,
            is_timed,
            prints,
            faults,
            index: 0,
            phase: Phase::Rest,
            left: 0,
            paper: Vec::new(),
            next_key: 0,
            feed_ms: 0.0,
            wait_ms: 1.0,
            proof: None,
            tried: Vec::new(),
            proof_ms: 0.0,
            is_warned: false,
            ink: INK,
            caught: 0,
            missed: 0,
            outcomes: Vec::new(),
            is_sheet_clean: true,
            score: 0,
            combo: 0,
            best_combo: 0,
            difficulty: Difficulty::new(level),
            checks: Vec::new(),
            won: false,
            total_ms: 0.0,
            events: vec![Event::Start],
        };
        press.open_sheet();
        Some(press)
    }

    fn open_sheet(&mut self) {
        let sheet = self.sheets[self.index];
        self.paper.clear();
        self.tried.clear();
        (self.proof, self.proof_ms, self.is_warned, self.is_sheet_clean) = (None, 0.0, false, true);
        self.events.push(Event::Sheet(sheet));
        match sheet {
            Sheet::Proof => {
                self.set_proof();
                self.phase = Phase::Proof;
            }
            Sheet::Edition { lines, late } => {
                (self.phase, self.left) = (Phase::Edition, lines);
                if late {
                    // It opens with what was missed.
                    self.queue.sort_by_key(|line| !line.is_again);
                }
                self.move_paper();
            }
        }
    }

    /// A listing from the lesson while there are any, then four of its statements with one of them wrong.
    fn set_proof(&mut self) {
        let level = self.difficulty.level;
        let budget = |lines: &[ProofLine]| {
            let lines = lines.iter().map(|line| format!("{} {}", line.lead.as_deref().unwrap_or_default(), line.text));
            let words = lines.collect::<Vec<_>>().join(" ");
            6500.0 + reading_ms(&words, READING_PACE[usize::from(level)] * 1.15)
        };
        if !self.faults.is_empty() {
            let item = self.faults.remove(0);
            let What::Fault(fault) = &item.what else { unreachable!("they are all listings") };
            let lines = fault.lines.iter().map(|text| ProofLine { lead: None, text: text.clone() });
            let lines: Vec<_> = lines.collect();
            self.proof = Some(Proof {
                item_id: item.id.clone(),
                kind: Some("correction".into()),
                source: item.source.clone(),
                prompt: fault.prompt.clone().unwrap_or_else(|| page_name(&item)),
                budget_ms: budget(&lines),
                lines,
                wrong: fault.wrong,
                fix: fault.fix.clone(),
                format: item.format.unwrap_or_default(),
                first_line: fault.first_line,
            });
            return;
        }
        let mut rng = Rng::of_round(self.seed, self.index as i64);
        let at = self.queue.iter().position(|line| line.is_misprint);
        let bad = at.map_or(0, |at| self.queue.remove(at).print);
        let waiting: Vec<_> = {
            // The one that was just taken out still counts by its place, as it is left out below.
            let mut waiting: Vec<_> = self.queue.iter().map(|line| line.print).collect();
            if let Some(at) = at {
                waiting.insert(at, bad);
            }
            waiting
        };
        // Its company comes from the far end of the queue, so nothing on this page is about to be printed again.
        let mut company: Vec<usize> = Vec::new();
        for print in (0..self.prints.len()).chain(waiting).rev() {
            if print != bad && !company.contains(&print) {
                company.push(print);
            }
        }
        company.truncate(6);
        let wrong = rng.below(PROOF_LINES);
        let mut page = rng.shuffled(&company);
        page.truncate(PROOF_LINES - 1);
        page.insert(wrong, bad);
        let mut lines = Vec::new();
        for (at, print) in page.into_iter().enumerate() {
            let print = &self.prints[print];
            let text = if at == wrong { wrong_text(print, level, &mut rng) } else { print.right.clone() };
            lines.push(ProofLine { lead: print.lead.clone(), text });
        }
        let print = &self.prints[bad];
        self.proof = Some(Proof {
            item_id: print.item_id.clone(),
            kind: print.kind.clone(),
            source: print.source.clone(),
            prompt: "One of these went wrong".into(),
            budget_ms: budget(&lines),
            lines,
            wrong,
            fix: print.right.clone(),
            format: Format::Markdown,
            first_line: None,
        });
    }

    /// The first judgment of a statement is the one that counts. Missing it later still shows, for half of the credit.
    fn add_check(&mut self, check: Check) {
        match self.checks.iter_mut().find(|old| old.item_id == check.item_id) {
            None => self.checks.push(check),
            Some(old) if check.ok || !old.ok => {}
            Some(old) => *old = Check { credit: 0.5, ..check },
        }
    }

    fn line_check(&self, line: &Line, ok: bool) -> Check {
        let print = &self.prints[line.print];
        let right = if line.is_misprint { should_read(&print.right) } else { "It was right as printed.".into() };
        Check {
            item_id: print.item_id.clone(),
            skill: Skill::Discrimination,
            kind: Some(print.kind.clone().unwrap_or_else(|| "truefalse".into())),
            prompt: asked(print.lead.as_deref(), &line.text),
            right,
            picked: Some(if line.is_misprint == ok { "Struck it out" } else { "Let it through" }.into()),
            ok,
            credit: f64::from(ok),
            source: print.source.clone(),
            format: None,
        }
    }

    /// Moves the paper up a line: the oldest leaves when the paper is full or nothing is left to print, and the next
    /// one is printed.
    fn move_paper(&mut self) {
        // Taking an already marked line away may be the only change, and it is one.
        self.events.push(Event::Feed);
        for line in &mut self.paper {
            line.age += 1;
        }
        if !self.paper.is_empty() && (self.paper.len() >= PAPER || self.left == 0) {
            self.roll();
        }
        if self.phase == Phase::Done {
            return;
        }
        let pace = READING_PACE[usize::from(self.difficulty.level)];
        if self.left > 0 && !self.queue.is_empty() {
            let entry = self.queue.remove(0);
            let (print, key) = (&self.prints[entry.print], self.next_key);
            let text = if entry.is_misprint {
                wrong_text(print, self.difficulty.level, &mut Rng::of_round(self.seed, 100 + key as i64))
            } else {
                print.right.clone()
            };
            let words = format!("{} {text}", print.lead.as_deref().unwrap_or_default());
            self.wait_ms = DECIDE_MS + reading_ms(&words, pace);
            self.feed_ms = self.wait_ms;
            self.events.push(Event::Print { key });
            (self.left, self.next_key) = (self.left - 1, key + 1);
            self.paper.push(Line {
                key,
                print: entry.print,
                text,
                is_misprint: entry.is_misprint,
                age: 0,
                mark: Mark::Open,
            });
            return;
        }
        self.left = 0;
        if self.paper.is_empty() {
            self.phase = Phase::Rest;
            self.outcomes.push(self.is_sheet_clean);
        } else {
            (self.wait_ms, self.feed_ms) = (TAIL_MS, TAIL_MS);
        }
    }

    /// The oldest line leaves. A misprint that nobody struck has gone to print.
    fn roll(&mut self) {
        let line = self.paper.remove(0);
        if line.mark != Mark::Open {
            return;
        }
        if !line.is_misprint {
            self.events.push(Event::Pass { line });
            self.score += 20;
            return;
        }
        let (check, print) = (self.line_check(&line, false), line.print);
        self.events.push(Event::Slip { line, ink: self.ink - 1 });
        self.missed += 1;
        self.add_check(check);
        self.mistake(Some(print));
    }

    /// A mistake of any kind costs ink and the combo, and its statement comes round again near the end.
    fn mistake(&mut self, print: Option<usize>) {
        // Usually wrong again, but not always, or coming back would itself be the tell.
        let is_misprint = Rng::of_round(self.seed, 500 + self.next_key as i64).unit() < 0.65;
        (self.ink, self.combo, self.is_sheet_clean) = (self.ink - 1, 0, false);
        self.difficulty = self.difficulty.adapt(false);
        if let Some(print) = print {
            self.queue.retain(|line| line.print != print);
            self.queue.push(Queued { print, is_misprint, is_again: true });
        }
        if self.ink == 0 {
            self.events.push(Event::Lost);
            self.phase = Phase::Done;
            self.outcomes.push(false);
        }
    }

    /// A misprint that was caught at the first look.
    fn catch(&mut self, quickness: f64, event: impl FnOnce(u32, u32) -> Event) {
        self.combo += 1;
        let points = answer_points(self.combo, self.difficulty.level, if self.is_timed { quickness } else { 0.0 });
        self.best_combo = self.best_combo.max(self.combo);
        self.score += points;
        self.caught += 1;
        self.difficulty = self.difficulty.adapt(true);
        self.events = vec![event(self.combo, points)];
        if self.combo.is_multiple_of(INK_STREAK) && self.ink < INK {
            self.ink += 1;
            self.events.push(Event::Ink { ink: self.ink });
        }
    }

    /// The learner struck a line out of an edition. False when that changes nothing.
    pub fn strike(&mut self, key: usize) -> bool {
        let is_it = |line: &Line| line.key == key && line.mark == Mark::Open;
        let Some(at) = self.paper.iter().position(is_it).filter(|_| self.phase == Phase::Edition) else { return false };
        let line = self.paper[at].clone();
        self.add_check(self.line_check(&line, line.is_misprint));
        if line.is_misprint {
            self.paper[at].mark = Mark::Struck;
            let age = f64::from(line.age) + 1.0 - self.feed_ms / self.wait_ms;
            self.catch(1.0 - age / PAPER as f64, |combo, points| Event::Strike { key, combo, points });
        } else {
            self.paper[at].mark = Mark::Stet;
            self.events = vec![Event::Stet { key, ink: self.ink - 1 }];
            self.mistake(Some(line.print));
        }
        true
    }

    /// The learner moved the paper on without waiting for it.
    pub fn feed(&mut self) -> bool {
        let can_move = self.phase == Phase::Edition;
        if can_move {
            self.events.clear();
            self.move_paper();
        }
        can_move
    }

    fn proof_check(&self, proof: &Proof, picked: Option<usize>) -> Check {
        let (is_code, ok) = (proof.format == Format::Code, picked == Some(proof.wrong));
        let number = |line: usize| line + proof.first_line.unwrap_or(1) as usize;
        let said = picked.map(|line| match () {
            () if is_code => format!("Line {}: {}", number(line), text::trim(&proof.lines[line].text)),
            () if ok => "Struck it out".into(),
            () => "Struck a line that was right".into(),
        });
        let wrong = &proof.lines[proof.wrong];
        let (prompt, right) = if is_code {
            let right = format!("Line {}: {}", number(proof.wrong), text::trim(&proof.fix));
            (format!("{}: which line is wrong?", proof.prompt), right)
        } else {
            (asked(wrong.lead.as_deref(), &wrong.text), should_read(&proof.fix))
        };
        Check {
            item_id: proof.item_id.clone(),
            skill: Skill::Discrimination,
            kind: Some(proof.kind.clone().unwrap_or_else(|| "truefalse".into())),
            prompt,
            right,
            picked: said,
            ok,
            credit: f64::from(ok),
            source: proof.source.clone(),
            format: is_code.then_some(Format::Code),
        }
    }

    /// The proof is over. Its misprint and the correction stay up until the learner goes on.
    fn prove(&mut self) {
        if self.phase != Phase::Done {
            self.phase = Phase::Proved;
            self.outcomes.push(self.is_sheet_clean);
        }
    }

    /// The learner struck a line of the page proof. A second right line struck shows the misprint, and an empty line
    /// says nothing that could be struck.
    pub fn mark(&mut self, line: usize) -> bool {
        let Some(proof) = self.proof.clone().filter(|_| self.phase == Phase::Proof) else { return false };
        if proof.lines.get(line).is_none_or(|line| text::is_blank(&line.text)) || self.tried.contains(&line) {
            return false;
        }
        if self.tried.is_empty() {
            self.add_check(self.proof_check(&proof, Some(line)));
        }
        if line == proof.wrong {
            if self.tried.is_empty() {
                let quickness = 1.0 - self.proof_ms / proof.budget_ms;
                self.catch(quickness, |combo, points| Event::Found { combo, points });
            } else {
                (self.score, self.caught) = (self.score + 25, self.caught + 1);
                self.events = vec![Event::Found { combo: 0, points: 25 }];
            }
            self.prove();
            return true;
        }
        self.tried.push(line);
        self.events = vec![Event::WrongLine { line, ink: self.ink - 1 }];
        self.mistake(None);
        if self.tried.len() >= 2 {
            self.missed += 1;
            self.events.push(Event::Shown { ink: self.ink });
            self.prove();
        }
        true
    }

    /// The session clock moved on by so many milliseconds of play. Time in a pause is never passed in.
    pub fn advance(&mut self, ms: f64) {
        if ms <= 0.0 || !matches!(self.phase, Phase::Edition | Phase::Proof) {
            return;
        }
        self.events.clear();
        self.total_ms += ms;
        if !self.is_timed {
            return;
        }
        if self.phase == Phase::Edition {
            if self.feed_ms - ms > 0.0 {
                self.feed_ms -= ms;
            } else {
                self.move_paper();
            }
            return;
        }
        let Some(budget) = self.proof.as_ref().map(|proof| proof.budget_ms) else { return };
        self.proof_ms += ms;
        if self.proof_ms >= budget {
            self.proof_ms = budget;
            if let Some(proof) = self.proof.clone().filter(|_| self.tried.is_empty()) {
                self.add_check(self.proof_check(&proof, None));
            }
            self.missed += 1;
            self.events.push(Event::Shown { ink: self.ink - 1 });
            self.mistake(None);
            self.prove();
        } else if !self.is_warned && self.proof_ms >= budget * 0.75 {
            self.is_warned = true;
            self.events.push(Event::Warning);
        }
    }

    /// Leaves a finished sheet: sets the next one, or ends the session.
    pub fn go_on(&mut self) {
        if !matches!(self.phase, Phase::Rest | Phase::Proved) {
            return;
        }
        self.events.clear();
        if self.index + 1 >= self.sheets.len() {
            (self.phase, self.won) = (Phase::Done, true);
            self.events.push(Event::Won);
        } else {
            self.index += 1;
            self.open_sheet();
        }
    }

    pub fn hud(&self) -> Hud {
        let pip = |index: usize| match self.outcomes.get(index) {
            None if index == self.index => Pip::Now,
            None => Pip::Next,
            Some(true) => Pip::Won,
            Some(false) => Pip::Lost,
        };
        Hud {
            score: self.score,
            combo: self.combo,
            lives: self.ink,
            max_lives: INK,
            round: self.index + 1,
            rounds: self.sheets.len(),
            pips: (0..self.sheets.len()).map(pip).collect(),
            urgent: self.phase == Phase::Proof && self.is_warned,
            level: self.difficulty.level,
        }
    }

    /// The record of the session. `quits` is for a learner who leaves before the last sheet.
    pub fn summary(&self, quits: bool) -> Summary {
        let caught = if self.caught == 1 { "misprint" } else { "misprints" };
        let missed =
            if self.missed > 0 { format!("{} went to print", self.missed) } else { "none went to print".into() };
        Summary {
            game: GameId::Misprint,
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
            answers: None,
            notes: vec![format!("{} {caught} caught", self.caught), missed],
        }
    }
}
