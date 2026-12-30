//! Text files with cards: those of Anki, and tables of a spreadsheet. A note is one line, or more between quotes.

use std::{collections::HashMap, sync::LazyLock};

use regex::Regex;

use super::{
    super::cards::{Card, Deck, Schedule, Sides},
    Import, MAX_CARDS, Room, by_deck,
    card::{gap_numbers, html_to_text, plain_sides},
    checksum, pattern, slug,
};
use crate::text::{is_space, trim};

/// Lines with fields between `delimiter`. Quotes hold a field together, and two of them stand for one.
fn table(text: &str, delimiter: char) -> Vec<Vec<String>> {
    let (mut rows, mut row, mut field, mut is_quoted) = (Vec::new(), Vec::new(), String::new(), false);
    // A quote inside a field that has begun without one is a letter like any other.
    let mut has_begun = false;
    let mut letters = text.chars().peekable();
    let is_written = |row: &[String]| row.iter().any(|cell| !trim(cell).is_empty());
    while let Some(letter) = letters.next() {
        match letter {
            '"' if is_quoted && letters.peek() == Some(&'"') => {
                letters.next();
                field.push('"');
                has_begun = true;
            }
            '"' if is_quoted || !has_begun => is_quoted = !is_quoted,
            _ if letter == delimiter && !is_quoted => {
                row.push(std::mem::take(&mut field));
                has_begun = false;
            }
            '\n' | '\r' if !is_quoted => {
                if letter == '\r' && letters.peek() == Some(&'\n') {
                    letters.next();
                }
                row.push(std::mem::take(&mut field));
                has_begun = false;
                let row = std::mem::take(&mut row);
                if is_written(&row) {
                    rows.push(row);
                }
            }
            _ => {
                field.push(letter);
                has_begun |= !is_space(letter);
            }
        }
    }
    row.push(field);
    if is_written(&row) {
        rows.push(row);
    }
    rows
}

/// What the first lines of a text file from Anki say about its rows.
struct Head<'a>(HashMap<String, &'a str>);

impl<'a> Head<'a> {
    /// Cuts these lines off.
    fn read(mut text: &'a str) -> (Self, &'a str) {
        static LINE: LazyLock<Regex> = LazyLock::new(|| {
            let names = "separator|html|tags|columns|notetype|deck|if matches|match scope|\
                (?:guid|notetype|deck|tags) column";
            pattern(&format!(r"^#((?i-u:{names})):([^\n\r\x{{2028}}\x{{2029}}]*)(?:\r?\n|\z)"))
        });
        let mut said = HashMap::new();
        while let Some(line) = LINE.captures(text) {
            said.insert(line[1].to_ascii_lowercase(), line.get(2).map_or("", |value| value.as_str()));
            text = &text[line.get_match().end()..];
        }
        (Self(said), text)
    }

    fn get(&self, name: &str) -> Option<&'a str> {
        self.0.get(name).copied()
    }

    /// The place of a column, which the file counts from 1.
    fn column(&self, name: &str) -> Option<usize> {
        let number = self.get(&format!("{name} column"))?.trim_start_matches(is_space);
        let digits = number.strip_prefix('+').unwrap_or(number);
        let end = digits.find(|letter: char| !letter.is_ascii_digit()).unwrap_or(digits.len());
        digits[..end].parse::<usize>().ok()?.checked_sub(1)
    }
}

/// Where the parts of a note stand in a row.
struct Columns {
    /// The front, the back and the tags, for a file that names them.
    named: Option<[Option<usize>; 3]>,
    tags: Option<usize>,
    /// These hold no field of the note.
    special: [Option<usize>; 4],
    /// The file says which columns are no fields. Another one has its tags in the third column.
    says_all: bool,
}

impl Columns {
    /// The fields of a note, and its tags.
    fn split<'a>(&self, row: &'a [String]) -> (Vec<&'a str>, &'a str) {
        let cell = |place: Option<usize>| place.and_then(|place| row.get(place)).map(String::as_str);
        let tags = cell(self.tags);
        if let Some([front, back, named_tags]) = self.named {
            let fields = vec![cell(front).unwrap_or_default(), cell(back).unwrap_or_default()];
            return (fields, tags.or(cell(named_tags)).unwrap_or_default());
        }
        let fields = row.iter().enumerate().filter(|(place, _)| !self.special.contains(&Some(*place)));
        let mut fields: Vec<_> = fields.map(|(_, cell)| cell.as_str()).collect();
        if self.says_all {
            return (fields, tags.unwrap_or_default());
        }
        let tags = fields.get(2).copied().unwrap_or_default();
        fields.truncate(2);
        (fields, tags)
    }
}

/// A text that Anki or a spreadsheet wrote.
pub fn parse_text(text: &str, file: &str, now: i64) -> Result<Import, String> {
    let (head, rest) = Head::read(text.strip_prefix('\u{feff}').unwrap_or(text));
    let usual = if file.to_lowercase().ends_with(".csv") { "comma" } else { "tab" };
    let separator = head.get("separator").unwrap_or(usual);
    let delimiter = match trim(separator).to_lowercase().as_str() {
        "tab" => '\t',
        "comma" => ',',
        "semicolon" => ';',
        "space" => ' ',
        "pipe" => '|',
        "colon" => ':',
        _ => separator.chars().next().unwrap_or('\t'),
    };
    let rows = table(rest, delimiter);
    let Some(first) = rows.first() else { return Err("This text export has no cards.".into()) };
    let name = |cell: &str| {
        let name = trim(cell);
        name.strip_prefix('#').unwrap_or(name).to_lowercase()
    };
    let listed = head.get("columns");
    let names: Vec<_> = match listed {
        Some(listed) => listed.split(delimiter).map(name).collect(),
        None => first.iter().map(|cell| name(cell)).collect(),
    };
    let named = ["front", "back", "tags"].map(|name| names.iter().position(|cell| cell == name));
    let named = Some(named).filter(|[front, back, _]| front.is_some() && back.is_some());
    let rows = if named.is_some() && listed.is_none() { &rows[1..] } else { &rows[..] };
    let columns = Columns {
        named,
        tags: head.column("tags"),
        special: ["guid", "notetype", "deck", "tags"].map(|name| head.column(name)),
        says_all: head.get("tags column").or(head.get("notetype column")).is_some(),
    };
    let is_plain = head.get("html").is_some_and(|said| trim(said).eq_ignore_ascii_case("false"));
    let to_text = |cell: &str| match is_plain {
        true => trim(&cell.replace("\r\n", "\n").replace('\r', "\n")).to_owned(),
        false => html_to_text(cell),
    };
    let ending = [".csv", ".tsv", ".txt"].iter().any(|ending| file.to_lowercase().ends_with(ending));
    let file_title = trim(if ending { &file[..file.len() - 4] } else { file });
    let file_title = if file_title.is_empty() { "Imported cards" } else { file_title };
    let deck_column = head.column("deck");
    let (mut room, mut cards) = (Room::new(), Vec::new());
    let mut skipped = rows.len().saturating_sub(MAX_CARDS);
    for (index, row) in rows.iter().take(MAX_CARDS).enumerate() {
        let (fields, tags) = columns.split(row);
        let mut gaps = gap_numbers(fields.first().copied().unwrap_or_default());
        if gaps.is_empty() {
            gaps.push(0);
        }
        let own_deck = deck_column.and_then(|place| row.get(place)).map(|title| trim(title));
        let titles = [own_deck, head.get("deck").map(trim)].into_iter().flatten();
        let title = titles.into_iter().find(|title| !title.is_empty()).unwrap_or(file_title);
        let tags = [head.get("tags").unwrap_or_default(), tags].join(" ");
        let tags: Vec<_> = tags.split([' ', ',']).filter(|tag| !tag.is_empty()).map(str::to_owned).collect();
        let known = cards.len();
        for gap in gaps {
            let Some(sides) = room.take(plain_sides(&fields, gap, to_text))? else { continue };
            let id = format!("anki-text-{}", checksum(&format!("{}\n{}", sides.front, sides.back)));
            let mut card = Card::new(&id, Sides { tags: Some(tags.clone()), ..sides }, now + index as i64);
            card.srs = Schedule::new(now);
            cards.push((title.to_owned(), card));
        }
        skipped += usize::from(cards.len() == known);
    }
    if cards.is_empty() {
        return Err("No cards with both a front and back were found.".into());
    }
    let card_count = cards.len();
    let decks = by_deck(cards).into_iter().map(|(title, cards)| {
        let sum = checksum(&title);
        let topic = title.rsplit("::").next().filter(|topic| !topic.is_empty()).unwrap_or(&title);
        let slug = format!("anki-{}", slug(&title));
        let slug = if title == file_title { slug } else { format!("{slug}-{sum}") };
        let mut deck = Deck::new(&format!("anki-text-deck-{sum}"), topic, &slug, &title, cards, now);
        deck.description = Some(format!("Imported from {file}"));
        deck
    });
    let were = if skipped == 1 { " was" } else { "s were" };
    let warning = format!("{skipped} row{were} skipped because a front or back has no text.");
    let (decks, warnings) = (decks.collect(), Vec::from_iter((skipped > 0).then_some(warning)));
    Ok(Import { decks, card_count, media_count: 0, warnings, collection_format: "text".into() })
}

/// All cards as text that Anki reads: its first lines say where the tags and the decks are. A line with "#" is a note
/// to Anki, and names the columns in a spreadsheet.
pub fn to_text(decks: &[Deck]) -> String {
    let cell = |text: &str| match text.starts_with('#') || text.contains(['"', '\t', '\r', '\n']) {
        true => format!("\"{}\"", text.replace("\r\n", "\n").replace('\r', "\n").replace('"', "\"\"")),
        false => text.to_owned(),
    };
    let head = ["#separator:tab", "#html:false", "#tags column:3", "#deck column:4", "#Front\tBack\tTags\tDeck"];
    let mut lines = head.map(str::to_owned).to_vec();
    for deck in decks {
        for card in &deck.cards {
            let tags = card.tags.as_deref().unwrap_or_default().join(" ");
            lines.push([&card.front, &card.back, &tags, &deck.title].map(|text| cell(text)).join("\t"));
        }
    }
    lines.join("\n")
}
