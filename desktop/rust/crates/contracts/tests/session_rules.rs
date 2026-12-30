//! Holds the modules about saved conversations to the calls recorded from their TypeScript versions.

use keating_cases::{gives, hold, tries};
use keating_contracts::{
    attachment_text::{self, Segment},
    chat_home::Home,
    learner_response,
    message::Message,
    model::Model,
    passage_quote::{self, Place, Quote, QuotedTurn, Source},
    review_notice::{self, Notice},
    session::{self, Session, SessionSummary, TitleSource},
    session_list::{self, Query},
    text::length,
};
use serde::Deserialize;
use serde_json::{Value, json};
use url::form_urlencoded::Serializer;

fn read<T: serde::de::DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap()
}

#[test]
fn passages_that_a_learner_quotes() {
    let words = |value: &Value| value.as_str().map(str::to_owned);
    let quote = |quote: &Value| Quote {
        source: Source {
            kind: read(&quote["source"]["kind"]),
            id: words(&quote["source"]["id"]).unwrap(),
            revision: quote["source"]["revision"].as_u64(),
            label: words(&quote["source"]["label"]),
        },
        exact: words(&quote["exact"]).unwrap(),
        comment: words(&quote["comment"]),
        prefix: words(&quote["prefix"]),
        suffix: words(&quote["suffix"]),
        place: quote["start"].as_u64().map(|start| Place { start, end: quote["end"].as_u64().unwrap() }),
    };
    hold("passage-quote", |call, args, _| match call {
        "parseQuotedTurn" => gives(QuotedTurn::read(&args.get::<String>(0))),
        "passageQuoteSummaryText" => gives(passage_quote::summary(&args.get::<String>(0))),
        "passageQuoteDisplayText" => gives(passage_quote::for_display(&args.get::<String>(0))),
        "learnerTextForModel" => gives(passage_quote::for_model(&args.get::<String>(0))),
        "normalizeQuoteComment" => {
            gives(args.get::<Value>(0).as_str().map(passage_quote::clean_comment).unwrap_or_default())
        }
        "serializeQuotedTurn" => {
            let turn = args.get::<Value>(0);
            let quotes = turn["quotes"].as_array().unwrap().iter().map(quote).collect();
            gives(QuotedTurn { quotes, question: words(&turn["question"]).unwrap() }.write())
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn notices_on_replies() {
    hold("review-notice", |call, args, _| {
        let text = args.get::<String>(0);
        match call {
            "parseReviewNotice" => gives(review_notice::parse(&text).map(|(notice, text)| {
                let kind = if notice == Notice::Withheld { "withheld" } else { "unverified" };
                json!({ "kind": kind, "text": text })
            })),
            "stripReviewNotice" => gives(review_notice::strip(&text)),
            "withheldSummary" => gives(review_notice::withheld_summary(&text)),
            _ => panic!("{call} is not written in Rust"),
        }
    });
}

#[test]
fn attached_files() {
    hold("attachment-markup", |call, args, _| {
        let text = args.get::<String>(0);
        match call {
            "decodeAttachmentMarkup" => gives(attachment_text::decode(&text)),
            "decodeAttachmentsForSearch" => gives(attachment_text::decode_for_search(&text)),
            "textOutsideAttachments" => {
                let units = |at: usize| length(&text[..at]);
                let ranges = attachment_text::text_outside(&text).into_iter();
                gives(
                    ranges
                        .map(|range| json!({ "start": units(range.start), "end": units(range.end) }))
                        .collect::<Value>(),
                )
            }
            _ => panic!("{call} is not written in Rust"),
        }
    });
    let segment = |segment: Segment| match segment {
        Segment::Text(text) => json!({ "type": "text", "text": text }),
        Segment::File(file) => {
            let mut value = json!({ "name": file.name, "type": file.mime, "kind": file.kind, "pages": file.pages });
            if let Some(warning) = file.warning {
                value["warning"] = warning.into();
            }
            json!({ "type": "attachment", "file": value })
        }
    };
    hold("attachment-text", |_, args, _| {
        gives(attachment_text::segments(&args.get::<String>(0)).into_iter().map(segment).collect::<Value>())
    });
}

#[test]
fn answers_that_a_card_sent() {
    hold("learner-response", |_, args, _| gives(learner_response::summary(&args.get::<String>(0))));
}

#[test]
fn what_the_list_says_about_a_conversation() {
    hold("session-metadata", |call, args, _| {
        let messages = args.get::<Vec<Message>>(0);
        match call {
            "sessionTitle" => gives(session::title(&messages)),
            "sessionPreview" => gives(session::preview(&messages)),
            "sessionSearchText" => gives(session::search_text(&messages)),
            "sessionUsage" => gives(session::usage(&messages)),
            "truncateAtForkPoint" => tries(session::up_to_answer(&messages, args.get(1))),
            _ => panic!("{call} is not written in Rust"),
        }
    });
    hold("session-records", |_, args, _| gives(session::has_answer(&args.get::<Vec<Message>>(0))));
}

/// A session and its entry in the list, as the web app names them.
fn record(session: &Session) -> Value {
    json!({ "data": session, "metadata": session.summary() })
}

fn home(saved: &Value) -> Option<Home> {
    Home::new(saved["name"].as_str().unwrap_or_default(), saved["page"].as_str()?)
}

#[test]
fn the_page_on_which_a_conversation_stands() {
    hold("chat-home", |_, args, _| {
        let session = args.get::<Session>(0);
        let address = |home: Home| {
            let query = Serializer::new(String::new()).append_pair("chat", session.id()).finish();
            format!("{}?{query}", home.page())
        };
        assert_eq!(session.home(), session.summary().home());
        gives(session.home().map(address))
    });
}

#[test]
fn a_conversation_that_branches_off() {
    hold("session-fork", |_, args, _| {
        let source = args.get::<Session>(0);
        let is_sibling = |session: &&SessionSummary| session.parent() == Some(source.id()) && !session.is_alternative();
        let sibling = args.get::<Vec<SessionSummary>>(1).iter().filter(is_sibling).count() + 1;
        let fork = source.fork(args.get(2), sibling, &args.get::<String>(4), &args.get::<String>(3));
        tries(fork.map(|fork| record(&fork)))
    });
}

#[test]
fn what_is_saved_of_a_conversation() {
    hold("session-snapshot", |call, args, _| {
        if call == "shouldRequestAutoTitle" {
            return gives(session::has_two_exchanges(&read::<Vec<Message>>(&args.get::<Value>(0)["messages"])));
        }
        let snapshot = args.get::<Value>(0);
        let (existing, messages) = if call == "resolveSnapshotTitle" {
            (&snapshot, args.get(1))
        } else {
            (&snapshot["existing"], read(&snapshot["messages"]))
        };
        let existing: Option<Session> = read(existing);
        let source = existing.as_ref().map(Session::title_source);
        let model: Model = snapshot.get("model").map_or_else(|| Model::new(Default::default()), read);
        let text = |field: &str| snapshot[field].as_str().unwrap_or_default();
        let level = Deserialize::deserialize(&snapshot["thinkingLevel"]).unwrap_or_default();
        let mut session = existing.unwrap_or_else(|| Session::new(text("sessionId"), text("createdAt"), &model, level));
        if let Some(document_id) = snapshot["documentId"].as_str() {
            session = session.about(document_id, home(&snapshot["home"]).as_ref());
        }
        session.update(messages, &model, level, text("now"));
        let title = json!({
            "title": session.title(),
            "hasManualTitle": source == Some(TitleSource::Learner),
            "aiGeneratedTitle": session.get("aiGeneratedTitle") == true,
        });
        if call == "resolveSnapshotTitle" {
            return gives(title);
        }
        let mut result = record(&session);
        result.as_object_mut().unwrap().extend(title.as_object().unwrap().clone());
        gives(result)
    });
}

#[test]
fn the_list_of_conversations() {
    hold("use-sessions", |call, args, _| {
        let mut sessions = args.get::<Vec<SessionSummary>>(0);
        if call == "sortSessionsByLastModified" {
            session_list::newest_first(&mut sessions);
            return gives(sessions);
        }
        let query = Query::new(&args.get::<String>(1));
        sessions.retain(|session| query.finds(session, None));
        gives(sessions)
    });
    hold("session-restore", |_, args, _| {
        let sessions = args.get::<Vec<SessionSummary>>(0);
        let document = args.get::<Option<String>>(1);
        let opened = match args.get::<Option<String>>(2) {
            Some(chosen) => session_list::chosen_or_latest(&sessions, document.as_deref(), &chosen),
            None => session_list::latest(&sessions, document.as_deref()),
        };
        gives(opened.map(SessionSummary::id))
    });
    hold("session-tree", |_, args, _| {
        fn nest(rows: &mut std::iter::Peekable<std::vec::IntoIter<session_list::Row>>, depth: usize) -> Value {
            let mut nodes = Vec::new();
            while let Some(row) = rows.next_if(|row| row.depth == depth) {
                nodes.push(json!({ "session": row.session, "depth": depth, "children": nest(rows, depth + 1) }));
            }
            nodes.into()
        }
        let sessions = args.get::<Vec<SessionSummary>>(0);
        gives(nest(&mut session_list::tree(&sessions, |_| false).into_iter().peekable(), 0))
    });
}

#[test]
fn a_search_keeps_the_way_to_what_it_found() {
    let entry = |id: &str, parent: Option<&str>| -> SessionSummary {
        read(&json!({ "id": id, "parentSessionId": parent, "createdAt": id, "lastModified": id }))
    };
    let sessions = [
        entry("1", None),
        entry("2", Some("1")),
        entry("3", Some("2")),
        entry("4", Some("1")),
        entry("5", None),
        entry("6", Some("5")),
    ];
    let shown = |rows: &[session_list::Row]| {
        rows.iter().map(|row| format!("{}{}", " ".repeat(row.depth), row.session.id())).collect::<Vec<_>>().join("\n")
    };
    let rows = session_list::tree(&sessions, |_| false);
    assert_eq!(shown(&rows), "5\n 6\n1\n 4\n 2\n  3");
    assert_eq!(shown(&session_list::found(&rows, |session| session.id() == "3")), "1\n 2\n  3");
    assert_eq!(shown(&session_list::found(&rows, |session| ["1", "4", "6"].contains(&session.id()))), "5\n 6\n1\n 4");
    assert!(session_list::found(&rows, |_| false).is_empty());
    assert_eq!(shown(&session_list::tree(&sessions, |id| id == "2" || id == "5")), "5\n1\n 4\n 2");
}

#[test]
fn a_session_stays_the_json_it_was() {
    // Fields of a later version, in another order, and messages that no version writes.
    let saved = r#"{"later":{"b":1,"a":[0.1,1e-7]},"messages":[{"role":"user","content":"a","x":null}],"id":"s","model":{"id":"m"},"title":"T"}"#;
    let session: Session = serde_json::from_str(saved).unwrap();
    assert_eq!(serde_json::to_string(&session).unwrap(), saved);
    let mut changed = session.clone();
    changed.update(session.messages().to_vec(), &session.model().unwrap(), session.thinking_level(), "now");
    assert_eq!((changed.title(), changed.get("later")), ("T", session.get("later")));
    for odd in [r#"{"id":5,"messages":{"a":1}}"#, r#"{"messages":[null,"text",[]]}"#, "{}"] {
        let session: Session = serde_json::from_str(odd).unwrap();
        assert!(session.messages().is_empty() && session.id().is_empty(), "{odd}");
        assert_eq!((session.summary().message_count(), session.model()), (0, None));
    }
    let earlier: SessionSummary = read(&json!({ "title": "old", "later": 1, "modelId": "gone", "messageCount": 9 }));
    let summary = session.summary().over(&earlier);
    assert_eq!((summary.title(), summary.get("later"), summary.message_count()), ("T", &json!(1), 1));
    assert_eq!(summary.get("modelId"), "m");
}

#[test]
fn a_title_that_ends_inside_an_emoji() {
    let question = format!("{}😀 and more", "a".repeat(79));
    let messages: Vec<Message> = read(&json!([{ "role": "user", "content": question }]));
    assert_eq!(session::title(&messages), "a".repeat(79));
    // The web app saved the first half of the emoji. That is still no title of the learner's own.
    let saved = json!({ "title": format!("{}\u{fffd}", "a".repeat(79)), "messages": [{ "role": "user", "content": question }] });
    assert_eq!(read::<Session>(&saved).title_source(), TitleSource::Messages);
}
