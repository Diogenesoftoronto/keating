//! Where the states of a machine stand, and the events on the shelf above them. The unit is a pixel of the web app.

use std::collections::BTreeSet;

use super::{Input, MachineRun, StateKind, StateMachine, Task, Transition};
use crate::document::chart::{Area, Point, Size};

/// What words belong to. Each has a typeface of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Words {
    State,
    Event,
}

/// How wide words are in a size.
pub type Measure<'a> = &'a dyn Fn(&str, Words, f32) -> f32;

/// The picture of a machine at one width.
#[derive(Debug, Clone, PartialEq)]
pub struct Canvas {
    pub size: Size,
    pub is_narrow: bool,
    /// How large each state is.
    pub state: Size,
    /// The middle of each state.
    pub states: Vec<Point>,
    /// The events that can be put on arrows.
    pub shelf: Vec<Area>,
    /// Where the shelf ends, or the input that is read.
    pub top: f32,
    /// How wide each event is on an arrow.
    events: Vec<f32>,
    /// Whether the learner moved a state since they were laid out.
    pub has_moved: bool,
    /// The arrows from which they were laid out.
    arrows: BTreeSet<(usize, usize)>,
}

fn arrows(run: &MachineRun) -> BTreeSet<(usize, usize)> {
    run.transitions().iter().map(|one| (one.from, one.to)).collect()
}

/// Between two events beside each other, and between two rows of them.
const GAP: f32 = 7.0;
/// From the edge to the shelf.
const EDGE: f32 = 10.0;

impl Canvas {
    pub fn new(run: &MachineRun, width: f32, measure: Measure) -> Self {
        let (machine, is_narrow) = (run.machine(), width < 460.0);
        let mut canvas = Self {
            size: Size { width, height: 0.0 },
            is_narrow,
            state: Size::default(),
            states: vec![Point::default(); machine.states.len()],
            shelf: vec![],
            top: 0.0,
            events: vec![],
            has_moved: false,
            arrows: arrows(run),
        };
        let size = canvas.event_size();
        let events: Vec<_> = machine.events.iter().map(|event| measure(event, Words::Event, size) + 18.0).collect();
        let widest = events.iter().copied().fold(0.0, f32::max);
        canvas.events = events.into_iter().map(f32::round).collect();
        canvas.fill_shelf(machine, measure);

        let icon = canvas.icon();
        let size = canvas.state_sizes()[0];
        let wanted = machine.states.iter().map(|state| {
            measure(&state.label, Words::State, size) + 14.0 + if state.icon.is_some() { icon } else { 0.0 }
        });
        let wanted = wanted.fold(0.0, f32::max);
        if is_narrow {
            canvas.in_rows(&layers(machine, run.transitions(), 2), wanted);
        } else {
            let goals = goals(machine).count();
            let most = if machine.states.len() - 1 - goals > 4 { 3 } else { 2 };
            canvas.in_columns(&layers(machine, run.transitions(), most), wanted, widest + 18.0);
        }
        canvas
    }

    /// The same at another width. What the learner moved stays about where it is.
    pub fn resized(&self, run: &MachineRun, width: f32, measure: Measure) -> Self {
        let mut canvas = Self::new(run, width, measure);
        if self.has_moved && canvas.is_narrow == self.is_narrow {
            for (state, place) in self.states.iter().enumerate() {
                canvas.put(state, Point { x: place.x * width / self.size.width, y: place.y });
            }
        }
        canvas
    }

    /// Whether the states stand as the arrows of now ask for.
    pub fn is_tidy(&self, run: &MachineRun) -> bool {
        !self.has_moved && self.arrows == arrows(run)
    }

    /// Moves a state, as far as the edges allow.
    pub fn put(&mut self, state: usize, to: Point) {
        let Size { width, height } = self.state;
        let (left, top) = (width / 2.0 + 6.0, self.top + 40.0 + height / 2.0);
        self.states[state] = Point {
            x: to.x.min(self.size.width - left).max(left),
            y: to.y.min(self.size.height - height / 2.0 - 26.0).max(top),
        };
        self.has_moved = true;
    }

    /// The size of the words in an event. On the shelf they are a little larger.
    pub fn event_size(&self) -> f32 {
        if self.is_narrow { 11.0 } else { 12.0 }
    }

    /// An event on an arrow. Without a name it is a `?`.
    pub fn event(&self, event: Option<usize>) -> Size {
        let height = if self.is_narrow { 21.0 } else { 23.0 };
        Size { width: event.map_or(26.0, |event| self.events[event]), height }
    }

    /// The room for an icon in a state.
    pub fn icon(&self) -> f32 {
        if self.is_narrow { 20.0 } else { 23.0 }
    }

    fn state_sizes(&self) -> [f32; 3] {
        if self.is_narrow { [11.5, 10.5, 9.5] } else { [12.5, 11.5, 10.5] }
    }

    /// The lines of a state's name, and the size of their words. Only a name that is too long for the smallest size
    /// loses its end.
    pub fn name(&self, label: &str, has_icon: bool, measure: Measure) -> (Vec<String>, f32) {
        // A state is as wide as the longest name needs, so a rounding error must not break that name.
        let room = self.state.width - 14.0 - if has_icon { self.icon() } else { 0.0 } + 0.01;
        for size in self.state_sizes() {
            let width = |words: &str| measure(words, Words::State, size);
            let lines = in_two(label, room, &width);
            if lines.iter().all(|line| width(line) <= room) {
                return (lines.into_iter().map(str::to_owned).collect(), size);
            }
        }
        let width = |words: &str| measure(words, Words::State, 9.5);
        (in_two(label, room, &width).into_iter().map(|line| shortened(line, room, &width)).collect(), 9.5)
    }

    fn fill_shelf(&mut self, machine: &StateMachine, measure: Measure) {
        if machine.task == Task::Trace {
            let lowest = |input: &Input| self.tape(input).last().map_or(0.0, |event| event.y);
            self.top = machine.inputs.iter().map(lowest).fold(0.0, f32::max) + self.event(None).height / 2.0 + 17.0;
            return;
        }
        let (size, height) = (self.event_size() + 0.5, self.event(None).height + 3.0);
        let width = |event: &String| (measure(event, Words::Event, size) + 22.0).round();
        self.shelf = self.rows(machine.events.iter().map(width), EDGE, Size { width: GAP, height });
        self.top = self.shelf.last().map_or(0.0, |event| event.y) + height + GAP + 8.0;
    }

    /// The events of an input, as they stand in the place of the shelf while they are read.
    pub fn tape(&self, input: &Input) -> Vec<Area> {
        let height = self.event(None).height;
        let widths = input.events.iter().map(|event| self.events[*event]);
        self.rows(widths, 31.0 - height / 2.0, Size { width: 5.0, height })
    }

    /// Things beside each other, in as many rows as they need. `each` is their height, and the gap between them.
    fn rows(&self, widths: impl Iterator<Item = f32>, top: f32, each: Size) -> Vec<Area> {
        let mut corner = Point { x: EDGE, y: top };
        let place = |width: f32| {
            if corner.x + width > self.size.width - EDGE && corner.x > EDGE {
                corner = Point { x: EDGE, y: corner.y + each.height + GAP };
            }
            let area = Area { x: corner.x, y: corner.y, width, height: each.height };
            corner.x += width + each.width;
            area
        };
        widths.map(place).collect()
    }

    /// The layers beside each other. When they do not fit, every second row of them runs back.
    fn in_columns(&mut self, layers: &[Vec<usize>], wanted: f32, for_events: f32) {
        let edge = 26.0;
        let room = self.size.width - 2.0 * edge;
        let most = ((room / 128.0) as usize).max(2);
        let bands = layers.len().div_ceil(most);
        let columns = layers.len().div_ceil(bands);
        let column = room / columns as f32;
        let widest = 150.0_f32.min(column - 44.0).min(column - for_events).max(104.0);
        self.state = Size { width: wanted.min(widest).max(104.0), height: 48.0 };

        let row = self.state.height + 64.0;
        let highest = layers.iter().map(Vec::len).max().unwrap_or(1);
        let (band, gap, top) = (highest as f32 * row, 44.0, self.top + 52.0);
        for (place, layer) in layers.iter().enumerate() {
            let (down, across) = (place / columns, place % columns);
            let across = if down % 2 == 0 { across } else { columns - 1 - across };
            let above = top + down as f32 * (band + gap) + (highest - layer.len()) as f32 * row / 2.0;
            for (place, &state) in layer.iter().enumerate() {
                self.states[state] = Point {
                    x: edge + column * (across as f32 + 0.5),
                    y: above + place as f32 * row + self.state.height / 2.0,
                };
            }
        }
        let bands = bands as f32;
        self.size.height = top + bands * band + (bands - 1.0) * gap - 64.0 + self.state.height + 50.0;
    }

    /// The layers below each other, with two states beside each other at most.
    fn in_rows(&mut self, layers: &[Vec<usize>], wanted: f32) {
        let across = self.size.width;
        let has_pairs = layers.iter().any(|layer| layer.len() > 1);
        let widest = if has_pairs { (across - 24.0) / 2.0 - 18.0 } else { 150.0_f32.min(across - 120.0) };
        self.state = Size { width: wanted.min(widest).max(86.0), height: 46.0 };

        let (row, top) = (self.state.height + 60.0, self.top + 48.0);
        let pairs: Vec<_> = layers.iter().flat_map(|layer| layer.chunks(2)).collect();
        for (place, pair) in pairs.iter().enumerate() {
            let apart = if pair.len() == 2 { self.state.width / 2.0 + 12.0 } else { 0.0 };
            for (&state, side) in pair.iter().zip([-1.0, 1.0]) {
                self.states[state] =
                    Point { x: across / 2.0 + side * apart, y: top + place as f32 * row + self.state.height / 2.0 };
            }
        }
        self.size.height = top + (pairs.len() - 1) as f32 * row + self.state.height + 48.0;
    }
}

fn goals(machine: &StateMachine) -> impl Iterator<Item = usize> {
    let is_goal = |(state, one): (usize, &super::State)| (one.kind == Some(StateKind::Goal)).then_some(state);
    machine.states.iter().enumerate().filter_map(is_goal)
}

/// The states in layers from the start, so that most arrows lead to a later one. The goals come last. States that no
/// arrow leads to fill the layers up to `most`.
fn layers(machine: &StateMachine, transitions: &[Transition], most: usize) -> Vec<Vec<usize>> {
    let count = machine.states.len();
    let mut ways = vec![vec![]; count];
    for one in transitions {
        if one.from != one.to && !ways[one.from].contains(&one.to) {
            ways[one.from].push(one.to);
        }
    }
    let mut walk = Walk { ways: &ways, seen: vec![Seen::Not; count], back: vec![], done: vec![] };
    walk.visit(machine.start);
    let Walk { back, done, .. } = walk;

    let mut ranks: Vec<Option<usize>> = vec![None; count];
    ranks[machine.start] = Some(0);
    for &from in done.iter().rev() {
        for &to in &ways[from] {
            if !back.contains(&(from, to)) {
                ranks[to] = Some(ranks[to].unwrap_or(0).max(ranks[from].map_or(0, |rank| rank + 1)));
            }
        }
    }
    let goals: Vec<_> = goals(machine).collect();
    goals.iter().for_each(|goal| ranks[*goal] = None);
    for state in 0..count {
        if ranks[state].is_none() && !goals.contains(&state) {
            let is_free = |rank: &usize| ranks.iter().filter(|other| **other == Some(*rank)).count() < most;
            ranks[state] = (1..).find(is_free);
        }
    }
    let last = ranks.iter().flatten().max().map_or(0, |rank| rank + 1);
    let ranks: Vec<_> = ranks.into_iter().map(|rank| rank.unwrap_or(last)).collect();
    let layer = |rank: usize| (0..count).filter(|state| ranks[*state] == rank).collect::<Vec<_>>();
    let mut layers: Vec<_> = (0..=last).map(layer).filter(|layer| !layer.is_empty()).collect();

    // Each state stands about where the arrows into it come from.
    for _ in 0..2 {
        for place in 1..layers.len() {
            let (before, layer) = (&layers[place - 1], &layers[place]);
            let middle = |state: usize| {
                let into = transitions.iter().filter(|one| one.to == state);
                let from: Vec<_> = into.filter_map(|one| before.iter().position(|other| *other == one.from)).collect();
                match from.len() {
                    0 => layer.iter().position(|other| *other == state).unwrap_or(0) as f32,
                    count => from.iter().sum::<usize>() as f32 / count as f32,
                }
            };
            let mut sorted: Vec<_> = layer.iter().map(|state| (middle(*state), *state)).collect();
            sorted.sort_by(|one, two| one.0.total_cmp(&two.0));
            layers[place] = sorted.into_iter().map(|(_, state)| state).collect();
        }
    }
    layers
}

#[derive(Clone, Copy, PartialEq)]
enum Seen {
    Not,
    /// On the way to the state that is visited now.
    OnTheWay,
    Done,
}

/// Goes along all arrows from the start.
struct Walk<'a> {
    ways: &'a [Vec<usize>],
    seen: Vec<Seen>,
    /// The arrows that lead back to where the walk came from.
    back: Vec<(usize, usize)>,
    /// The states, each after all that can be reached from it.
    done: Vec<usize>,
}

impl Walk<'_> {
    fn visit(&mut self, from: usize) {
        self.seen[from] = Seen::OnTheWay;
        for &to in &self.ways[from] {
            match self.seen[to] {
                Seen::Not => self.visit(to),
                Seen::OnTheWay => self.back.push((from, to)),
                Seen::Done => {}
            }
        }
        self.seen[from] = Seen::Done;
        self.done.push(from);
    }
}

/// Breaks a name that does not fit, where its two lines become most alike.
fn in_two<'a>(label: &'a str, room: f32, width: &dyn Fn(&str) -> f32) -> Vec<&'a str> {
    if width(label) <= room {
        return vec![label];
    }
    let widest = |lines: &[&str; 2]| width(lines[0]).max(width(lines[1]));
    let breaks = label.match_indices(' ').map(|(at, _)| [&label[..at], &label[at + 1..]]);
    let best = breaks.min_by(|one, two| widest(one).total_cmp(&widest(two)));
    best.map_or_else(|| vec![label], |lines| lines.to_vec())
}

/// As much of a line as there is room for. At least its first letter is there.
fn shortened(line: &str, room: f32, width: &dyn Fn(&str) -> f32) -> String {
    if width(line) <= room {
        return line.to_owned();
    }
    let ends = line.char_indices().skip(1).map(|(end, _)| format!("{}…", &line[..end]));
    let fitting = ends.enumerate().take_while(|(place, words)| *place == 0 || width(words) <= room);
    fitting.last().map_or_else(|| line.to_owned(), |(_, words)| words)
}
