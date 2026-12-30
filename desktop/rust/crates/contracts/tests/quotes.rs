//! Holds quotes that a learner collects to the calls recorded from TypeScript.

use keating_cases::{gives, hold};
use keating_contracts::{
    passage_quote::{Passage, Place, Quote, Source},
    quote_draft::{Added, QuoteDraft},
    text,
};
use serde_json::{Value, json};

fn read(quote: &Value) -> Quote {
    let words = |value: &Value| value.as_str().map(str::to_owned);
    let source = Source {
        kind: serde_json::from_value(quote["source"]["kind"].clone()).unwrap(),
        id: words(&quote["source"]["id"]).unwrap(),
        revision: quote["source"]["revision"].as_u64(),
        label: words(&quote["source"]["label"]),
    };
    Quote {
        comment: words(&quote["comment"]),
        prefix: words(&quote["prefix"]),
        suffix: words(&quote["suffix"]),
        place: quote["start"].as_u64().map(|start| Place { start, end: quote["end"].as_u64().unwrap() }),
        ..Quote::new(source, words(&quote["exact"]).unwrap())
    }
}

fn view(passage: &Passage) -> Value {
    json!({ "quote": passage.quote, "truncated": passage.is_cut })
}

fn drafted(steps: &[Value]) -> Value {
    let mut draft = QuoteDraft::default();
    let mut results = vec![];
    for step in steps {
        let id = |draft: &QuoteDraft, place: &Value| {
            draft.quotes().get(place.as_u64().unwrap() as usize).map_or(0, |waiting| waiting.id)
        };
        let mut result = Value::Null;
        if step["add"].is_object() {
            result = match draft.add(read(&step["add"]).within_limits().unwrap()) {
                Added::New { .. } => "added",
                Added::Known(_) => "duplicate",
                Added::Full => "full",
            }
            .into();
        } else if step["remove"].is_u64() {
            draft.remove(id(&draft, &step["remove"]));
        } else {
            draft.comment(id(&draft, &step["comment"][0]), step["comment"][1].as_str().unwrap());
        }
        results.push(result);
    }
    let waiting: Vec<_> = draft.quotes().iter().map(|waiting| view(&waiting.passage)).collect();
    json!({ "results": results, "waiting": waiting })
}

#[test]
fn quotes_that_a_learner_collects() {
    hold("quote-draft", |call, args, _| match call {
        "made" => gives(read(&args.get(0)).within_limits().as_ref().map(view)),
        "found" => {
            let words = args.get::<String>(1);
            // TypeScript counts UTF-16 units in the text with one space between words.
            gives(read(&args.get(0)).find(&words).map(|found| {
                let before = text::collapse(&format!("{}|", &words[..found.start]));
                let start = text::length(&before) - 1;
                json!({ "start": start, "end": start + text::length(&text::collapse(&words[found])) })
            }))
        }
        "preview" => gives(read(&args.get(0)).preview(args.get(1))),
        "drafted" => gives(drafted(&args.get::<Vec<Value>>(0))),
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn what_a_learner_marks_is_found_again() {
    let reply = "First,  the gradient\npoints uphill. Then 👩‍🔬 the gradient  points down.\n";
    let source = || read(&json!({ "source": { "kind": "message", "id": "m" }, "exact": "" })).source;
    let mark = |words: &str| {
        let start = reply.find(words).unwrap();
        Quote::marked(source(), reply, start..start + words.len()).unwrap().quote
    };
    let quote = mark("  the gradient\npoints ");
    assert_eq!(quote.exact, "the gradient points");
    assert_eq!(
        (quote.prefix.as_deref(), quote.suffix.as_deref()),
        (Some("First, "), Some(" uphill. Then 👩‍🔬 the gradient points down."))
    );
    assert_eq!(quote.place, Some(Place { start: 7, end: 26 }));
    assert_eq!(&reply[quote.find(reply).unwrap()], "the gradient\npoints");
    // The second one is another place with the same words.
    let second = mark("the gradient  points");
    assert_eq!(&reply[second.find(reply).unwrap()], "the gradient  points");
    // Part of a word stays part of a word, and the whole text has nothing around it.
    let (part, whole) = (mark("hil"), mark(reply));
    assert_eq!(
        (part.prefix.as_deref(), part.suffix.as_deref()),
        (Some("First, the gradient points up"), Some("l. Then 👩‍🔬 the gradient points down."))
    );
    assert_eq!((whole.prefix.as_deref(), whole.suffix.as_deref()), (None, None));
    assert!(Quote::marked(source(), reply, 6..8).is_none(), "only spaces");
    assert!(Quote::marked(source(), reply, 0..999).is_none(), "beyond the text");
}

#[test]
fn a_quote_that_was_added_says_so() {
    let source = r#"{"source": {"kind": "message", "id": "m"}, "exact": "a passage"}"#;
    let passage = read(&serde_json::from_str(source).unwrap()).within_limits().unwrap();
    let mut draft = QuoteDraft::default();
    assert_eq!(draft.add(passage.clone()).to_string(), "Quote added to your message.");
    assert_eq!(draft.add(passage.clone()).to_string(), "That passage is already quoted in your message.");
    assert_eq!(draft.turn("Why?").write().split("\n\n").nth(1), Some("Why?"));
    let cut = Added::New { id: 1, is_cut: true }.to_string();
    assert_eq!(cut, "Quote added to your message. It was shortened to the first 1,000 characters.");
    assert_eq!(Added::Full.to_string(), "You can attach up to 5 quotes to one message. Remove one to add another.");
    draft.clear();
    assert!(draft.quotes().is_empty() && !draft.is_full());
}
