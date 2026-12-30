//! What the web app reads from the records of its attempts to teach better, this reads too. And a rule can be taken back.

use std::collections::BTreeMap;

use keating_contracts::{
    json,
    learning::{
        evolution::{Change, Kind, STATE, active, change, compose, instructions, joined, runs},
        policy,
    },
};
use serde::Deserialize;
use serde_json::{Value, json};

type Records = BTreeMap<String, Value>;

#[derive(Deserialize)]
struct Recorded {
    base: String,
    prompts: Vec<Value>,
    records: Records,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    tampered: Option<Tampered>,
    base: String,
    runs: Vec<Value>,
    active: Option<String>,
    prompt: Option<String>,
    error: Option<String>,
}

#[derive(Deserialize)]
struct Tampered {
    name: String,
    key: String,
    path: Vec<String>,
    #[serde(default)]
    value: Value,
}

const NOW: i64 = 1_787_572_800_000;
const FIRST: &str = "00000000-0000-4000-8000-000000000001";
const SECOND: &str = "00000000-0000-4000-8000-000000000008";
const THIRD: &str = "00000000-0000-4000-8000-000000000015";

fn recorded() -> Recorded {
    serde_json::from_str(include_str!("../../../../contract/teaching-evolution.json")).unwrap()
}

fn experiments(records: &Records) -> impl Iterator<Item = &Value> {
    records.iter().filter(|(key, _)| key.starts_with("experiments/")).map(|(_, value)| value)
}

/// The names of the rules in use.
fn in_use(records: &Records, base: &str) -> Vec<String> {
    let runs = runs(records, experiments(records), &[], base);
    runs.into_iter().filter(|run| run.is_in_use).map(|run| run.title).collect()
}

#[test]
fn it_reads_what_the_web_app_reads() {
    let Recorded { prompts, records, cases, .. } = recorded();
    for case in cases {
        let mut records = records.clone();
        let name = case.tampered.as_ref().map_or("untouched", |tampered| &tampered.name).to_owned();
        if let Some(Tampered { key, path, value, .. }) = case.tampered {
            if path.is_empty() {
                records.remove(&key);
            } else {
                *records.get_mut(&key).unwrap().pointer_mut(&format!("/{}", path.join("/"))).unwrap() = value;
            }
        }
        let read = active(&records);
        assert_eq!(read.err().map(str::to_owned), case.error, "{name}");
        assert_eq!(read.ok().flatten().map(|active| active["id"].as_str().unwrap().to_owned()), case.active, "{name}");
        assert_eq!(read.ok().flatten().map(compose), case.prompt, "{name}");
        let runs = runs(&records, experiments(&records), &prompts, &case.base);
        let runs: Vec<_> = runs
            .into_iter()
            .map(|run| {
                let checks: Vec<_> = run.checks.iter().map(|check| {
                    json!({ "label": check.label, "before": check.before, "after": check.after, "better": check.better,
                        "worse": check.worse, "same": check.same, "passed": check.has_passed })
                }).collect();
                let kind = if run.kind == Kind::Experiment { "experiment" } else { "prompt" };
                let mut run_now = json!({ "id": run.id, "kind": kind, "at": run.at, "title": run.title,
                    "outcome": run.outcome, "basis": run.basis, "checks": checks, "report": run.report });
                if let Some(tried) = run.tried {
                    run_now["tried"] =
                        json!({ "title": tried.title, "hypothesis": tried.why, "instructions": tried.instructions });
                }
                run_now
            })
            .collect();
        let whole = |runs: Vec<Value>| runs.into_iter().map(plain).collect::<Vec<_>>();
        assert_eq!(whole(runs), whole(case.runs), "{name}");
    }
}

/// `1.0` and `1` are the same number in JavaScript.
fn plain(value: Value) -> Value {
    json::parse(&value.to_string()).unwrap()
}

#[test]
fn a_rule_is_taken_back_and_used_again() {
    let Recorded { base, mut records, .. } = recorded();
    let told = |records: &Records| instructions(records, &base);
    assert_eq!(in_use(&records, &base), ["One step at a time", "Ask for the reason"]);
    assert!(told(&records).unwrap().contains("### One step at a time"));
    assert_eq!(instructions(&records, "Another tutor."), None);

    // The later rule goes, the earlier one stays.
    let state = change(&records, Change::TakeBack(SECOND), NOW).unwrap();
    assert_eq!(state["active"]["experimentId"], FIRST);
    assert_eq!(state["active"]["generation"], 3);
    assert_eq!(state["hypotheses"], records[STATE]["hypotheses"], "nothing else changes");
    records.insert(STATE.into(), state);
    assert_eq!(in_use(&records, &base), ["Ask for the reason"]);

    let state = change(&records, Change::TakeBack(FIRST), NOW + 1).unwrap();
    records.insert(STATE.into(), state);
    assert_eq!((active(&records), told(&records)), (Ok(None), None));
    assert_eq!(records[STATE]["lastGeneration"], 3);

    // Its experiment built on the first, so both come back.
    let state = change(&records, Change::Use(SECOND), NOW + 2).unwrap();
    assert_eq!(state["active"]["generation"], 4);
    records.insert(STATE.into(), state);
    assert_eq!(in_use(&records, &base).len(), 2);

    // The first one goes with all that was built on it.
    let state = change(&records, Change::TakeBack(FIRST), NOW + 3).unwrap();
    assert_eq!(state["active"], Value::Null);
    assert_eq!(change(&records, Change::Use(THIRD), NOW), None, "it never passed");
    assert_eq!(change(&records, Change::Use("none"), NOW), None);
}

#[test]
fn the_states_of_two_pages_become_one() {
    let state = &recorded().records[STATE];
    let mut back = state.clone();
    (back["active"], back["chosenAt"]) = (Value::Null, json!("2026-08-24T12:00:00.000Z"));
    assert_eq!(joined(&back, state)["active"], Value::Null, "it stays taken back");
    let mut later = state.clone();
    later["active"]["activatedAt"] = json!("2026-08-25T12:00:00.000Z");
    later["consumedHoldoutFamilies"] = json!(["new"]);
    let both = joined(&back, &later);
    assert_eq!(both["active"], later["active"]);
    let families = both["consumedHoldoutFamilies"].as_array().unwrap();
    assert_eq!(families.len(), 1 + state["consumedHoldoutFamilies"].as_array().unwrap().len());
    assert_eq!(both["hypotheses"], state["hypotheses"]);
}

#[test]
fn an_older_run_changed_these_numbers() {
    keating_cases::hold("evolution-diff", |_, args, _| {
        keating_cases::gives(match policy::compare(&args.get::<String>(0), args.get::<Option<String>>(1).as_deref()) {
            Ok(changed) => {
                let policy = |at: usize| args.get::<Option<String>>(at).and_then(|text| json::parse(&text).ok());
                json!({ "ok": true, "policy": policy(0), "previousPolicy": policy(1), "diff": changed })
            }
            Err(unclear) => json!({ "ok": false, "reason": unclear }),
        })
    });
    assert_eq!(policy::shown(&json!(0.150000001)), "0.15");
    assert_eq!(policy::shown(&Value::Null), "not noted");
}
