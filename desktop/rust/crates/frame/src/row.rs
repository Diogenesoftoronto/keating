//! What stands in a lesson, from top to bottom.

use gpui::{Entity, SharedString};
use keating_contracts::{
    learner_response,
    message::{Message, Part},
    passage_quote::{Quote, QuotedTurn, for_display},
};
use serde_json::Value;

use crate::Reply;

pub enum Row {
    /// What the learner wrote.
    Learner(Said),
    /// What the learner did in an activity, as the tutor heard it.
    Deed(Deed),
    /// The tutor was asked to write an activity again that could not be shown.
    Mending,
    Reply(Entity<Reply>),
}

#[derive(Clone, Debug, Default)]
pub struct Said {
    pub words: SharedString,
    /// The passages that the words are about.
    pub quotes: Vec<Quote>,
    pub pictures: usize,
}

#[derive(Clone, Debug)]
pub struct Deed {
    pub title: SharedString,
    pub summary: SharedString,
    pub items: Vec<(SharedString, SharedString)>,
    /// The items are questions with their answers.
    pub is_answer: bool,
}

impl Row {
    pub(crate) fn of_learner(message: &Message) -> Self {
        if let Some(response) = message.texts().find_map(learner_response::read) {
            return if response["payload"]["type"] == "regenerate-interaction" {
                Self::Mending
            } else {
                Self::Deed(Deed::read(&response))
            };
        }
        let text = message.texts().collect::<Vec<_>>().join("\n");
        let (quotes, words) = match QuotedTurn::read(&text) {
            Some(turn) => (turn.quotes, turn.question),
            None => (Vec::new(), for_display(&text)),
        };
        let pictures = message.parts().filter(|part| matches!(part, Part::Image(_))).count();
        Self::Learner(Said { words: words.into(), quotes, pictures })
    }
}

impl Deed {
    fn read(response: &Value) -> Self {
        let review = &response["review"];
        let text = |value: &Value| SharedString::from(value.as_str().unwrap_or_default().to_owned());
        let items = review["items"].as_array().into_iter().flatten();
        let items = items.map(|item| (text(&item["label"]), text(&item["value"])));
        let is_answer =
            response["kind"] == "question" || response["payload"]["action"]["type"] == "submit-question-group";
        Self {
            title: text(&review["title"]),
            summary: text(&review["summary"]),
            items: items.filter(|(label, value)| is_answer || is_for_learner(label, value)).collect(),
            is_answer,
        }
    }
}

/// Whether the learner has a use for this part of what they did. One line of a quiz tells the tutor which tool to
/// use. And of a deed for which there are no better words, the message lists every field with its inner name, where
/// the summary says the same.
fn is_for_learner(label: &str, value: &str) -> bool {
    let is_inner = label == "Type" || label.ends_with(" Id") || label.ends_with(" Ids");
    !is_inner && !matches!(value, "true" | "false") && !value.starts_with("Call grade_quiz")
}
