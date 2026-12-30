//! Reads what Mermaid draws with things and arrows: flowcharts, state charts and
//! mind maps. Whatever Mermaid accepts means the same here. Beyond that, a label
//! may hold brackets and quotes, which tutors forget to put in quotes.

use std::collections::{HashMap, HashSet, hash_map::Entry};

use super::{Arrow, Chart, Direction, End, Group, Item, Line, NotDrawn, Shape, Tip};

const MAX_BYTES: usize = 50_000;
const MAX_ITEMS: usize = 300;
const MAX_ARROWS: usize = 500;
const MAX_GROUPS: usize = 60;
/// Mermaid's own bound for one arrow.
const MAX_LENGTH: usize = 10;

impl Chart {
    /// Reads the source of a map, also one that is still in its fence.
    pub fn read(source: &str) -> Result<Self, NotDrawn> {
        let source = unfenced(source);
        if source.len() > MAX_BYTES {
            return Err(NotDrawn::TooLarge);
        }
        // An empty line stays for every comment, so that a problem has the right number.
        let lines = source.lines().map(|line| if line.trim_start().starts_with("%%") { "" } else { line });
        let text = lines.collect::<Vec<_>>().join("\n");
        let body = text.trim_start();
        let (header, rest) = statement(body);
        let mut reader = Reader { rest, draft: Draft::default(), open: vec![], links: HashSet::new(), notes: vec![] };
        let mut towards = Direction::Down;
        let done = match header.split_whitespace().collect::<Vec<_>>()[..] {
            [] => return Err(NotDrawn::Empty),
            ["graph" | "flowchart"] => reader.flowchart(),
            ["graph" | "flowchart", name] => {
                towards = direction(name).ok_or(NotDrawn::Kind)?;
                reader.flowchart()
            }
            ["stateDiagram" | "stateDiagram-v2"] => reader.states(&mut towards),
            ["mindmap"] => {
                towards = Direction::Right;
                reader.mind_map()
            }
            _ => return Err(NotDrawn::Kind),
        };
        match done {
            Some(()) => reader.draft.finish(towards),
            None if reader.draft.arrows.len() == MAX_ARROWS => Err(NotDrawn::TooLarge),
            None => Err(NotDrawn::Line(text[..text.len() - reader.rest.len()].matches('\n').count() + 1)),
        }
    }
}

/// The source without the fence that a tutor may have left around it.
fn unfenced(source: &str) -> &str {
    let source = source.trim();
    let inside = source.find("```mermaid").and_then(|start| source[start..].split_once('\n'));
    inside.and_then(|(_, inside)| inside.split_once("```")).map_or(source, |(inside, _)| inside.trim())
}

fn direction(name: &str) -> Option<Direction> {
    Some(match name {
        "TB" | "TD" => Direction::Down,
        "BT" => Direction::Up,
        "LR" => Direction::Right,
        "RL" => Direction::Left,
        _ => return None,
    })
}

/// A map while it is read. Everything goes by the name that the source gives it.
#[derive(Default)]
struct Draft {
    items: Vec<(String, Item)>,
    places: HashMap<String, usize>,
    groups: Vec<(String, Group)>,
    /// The group in which something stands.
    homes: HashMap<String, usize>,
    /// Where each arrow begins and ends, and how it looks. The ends in the arrow itself come last.
    arrows: Vec<(String, String, Arrow)>,
}

impl Draft {
    /// The item of this name. When it is mentioned for the first time, it is a box with its name in it.
    fn item(&mut self, name: &str) -> &mut Item {
        let items = &mut self.items;
        let place = *self.places.entry(name.to_owned()).or_insert_with(|| {
            items.push((name.to_owned(), Item::new(name, Shape::Box)));
            items.len() - 1
        });
        &mut self.items[place].1
    }

    fn group(&mut self, name: &str, title: String, direction: Option<Direction>) -> usize {
        let known = self.groups.iter().position(|(known, _)| known == name);
        known.unwrap_or_else(|| {
            self.groups.push((name.to_owned(), Group { title, parent: None, direction }));
            self.groups.len() - 1
        })
    }

    /// A name that nothing in a source can have.
    fn new_name(&self) -> String {
        format!("\n{}", self.groups.len())
    }

    /// Finds out what each name means in the end: a group can come after the first arrow to it.
    fn finish(self, direction: Direction) -> Result<Chart, NotDrawn> {
        let mut chart = Chart { direction, ..Chart::default() };
        let mut ends = HashMap::new();
        for (name, group) in self.groups {
            ends.insert(name, End::Group(chart.groups.len()));
            chart.groups.push(group);
        }
        for (name, mut item) in self.items {
            item.group = self.homes.get(&name).copied();
            if let Entry::Vacant(end) = ends.entry(name) {
                end.insert(End::Item(chart.items.len()));
                chart.items.push(item);
            }
        }
        for place in 0..chart.groups.len() {
            let name = ends.iter().find(|(_, end)| **end == End::Group(place)).map(|(name, _)| name);
            let home = name.and_then(|name| self.homes.get(name)).copied();
            // Two groups that mention each other would stand in one another.
            let around = |inner: &usize| chart.groups[*inner].parent;
            if !std::iter::successors(home, around).any(|outer| outer == place) {
                chart.groups[place].parent = home;
            }
        }
        let arrow = |(from, to, arrow): (String, String, Arrow)| Arrow { from: ends[&from], to: ends[&to], ..arrow };
        chart.arrows = self.arrows.into_iter().map(arrow).collect();
        if chart.items.is_empty() && chart.groups.is_empty() {
            return Err(NotDrawn::Empty);
        }
        let is_small = chart.items.len() <= MAX_ITEMS && chart.groups.len() <= MAX_GROUPS;
        if is_small { Ok(chart) } else { Err(NotDrawn::TooLarge) }
    }
}

/// A group whose end has not come yet.
struct Open {
    group: usize,
    /// What a flowchart mentioned in it.
    names: Vec<String>,
}

struct Reader<'a> {
    rest: &'a str,
    draft: Draft,
    open: Vec<Open>,
    /// The names of arrows, which newer flowcharts can have.
    links: HashSet<&'a str>,
    /// Each remark in a state chart, with its state.
    notes: Vec<(String, String)>,
}

/// Goes to the next statement: over spaces, empty lines and semicolons.
fn next(text: &str) -> &str {
    text.trim_start_matches(|letter: char| letter.is_whitespace() || letter == ';')
}

fn spaces(text: &str) -> &str {
    text.trim_start_matches([' ', '\t'])
}

/// The rest of a statement, and what comes after it.
fn statement(text: &str) -> (&str, &str) {
    text.split_at(text.find(['\n', ';']).unwrap_or(text.len()))
}

fn line(text: &str) -> (&str, &str) {
    text.split_at(text.find('\n').unwrap_or(text.len()))
}

/// The word of the language that a statement begins with. An arrow behind it makes it a name.
fn keyword(text: &str) -> &str {
    let word = &text[..text.find(|letter: char| !letter.is_ascii_alphanumeric()).unwrap_or(text.len())];
    let after = &text[word.len()..];
    let is_word = after.is_empty()
        || after.starts_with([' ', '\t', '\n', ';', '{'])
        || word.starts_with("acc") && after.starts_with(':');
    if is_word && stroke(spaces(after)).is_none() { word } else { "" }
}

/// The name at the start of a text. A colon belongs to it in a flowchart, and ends it in a state chart.
fn name(text: &str, has_colons: bool) -> &str {
    let is_over = |&(at, letter): &(usize, char)| match letter {
        '-' => text[at + 1..].starts_with(['-', '.', '>']),
        '=' => text[at + 1..].starts_with('='),
        ':' => !has_colons || text[at..].starts_with(":::"),
        letter => letter.is_whitespace() || "[](){}<>|;\"@~".contains(letter),
    };
    &text[..text.char_indices().find(is_over).map_or(text.len(), |(at, _)| at)]
}

/// Over a class such as `:::important`, which only has to do with colours.
fn unclassed(text: &str) -> &str {
    text.strip_prefix(":::").map_or(text, |class| &class[name(class, false).len()..])
}

/// `-->`, `==x`, `-.-`, `<-->` or `~~~`, whether it is complete, and what follows
/// it. Incomplete is the first half `--` of an arrow with its label inside.
fn stroke(text: &str) -> Option<(Arrow, bool, &str)> {
    let tip = |text: &str| match text.chars().next() {
        Some('<' | '>') => Tip::Arrow,
        Some('x') => Tip::Cross,
        Some('o') => Tip::Circle,
        _ => Tip::None,
    };
    let count = |text: &str, letter: char| text.len() - text.trim_start_matches(letter).len();
    let body = text.strip_prefix(['x', 'o', '<']).unwrap_or(text);
    let tail = if body.len() < text.len() { tip(text) } else { Tip::None };
    let (dashes, equals, waves) = (count(body, '-'), count(body, '='), count(text, '~'));
    let dotted = body.strip_prefix('-').unwrap_or(body);
    let dots = count(dotted, '.');
    let strokes = dashes.max(equals);
    let (line, length, is_whole, rest) = if waves > 2 {
        (Line::Hidden, waves - 2, true, &text[waves..])
    } else if strokes > 1 {
        // Without a tip, the last stroke stands in its place.
        let bare = usize::from(tip(&body[strokes..]) == Tip::None || body[strokes..].starts_with('<'));
        let line = if dashes > 1 { Line::Plain } else { Line::Thick };
        (line, (strokes - bare).saturating_sub(1), strokes > 1 + bare, &body[strokes..])
    } else if dots > 0 && dotted[dots..].starts_with('-') {
        (Line::Dotted, dots, true, &dotted[dots + 1..])
    } else if let Some(rest) = body.strip_prefix("-.") {
        (Line::Dotted, 1, false, rest)
    } else if body.starts_with("->") {
        (Line::Plain, 1, true, &body[1..])
    } else {
        return None;
    };
    let head = if is_whole && line != Line::Hidden && !rest.starts_with('<') { tip(rest) } else { Tip::None };
    let rest = if head == Tip::None { rest } else { &rest[1..] };
    let ends = End::Item(0);
    let arrow = Arrow { from: ends, to: ends, label: None, line, tail, head, length: length.clamp(1, MAX_LENGTH) };
    Some((arrow, is_whole, rest))
}

impl<'a> Reader<'a> {
    fn mention(&mut self, name: &str) {
        if let Some(open) = self.open.last_mut() {
            open.names.push(name.to_owned());
        }
    }

    fn connect(&mut self, from: &str, to: &str, arrow: Arrow) -> Option<()> {
        (self.draft.arrows.len() < MAX_ARROWS).then(|| self.draft.arrows.push((from.into(), to.into(), arrow)))
    }

    /// Whether a statement is over here. A comment may still follow it.
    fn is_over(&mut self) -> bool {
        self.rest = spaces(self.rest);
        if self.rest.starts_with("%%") {
            self.rest = line(self.rest).1;
        }
        self.rest.is_empty() || self.rest.starts_with(['\n', ';', '}'])
    }

    /// Reads to the end, or stops at the statement that it cannot read.
    fn flowchart(&mut self) -> Option<()> {
        loop {
            self.rest = next(self.rest);
            if self.rest.is_empty() {
                return self.open.is_empty().then_some(());
            }
            let word = keyword(self.rest);
            let after = &self.rest[word.len()..];
            match word {
                "style" | "linkStyle" | "classDef" | "class" => self.rest = statement(after).1,
                "accDescr" if spaces(after).starts_with('{') => self.rest = after.split_once('}')?.1,
                "click" | "accTitle" | "accDescr" => self.rest = line(after).1,
                "direction" => {
                    let own = self.towards(after)?;
                    if let Some(open) = self.open.last() {
                        self.draft.groups[open.group].1.direction = Some(own);
                    }
                }
                "subgraph" => self.subgraph(after),
                "end" if statement(after).0.trim().is_empty() => {
                    let Open { group, names } = self.open.pop()?;
                    for name in names {
                        self.draft.homes.entry(name).or_insert(group);
                    }
                    self.rest = after;
                }
                _ => self.chain()?,
            }
        }
    }

    /// The direction that a statement gives to the group it stands in.
    fn towards(&mut self, after: &'a str) -> Option<Direction> {
        let (words, rest) = statement(after);
        let towards = direction(words.split_whitespace().next()?)?;
        self.rest = rest;
        Some(towards)
    }

    /// `subgraph name [Title]`, `subgraph Title` or only `subgraph`.
    fn subgraph(&mut self, after: &'a str) {
        let (words, rest) = statement(after);
        let words = words.trim();
        let is_quoted = words.starts_with('"');
        let titled = words.strip_suffix(']').filter(|_| !is_quoted).and_then(|words| words.split_once('['));
        let (name, title) = titled.unwrap_or((words, words));
        let (name, title) = (self::words(name), self::words(title));
        // Several words cannot be mentioned, so they are only a title.
        let is_name = !name.is_empty() && (titled.is_some() || !name.contains(char::is_whitespace));
        let name = if is_name { name } else { self.draft.new_name() };
        self.mention(&name);
        let group = self.draft.group(&name, title, None);
        self.open.push(Open { group, names: vec![] });
        self.rest = rest;
    }

    /// `A & B -->|label| C --> D`
    fn chain(&mut self) -> Option<()> {
        // `name@{ animate: true }` says how an arrow looks, when an arrow has this name.
        let first = name(self.rest, true);
        if self.links.contains(first) && self.rest[first.len()..].starts_with("@{") {
            self.rest = self.rest.split_once('}')?.1;
            return Some(());
        }
        let mut from = self.items()?;
        while let Some(arrow) = self.arrow()? {
            let to = self.items()?;
            for (from, to) in from.iter().flat_map(|from| to.iter().map(move |to| (from, to))) {
                self.connect(from, to, arrow.clone())?;
            }
            from = to;
        }
        self.is_over().then_some(())
    }

    fn items(&mut self) -> Option<Vec<&'a str>> {
        let mut names = vec![self.item()?];
        while let Some(rest) = self.rest.trim_start().strip_prefix('&') {
            self.rest = rest.trim_start();
            names.push(self.item()?);
        }
        Some(names)
    }

    /// `name`, `name[Label]`, `name{Label}:::class` or `name@{ shape: diamond, label: "Label" }`
    fn item(&mut self) -> Option<&'a str> {
        let name = name(self.rest, true);
        if name.is_empty() {
            return None;
        }
        self.mention(name);
        let mut rest = &self.rest[name.len()..];
        let item = self.draft.item(name);
        if let Some(settings) = rest.strip_prefix("@{") {
            let end = outside_quotes(settings, |letter| letter == '}')?;
            describe(item, &settings[..end]);
            rest = &settings[end + 1..];
        } else {
            // Mermaid wants no space before the bracket, but nothing else can be meant.
            let bracket = if spaces(rest).starts_with(['[', '(', '{']) { spaces(rest) } else { rest };
            if bracket.starts_with(['[', '(', '{', '>']) {
                let (shape, label, after) = shaped(bracket)?;
                *item = Item::new(words(label), shape);
                rest = after;
            }
        }
        self.rest = unclassed(rest);
        Some(name)
    }

    /// The arrow that comes next, which may stand on the next line. Nothing when there is something else.
    fn arrow(&mut self) -> Option<Option<Arrow>> {
        let mut ahead = self.rest.trim_start();
        let is_below = self.rest[..self.rest.len() - ahead.len()].contains('\n');
        if is_below && ahead.starts_with(['x', 'o']) {
            return Some(None);
        }
        let id = name(ahead, true);
        if let Some(after) = ahead[id.len()..].strip_prefix('@').filter(|after| stroke(after).is_some()) {
            self.links.insert(id);
            ahead = after;
        }
        let Some((mut arrow, is_whole, rest)) = stroke(ahead) else { return Some(None) };
        self.rest = rest.trim_start();
        if !is_whole {
            let (label, end, rest) = inner_label(rest, arrow.line)?;
            arrow = Arrow { label: Some(words(label)), tail: arrow.tail, ..end };
            self.rest = rest.trim_start();
        } else if let Some(label) = self.rest.strip_prefix('|') {
            let end = closing(label, "|").or_else(|| line(label).0.find('|'))?;
            arrow.label = Some(words(&label[..end]));
            self.rest = label[end + 1..].trim_start();
        }
        arrow.label = arrow.label.filter(|label| !label.is_empty());
        // A cross or a circle at one end only is what Mermaid does not draw.
        if arrow.tail != Tip::Arrow && arrow.tail != arrow.head {
            arrow.tail = Tip::None;
        }
        Some(Some(arrow))
    }
}

/// The label in `-- label -->`, the second half of its arrow, and what follows.
fn inner_label(text: &str, line: Line) -> Option<(&str, Arrow, &str)> {
    let quoted = text.trim_start().strip_prefix('"').and_then(|inside| inside.split_once('"'));
    let from = quoted.map_or(0, |(_, after)| text.len() - after.len());
    let sign = match line {
        Line::Thick => "==",
        Line::Dotted => ".-",
        _ => "--",
    };
    let found = from + text[from..].find(sign)?;
    // `-.->` begins before its last dot.
    let start = if line == Line::Dotted { text[..found].trim_end_matches('.').len() } else { found };
    let start = if line == Line::Dotted && text[..start].ends_with('-') { start - 1 } else { start };
    let (end, is_whole, rest) = stroke(&text[start..])?;
    (is_whole && end.line == line).then_some((&text[..start], end, rest))
}

/// Where the first letter of a kind stands that is not between quotes.
fn outside_quotes(text: &str, is_wanted: impl Fn(char) -> bool) -> Option<usize> {
    let mut is_quoted = false;
    let found = text.char_indices().find(|(_, letter)| {
        is_quoted ^= *letter == '"';
        !is_quoted && is_wanted(*letter)
    });
    found.map(|(at, _)| at)
}

/// `shape: diamond, label: "Is it true?"`
fn describe(item: &mut Item, settings: &str) {
    let mut rest = settings;
    while !rest.is_empty() {
        let end = outside_quotes(rest, |letter| matches!(letter, ',' | '\n')).unwrap_or(rest.len());
        let (setting, after) = rest.split_at(end);
        rest = after.get(1..).unwrap_or_default();
        match setting.split_once(':').map(|(name, value)| (name.trim(), words(value))) {
            Some(("label", label)) => item.label = label,
            Some(("shape", shape)) => {
                item.shape = match shape.as_str() {
                    "rounded" | "event" => Shape::Round,
                    "stadium" | "pill" | "terminal" => Shape::Pill,
                    "circle" | "circ" | "dbl-circ" | "double-circle" => Shape::Circle,
                    "diam" | "diamond" | "decision" | "question" => Shape::Diamond,
                    "hex" | "hexagon" | "prepare" => Shape::Hexagon,
                    "cyl" | "cylinder" | "db" | "database" => Shape::Cylinder,
                    "lean-r" | "lean-right" | "in-out" | "lean-l" | "lean-left" | "out-in" => Shape::Slanted,
                    "text" => Shape::Plain,
                    _ => Shape::Box,
                };
            }
            _ => {}
        }
    }
}

const BRACKETS: [(&str, &str, Shape); 17] = [
    ("(((", ")))", Shape::Circle),
    ("((", "))", Shape::Circle),
    ("([", "])", Shape::Pill),
    ("(-", "-)", Shape::Pill),
    ("[[", "]]", Shape::Box),
    ("[(", ")]", Shape::Cylinder),
    ("[/", "/]", Shape::Slanted),
    ("[/", "\\]", Shape::Slanted),
    ("[\\", "\\]", Shape::Slanted),
    ("[\\", "/]", Shape::Slanted),
    ("{{", "}}", Shape::Hexagon),
    ("[", "]", Shape::Box),
    ("(", ")", Shape::Round),
    ("{", "}", Shape::Diamond),
    (">", "]", Shape::Box),
    ("))", "((", Shape::Round),
    (")", "(", Shape::Round),
];

/// The shape and the label at the start of a text, and what follows them.
fn shaped(text: &str) -> Option<(Shape, &str, &str)> {
    let read = |find: fn(&str, &str) -> Option<usize>| {
        BRACKETS.iter().find_map(|(open, close, shape)| {
            let inside = text.strip_prefix(open)?;
            let end = find(inside, close)?;
            Some((*shape, &inside[..end], &inside[end + close.len()..]))
        })
    };
    read(closing).or_else(|| read(|inside, close| line(inside).0.find(close)))
}

/// Where the bracket stands that closes a label. Brackets inside it belong to it.
fn closing(text: &str, close: &str) -> Option<usize> {
    if let Some(inside) = text.trim_start().strip_prefix('"') {
        for (at, _) in inside.match_indices('"') {
            let after = inside[at + 1..].trim_start();
            if after.starts_with(close) {
                return Some(text.len() - after.len());
            }
            if inside[..at].contains('\n') {
                return None;
            }
        }
    }
    let mut open = vec![];
    for (at, letter) in text.char_indices() {
        if open.is_empty() && text[at..].starts_with(close) {
            return Some(at);
        }
        let opened = match letter {
            '[' | '(' | '{' => {
                open.push(letter);
                continue;
            }
            ']' => '[',
            ')' => '(',
            '}' => '{',
            _ => continue,
        };
        // One that nothing opened is a letter like others, as in "a) first".
        if open.pop().is_some_and(|before| before != opened) {
            return None;
        }
    }
    None
}

// State charts.

impl<'a> Reader<'a> {
    fn states(&mut self, chart: &mut Direction) -> Option<()> {
        loop {
            self.rest = next(self.rest);
            let rest = self.rest;
            if rest.is_empty() {
                break;
            }
            let word = keyword(rest);
            let after = &rest[word.len()..];
            match word.to_ascii_lowercase().as_str() {
                "classdef" | "class" | "style" | "click" | "acctitle" | "scale" | "hide" => self.rest = line(after).1,
                "accdescr" if spaces(after).starts_with('{') => self.rest = after.split_once('}')?.1,
                "accdescr" => self.rest = line(after).1,
                "direction" => {
                    let own = self.towards(after)?;
                    match self.open.last() {
                        Some(open) => self.draft.groups[open.group].1.direction = Some(own),
                        None => *chart = own,
                    }
                }
                "state" => self.state(spaces(after))?,
                "note" => self.note(spaces(after))?,
                _ if rest.starts_with('#') => self.rest = line(rest).1,
                _ if rest.starts_with('}') => {
                    if self.is_in_part() {
                        self.open.pop();
                    }
                    self.open.pop()?;
                    self.rest = &rest[1..];
                }
                _ if rest.starts_with("--") => {
                    self.divide();
                    self.rest = rest.trim_start_matches('-');
                }
                _ => self.transition()?,
            }
        }
        for (note, state) in self.notes.drain(..) {
            if let Some(home) = self.draft.homes.get(&state) {
                self.draft.homes.insert(note, *home);
            }
        }
        for (name, group) in &mut self.draft.groups {
            if let Some(place) = self.draft.places.get(name) {
                group.title.clone_from(&self.draft.items[*place].1.label);
            }
        }
        self.open.is_empty().then_some(())
    }

    /// Whether the innermost group is one of the parts that run at the same time.
    fn is_in_part(&self) -> bool {
        self.open.last().is_some_and(|open| self.draft.groups[open.group].0.starts_with('\n'))
    }

    fn part(&mut self, whole: usize) -> usize {
        let name = self.draft.new_name();
        self.draft.homes.insert(name.clone(), whole);
        self.draft.group(&name, String::new(), Some(Direction::Down))
    }

    /// `--` begins the next part of a state in which several things happen at the same time.
    fn divide(&mut self) {
        if self.is_in_part() {
            self.open.pop();
        } else if let Some(whole) = self.open.last().map(|open| open.group) {
            let homes = self.draft.homes.iter().filter(|(_, home)| **home == whole);
            let names: Vec<_> = homes.map(|(name, _)| name.clone()).collect();
            let first = self.part(whole);
            self.draft.homes.extend(names.into_iter().map(|name| (name, first)));
        }
        if let Some(whole) = self.open.last().map(|open| open.group) {
            let group = self.part(whole);
            self.open.push(Open { group, names: vec![] });
        }
    }

    /// The state that stands here, by its name, or the dot `[*]` where a chart begins or ends.
    fn stand(&mut self, is_first: bool) -> Option<String> {
        let block = self.open.last().map(|open| open.group);
        let name = if let Some(rest) = self.rest.strip_prefix("[*]") {
            self.rest = rest;
            let shape = if is_first { Shape::Start } else { Shape::End };
            let name = format!("\n{block:?} {shape:?}");
            *self.draft.item(&name) = Item::new("", shape);
            name
        } else {
            let name = name(self.rest, false);
            self.rest = unclassed(&self.rest[name.len()..]);
            self.draft.item(name);
            name.to_owned()
        };
        if let Some(block) = block {
            self.draft.homes.insert(name.clone(), block);
        }
        (!name.is_empty()).then_some(name)
    }

    /// Words behind a colon, up to the end of the line.
    fn remark(&mut self) -> Option<String> {
        let (words, rest) = statement(spaces(self.rest).strip_prefix(':')?);
        self.rest = rest;
        Some(self::words(words)).filter(|words| !words.is_empty())
    }

    /// Gives a state its words. The first take the place of its name, and others come below them.
    fn describe(&mut self, name: &str, words: &str) {
        let item = self.draft.item(name);
        item.label = if item.label == name { words.to_owned() } else { format!("{}\n{words}", item.label) };
    }

    /// `A --> B: label` or `A: words`
    fn transition(&mut self) -> Option<()> {
        let from = self.stand(true)?;
        if let Some(rest) = spaces(self.rest).strip_prefix("-->") {
            self.rest = spaces(rest);
            let to = self.stand(false)?;
            let label = self.remark();
            self.connect(&from, &to, Arrow::new(End::Item(0), End::Item(0), label))?;
        } else if let Some(words) = self.remark() {
            self.describe(&from, &words);
        }
        self.is_over().then_some(())
    }

    /// `state name`, `state "Words" as name`, `state name <<choice>>` or `state name {`
    fn state(&mut self, after: &'a str) -> Option<()> {
        self.rest = after;
        let mut title = None;
        if let Some((words, rest)) = after.strip_prefix('"').and_then(|quoted| quoted.split_once('"')) {
            title = Some(self::words(words));
            self.rest = spaces(spaces(rest).strip_prefix("as")?);
        }
        let name = self.stand(true)?;
        if let Some(title) = title.or_else(|| self.remark()) {
            self.describe(&name, &title);
        }
        let rest = spaces(self.rest);
        let kinds = [("choice", Shape::Diamond), ("fork", Shape::Bar), ("join", Shape::Bar)];
        let kind = rest.strip_prefix("<<").or(rest.strip_prefix("[[")).unwrap_or_default();
        if let Some((kind, shape)) = kinds.iter().find(|(name, _)| kind.starts_with(name)) {
            *self.draft.item(&name) = Item::new("", *shape);
            self.rest = &rest[kind.len() + 4..];
        } else if let Some(rest) = rest.strip_prefix('{') {
            let group = self.draft.group(&name, String::new(), Some(Direction::Down));
            self.open.push(Open { group, names: vec![] });
            self.rest = rest;
            return Some(());
        }
        self.is_over().then_some(())
    }

    /// `note right of name: words`, or the words below it, up to `end note`.
    fn note(&mut self, after: &'a str) -> Option<()> {
        let (is_before, state) = match after.strip_prefix("left of") {
            Some(state) => (true, state),
            None => (false, after.strip_prefix("right of")?),
        };
        let note = format!("\nnote {}", self.draft.items.len());
        self.draft.item(&note).shape = Shape::Note;
        self.rest = spaces(state);
        let state = self.stand(true)?;
        let below = spaces(self.rest);
        let (words, rest) = match below.strip_prefix(':') {
            Some(words) => line(words),
            None => below.split_once("end note")?,
        };
        self.draft.item(&note).label = self::words(words);
        self.rest = rest;
        let (from, to) = if is_before { (&note, &state) } else { (&state, &note) };
        let line = Arrow { line: Line::Dotted, head: Tip::None, ..Arrow::new(End::Item(0), End::Item(0), None) };
        self.connect(from, to, line)?;
        self.notes.push((note, state));
        Some(())
    }
}

// Mind maps.

impl Reader<'_> {
    /// Every line is a thought, and it belongs to the last one that stands further to the left.
    fn mind_map(&mut self) -> Option<()> {
        let mut branch: Vec<(usize, String)> = vec![];
        self.rest = self.rest.trim_start_matches([' ', ';']);
        while !self.rest.is_empty() {
            let (words, _) = line(self.rest);
            let thought = words.trim();
            // Icons and classes stand on lines of their own.
            if !thought.is_empty() && !thought.starts_with("::") {
                let depth = words.len() - words.trim_start().len();
                branch.truncate(branch.iter().position(|(before, _)| *before >= depth).unwrap_or(branch.len()));
                let name = format!("\n{}", self.draft.items.len());
                match branch.last() {
                    Some((_, before)) => {
                        let line = Arrow { head: Tip::None, ..Arrow::new(End::Item(0), End::Item(0), None) };
                        self.connect(before, &name, line)?;
                    }
                    None if !self.draft.items.is_empty() => return None,
                    None => {}
                }
                *self.draft.item(&name) = self::thought(thought);
                branch.push((depth, name));
            }
            self.rest = self.rest[words.len()..].strip_prefix('\n').unwrap_or_default();
        }
        Some(())
    }
}

/// `Words`, `name[Words]`, `((Words))` or another bracket around all that follows a name.
fn thought(text: &str) -> Item {
    let bracket = text.find(['[', '(', '{', ')']).filter(|at| !text[..*at].contains(' '));
    let shaped = bracket.and_then(|at| shaped(&text[at..])).filter(|(_, _, after)| after.is_empty());
    shaped.map_or_else(|| Item::new(words(text), Shape::Plain), |(shape, label, _)| Item::new(words(label), shape))
}

/// A label without its markup, with a line break wherever the tutor wants one.
fn words(label: &str) -> String {
    let label = label.trim();
    let label = label.strip_prefix('"').and_then(|label| label.strip_suffix('"')).unwrap_or(label);
    let marked = label.strip_prefix('`').and_then(|label| label.strip_suffix('`'));
    let mut rest = marked.unwrap_or(label);
    let mut text = String::new();
    while let Some(letter) = rest.chars().next() {
        let after = &rest[letter.len_utf8()..];
        let is_star = letter == '*' && marked.is_some();
        rest = if let Some((tag, after)) = tag(rest) {
            text.push_str(if matches!(tag, "br" | "p" | "div" | "li" | "hr") { "\n" } else { "" });
            after
        } else if let Some((letter, after)) = entity(rest) {
            text.push(letter);
            after
        } else if let Some(after) = rest.strip_prefix("\\n") {
            text.push('\n');
            after
        } else {
            // A star between two spaces is a sign for "times".
            let is_mark = is_star && !(text.ends_with(' ') && after.starts_with(' '));
            if !is_mark && (letter == '\n' || !letter.is_control()) {
                text.push(letter);
            }
            after
        };
    }
    // Pictures come from a font that belongs to web pages.
    let is_word = |word: &&str| !(word.starts_with("fa") && word.contains(":fa-"));
    let lines = text.lines().map(|line| line.split_whitespace().filter(is_word).collect::<Vec<_>>().join(" "));
    lines.collect::<Vec<_>>().join("\n").trim_matches('\n').to_owned()
}

/// The name of a tag of a web page at the start of a text. Others, as in `List<T>`, are words.
fn tag(text: &str) -> Option<(&str, &str)> {
    let known = [
        "a", "b", "big", "br", "center", "code", "div", "em", "font", "hr", "i", "li", "mark", "ol", "p", "s", "small",
        "span", "strong", "sub", "sup", "u", "ul",
    ];
    let (tag, after) = text.strip_prefix('<')?.split_once('>')?;
    let tag = tag.trim_start_matches('/');
    let name = &tag[..tag.find(|letter: char| !letter.is_ascii_alphanumeric()).unwrap_or(tag.len())];
    known.contains(&name).then_some((name, after))
}

/// `#35;`, `#quot;`, `&amp;` or `&#x2192;`
fn entity(text: &str) -> Option<(char, &str)> {
    let code = text.strip_prefix("&#").or(text.strip_prefix(['#', '&']))?;
    let (code, after) = code.split_once(';').filter(|(code, _)| code.len() < 9)?;
    let letter = match code {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => ' ',
        code => {
            let hex = code.strip_prefix('x').map(|code| u32::from_str_radix(code, 16));
            char::from_u32(hex.unwrap_or_else(|| code.parse()).ok()?)?
        }
    };
    Some((letter, after))
}
