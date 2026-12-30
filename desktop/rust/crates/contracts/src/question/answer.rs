//! What a learner answers, and the one text in which a quiz saves it. The Rust
//! version of `packages/learner-contracts/src/question-response.ts`.

use std::collections::HashSet;

use serde::Serialize;
use serde_json::Value;

use super::{Kind, MAX_CHOICES, Question};
use crate::{
    fields::{any_text, are_distinct, id, list, record, text},
    text,
};

/// The answer to one question.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Answer {
    Text {
        answer: String,
    },
    /// The names of the choices, and what the learner wrote beside them.
    Choice {
        option_ids: Vec<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    Blanks {
        answers: Vec<String>,
    },
    /// One choice for each row, in the order of the rows.
    Rows {
        rows: Vec<Row>,
    },
    /// The rows in the learner's order.
    Order {
        items: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub item: String,
    /// Empty while nothing is chosen.
    pub option_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// An answer in a group of questions, together with the question it belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    pub question_id: String,
    #[serde(flatten)]
    pub answer: Answer,
}

const MAX_ANSWER: usize = 8192;

impl Row {
    pub(crate) fn read(value: &Value) -> Option<Self> {
        record(value, |fields| {
            Some(Self {
                item: fields.get("item", text(2048))?,
                option_id: fields.get("optionId", id)?,
                reason: fields.maybe("reason", any_text(MAX_ANSWER))?,
            })
        })
    }
}

impl Response {
    pub fn read(value: &Value) -> Option<Self> {
        let words = || any_text(MAX_ANSWER);
        record(value, |fields| {
            Some(Self {
                question_id: fields.get("questionId", id)?,
                answer: match fields.raw("type")?.as_str()? {
                    "text" => Answer::Text { answer: fields.get("answer", words())? },
                    "choice" => Answer::Choice {
                        option_ids: fields.get("optionIds", list(MAX_CHOICES, id)).filter(|ids| are_distinct(ids))?,
                        text: fields.maybe("text", words())?,
                    },
                    "blanks" => Answer::Blanks { answers: fields.get("answers", list(MAX_CHOICES, words()))? },
                    "rows" => Answer::Rows { rows: fields.get("rows", list(MAX_CHOICES, Row::read))? },
                    "order" => Answer::Order { items: fields.get("items", list(MAX_CHOICES, words()))? },
                    _ => return None,
                },
            })
        })
    }
}

impl Answer {
    /// Whether the learner answered at all: chose, wrote, or filled one gap or row.
    pub fn is_given(&self) -> bool {
        let is_written = |text: &String| !text::is_blank(text);
        match self {
            Self::Text { answer } => is_written(answer),
            Self::Choice { option_ids, text } => !option_ids.is_empty() || text.as_ref().is_some_and(is_written),
            Self::Blanks { answers } => answers.iter().any(is_written),
            Self::Order { items } => !items.is_empty(),
            Self::Rows { rows } => {
                rows.iter().any(|row| !row.option_id.is_empty() || row.reason.as_ref().is_some_and(is_written))
            }
        }
    }

    /// The text in which a quiz saves this answer. `Question::read_answer` reads it again.
    pub fn saved(&self) -> String {
        match self {
            Self::Text { answer } => answer.clone(),
            Self::Choice { option_ids, text } => {
                let names = option_ids.join(",");
                if names.is_empty() { text.clone().unwrap_or_default() } else { names }
            }
            Self::Blanks { answers: parts } | Self::Order { items: parts } => parts.join(","),
            Self::Rows { rows } => {
                let row = |Row { item, option_id, reason }: &Row| {
                    let reason = reason.as_ref().filter(|reason| !reason.is_empty());
                    let reason = reason.map(|reason| format!(" ({reason})")).unwrap_or_default();
                    format!("{item}:{option_id}{reason}")
                };
                rows.iter().map(row).collect::<Vec<_>>().join("; ")
            }
        }
    }
}

impl Question {
    /// What the tutor is told when the learner sends this answer to a question that
    /// stands alone. Only the choice is kept, so what the learner wrote beside it
    /// goes along here. Otherwise it would reach nobody.
    pub fn answered(&self, answer: &Answer) -> String {
        let said = format!("Answered: {}", self.prompt);
        match answer {
            Answer::Choice { option_ids, text: Some(beside) }
                if self.allow_text == Some(true) && !option_ids.is_empty() && !text::is_blank(beside) =>
            {
                format!("{said}\nIn my own words: {}", text::trim(beside))
            }
            _ => said,
        }
    }

    /// An answer in the words that the learner saw, for a record that somebody may read later.
    pub fn in_words(&self, answer: &Answer) -> String {
        let label = |id: &String| {
            let choice = self.choices.iter().flatten().find(|choice| choice.id == *id);
            choice.map_or(id, |choice| &choice.label).clone()
        };
        match answer {
            Answer::Text { answer } => answer.clone(),
            Answer::Choice { option_ids, .. } => option_ids.iter().map(label).collect::<Vec<_>>().join(", "),
            Answer::Blanks { answers } => answers.join(", "),
            Answer::Order { items } => items.join(" → "),
            Answer::Rows { rows } => {
                let row = |row: &Row| {
                    let chosen = if row.option_id.is_empty() { "no answer".to_owned() } else { label(&row.option_id) };
                    format!("{}: {chosen}", row.item)
                };
                rows.iter().map(row).collect::<Vec<_>>().join("; ")
            }
        }
    }

    /// Reads the saved text of an answer. Rows and gaps can hold commas of their
    /// own, so the question decides where one value ends. When a text can be read
    /// in more than one way, the one that agrees with the key is taken: it may
    /// have been the learner's.
    pub fn read_answer(&self, saved: &str) -> Answer {
        match (self.kind, &self.choices) {
            (Some(Kind::Ordering), _) => Answer::Order { items: self.saved_order(saved) },
            (Some(Kind::Classification | Kind::Matching), _) => Answer::Rows { rows: self.saved_rows(saved) },
            (Some(Kind::Blanks | Kind::FillIn), _) => Answer::Blanks { answers: self.saved_blanks(saved) },
            (_, Some(_)) => {
                let names: Vec<_> = saved.split(',').filter(|_| !saved.is_empty()).map(ToOwned::to_owned).collect();
                if self.allow_text == Some(true) && names.iter().any(|name| !self.has_choice(name)) {
                    Answer::Choice { option_ids: vec![], text: Some(saved.to_owned()) }
                } else {
                    Answer::Choice { option_ids: names, text: None }
                }
            }
            _ => Answer::Text { answer: saved.to_owned() },
        }
    }

    fn saved_order(&self, saved: &str) -> Vec<String> {
        if text::is_blank(saved) {
            return vec![];
        }
        let key = self.correct_answers.as_deref().unwrap_or_default();
        let answer = plain_commas(saved);
        if !key.is_empty() && plain_commas(&key.join(",")) == answer {
            return key.to_vec();
        }
        let rows = self.items.as_deref().unwrap_or_default();
        Arrangement::find(rows, &answer)
            .unwrap_or_else(|| saved.split(',').map(|item| text::trim(item).to_owned()).collect())
    }

    /// How many gaps the question has: those it describes, or the marks in its prompt.
    pub fn gap_count(&self) -> usize {
        let marked = || pieces(&self.prompt).into_iter().filter(|piece| matches!(piece, Piece::Gap)).count();
        self.blanks.as_ref().map_or_else(marked, Vec::len)
    }

    fn saved_blanks(&self, saved: &str) -> Vec<String> {
        let count = self.gap_count();
        let parts: Vec<_> = saved.split(',').collect();
        match count {
            _ if saved.is_empty() => return vec![],
            1 => return vec![saved.to_owned()],
            _ if count == 0 || parts.len() <= count => return parts.into_iter().map(ToOwned::to_owned).collect(),
            _ => {}
        }
        // More commas than gaps: the key shows which gaps hold them. Failing that, the last gap keeps the rest.
        let key = self.correct_answers.iter().flatten().map(|answer| answer.split(',').count()).collect::<Vec<_>>();
        let fits = key.len() == count && key.iter().sum::<usize>() == parts.len();
        let widths = if fits { key } else { [vec![1; count - 1], vec![parts.len() - count + 1]].concat() };
        let mut parts = parts.into_iter();
        widths.into_iter().map(|width| parts.by_ref().take(width).collect::<Vec<_>>().join(",")).collect()
    }

    fn saved_rows(&self, saved: &str) -> Vec<Row> {
        let items = self.items.as_deref().unwrap_or_default();
        let choices = self.choices.iter().flatten().map(|choice| choice.id.as_str());
        let names: Vec<_> = std::iter::once("").chain(choices).collect();
        // A reason can quote another row. So a row begins only where one of the choices follows its name.
        let is_row = |cell: &str| {
            let after = |name: &&str| cell.strip_prefix(name);
            names
                .iter()
                .filter_map(after)
                .any(|rest| rest.is_empty() || rest.starts_with("; ") || rest.starts_with(" ("))
        };
        let row_start = |item: &str, mut from: usize| {
            let mark = format!("; {item}:");
            while let Some(at) = saved[from..].find(&mark).map(|offset| from + offset) {
                if is_row(&saved[at + mark.len()..]) {
                    return at;
                }
                from = at + 1;
            }
            saved.len()
        };
        let mut from = 0;
        let row = |(place, item): (usize, &String)| {
            let row = |option_id: &str, reason| Row { item: item.clone(), option_id: option_id.to_owned(), reason };
            let Some(rest) = saved.get(from..).and_then(|rest| rest.strip_prefix(item.as_str())?.strip_prefix(':'))
            else {
                return row("", None);
            };
            let start = saved.len() - rest.len();
            let end = items.get(place + 1).map_or(saved.len(), |next| row_start(next, start));
            from = end + 2;
            match saved[start..end].split_once(" (") {
                Some((name, reason)) => {
                    let mut letters = reason.chars();
                    letters.next_back();
                    row(name, Some(letters.as_str().to_owned()))
                }
                None => row(&saved[start..end], None),
            }
        };
        items.iter().enumerate().map(row).collect()
    }
}

/// A list without the spaces around its commas.
fn plain_commas(list: &str) -> String {
    list.split(',').map(text::trim).collect::<Vec<_>>().join(",")
}

/// Looks for the order of the rows that gives a saved text.
struct Arrangement<'a> {
    rows: Vec<String>,
    answer: &'a str,
    placed: Vec<usize>,
    steps: usize,
}

impl Arrangement<'_> {
    /// Enough for every real question. Rows that begin like each other could otherwise be tried for ever.
    const MAX_STEPS: usize = 20_000;

    fn find(rows: &[String], answer: &str) -> Option<Vec<String>> {
        let plain = rows.iter().map(|row| plain_commas(row)).collect();
        let mut search = Arrangement { rows: plain, answer, placed: vec![], steps: 0 };
        let is_found = !rows.is_empty() && search.place(0);
        is_found.then(|| search.placed.iter().map(|place| rows[*place].clone()).collect())
    }

    fn place(&mut self, from: usize) -> bool {
        if self.placed.len() == self.rows.len() {
            return from == self.answer.len() + 1;
        }
        let mut tried = HashSet::new();
        for place in 0..self.rows.len() {
            let row = self.rows[place].clone();
            if self.placed.contains(&place) || tried.contains(&row) {
                continue;
            }
            self.steps += 1;
            if self.steps > Self::MAX_STEPS {
                return false;
            }
            let rest = self.answer.get(from..).and_then(|rest| rest.strip_prefix(row.as_str()));
            if rest.is_some_and(|rest| rest.is_empty() || rest.starts_with(',')) {
                self.placed.push(place);
                if self.place(from + row.len() + 1) {
                    return true;
                }
                self.placed.pop();
            }
            tried.insert(row);
        }
        false
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Piece<'a> {
    Text(&'a str),
    Gap,
}

/// A prompt with gaps, `Water is made of ___ and {{blank}}.`, in its pieces.
pub fn pieces(prompt: &str) -> Vec<Piece<'_>> {
    const NAMED: &str = "{{blank}}";
    let mut pieces = Vec::new();
    let (mut done, mut from) = (0, 0);
    while let Some(start) = prompt[from..].find(['_', '{']).map(|offset| from + offset) {
        let rest = &prompt[start..];
        let line = rest.len() - rest.trim_start_matches('_').len();
        let length = if rest.starts_with(NAMED) { NAMED.len() } else { line };
        from = start + length.max(1);
        if length >= 3 {
            pieces.extend((start > done).then(|| Piece::Text(&prompt[done..start])));
            pieces.push(Piece::Gap);
            done = from;
        }
    }
    pieces.extend((done < prompt.len()).then(|| Piece::Text(&prompt[done..])));
    pieces
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn an_answer_is_told_in_the_words_on_the_screen() {
        let question = json!({
            "id": "a", "prompt": "Which is it?", "kind": "matching", "items": ["Tides", "Seasons"],
            "choices": [{ "id": "moon", "label": "The Moon" }, { "id": "tilt", "label": "The tilt of the Earth" }],
        });
        let question = Question::read(&question).unwrap();
        let row = |item: &str, id: &str| Row { item: item.into(), option_id: id.into(), reason: None };
        let rows = Answer::Rows { rows: vec![row("Tides", "moon"), row("Seasons", "")] };
        assert_eq!(question.in_words(&rows), "Tides: The Moon; Seasons: no answer");
        let chosen = Answer::Choice { option_ids: vec!["tilt".into(), "gone".into()], text: None };
        assert_eq!(question.in_words(&chosen), "The tilt of the Earth, gone");
        assert_eq!(question.in_words(&Answer::Order { items: vec!["a".into(), "b".into()] }), "a → b");
    }
}
