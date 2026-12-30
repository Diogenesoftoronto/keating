//! An answer while the learner is still making it: what the web app keeps
//! inside `Question` in `web/src/keating/openui/shared-renderer.tsx`.

use super::{Answer, Kind, Question, Row};
use crate::text;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Draft {
    /// A free text, the number on a slider, or the learner's own words beside the choices.
    pub text: String,
    /// The names of the chosen choices.
    pub chosen: Vec<String>,
    pub blanks: Vec<String>,
    /// The choice for each row, and the reason for it.
    pub rows: Vec<Row>,
    pub order: Vec<String>,
}

impl Draft {
    /// Nothing is answered yet. Rows to put in order stand as they were given.
    pub fn new(question: &Question) -> Self {
        let items = question.items.clone().unwrap_or_default();
        let row = |item: &String| Row { item: item.clone(), ..Row::default() };
        Self {
            text: String::new(),
            chosen: vec![],
            blanks: vec![String::new(); question.gap_count()],
            rows: items.iter().map(row).collect(),
            order: items,
        }
    }

    /// Goes on with an answer from before.
    pub fn resume(question: &Question, answer: &Answer) -> Self {
        let mut draft = Self::new(question);
        match answer {
            Answer::Text { answer } => draft.text.clone_from(answer),
            Answer::Choice { option_ids, text } => {
                draft.chosen.clone_from(option_ids);
                draft.text = text.clone().unwrap_or_default();
            }
            Answer::Blanks { answers } => draft.blanks.clone_from(answers),
            Answer::Rows { rows } => {
                for row in &mut draft.rows {
                    if let Some(known) = rows.iter().find(|known| known.item == row.item) {
                        row.clone_from(known);
                    }
                }
            }
            Answer::Order { items } if !items.is_empty() => draft.order.clone_from(items),
            Answer::Order { .. } => {}
        }
        draft
    }

    pub fn answer(&self, question: &Question) -> Answer {
        match question.kind {
            Some(Kind::Ordering) => Answer::Order { items: self.order.clone() },
            Some(Kind::Classification | Kind::Matching) => {
                let has_reasons = question.require_reasons == Some(true);
                let reason = |row: &Row| has_reasons.then(|| row.reason.clone().unwrap_or_default());
                Answer::Rows { rows: self.rows.iter().map(|row| Row { reason: reason(row), ..row.clone() }).collect() }
            }
            Some(Kind::Blanks | Kind::FillIn) => Answer::Blanks { answers: self.blanks.clone() },
            _ if question.choices.is_some() => Answer::Choice {
                option_ids: self.chosen.clone(),
                text: (question.allow_text == Some(true)).then(|| self.text.clone()),
            },
            _ => Answer::Text { answer: self.text.clone() },
        }
    }

    /// Whether it can be handed in: no gap is empty, no row without its choice.
    pub fn is_ready(&self, question: &Question) -> bool {
        let is_written = |text: &String| !text::is_blank(text);
        match self.answer(question) {
            // To leave the rows as they are is an answer too.
            Answer::Order { items } => !items.is_empty() && Some(items.len()) == question.items.as_ref().map(Vec::len),
            Answer::Rows { rows } => {
                let is_done = |row: &Row| !row.option_id.is_empty() && row.reason.as_ref().is_none_or(is_written);
                !rows.is_empty() && rows.iter().all(is_done)
            }
            Answer::Blanks { answers } => !answers.is_empty() && answers.iter().all(is_written),
            answer => answer.is_given(),
        }
    }

    /// Whether it holds anything that the learner did and would not want to lose.
    pub fn is_touched(&self, question: &Question) -> bool {
        match self.answer(question) {
            Answer::Order { items } => Some(&items) != question.items.as_ref(),
            answer => answer.is_given(),
        }
    }

    /// Takes a choice, or gives it back where several are allowed.
    pub fn choose(&mut self, question: &Question, id: &str) {
        if !question.takes_several() {
            self.chosen = vec![id.to_owned()];
        } else if self.chosen.iter().any(|chosen| chosen == id) {
            self.chosen.retain(|chosen| chosen != id);
        } else {
            self.chosen.push(id.to_owned());
        }
    }

    /// Gives a row its choice, or takes it away with an empty name. Where a
    /// choice fits one row only, the row that had it before loses it.
    pub fn assign(&mut self, question: &Question, place: usize, id: &str) {
        let is_single = question.kind == Some(Kind::Matching) && question.unique_matches != Some(false);
        for (other, row) in self.rows.iter_mut().enumerate() {
            if other == place {
                id.clone_into(&mut row.option_id);
            } else if is_single && row.option_id == id {
                row.option_id.clear();
            }
        }
    }

    /// Moves a row to another place.
    pub fn move_row(&mut self, from: usize, to: usize) {
        if from < self.order.len() && to < self.order.len() {
            let row = self.order.remove(from);
            self.order.insert(to, row);
        }
    }
}

impl Question {
    pub fn takes_several(&self) -> bool {
        self.multi_select == Some(true) || self.kind == Some(Kind::MultiSelect)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn question(kind: &str, more: serde_json::Value) -> Question {
        let mut question = json!({"id": "q", "prompt": "Water is ___ and ___.", "kind": kind});
        question.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        Question::read(&question).unwrap()
    }

    fn choices(count: usize) -> serde_json::Value {
        (0..count).map(|place| json!({"id": format!("c{place}"), "label": format!("C{place}")})).collect()
    }

    #[test]
    fn a_choice_is_one_or_several() {
        let one = question("choice", json!({"choices": choices(3)}));
        let mut draft = Draft::new(&one);
        assert!(!draft.is_ready(&one) && !draft.is_touched(&one));
        draft.choose(&one, "c1");
        draft.choose(&one, "c2");
        assert_eq!(draft.answer(&one), Answer::Choice { option_ids: vec!["c2".into()], text: None });

        let several = question("multi_select", json!({"choices": choices(3), "allowText": true}));
        let mut draft = Draft::new(&several);
        for id in ["c2", "c0", "c2"] {
            draft.choose(&several, id);
        }
        assert_eq!(draft.answer(&several), Answer::Choice { option_ids: vec!["c0".into()], text: Some(String::new()) });
        draft.choose(&several, "c0");
        assert!(!draft.is_ready(&several));
        draft.text = "Neither".into();
        assert!(draft.is_ready(&several));
    }

    #[test]
    fn a_match_belongs_to_one_row() {
        let more = json!({"items": ["a", "b"], "choices": choices(2), "requireReasons": true});
        let matching = question("matching", more.clone());
        let mut draft = Draft::new(&matching);
        draft.assign(&matching, 0, "c1");
        draft.assign(&matching, 1, "c1");
        assert_eq!(draft.rows.iter().map(|row| row.option_id.as_str()).collect::<Vec<_>>(), ["", "c1"]);
        draft.assign(&matching, 0, "c0");
        assert!(!draft.is_ready(&matching) && draft.is_touched(&matching));
        draft.rows.iter_mut().for_each(|row| row.reason = Some("because".into()));
        assert!(draft.is_ready(&matching));
        draft.assign(&matching, 0, "");
        assert_eq!(draft.rows[1].option_id, "c1");

        let sorting = question("classification", more);
        let mut draft = Draft::new(&sorting);
        draft.assign(&sorting, 0, "c1");
        draft.assign(&sorting, 1, "c1");
        assert_eq!(draft.rows[0].option_id, "c1");
    }

    #[test]
    fn rows_can_be_moved_and_left_alone() {
        let ordering = question("ordering", json!({"items": ["a", "b", "c"]}));
        let mut draft = Draft::new(&ordering);
        assert!(draft.is_ready(&ordering) && !draft.is_touched(&ordering));
        draft.move_row(0, 2);
        assert_eq!(draft.order, ["b", "c", "a"]);
        draft.move_row(0, 3);
        draft.move_row(7, 0);
        assert_eq!(draft.order, ["b", "c", "a"]);
        assert!(draft.is_touched(&ordering));
    }

    #[test]
    fn every_gap_wants_a_word() {
        let cloze = question("blanks", json!({}));
        let mut draft = Draft::new(&cloze);
        assert_eq!(draft.blanks.len(), 2);
        draft.blanks[0] = "wet".into();
        assert!(!draft.is_ready(&cloze) && draft.is_touched(&cloze));
        draft.blanks[1] = "clear".into();
        assert!(draft.is_ready(&cloze));
        assert_eq!(Draft::resume(&cloze, &draft.answer(&cloze)), draft);
    }
}
