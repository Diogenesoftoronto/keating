//! Holds the log of help to the one of the web app.

use keating_cases::{gives, hold};
use keating_contracts::code_help::HelpLog;
use serde_json::Value;

#[test]
fn what_helped_with_a_question_is_kept_as_in_the_web_app() {
    hold("codebase-help", |_, args, _| {
        let mut log = HelpLog::default();
        let mut found = Vec::new();
        for (deed, on) in args.get::<Vec<(String, Value)>>(0) {
            let id = on.as_str().unwrap_or_default();
            match deed.as_str() {
                "see" => log.see(on == true),
                "ask" => log.ask(id),
                "hint" => log.hint(id),
                "reveal" => log.reveal(id),
                "settle" => log.settle(id),
                _ => found.push(log.since(id)),
            }
        }
        gives(found)
    });
}
