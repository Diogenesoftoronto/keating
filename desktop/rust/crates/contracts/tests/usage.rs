//! Holds what the learning page counts to the calls recorded from the web app.

use keating_cases::{gives, hold, list};
use keating_contracts::{
    learning::usage::{self, Group, Range, Spending, Totals, Window},
    session::SessionSummary,
};
use serde_json::{Value, json};

/// The day of a moment in UTC. The recorded lessons are on the same day everywhere.
fn day(at: i64) -> i64 {
    at.div_euclid(86_400_000)
}

#[test]
fn what_a_time_had() {
    hold("usage-summary", |call, args, _| {
        let sessions = || args.get::<Vec<SessionSummary>>(0);
        match call {
            "summarizeUsage" => gives(Totals::of(&sessions(), day)),
            "sessionsInRange" => {
                let (range, now) = (args.get::<Range>(1), args.get(2));
                gives(sessions().into_iter().filter(|session| range.has(session, now)).collect::<Vec<_>>())
            }
            "usageWindow" => gives(Window::new(&sessions(), args.get(1), args.get(2), day)),
            "describeChange" => gives(usage::change(args.get(0), args.get(1), &args.get::<String>(2))),
            "modelSpend" => gives(Spending::of(&sessions())),
            _ => panic!("{call} is not written in Rust"),
        }
    });
    for range in Range::EVERY {
        assert_eq!(Range::named(range.name()), range);
        assert_eq!(json!(range), range.name());
    }
    assert_eq!(Range::named("a year"), Range::Month);
}

#[test]
fn what_was_said_and_when_the_lessons_were() {
    let colours = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];
    hold("usage-chart-data", |call, args, _| match call {
        "aggregateFeedback" => {
            let feedback: Vec<Value> = args.get(0);
            let groups = usage::SAID.iter().zip(colours).filter_map(|((signal, label), color)| {
                let entries = usage::remarks(&feedback, signal);
                let group = json!({ "signal": signal, "label": label, "color": color, "count": entries.len(), "entries": entries });
                (!entries.is_empty()).then_some(group)
            });
            gives(groups.collect::<Vec<_>>())
        }
        "getVisibleCurriculumSessions" => {
            gives(usage::timeline(&args.get::<Option<Vec<Value>>>(0).unwrap_or_default()))
        }
        "getCurriculumDisplayEnd" => gives(usage::shown_end(&args.get(0), args.get(1))),
        "hasMeaningfulPolicyScores" => {
            gives(args.get::<Vec<Value>>(0).iter().any(|entry| entry["score"].as_f64() > Some(0.0)))
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

/// A branch without the colours of the web app, which this app does not have.
fn plain(branch: &Value) -> Value {
    json!({
        "key": branch["key"], "label": branch["label"], "count": branch["count"],
        "children": list(&branch["children"]).iter().map(plain).collect::<Vec<_>>(),
    })
}

#[test]
fn what_topics_belong_to() {
    let file = keating_cases::contract("rules/usage-topic-groups.json");
    for case in list(&file["cases"]) {
        let (first, assignments) = (&case["args"][0], &case["args"][1]);
        let result = &case["result"];
        let shown = |groups: &[Group]| -> Value {
            let group = |group: &Group| {
                let topics: Vec<_> =
                    group.topics.iter().map(|(topic, count)| json!({ "topic": topic, "count": count })).collect();
                json!({ "key": group.category.key, "label": group.category.label, "count": group.count, "topics": topics })
            };
            groups.iter().map(group).collect()
        };
        match case["call"].as_str().unwrap() {
            "categorizeUsageTopic" => {
                assert_eq!(
                    usage::category(first.as_str().unwrap_or_default(), assignments).key,
                    result["key"],
                    "{first}"
                );
            }
            "buildTopicArtifactGroups" => {
                let topics = list(first).iter().map(|made| made["topic"].as_str().unwrap_or_default());
                let wanted: Value = list(result)
                    .iter()
                    .map(|group| {
                        json!({ "key": group["key"], "label": group["label"], "count": group["count"], "topics": group["topics"] })
                    })
                    .collect();
                assert_eq!(shown(&usage::groups(topics, assignments)), wanted);
            }
            "buildTopicHierarchy" => {
                let every: Vec<_> = list(first)
                    .iter()
                    .flat_map(|group| list(&group["topics"]).iter().map(move |topic| (group, topic)))
                    .collect();
                let filed: Value = every
                    .iter()
                    .map(|(group, topic)| (topic["topic"].as_str().unwrap().to_lowercase(), group["key"].clone()))
                    .collect::<serde_json::Map<_, _>>()
                    .into();
                let topics = every.iter().flat_map(|(_, topic)| {
                    vec![topic["topic"].as_str().unwrap(); topic["count"].as_u64().unwrap() as usize]
                });
                assert_eq!(json!(usage::tree(&usage::groups(topics, &filed))), plain(result));
            }
            call => panic!("{call} is not written in Rust"),
        }
    }
}

#[test]
fn a_lesson_is_told_in_one_sentence() {
    for (preview, sentence) in [
        ("What are  tides? The sea moves.", "What are tides"),
        ("Hi \u{1f30a} there\nLearner Profile: secret", "Hi there"),
        ("FEEDBACK: none", "No preview saved"),
        ("Pi is 3.14 or so", "Pi is 3.14 or so"),
        ("", "No preview saved"),
    ] {
        assert_eq!(usage::first_sentence(preview), sentence);
    }
    let money = [0.0, 0.01234, 1.5, 12.345].map(usage::dollars);
    assert_eq!(money, ["$0", "$0.0123", "$1.50", "$12.35"]);
    assert_eq!(usage::lesson_of(&json!({ "referent": { "sessionId": "s" } })), Some("s"));
    assert_eq!(usage::lesson_of(&json!({ "sessionId": "a", "referent": { "sessionId": "s" } })), Some("a"));
}
