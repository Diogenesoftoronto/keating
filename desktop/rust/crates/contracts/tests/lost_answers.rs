//! Holds the search for answers that lie under another name to the web app.

use std::sync::Arc;

use keating_cases::{gives, hold};
use keating_contracts::{activity::Work, document::Document, message::Message, openui::Scope};
use serde_json::Value;

#[test]
fn answers_are_found_under_the_names_that_their_lesson_had() {
    hold("lost-answers", |call, args, _| match call {
        "names" => {
            let messages: Vec<Message> = args.get(0);
            let has_text = |index: usize| messages[index].texts().any(|text| !text.is_empty());
            let replies = Scope::replies("s", &messages).into_iter().filter(|(index, _)| has_text(*index));
            gives(replies.map(|(_, scope)| [vec![scope.message], scope.former].concat()).collect::<Vec<_>>())
        }
        "recovered" => {
            let (saved, session, shown) =
                (args.get::<Vec<String>>(0), args.get::<String>(2), args.get::<Vec<Value>>(3));
            let document: Arc<Document> = Document::read(args.get(1)).unwrap().into();
            let all: Vec<_> = saved.iter().filter_map(|saved| Work::read(saved)).collect();
            let is_shown = |id: &str| id == document.id || shown.iter().any(|shown| shown["id"] == id);
            let found = Work::stranded(&document, &session, &all, is_shown);
            gives(found.unwrap_or_else(|| Work::new(document.clone())).json())
        }
        _ => panic!("{call} is not written in Rust"),
    });
}
