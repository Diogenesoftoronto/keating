//! What a card from Anki says, as plain text. The rules of `web/src/keating/anki-card.ts`.
//!
//! Anki keeps notes, which are lists of fields, and makes cards of them with templates. Nothing of a template runs
//! here. Its scripts and styles are cut out, its words stay, and its fields are filled in.

use std::{
    borrow::Cow,
    collections::{BTreeSet, HashMap, HashSet},
    sync::LazyLock,
};

use regex::{Captures, Regex};

use super::{super::cards::Sides, pattern};
use crate::text::{is_blank, is_space, length, trim};

/// More letters than a person reads on one side of a card. A template can name a long field again and again.
const MAX_SIDE: usize = 1_000_000;

/// What stands for a `<br>` and for the edge of a block, until the lines are put together.
const BREAK: char = '\u{c}';
const EDGE: char = '\u{b}';
/// The white space that HTML does not show.
const BLANKS: [char; 4] = [' ', '\t', '\r', '\n'];
/// What browsers make of `&#128;` to `&#159;`: the letters that Windows once had there.
const OF_WINDOWS: &str = "€\u{81}‚ƒ„…†‡ˆ‰Š‹Œ\u{8d}Ž\u{8f}\u{90}‘’“”•–—˜™š›œ\u{9d}žŸ";
/// These stand on lines of their own.
const BLOCKS: &str = "address|article|aside|blockquote|center|d[dlt]|div|fieldset|figcaption|figure|footer|form|\
    h[1-6r]|header|li|main|nav|[ou]l|p|pre|section|table|tr";

/// Comments, scripts and styles, each with its end. One without an end is no such thing, but still read only once.
fn without_unseen(html: &str) -> Cow<'_, str> {
    static UNSEEN: LazyLock<Regex> = LazyLock::new(|| {
        let with_end = |name: &str| format!(r"(?i-u:<{name}\b).*?(?:((?i-u:</{name}\s*>))|\z)");
        pattern(&format!(r"(?s)<!--.*?(?:(-->)|\z)|{}|{}", with_end("script"), with_end("style")))
    });
    UNSEEN.replace_all(html, |part: &Captures<'_>| {
        let has_end = part.iter().skip(1).any(|end| end.is_some());
        if has_end { String::new() } else { part[0].to_owned() }
    })
}

fn tag_to_text(tag: &Captures<'_>) -> String {
    static BLOCK: LazyLock<Regex> = LazyLock::new(|| pattern(&format!("^(?:{BLOCKS})$")));
    static WORDS: LazyLock<Regex> = LazyLock::new(|| pattern(r#"(?i-u:\balt=)(?:"([^"]*)"|'([^']*)')"#));
    let name = tag.get(1).map_or("", |name| name.as_str()).to_ascii_lowercase();
    match name.as_str() {
        "br" => BREAK.to_string(),
        "td" | "th" if tag[0].starts_with("</") => " ".to_owned(),
        "img" => {
            let words = WORDS.captures(&tag[0]);
            let words = words.as_ref().and_then(|words| words.get(1).or(words.get(2)));
            words.map(|words| words.as_str().to_owned()).unwrap_or_default()
        }
        name if BLOCK.is_match(name) => EDGE.to_string(),
        _ => String::new(),
    }
}

fn decode_entities(text: &str) -> String {
    let letters = html_escape::decode_html_entities(text);
    let as_shown = letters.chars().map(|letter| match letter {
        '\u{80}'..='\u{9f}' => OF_WINDOWS.chars().nth(letter as usize - 0x80).unwrap_or(letter),
        _ => letter,
    });
    as_shown.collect()
}

/// The words of a field, on the lines on which a browser shows them. A picture becomes its description, a sound is
/// left out, and nothing runs.
pub fn html_to_text(html: &str) -> String {
    static SOUND: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i-u:\[sound:)[^\[\]<>\n]*\]"));
    static TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"<[!?][^>]*>|</?([A-Za-z][A-Za-z0-9]*)(?-u:\b)[^>]*>"));
    let seen = without_unseen(html);
    let seen = SOUND.replace_all(&seen, "");
    let marked = TAG.replace_all(&seen, tag_to_text);
    // Blanks between two blocks are nothing, and a <br> before the end of a block only ends the same line.
    let parts = marked.split(EDGE).filter(|part| !part.trim_matches(BLANKS).is_empty()).map(|part| {
        let part = part.trim_end_matches(BLANKS).strip_suffix(BREAK).unwrap_or(part);
        part.replace(BREAK, "\n")
    });
    let text = decode_entities(&parts.collect::<Vec<_>>().join("\n")).replace('\r', "");
    let mut lines: Vec<&str> = Vec::new();
    for line in text.split('\n').map(|line| line.trim_end_matches(is_space)) {
        if !line.is_empty() || lines.last().is_none_or(|last| !last.is_empty()) {
            lines.push(line);
        }
    }
    trim(&lines.join("\n")).to_owned()
}

fn numbers(own: &str) -> impl Iterator<Item = i64> {
    own.split(',').filter_map(|number| number.parse().ok())
}

/// The numbers of the gaps in a text, such as `{{c1::Paris}}`. Anki makes one card for each.
pub fn gap_numbers(text: &str) -> Vec<i64> {
    static GAP: LazyLock<Regex> = LazyLock::new(|| pattern(r"\{\{[cC]([0-9,]+)::"));
    let own = GAP.captures_iter(text).flat_map(|gap| numbers(gap.get(1).map_or("", |own| own.as_str())));
    own.filter(|number| *number > 0).collect::<BTreeSet<_>>().into_iter().collect()
}

/// A gap whose end has not come yet, and where its words begin.
struct Gap<'a> {
    start: usize,
    is_asked: bool,
    hint: &'a str,
}

/// The text on the card of one gap: on the front it is empty or holds its hint, and the other gaps are filled in.
fn with_gaps(text: &str, number: i64, is_answer: bool) -> String {
    static EDGE: LazyLock<Regex> = LazyLock::new(|| pattern(r"\{\{[cC]([0-9,]+)::|\}\}"));
    /// The words of a gap end at a "::", and its hint follows.
    fn say<'a>(part: &'a str, words: &mut String, open: &mut [Gap<'a>]) {
        match (part.split_once("::"), open.last_mut()) {
            (Some((shown, hint)), Some(gap)) => {
                words.push_str(shown);
                gap.hint = hint;
            }
            _ => words.push_str(part),
        }
    }
    let (mut words, mut open, mut at) = (String::new(), Vec::new(), 0);
    for edge in EDGE.captures_iter(text) {
        let whole = edge.get_match();
        say(&text[at..whole.start()], &mut words, &mut open);
        at = whole.end();
        if let Some(own) = edge.get(1) {
            let is_asked = numbers(own.as_str()).any(|own| own == number);
            open.push(Gap { start: words.len(), is_asked, hint: "" });
        } else {
            match open.pop() {
                Some(gap) if gap.is_asked && !is_answer => {
                    words.truncate(gap.start);
                    words.push_str(&format!("[{}]", if gap.hint.is_empty() { "…" } else { gap.hint }));
                }
                Some(_) => {}
                None => words.push_str("}}"),
            }
        }
    }
    say(&text[at..], &mut words, &mut open);
    words
}

/// What a field shows on the card of a gap. A field without this gap shows nothing, and one that covers parts of a
/// picture has no words.
fn gap_field(text: &str, number: i64, is_answer: bool) -> String {
    let has_words = gap_numbers(text).contains(&number) && !text.contains("::image-occlusion:");
    if has_words { with_gaps(text, number, is_answer) } else { String::new() }
}

/// Words that a template shows, or a name in it.
enum Part {
    Words(String),
    /// What follows is shown up to `End`: when there is something in the field, or when there is nothing.
    Section {
        field: String,
        is_for_filled: bool,
    },
    End,
    Field(Name),
}

/// The name of a field, after the filters through which it goes.
struct Name {
    /// As the template has it.
    whole: String,
    filters: Vec<String>,
    field: String,
}

impl Name {
    fn has(&self, filter: &str) -> bool {
        self.filters.iter().any(|own| own == filter)
    }

    fn begins(&self, filter: &str) -> bool {
        self.filters.iter().any(|own| own.starts_with(filter))
    }

    fn is_gap(&self) -> bool {
        self.begins("cloze")
    }

    fn shown<'a>(&self, text: &'a str, gap: i64, is_answer: bool) -> Cow<'a, str> {
        // 漢字[かんじ] is a word with its reading, and a template can ask for one of the two.
        static READING: LazyLock<Regex> = LazyLock::new(|| pattern(r" ?([^ >\[\]]{1,60})\[([^\[\]]+)\]"));
        let one_of_two = |which: usize| {
            READING.replace_all(text, move |word: &Captures<'_>| {
                word[if word[2].starts_with("sound:") { 0 } else { which }].to_owned()
            })
        };
        match () {
            () if self.has("kanji") => one_of_two(1),
            () if self.has("kana") => one_of_two(2),
            () if self.is_gap() => gap_field(text, gap, is_answer).into(),
            () => text.into(),
        }
    }
}

/// The words of a template and the names in it. Its line breaks are blanks, as in any HTML.
fn cut_at_names(template: &str) -> Vec<Part> {
    static SPACES: LazyLock<Regex> = LazyLock::new(|| pattern(r"[\x{feff}[\s--\x{85}]]+"));
    static BLANK_AT_LINE_START: LazyLock<Regex> =
        LazyLock::new(|| pattern(&format!(r"((?i-u:</?(?:br|{BLOCKS})\b)[^<>]*>) ")));
    static NAME: LazyLock<Regex> = LazyLock::new(|| pattern(r"\{\{([^{}]*)\}\}"));
    let template = without_unseen(template);
    let template = SPACES.replace_all(&template, " ");
    let template = BLANK_AT_LINE_START.replace_all(&template, "$1");
    let (mut parts, mut at) = (Vec::new(), 0);
    for found in NAME.captures_iter(&template) {
        parts.push(Part::Words(template[at..found.get_match().start()].to_owned()));
        at = found.get_match().end();
        let whole = trim(&found[1]);
        parts.push(match whole.chars().next() {
            Some(mark @ ('#' | '^')) => {
                Part::Section { field: trim(&whole[1..]).to_owned(), is_for_filled: mark == '#' }
            }
            Some('/') => Part::End,
            _ => {
                let mut filters: Vec<_> = whole.split(':').map(|filter| trim(filter).to_owned()).collect();
                let field = filters.pop().unwrap_or_default();
                Part::Field(Name { whole: whole.to_owned(), filters, field })
            }
        });
    }
    parts.push(Part::Words(template[at..].to_owned()));
    parts
}

struct Template {
    question: Vec<Part>,
    answer: Vec<Part>,
}

/// A kind of note: the names of its fields, and the templates that make cards of them.
pub struct NoteType {
    fields: Vec<String>,
    templates: Vec<Template>,
}

/// A field of a note.
struct Field<'a> {
    html: &'a str,
    length: usize,
    is_filled: bool,
}

/// A side of a card.
struct Side<'a> {
    text: String,
    /// The names in the template that brought words of the note.
    spoken: HashSet<&'a str>,
    /// One of them is a text with gaps.
    has_gap: bool,
}

fn fill<'a>(template: &'a [Part], note: &HashMap<&str, Field<'_>>, gap: i64, is_answer: bool) -> Side<'a> {
    let own_section = format!("c{gap}");
    // {{#c2}} is for the card of the second gap alone, unless a field has this name.
    let is_filled = |name: &str| note.get(name).map_or(name == own_section, |field| field.is_filled);
    let (mut html, mut spoken, mut has_gap, mut room) = (String::new(), HashSet::new(), false, MAX_SIDE);
    // Whether each section that is open is shown.
    let mut open = vec![true];
    for part in template {
        let is_shown = open.last() == Some(&true);
        match part {
            Part::Section { field, is_for_filled } => open.push(is_shown && is_filled(field) == *is_for_filled),
            Part::End if open.len() > 1 => {
                open.pop();
            }
            Part::Words(words) if is_shown => html.push_str(words),
            Part::Field(name) if is_shown => {
                // The front does not give away what is to be typed, or a hint. The back has the whole sentence of a gap
                // already.
                let is_secret = (name.has("hint") && !is_answer) || (name.has("type") && (name.is_gap() || !is_answer));
                let Some(field) = note.get(name.field.as_str()).filter(|_| !is_secret && !name.begins("tts ")) else {
                    continue;
                };
                let Some(left) = room.checked_sub(field.length) else { continue };
                room = left;
                let shown = name.shown(field.html, gap, is_answer);
                if !html_to_text(&shown).is_empty() {
                    spoken.insert(name.whole.as_str());
                    has_gap |= name.is_gap();
                }
                html.push_str(&shown);
            }
            _ => {}
        }
    }
    Side { text: html_to_text(&html), spoken, has_gap }
}

impl NoteType {
    /// `templates` are pairs of a question and an answer.
    pub fn new(fields: Vec<String>, templates: &[(String, String)]) -> Self {
        static HINT: LazyLock<Regex> = LazyLock::new(|| pattern(r"\{\{hint:([^{}:]+)\}\}"));
        let templates = templates.iter().map(|(question, answer)| {
            // A hint that the front only offers to open belongs to the back.
            let hints = HINT.captures_iter(question).map(|hint| hint[1].to_owned());
            let hints = hints.filter(|name| !answer.contains(&format!("{name}}}}}")));
            let hints: String = hints.map(|name| format!("<div>{{{{{name}}}}}</div>")).collect();
            Template { question: cut_at_names(question), answer: cut_at_names(&format!("{answer}{hints}")) }
        });
        Self { templates: templates.collect(), fields }
    }

    /// The two sides of a card as its template shows them, or nothing when one of them has no words of the note.
    /// `ord` says which template made the card, or which gap it asks for, both counted from 0.
    pub fn sides(&self, fields: &[&str], ord: i64) -> Option<Sides> {
        static NOTHING: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i-u:</?(?:br|div)\s*/?>)"));
        // The cards of all gaps share one template.
        let own = usize::try_from(ord).ok().and_then(|ord| self.templates.get(ord));
        let template = own.or(self.templates.first())?;
        let fields = fields.iter().copied().chain(std::iter::repeat(""));
        let note = self.fields.iter().map(String::as_str).zip(fields).map(|(name, html)| {
            let is_filled = !is_blank(&NOTHING.replace_all(html, ""));
            (name, Field { html, length: length(html), is_filled })
        });
        let (note, gap) = (note.collect(), ord.saturating_add(1));
        let question = fill(&template.question, &note, gap, false);
        let answer = fill(&template.answer, &note, gap, true);
        let asks_for_gap = template.question.iter().any(|part| matches!(part, Part::Field(name) if name.is_gap()));
        let is_asking = if asks_for_gap { question.has_gap } else { !question.spoken.is_empty() };
        let is_answering = answer.has_gap || !answer.spoken.is_subset(&question.spoken);
        let rest = answer.text.strip_prefix(&question.text).filter(|rest| rest.starts_with('\n'));
        let back = rest.map_or(answer.text.as_str(), trim).to_owned();
        (is_asking && is_answering).then_some(Sides { front: question.text, back, tags: None })
    }
}

/// A note without a template that can be read: its first field asks, and the others answer.
pub fn plain_sides(fields: &[&str], gap: i64, to_text: impl Fn(&str) -> String) -> Option<Sides> {
    let (first, others) = fields.split_first()?;
    let has_gaps = !gap_numbers(first).is_empty();
    let front = if has_gaps { to_text(&gap_field(first, gap, false)) } else { to_text(first) };
    let sentence = has_gaps.then(|| to_text(&gap_field(first, gap, true)));
    let answers = sentence.into_iter().chain(others.iter().map(|field| to_text(field)));
    let back = answers.filter(|text| !text.is_empty()).collect::<Vec<_>>().join("\n\n");
    (!front.is_empty() && !back.is_empty()).then_some(Sides { front, back, tags: None })
}
