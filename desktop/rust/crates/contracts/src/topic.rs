//! The key under which a topic is filed. The Rust version of
//! `shared/pedagogy/topic-slug.ts`: lesson files, quiz history, reviews and
//! feedback all join on it, so two topics must not share one.

use std::collections::HashSet;

use unicode_normalization::UnicodeNormalization;

use crate::text::{is_space, trim};

/// Words joined by hyphens. A name in the Latin script gets the ASCII key that
/// is already stored for it; one with letters of another script keeps them.
pub fn slug(name: &str) -> String {
    let lower = name.nfc().collect::<String>().to_lowercase();
    let spelled = spell_out(&lower);
    let own = join(&spelled, |letter| letter.is_alphanumeric() || is_mark(letter));
    if own.chars().any(is_of_another_script) { own } else { join(&spelled, |letter| letter.is_ascii_alphanumeric()) }
}

/// Two names mean one topic when their keys match.
pub fn key(name: &str) -> String {
    let slug = slug(name);
    if slug.is_empty() { trim(name).to_lowercase() } else { slug }
}

/// A topic's name as a heading. Only first letters change, so "DNA" and "newton's" stay.
pub fn title(name: &str) -> String {
    let mut is_first = true;
    let mut title = String::with_capacity(name.len());
    for letter in trim(name).chars() {
        if is_first && letter.is_lowercase() {
            title.extend(letter.to_uppercase());
        } else {
            title.push(letter);
        }
        is_first = letter == '-' || is_space(letter);
    }
    title
}

/// `c++` and `c#` are not `c`.
fn spell_out(text: &str) -> String {
    let letters: Vec<char> = text.chars().collect();
    let mut spelled = String::with_capacity(text.len());
    let mut at = 0;
    while at < letters.len() {
        let is_alone = letters[at].is_ascii_lowercase() && (at == 0 || !letters[at - 1].is_alphanumeric());
        spelled.push(letters[at]);
        match &letters[at + 1..] {
            ['+', '+', ..] if is_alone => {
                spelled.push_str(" plus plus ");
                at += 3;
            }
            ['#', ..] if is_alone => {
                spelled.push_str(" sharp ");
                at += 2;
            }
            _ => at += 1,
        }
    }
    spelled
}

fn join(text: &str, belongs: impl Fn(char) -> bool) -> String {
    text.split(|letter| !belongs(letter)).filter(|word| !word.is_empty()).collect::<Vec<_>>().join("-")
}

/// Signs that change the letter before them, such as the vowels of many scripts.
fn is_mark(letter: char) -> bool {
    !letter.is_alphanumeric() && unicode_normalization::char::is_combining_mark(letter)
}

fn is_of_another_script(letter: char) -> bool {
    if !letter.is_alphabetic() || letter.is_numeric() || letter.is_ascii() {
        return false;
    }
    !matches!(letter,
        '\u{aa}' | '\u{ba}' | '\u{c0}'..='\u{24f}' // Latin
        | '\u{250}'..='\u{2ff}' // sounds, and signs that stand beside letters
        | '\u{1d00}'..='\u{1dbf}' | '\u{1e00}'..='\u{1eff}'
        | '\u{2071}'..='\u{209c}' | '\u{2100}'..='\u{214f}' | '\u{2c60}'..='\u{2c7f}'
        | '\u{a722}'..='\u{a7ff}' | '\u{ab30}'..='\u{ab6f}' | '\u{fb00}'..='\u{fb06}'
        | '\u{ff21}'..='\u{ff3a}' | '\u{ff41}'..='\u{ff5a}'
        | '\u{1d400}'..='\u{1d7ff}' // letters of formulas
    )
}

/// One name for each topic, by key and in the order in which they were first
/// seen. A name that someone wrote takes the place of a bare key.
pub fn labels<'a>(names: impl IntoIterator<Item = &'a str>) -> Vec<(String, &'a str)> {
    let mut labels: Vec<(String, &str)> = Vec::new();
    let mut known = HashSet::new();
    for name in names {
        let key = key(name);
        if known.insert(key.clone()) {
            labels.push((key, name));
        } else if let Some(label) =
            labels.iter_mut().find(|(other, label)| *other == key && *label == key && name != key)
        {
            label.1 = name;
        }
    }
    labels
}
