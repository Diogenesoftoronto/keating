//! What a card from Anki says, as plain text. The rules of
//! `web/src/keating/anki-card.ts`.
//!
//! Anki keeps notes, which are lists of fields, and makes cards of them with
//! templates. Nothing of a template runs here. Its scripts and styles are cut
//! out, its words stay, and its fields are filled in.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};

use super::pattern;
use crate::text::{is_blank, is_space, length, trim};

/// Front and back of a card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Words {
    pub front: String,
    pub back: String,
}

/// Each side is a template cut at the names in it: words, name, words, name, words.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Template {
    question: Vec<String>,
    answer: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteType {
    field_names: Vec<String>,
    templates: Vec<Template>,
}

/// These stand on lines of their own.
const BLOCKS: &str = "address|article|aside|blockquote|center|d[dlt]|div|fieldset|figcaption|figure|footer|form|h[1-6r]|\
                      header|li|main|nav|[ou]l|p|pre|section|table|tr";
/// What stands for a `<br>` and for the edge of a block, until the lines are put together.
const BREAK: char = '\u{c}';
const EDGE: char = '\u{b}';

/// Cuts out comments, scripts and styles, each with its end. One without an end is no such thing, but still read only
/// once.
fn without_unseen(html: &str) -> String {
    static UNSEEN: LazyLock<Regex> = LazyLock::new(|| {
        pattern(
            r"(?s)<!--.*?(?:(-->)|\z)|<(?i-u:script)(?-u:\b).*?(?:(</(?i-u:script)\s*>)|\z)|<(?i-u:style)(?-u:\b).*?(?:(</(?i-u:style)\s*>)|\z)",
        )
    });
    let cut = UNSEEN.replace_all(html, |found: &Captures<'_>| {
        let has_end = (1..=3).any(|end| found.get(end).is_some());
        if has_end { String::new() } else { found[0].to_owned() }
    });
    cut.into_owned()
}

fn tag_to_text(tag: &str, name: &str) -> String {
    static DESCRIPTION: LazyLock<Regex> = LazyLock::new(|| pattern(r#"(?-u:\b)(?i-u:alt)=(?:"([^"]*)"|'([^']*)')"#));
    static BLOCK: LazyLock<Regex> = LazyLock::new(|| pattern(&format!("^(?:{BLOCKS})$")));
    match name.to_ascii_lowercase().as_str() {
        "br" => BREAK.to_string(),
        "td" | "th" => if tag.starts_with("</") { " " } else { "" }.to_owned(),
        "img" => {
            let found = DESCRIPTION.captures(tag);
            let words = found.and_then(|found| found.get(1).or_else(|| found.get(2)));
            words.map(|words| words.as_str().to_owned()).unwrap_or_default()
        }
        kind if BLOCK.is_match(kind) => EDGE.to_string(),
        _ => String::new(),
    }
}

/// The text of a field. Pictures become their description, sounds go, and nothing in it runs.
pub fn html_to_text(html: &str) -> String {
    static SOUND: LazyLock<Regex> = LazyLock::new(|| pattern(r"\[(?i-u:sound):[^\[\]<>\n]*\]"));
    static TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"<(?:[!?]|/?((?i-u:[a-z][a-z0-9]*))(?-u:\b))[^>]*>"));
    static GAP: LazyLock<Regex> = LazyLock::new(|| pattern(r"\n{3,}"));
    let seen = without_unseen(html);
    let seen = SOUND.replace_all(&seen, "");
    let (tagged, rest) = seen.split_at(seen.rfind('>').map_or(0, |place| place + 1));
    let tagged = TAG.replace_all(tagged, |found: &Captures<'_>| {
        tag_to_text(&found[0], found.get(1).map_or("", |name| name.as_str()))
    });
    let marked = format!("{tagged}{rest}");
    let is_blank_part = |letter| matches!(letter, ' ' | '\t' | '\r' | '\n');
    // Blanks between two blocks are nothing, and a <br> before the end of a block only ends the same line.
    let parts = marked.split(EDGE).filter(|part| !part.chars().all(is_blank_part));
    let parts = parts.map(|part| {
        let part = part.trim_end_matches(is_blank_part).strip_suffix(BREAK).unwrap_or(part);
        part.replace(BREAK, "\n")
    });
    let text = parts.collect::<Vec<_>>().join("\n");
    let text = html_escape::decode_html_entities(&text).replace('\r', "");
    let lines: Vec<_> = text.split('\n').map(|line| line.trim_end_matches(is_space)).collect();
    trim(&GAP.replace_all(&lines.join("\n"), "\n\n")).to_owned()
}

/// Cuts a text at every match, and keeps the first group of each: text, match, text.
fn cut_at(regex: &Regex, text: &str) -> Vec<String> {
    let (mut parts, mut end) = (Vec::new(), 0);
    for found in regex.captures_iter(text) {
        let whole = found.get(0).expect("a match has a place");
        parts.push(text[end..whole.start()].to_owned());
        parts.push(found[1].to_owned());
        end = whole.end();
    }
    parts.push(text[end..].to_owned());
    parts
}

/// The numbers of the gaps in a text, such as `{{c1::Paris}}`. Anki makes one card for each.
pub fn gap_numbers(text: &str) -> Vec<u64> {
    static GAP: LazyLock<Regex> = LazyLock::new(|| pattern(r"\{\{[cC]([0-9,]+)::"));
    let numbers = GAP.captures_iter(text).flat_map(|found| numbers(found.get(1).map_or("", |own| own.as_str())));
    let mut numbers: Vec<_> = numbers.filter(|number| *number > 0).collect();
    numbers.sort_unstable();
    numbers.dedup();
    numbers
}

fn numbers(list: &str) -> Vec<u64> {
    list.split(',').filter(|own| !own.is_empty()).map(|own| own.parse().unwrap_or(u64::MAX)).collect()
}

#[derive(Default)]
struct Gap {
    is_asked: bool,
    words: String,
    hint: String,
}

/// The text on the card of one gap: on the front it is empty or holds its hint, and the other gaps are filled in.
fn with_gaps(text: &str, number: u64, is_answer: bool) -> String {
    static EDGE_OF_GAP: LazyLock<Regex> = LazyLock::new(|| pattern(r"(\{\{[cC][0-9,]+::|\}\})"));
    let mut open = vec![Gap::default()];
    for (index, part) in cut_at(&EDGE_OF_GAP, text).iter().enumerate() {
        let is_in_gap = open.len() > 1;
        let is_edge = index % 2 == 1;
        if is_edge && part != "}}" {
            let is_asked = numbers(&part[3..part.len() - 2]).contains(&number);
            open.push(Gap { is_asked, ..Gap::default() });
            continue;
        }
        if is_edge && is_in_gap {
            let gap = open.pop().unwrap_or_default();
            let words = match gap.hint.as_str() {
                _ if !gap.is_asked || is_answer => gap.words,
                "" => "[…]".to_owned(),
                hint => format!("[{hint}]"),
            };
            if let Some(around) = open.last_mut() {
                around.words.push_str(&words);
            }
            continue;
        }
        let Some(gap) = open.last_mut() else { continue };
        match part.split_once("::") {
            Some((words, hint)) if is_in_gap => {
                gap.words.push_str(words);
                hint.clone_into(&mut gap.hint);
            }
            _ => gap.words.push_str(part),
        }
    }
    open.into_iter().map(|gap| gap.words).collect()
}

/// What a field shows on the card of a gap. A field without this gap shows nothing, and one that covers parts of a
/// picture has no words.
fn gap_field(text: &str, number: u64, is_answer: bool) -> String {
    let has_words = gap_numbers(text).contains(&number) && !text.contains("::image-occlusion:");
    if has_words { with_gaps(text, number, is_answer) } else { String::new() }
}

fn is_gap_filter(filter: &str) -> bool {
    filter.starts_with("cloze")
}

fn is_gap_name(name: &str) -> bool {
    name.split(':').any(is_gap_filter)
}

fn field_text(text: &str, filters: &[&str], gap: u64, is_answer: bool) -> String {
    /// 漢字[かんじ] is a word with its reading, and a template can ask for one of the two.
    static WORD_WITH_READING: LazyLock<Regex> = LazyLock::new(|| pattern(r" ?([^ >\[\]]{1,60})\[([^\[\]]+)\]"));
    let reading = |group: usize| {
        let one = |found: &Captures<'_>| {
            let is_sound = found[2].starts_with("sound:");
            found[if is_sound { 0 } else { group }].to_owned()
        };
        WORD_WITH_READING.replace_all(text, one).into_owned()
    };
    match () {
        () if filters.contains(&"kanji") => reading(1),
        () if filters.contains(&"kana") => reading(2),
        () if filters.iter().any(|filter| is_gap_filter(filter)) => gap_field(text, gap, is_answer),
        () => text.to_owned(),
    }
}

/// The words of a template and the names in it, by turns. Its line breaks are blanks, as in any HTML.
fn cut_at_names(template: &str) -> Vec<String> {
    static BLANK_AT_LINE_START: LazyLock<Regex> =
        LazyLock::new(|| pattern(&format!(r"(</?(?i-u:br|{BLOCKS})(?-u:\b)[^<>]*>) ")));
    static NAME: LazyLock<Regex> = LazyLock::new(|| pattern(r"\{\{([^{}]*)\}\}"));
    let mut line = String::new();
    for letter in without_unseen(template).chars() {
        match letter {
            letter if !is_space(letter) => line.push(letter),
            _ if line.ends_with(' ') => {}
            _ => line.push(' '),
        }
    }
    cut_at(&NAME, &BLANK_AT_LINE_START.replace_all(&line, "$1"))
}

impl NoteType {
    /// `templates` are pairs of a question and an answer, as Anki has them.
    pub fn new(field_names: Vec<String>, templates: &[(String, String)]) -> Self {
        static HINT: LazyLock<Regex> = LazyLock::new(|| pattern(r"\{\{hint:([^{}:]+)\}\}"));
        let templates = templates.iter().map(|(question, answer)| {
            // A hint that the front only offers to open belongs to the back.
            let hints = HINT.captures_iter(question).map(|found| found[1].to_owned());
            let hints = hints.filter(|name| !answer.contains(&format!("{name}}}}}")));
            let hints: String = hints.map(|name| format!("<div>{{{{{name}}}}}</div>")).collect();
            Template { question: cut_at_names(question), answer: cut_at_names(&format!("{answer}{hints}")) }
        });
        Self { field_names, templates: templates.collect() }
    }

    /// The two sides of a card as its template shows them. Nothing when one of them has no words of the note.
    /// `ord` says which template made the card, or which gap it asks for, both counted from 0.
    pub fn words(&self, fields: &[&str], ord: i64) -> Option<Words> {
        // The cards of all gaps share one template.
        let template = usize::try_from(ord).ok().and_then(|ord| self.templates.get(ord));
        let template = template.or_else(|| self.templates.first())?;
        let value = |index: usize| fields.get(index).copied().unwrap_or_default();
        let by_name: HashMap<_, _> =
            self.field_names.iter().enumerate().map(|(index, name)| (name.as_str(), value(index))).collect();
        let gap = u64::try_from(ord.saturating_add(1)).unwrap_or(0);
        let question = fill(&template.question, &by_name, gap, false);
        let answer = fill(&template.answer, &by_name, gap, true);
        let after = answer.text.strip_prefix(&question.text).filter(|rest| rest.starts_with('\n'));
        let back = after.map_or(answer.text.as_str(), trim).to_owned();
        let asks_for_gap = template.question.iter().skip(1).step_by(2).any(|name| is_gap_name(name));
        let is_asking = if asks_for_gap {
            question.spoken.iter().any(|name| is_gap_name(name))
        } else {
            !question.spoken.is_empty()
        };
        let is_answering = answer.spoken.iter().any(|name| !question.spoken.contains(name));
        (is_asking && is_answering).then_some(Words { front: question.text, back })
    }
}

/// More letters than a person reads on one side of a card. A template can name a long field again and again.
const MAX_SIDE: usize = 1_000_000;

struct Filled {
    text: String,
    /// The names in the template that brought words of the note.
    spoken: HashSet<String>,
}

fn fill(template: &[String], fields: &HashMap<&str, &str>, gap: u64, is_answer: bool) -> Filled {
    static EMPTY: LazyLock<Regex> = LazyLock::new(|| pattern(r"</?(?i-u:br|div)\s*/?>"));
    // {{#c2}} is for the card of the second gap alone, unless a field has this name.
    let gap_name = format!("c{gap}");
    let has_words = |name: &str| match fields.get(name) {
        Some(html) => !is_blank(&EMPTY.replace_all(html, "")),
        None => name == gap_name,
    };
    // Whether each section that is open is shown. {{#Field}} shows it when there is something in the field, {{^Field}}
    // when not.
    let mut sections = vec![true];
    let (mut html, mut spoken, mut room) = (String::new(), HashSet::new(), MAX_SIDE);
    for (index, part) in template.iter().enumerate() {
        let is_shown = sections.last().copied().unwrap_or(true);
        if index % 2 == 0 {
            if is_shown {
                html.push_str(part);
            }
            continue;
        }
        let name = trim(part);
        if let Some(section) = name.strip_prefix(['#', '^']) {
            sections.push(is_shown && has_words(trim(section)) == name.starts_with('#'));
            continue;
        }
        if name.starts_with('/') {
            if sections.len() > 1 {
                sections.pop();
            }
            continue;
        }
        let mut filters: Vec<_> = name.split(':').map(trim).collect();
        let text = filters.pop().and_then(|field| fields.get(field)).copied().unwrap_or_default();
        let is_gap = filters.iter().any(|filter| is_gap_filter(filter));
        // The front does not give away what is to be typed, or a hint. The back has the whole sentence of a gap already.
        let is_kept_back = (!is_answer && filters.contains(&"hint"))
            || (filters.contains(&"type") && (is_gap || !is_answer))
            || filters.iter().any(|filter| filter.starts_with("tts "));
        let size = length(text);
        if !is_shown || text.is_empty() || is_kept_back || size > room {
            continue;
        }
        room -= size;
        let shown = field_text(text, &filters, gap, is_answer);
        if !html_to_text(&shown).is_empty() {
            spoken.insert(if is_gap && is_answer { format!("{name} filled") } else { name.to_owned() });
        }
        html.push_str(&shown);
    }
    Filled { text: html_to_text(&html), spoken }
}

/// A note without a template that can be read: its first field asks, and the others answer.
pub fn plain_words(fields: &[&str], gap: u64, to_text: impl Fn(&str) -> String) -> Option<Words> {
    let (first, others) = fields.split_first().map_or(("", &[][..]), |(first, others)| (*first, others));
    let has_gaps = !gap_numbers(first).is_empty();
    let front = if has_gaps { to_text(&gap_field(first, gap, false)) } else { to_text(first) };
    let answer = has_gaps.then(|| to_text(&gap_field(first, gap, true)));
    let answers = answer.into_iter().chain(others.iter().map(|field| to_text(field)));
    let back = answers.filter(|answer| !answer.is_empty()).collect::<Vec<_>>().join("\n\n");
    (!front.is_empty() && !back.is_empty()).then_some(Words { front, back })
}
