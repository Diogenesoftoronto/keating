//! How the tutor tried to teach better: the experiments that the web app ran, what each one tried, whether it passed,
//! and which rules are in use. The Rust version of `web/src/keating/teaching-runs.ts` and of the parts of
//! `shared/evolution` that read what is saved.
//!
//! The learners in these experiments are made up, and a model judged the replies. Nothing in them says that a person
//! learns more. A rule teaches only when everything that it rests on is there and adds up, down to the last answer.

use std::{collections::HashSet, sync::LazyLock};

use regex::Regex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{list, number, text};
use crate::{
    json,
    number::{fixed, round},
    text::{is_blank, length},
    time,
};

/// The name of the state among the records.
pub const STATE: &str = "state";
const MODEL_SAID: &str = "raw";
const DIGEST_START: &str = "sha256:";

/// Why something does not count, in the words of the web app's own errors.
pub type Refused = &'static str;
type Checked<T = ()> = Result<T, Refused>;

fn ensure(holds: bool, or: Refused) -> Checked {
    if holds { Ok(()) } else { Err(or) }
}

static ID: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$").unwrap());
static RULE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[a-z][a-z0-9-]{0,63}$").unwrap());

fn is_digest(text: &str) -> bool {
    let hash = text.strip_prefix(DIGEST_START);
    hash.is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
}

/// The sum of a value as the web app writes it down.
pub fn digest(value: &Value) -> String {
    let sum = Sha256::digest(json::text(value));
    let sum: String = sum.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{DIGEST_START}{sum}")
}

/// `revisions/<sum>`, or nothing when this names no revision.
fn key(shelf: &str, digest: &str) -> Checked<String> {
    ensure(is_digest(digest), if shelf == "suites" { "invalid_suite_digest" } else { "invalid_revision_id" })?;
    Ok(format!("{shelf}/{}", &digest[DIGEST_START.len()..]))
}

fn is_text(value: &Value, longest: usize) -> bool {
    value.as_str().is_some_and(|text| !is_blank(text) && length(text) <= longest)
}

fn are_ids(value: &Value) -> bool {
    value.as_array().is_some_and(|ids| {
        !ids.is_empty() && ids.iter().all(|id| id.as_str().is_some_and(|id| !id.is_empty() && length(id) <= 180))
    })
}

fn is_whole(value: &Value, least: i64, most: i64) -> bool {
    value.as_f64().is_some_and(|number| number.fract() == 0.0 && number >= least as f64 && number <= most as f64)
}

fn are_rules(rules: &[Value]) -> Checked {
    ensure(rules.len() <= 12, "skill_budget_exceeded")?;
    let mut ids = HashSet::new();
    for rule in rules {
        let id = text(rule, "id");
        ensure(RULE.is_match(id) && ids.insert(id), "invalid_skill_id")?;
        if let Some(patterns) = rule.get("patternIds") {
            let patterns = patterns.as_array().ok_or("invalid_skill_pattern_links")?;
            let known: HashSet<_> = patterns.iter().filter_map(Value::as_str).filter(|id| RULE.is_match(id)).collect();
            ensure(patterns.len() <= 16 && known.len() == patterns.len(), "invalid_skill_pattern_links")?;
        }
        let parts = [("title", 120), ("instructions", 8000), ("hypothesis", 1200)];
        ensure(parts.iter().all(|(part, longest)| is_text(&rule[*part], *longest)), "invalid_skill_content")?;
        ensure(are_ids(&rule["evidenceIds"]) && list(rule, "evidenceIds").len() <= 32, "invalid_skill_evidence")?;
    }
    ensure(length(&json::text(&json!(rules))) <= 32_000, "skill_budget_exceeded")
}

/// Whether this is the revision that its name promises.
fn is_revision(revision: &Value) -> Checked {
    let is_dated = time::parse(text(revision, "createdAt")).is_some();
    ensure(revision["schemaVersion"] == 1 && is_dated, "invalid_revision")?;
    let base = text(revision, "basePrompt");
    ensure(!is_blank(base) && length(base) <= 120_000, "invalid_base_prompt")?;
    are_rules(revision["skills"].as_array().ok_or("invalid_revision")?)?;
    let content = json!({ "schemaVersion": 1, "parentId": revision["parentId"], "basePrompt": revision["basePrompt"],
        "skills": revision["skills"] });
    ensure(digest(&content) == text(revision, "id"), "revision_digest_mismatch")
}

/// What the tutor is told: its usual instructions, and then the rules that passed.
pub fn compose(revision: &Value) -> String {
    let base = text(revision, "basePrompt");
    let rules = list(revision, "skills");
    if rules.is_empty() {
        return base.to_owned();
    }
    let rules = rules.iter().map(|rule| format!("\n### {}\n{}", text(rule, "title"), text(rule, "instructions")));
    format!(
        "{base}\n\n## Evaluated teaching procedures\nThese procedures supplement the teaching protocol. Apply their \
         stated conditions.\n{}",
        rules.collect::<Vec<_>>().join("\n")
    )
}

fn are_cases(cases: &Value) -> Checked<&[Value]> {
    let cases = cases.as_array().filter(|cases| !cases.is_empty() && cases.len() <= 200).ok_or("invalid_suite_size")?;
    let mut ids = HashSet::new();
    let mut families: Vec<(&str, &str)> = Vec::new();
    for case in cases {
        let (id, family, split) = (text(case, "id"), text(case, "family"), text(case, "split"));
        let is_named = is_text(&case["id"], 64) && ids.insert(id) && is_text(&case["family"], 120);
        let is_known = ["mathematics", "programming"].contains(&text(case, "domain")) && SPLITS.contains(&split);
        ensure(is_named && is_known, "invalid_case_identity")?;
        ensure(families.iter().all(|(known, of)| *known != family || *of == split), "case_family_leakage")?;
        families.push((family, split));
        let messages = list(case, "messages");
        let is_said = |message: &Value| {
            ["user", "assistant"].contains(&text(message, "role")) && !is_blank(text(message, "content"))
        };
        let is_asked = messages.last().is_some_and(|last| last["role"] == "user");
        ensure(is_asked && messages.iter().all(is_said), "invalid_case_conversation")?;
        let rubric = list(case, "rubric");
        let is_rule = |rule: &Value| {
            !is_blank(text(rule, "id")) && !is_blank(text(rule, "description")) && rule["critical"].is_boolean()
        };
        let named: HashSet<_> = rubric.iter().map(|rule| text(rule, "id")).collect();
        let is_rubric = rubric.iter().all(is_rule) && rubric.iter().any(|rule| rule["critical"] == true);
        ensure(is_rubric && named.len() == rubric.len(), "invalid_case_rubric")?;
    }
    Ok(cases)
}

const SPLITS: [&str; 3] = ["train", "validation", "holdout"];

fn are_judgments(case: &Value, judgments: &[Value]) -> bool {
    let rubric = list(case, "rubric");
    let named: HashSet<_> = judgments.iter().map(|entry| text(entry, "criterionId")).collect();
    let is_judged = |entry: &Value| {
        rubric.iter().any(|rule| rule["id"] == entry["criterionId"])
            && entry["passed"].is_boolean()
            && is_text(&entry["rationale"], 4000)
    };
    judgments.len() == rubric.len() && named.len() == judgments.len() && judgments.iter().all(is_judged)
}

fn is_execution(execution: &Value) -> bool {
    let messages = list(execution, "messages");
    let is_said =
        |message: &Value| ["user", "assistant"].contains(&text(message, "role")) && message["content"].is_string();
    let is_answered =
        messages.last().is_some_and(|last| last["role"] == "assistant" && !is_blank(text(last, "content")));
    !text(execution, "model").is_empty()
        && !text(execution, "runtime").is_empty()
        && execution["toolCalls"].is_array()
        && is_answered
        && messages.iter().all(is_said)
        && length(&json::text(execution)) <= 256_000
}

fn is_near(value: &Value, expected: f64) -> bool {
    value.as_f64().is_some_and(|value| value.is_finite() && (value - expected).abs() <= 1e-12)
}

/// Counts every score again from the single judgments. What a summary says counts for nothing.
fn is_benchmark(benchmark: &Value) -> Checked {
    const BROKEN: Refused = "invalid_episode_evidence";
    let of = |field: &str| text(benchmark, field);
    let is_whole_record = benchmark["schemaVersion"] == 1
        && ID.is_match(of("runId"))
        && is_digest(of("suiteDigest"))
        && is_digest(of("revisionId"))
        && SPLITS.contains(&of("split"))
        && benchmark["evidenceKind"] == "synthetic"
        && benchmark["metric"] == "fixed-rubric-behavior-v1"
        && is_whole(&benchmark["repeats"], 1, 5)
        && benchmark["results"].is_array();
    ensure(is_whole_record, BROKEN)?;
    let cases = are_cases(&benchmark["caseManifest"]).map_err(|_| BROKEN)?;
    ensure(cases.iter().all(|case| case["split"] == benchmark["split"]), BROKEN)?;
    let (rows, repeats) = (list(benchmark, "results"), number(benchmark, "repeats"));
    ensure(rows.len() as f64 == cases.len() as f64 * repeats, "incomplete_evidence")?;
    let (mut seen, mut errors, mut total) = (HashSet::new(), 0, 0.0);
    for row in rows {
        let case = cases.iter().find(|case| case["id"] == row["caseId"]).ok_or(BROKEN)?;
        let name = name(row);
        let status = text(row, "status");
        let is_its_own = is_whole(&row["repeat"], 0, repeats as i64 - 1)
            && row["family"] == case["family"]
            && row["split"] == benchmark["split"]
            && row["revisionId"] == benchmark["revisionId"]
            && text(row, "id") == format!("{}:{}:{name}", of("runId"), of("revisionId"))
            && ["ok", "runner-error", "judge-error"].contains(&status);
        ensure(is_its_own && seen.insert(name), BROKEN)?;
        let (execution, judgments) = (&row["execution"], row["judgments"].as_array().ok_or(BROKEN)?);
        if status != "ok" {
            errors += 1;
            let is_runner = status == "runner-error";
            let code = if is_runner { "episode_execution_failed" } else { "episode_judging_failed" };
            let is_left = if is_runner { row.get("execution").is_none() } else { is_execution(execution) };
            let is_empty = row.get("score") == Some(&Value::Null)
                && row["criticalPassed"] == false
                && judgments.is_empty()
                && row["errorCode"] == code;
            ensure(is_empty && is_left, BROKEN)?;
            continue;
        }
        let is_judged = is_execution(execution) && are_judgments(case, judgments) && row.get("errorCode").is_none();
        ensure(is_judged, BROKEN)?;
        let has_passed = |entry: &Value| entry["passed"] == true;
        let score = judgments.iter().filter(|entry| has_passed(entry)).count() as f64 / judgments.len() as f64;
        let is_critical = |rule: &&Value| rule["critical"] == true;
        let is_met =
            |rule: &Value| judgments.iter().find(|entry| entry["criterionId"] == rule["id"]).is_some_and(has_passed);
        let critical = list(case, "rubric").iter().filter(is_critical).all(is_met);
        ensure(is_near(&row["score"], score) && row["criticalPassed"] == critical, BROKEN)?;
        total += score;
    }
    let mean = &benchmark["meanScore"];
    let is_mean = if errors > 0 { mean.is_null() } else { is_near(mean, total / rows.len() as f64) };
    ensure(benchmark["errorCount"] == errors && is_mean, BROKEN)
}

fn name(row: &Value) -> String {
    format!("{}:{}", text(row, "caseId"), json::text(&row["repeat"]))
}

/// What came of the two versions in the same conversations.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Decision {
    pub reasons: Vec<Refused>,
    pub better: usize,
    pub worse: usize,
    pub same: usize,
}

/// How likely it is that so many go better by chance alone.
fn by_chance(better: usize, worse: usize) -> f64 {
    let all = better + worse;
    let mut term = 2_f64.powi(-(all as i32));
    let mut tail = 0.0;
    for count in 0..=all {
        if count >= better {
            tail += term;
        }
        term *= (all - count) as f64 / (count + 1) as f64;
    }
    if all == 0 { 1.0 } else { tail.min(1.0) }
}

/// The gate through which a rule has to pass. It passed when there are no reasons against it.
fn compare(before: &Value, after: &Value) -> Decision {
    let mut decision = Decision::default();
    let refused = |reasons: Vec<Refused>| Decision { reasons, ..Decision::default() };
    if let Err(reason) = is_benchmark(before).and_then(|()| is_benchmark(after)) {
        return refused(vec![if reason == "incomplete_evidence" { reason } else { "invalid_episode_evidence" }]);
    }
    let is_same = |field: &str| json::text(&before[field]) == json::text(&after[field]);
    let mut reasons = Vec::new();
    if before["split"] == "train"
        || !["split", "suiteDigest", "repeats", "metric", "caseManifest"].into_iter().all(is_same)
        || is_same("revisionId")
        || is_same("runId")
    {
        reasons.push("incompatible_experiments");
    }
    if [before, after].iter().any(|benchmark| benchmark["errorCount"] != 0 || benchmark["meanScore"].is_null()) {
        reasons.push("incomplete_evidence");
    }
    let (left, right) = (list(before, "results"), list(after, "results"));
    let twin = |row: &Value| right.iter().find(|other| name(other) == name(row));
    if left.is_empty() || left.len() != right.len() || !left.iter().all(|row| twin(row).is_some()) {
        reasons.push("unpaired_evidence");
    }
    if !reasons.is_empty() {
        return refused(reasons);
    }
    let mut families: Vec<(&str, Vec<f64>)> = Vec::new();
    for row in left {
        let Some(other) = twin(row) else { continue };
        if !other["criticalPassed"].as_bool().unwrap_or_default() {
            reasons.push("critical_criterion_failed");
        }
        if ["model", "runtime"].iter().any(|field| row["execution"][field] != other["execution"][field]) {
            reasons.push("runtime_or_model_changed");
        }
        let change = number(other, "score") - number(row, "score");
        let family = text(row, "family");
        match families.iter_mut().find(|(known, _)| *known == family) {
            Some((_, changes)) => changes.push(change),
            None => families.push((family, vec![change])),
        }
    }
    let average = |values: &[f64]| values.iter().sum::<f64>() / values.len() as f64;
    let changes: Vec<f64> = families.iter().map(|(_, changes)| average(changes)).collect();
    decision.better = changes.iter().filter(|change| **change > 1e-9).count();
    decision.worse = changes.iter().filter(|change| **change < -1e-9).count();
    decision.same = changes.len() - decision.better - decision.worse;
    let against = [
        (changes.len() < 6, "insufficient_independent_cases"),
        (average(&changes) < 0.05, "improvement_too_small"),
        (decision.worse > 0, "case_family_regression"),
        (by_chance(decision.better, decision.worse) > 0.05, "improvement_uncertain"),
    ];
    reasons.extend(against.into_iter().filter(|(holds, _)| *holds).map(|(_, reason)| reason));
    let mut known = HashSet::new();
    decision.reasons = reasons.into_iter().filter(|reason| known.insert(*reason)).collect();
    decision
}

fn has_passed(check: &Value) -> bool {
    compare(&check["baseline"], &check["candidate"]).reasons.is_empty()
}

/// One of the web app's records by its name, such as `experiments/<id>`.
pub trait Archive {
    fn read(&self, key: &str) -> Option<&Value>;
}

impl Archive for std::collections::BTreeMap<String, Value> {
    fn read(&self, key: &str) -> Option<&Value> {
        self.get(key).filter(|record| !record.is_null())
    }
}

/// The state, when it is one.
fn state(records: &impl Archive) -> Checked<Option<&Value>> {
    let Some(state) = records.read(STATE) else { return Ok(None) };
    let is_hypothesis = |item: &Value| {
        item["id"].is_string()
            && is_text(&item["statement"], 1200)
            && ["proposed", "supported-offline", "rejected"].contains(&text(item, "status"))
            && are_ids(&item["evidenceIds"])
    };
    let is_every = |field: &str, holds: &dyn Fn(&Value) -> bool| {
        state[field].as_array().is_some_and(|items| items.iter().all(holds))
    };
    let is_time = |value: &Value| value.as_str().and_then(time::parse).is_some();
    let active = &state["active"];
    let is_active = active.is_null()
        || is_digest(text(active, "revisionId"))
            && ID.is_match(text(active, "experimentId"))
            && is_time(&active["activatedAt"])
            && is_whole(&active["generation"], 1, i64::MAX);
    let is_state = state["schemaVersion"] == 1
        && state.get("wikiRevisionId").is_none_or(|id| id.as_str().is_some_and(is_digest))
        && is_every("hypotheses", &is_hypothesis)
        && is_every("consumedHoldouts", &|id| id.as_str().is_some_and(is_digest))
        && is_every("consumedHoldoutFamilies", &|family| family.as_str().is_some_and(|family| !is_blank(family)))
        && (state["lastRunAt"].is_null() || is_time(&state["lastRunAt"]))
        && is_active
        // Something that is missing is no `null` in JavaScript.
        && state.get("active").is_some();
    ensure(is_state, "invalid_evolution_state")?;
    Ok(Some(state))
}

/// Which conversations a test has, so that none is used twice.
fn holdout(cases: &[Value]) -> String {
    let kept = cases.iter().filter(|case| case["split"] == "holdout");
    let mut sums: Vec<_> =
        kept.map(|case| digest(&json!({ "messages": case["messages"], "rubric": case["rubric"] }))).collect();
    sums.sort();
    digest(&json!(sums))
}

/// The revision that this experiment tested, when all that it rests on is there and adds up.
fn evaluated<'a>(records: &'a impl Archive, state: &Value, reference: &Value) -> Checked<&'a Value> {
    const BROKEN: Refused = "active_revision_evidence_invalid";
    const OTHERS: Refused = "active_revision_evidence_mismatch";
    let run = text(reference, "experimentId");
    ensure(ID.is_match(run), "invalid_experiment_id")?;
    let revision = records.read(&key("revisions", text(reference, "revisionId"))?).ok_or("active_revision_missing")?;
    is_revision(revision)?;
    ensure(revision["id"] == reference["revisionId"], "active_revision_mismatch")?;
    let experiment = records.read(&format!("experiments/{run}")).ok_or(BROKEN)?;
    let is_its_own = experiment["schemaVersion"] == 1
        && experiment["id"] == run
        && experiment["evidenceKind"] == "synthetic"
        && experiment["scope"] == "experimental-teaching-behavior"
        && experiment["status"] == "accepted"
        && experiment["candidateRevisionId"] == revision["id"]
        && experiment["baselineRevisionId"] == revision["parentId"]
        && experiment["humanLearning"] == "unmeasured"
        && !experiment["training"].is_null()
        && has_passed(&experiment["validation"])
        && has_passed(&experiment["holdout"]);
    ensure(is_its_own, BROKEN)?;
    let suite_id = text(experiment, "suiteDigest");
    let suite = records.read(&key("suites", suite_id)?).ok_or("active_revision_suite_invalid")?;
    let is_suite = suite["schemaVersion"] == 1 && suite["id"] == suite_id && digest(&suite["cases"]) == suite_id;
    ensure(is_suite, "active_revision_suite_invalid")?;
    let cases = are_cases(&suite["cases"])?;
    let is_used_up = |field: &str, what: &Value| list(state, field).contains(what);
    let kept = holdout(cases);
    let is_tested = experiment["holdoutDigest"] == kept
        && is_used_up("consumedHoldouts", &json!(kept))
        && cases
            .iter()
            .all(|case| case["split"] != "holdout" || is_used_up("consumedHoldoutFamilies", &case["family"]));
    ensure(is_tested, "active_revision_holdout_invalid")?;
    let mut runs = HashSet::new();
    let parts = [
        ("train", &experiment["training"], "incumbent"),
        ("validation", &experiment["validation"]["baseline"], "incumbent"),
        ("validation", &experiment["validation"]["candidate"], "candidate"),
        ("holdout", &experiment["holdout"]["baseline"], "incumbent"),
        ("holdout", &experiment["holdout"]["candidate"], "candidate"),
    ];
    for (split, benchmark, version) in parts {
        is_benchmark(benchmark).map_err(|_| BROKEN)?;
        let expected = if version == "candidate" { &revision["id"] } else { &revision["parentId"] };
        let its_cases: Vec<_> = cases.iter().filter(|case| case["split"] == split).collect();
        let raw = records.read(&format!("{MODEL_SAID}/{run}-{split}-{version}"));
        let is_same = benchmark["split"] == split
            && benchmark["suiteDigest"] == suite_id
            && benchmark["revisionId"] == *expected
            && benchmark["errorCount"] == 0
            && runs.insert(text(benchmark, "runId"))
            && json::text(&benchmark["caseManifest"]) == json::text(&json!(its_cases))
            && raw.is_some_and(|raw| json::text(raw) == json::text(benchmark));
        ensure(is_same, OTHERS)?;
    }
    Ok(revision)
}

/// The revision with the rules that are in use, if there is one. What does not add up teaches nobody.
pub fn active(records: &impl Archive) -> Checked<Option<&Value>> {
    let Some(state) = state(records)?.filter(|state| !state["active"].is_null()) else { return Ok(None) };
    evaluated(records, state, &state["active"]).map(Some)
}

/// What a tutor with these usual instructions is told, when there are rules in use that were tested with them.
pub fn instructions(records: &impl Archive, base: &str) -> Option<String> {
    let revision = active(records).ok()??;
    (revision["basePrompt"] == base && !list(revision, "skills").is_empty()).then(|| compose(revision))
}

/// How both versions did in one of the checks.
#[derive(Debug, Clone, PartialEq)]
pub struct Check {
    pub label: &'static str,
    /// The average share of the judge's points, from 0 to 1. Nothing when a conversation broke off.
    pub before: Option<f64>,
    pub after: Option<f64>,
    /// Kinds of made-up conversation.
    pub better: usize,
    pub worse: usize,
    pub same: usize,
    pub has_passed: bool,
}

/// A rule for the tutor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rule {
    pub title: String,
    pub why: String,
    pub instructions: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// The tutor taught made-up learners, before and after the change.
    Experiment,
    /// Another wording of the instructions. It was only read, and never used.
    Prompt,
}

/// One attempt to teach better.
#[derive(Debug, Clone, PartialEq)]
pub struct Run {
    pub id: String,
    pub kind: Kind,
    pub at: i64,
    pub title: String,
    /// What came of it, in one sentence.
    pub outcome: String,
    /// How much it rests on.
    pub basis: String,
    pub tried: Option<Rule>,
    pub checks: Vec<Check>,
    /// As the web app writes it.
    pub report: String,
    /// The tutor follows this rule now.
    pub is_in_use: bool,
    /// It passed both checks, and all that it rests on is there.
    pub is_proven: bool,
    /// It was tested with the instructions that the tutor has now.
    pub fits: bool,
    /// The rules that the tutor had before this one was tried.
    pub before: Vec<Rule>,
}

const REASONS: [(&str, &str); 26] = [
    ("insufficient_independent_cases", "too few kinds of conversation to tell"),
    ("improvement_too_small", "the gain was too small"),
    ("case_family_regression", "some conversations went worse"),
    ("improvement_uncertain", "the gain could be chance"),
    ("critical_criterion_failed", "it broke a rule that must always hold"),
    ("incomplete_evidence", "some conversations broke off"),
    ("invalid_episode_evidence", "the records of the conversations did not add up"),
    ("unpaired_evidence", "the two versions did not get the same conversations"),
    ("incompatible_experiments", "the two versions did not get the same conversations"),
    ("runtime_or_model_changed", "the model changed between the two versions"),
    ("experiment_model_changed", "the model changed during the run"),
    ("training_execution_incomplete", "the first conversations broke off"),
    ("validation_execution_incomplete", "the first check broke off"),
    ("holdout_execution_incomplete", "the second check broke off"),
    ("proposal_unchanged", "no new rule was proposed"),
    ("proposal_evidence_invalid", "the proposed rule named no evidence"),
    ("spend_review_cancelled", "it was cancelled before it started"),
    ("spend_review_defer", "the cost review advised to wait"),
    ("spend_review_stale", "its cost review was out of date"),
    ("invalid_wiki_or_budget", "its notes could not be kept"),
    ("invalid_wiki_text", "its notes could not be kept"),
    ("wiki_patch_budget", "its notes grew too long"),
    ("wiki_inspection_budget", "it read more notes than allowed"),
    ("wiki_document_budget", "its notes grew too long"),
    ("skill_budget_exceeded", "the rules grew too long"),
    ("experiment_execution_failed", "a step failed"),
];

fn because(codes: &[Value]) -> String {
    let words = codes.iter().filter_map(Value::as_str).map(|code| {
        let known = REASONS.iter().find(|(known, _)| *known == code);
        known.map_or_else(|| code.replace('_', " "), |(_, words)| (*words).to_owned())
    });
    words.collect::<Vec<_>>().join(", ")
}

fn share(value: Option<f64>) -> String {
    value.map_or_else(|| "unknown".to_owned(), |value| format!("{}%", round(value * 100.0)))
}

fn check(label: &'static str, split: &Value) -> Option<Check> {
    let decision = split.get("decision")?;
    let count = |field: &str| number(decision, field) as usize;
    Some(Check {
        label,
        before: split["baseline"]["meanScore"].as_f64(),
        after: split["candidate"]["meanScore"].as_f64(),
        better: count("wins"),
        worse: count("losses"),
        same: count("ties"),
        has_passed: decision["accepted"] == true,
    })
}

fn rule(skill: &Value) -> Rule {
    let of = |field: &str| text(skill, field).to_owned();
    Rule { title: of("title"), why: of("hypothesis"), instructions: of("instructions") }
}

fn experiment_run(records: &impl Archive, experiment: &Value, used: &[String], base: &str) -> Option<Run> {
    let revision = |field: &str| match experiment[field].as_str().filter(|id| !id.is_empty()) {
        // A name that is none hides this run, as in the web app.
        Some(id) => Some(records.read(&key("revisions", id).ok()?)),
        None => Some(None),
    };
    let skills = |revision: Option<&'_ Value>| revision.map(|of| list(of, "skills").to_vec()).unwrap_or_default();
    let candidate = revision("candidateRevisionId")?;
    let (before, after) = (skills(revision("baselineRevisionId")?), skills(candidate));
    let is_new = |skill: &&Value| !before.iter().any(|known| json::text(known) == json::text(skill));
    let tried = after.iter().find(is_new);
    let is_in_use = tried.is_some_and(|tried| used.contains(&json::text(tried)));
    let checks = [
        ("First check", &experiment["validation"]),
        ("Second check, on conversations kept back", &experiment["holdout"]),
    ];
    let checks: Vec<_> = checks.into_iter().filter_map(|(label, split)| check(label, split)).collect();
    let reasons = because(list(experiment, "reasons"));
    let reasons = if reasons.is_empty() { reasons } else { format!(": {reasons}") };
    let outcome = match text(experiment, "status") {
        "accepted" if is_in_use => "Passed both checks. In use in new chats.".to_owned(),
        "accepted" => "Passed both checks. Not in use now.".to_owned(),
        "rejected" => format!("Not used{reasons}."),
        _ => format!("Stopped before the end{reasons}. Nothing changed."),
    };
    let basis = checks.last().map(|last| {
        let kinds = last.better + last.worse + last.same;
        format!("{kinds} kinds of made-up conversation, {} before and {} after", share(last.before), share(last.after))
    });
    let reference = json!({ "revisionId": experiment["candidateRevisionId"], "experimentId": experiment["id"] });
    let is_proven = || {
        let state = state(records).ok().flatten()?;
        evaluated(records, state, &reference).ok()
    };
    Some(Run {
        id: text(experiment, "id").to_owned(),
        kind: Kind::Experiment,
        at: time::parse(text(experiment, "createdAt")).unwrap_or_default(),
        title: tried.map_or("Teaching experiment", |tried| text(tried, "title")).to_owned(),
        outcome,
        basis: basis.unwrap_or_else(|| "It ended before any comparison".to_owned()),
        is_proven: experiment["status"] == "accepted" && is_proven().is_some(),
        fits: candidate.is_some_and(|revision| revision["basePrompt"] == base),
        tried: tried.map(rule),
        checks,
        report: report(experiment),
        is_in_use,
        before: before.iter().map(rule).collect(),
    })
}

fn prompt_run(saved: &Value) -> Run {
    Run {
        id: text(saved, "id").to_owned(),
        kind: Kind::Prompt,
        at: number(saved, "createdAt") as i64,
        title: format!("Wording of the “{}” prompt", text(saved, "promptName")),
        outcome: "A proposal only. The prompt in use was not changed.".to_owned(),
        basis: "Scored on its wording. No conversation was tried".to_owned(),
        tried: None,
        checks: Vec::new(),
        report: text(saved, "report").to_owned(),
        is_in_use: false,
        is_proven: false,
        fits: false,
        before: Vec::new(),
    }
}

/// Every attempt that is saved, the newest first. `base` is what the tutor is told now: rules that passed with other
/// instructions are not used with these.
pub fn runs<'a>(
    records: &impl Archive,
    experiments: impl IntoIterator<Item = &'a Value>,
    prompts: &[Value],
    base: &str,
) -> Vec<Run> {
    let active = active(records).ok().flatten().filter(|active| active["basePrompt"] == base);
    let used: Vec<_> = active.iter().flat_map(|active| list(active, "skills")).map(json::text).collect();
    let tried = experiments.into_iter().filter_map(|experiment| experiment_run(records, experiment, &used, base));
    let mut runs: Vec<_> = tried.chain(prompts.iter().map(prompt_run)).collect();
    runs.sort_by_key(|run| std::cmp::Reverse(run.at));
    runs
}

fn report(run: &Value) -> String {
    let or_none = |field: &str| run[field].as_str().unwrap_or("none").to_owned();
    let split = |field: &str| Some(&run[field]).filter(|split| !split.is_null());
    let comparison = split("holdout").or_else(|| split("validation"));
    let score = |version: &str| {
        let mean = comparison.and_then(|comparison| comparison[version]["meanScore"].as_f64());
        mean.map_or_else(|| "unavailable".to_owned(), |mean| format!("{}%", fixed(mean * 100.0, 1)))
    };
    let has_passed = |split: Option<&Value>| split.is_some_and(|split| split["decision"]["accepted"] == true);
    let or_not = |passed: bool| if passed { "passed" } else { "not passed" };
    let mut lines =
        vec!["# Teaching experiment".to_owned(), String::new(), format!("- Status: {}", text(run, "status"))];
    lines.push("- Evidence: synthetic learner prefixes, executed tutor behavior, fixed rubric judgments".to_owned());
    lines.push("- Human learning, retention, and transfer: unmeasured".to_owned());
    lines.push(format!("- Baseline revision: {}", text(run, "baselineRevisionId")));
    lines.push(format!("- Candidate revision: {}", or_none("candidateRevisionId")));
    let is_lost = run.get("wikiImpact").is_some();
    let lost = if is_lost { "; the outcome of this experiment could not be added" } else { "" };
    lines.push(format!("- Wiki revision: {}{lost}", or_none("wikiRevisionId")));
    if let Some(review) = split("spendReview") {
        lines.push(format!(
            "- Spending review: {}; receipt {}. This does not change either promotion gate.",
            text(review, "status"),
            text(review, "key")
        ));
    }
    if let Some(frontier) = split("frontier") {
        lines.push(format!(
            "- Frontier selection: {}; {} alternatives left at selection.",
            text(frontier, "mode"),
            json::text(&frontier["queued"])
        ));
        lines.push(format!(
            "- Prediction receipt: {}; training outcome: {}.",
            text(frontier, "selectionKey"),
            text(frontier, "outcomeKey")
        ));
    }
    lines.push(format!("- Baseline behavior score: {}", score("baseline")));
    lines.push(format!("- Candidate behavior score: {}", score("candidate")));
    lines.push(format!("- Validation: {}", or_not(has_passed(split("validation")))));
    let holdout = split("holdout").map_or("not accessed", |split| or_not(has_passed(Some(split))));
    lines.push(format!("- Holdout: {holdout}"));
    let reasons: Vec<_> = list(run, "reasons").iter().filter_map(Value::as_str).collect();
    let decision =
        if reasons.is_empty() { "eligible for experimental teaching use".to_owned() } else { reasons.join(", ") };
    lines.push(format!("- Decision: {decision}"));
    lines.push(String::new());
    let last =
        "Activation applies to subsequent sessions. A higher behavior score does not establish human learning gains.";
    lines.extend([last.to_owned(), String::new()]);
    lines.join("\n")
}

/// The state with this rule and all that came after it taken back, or with a rule in use that passed before. The web
/// app has nothing like this. It gives nothing when there is nothing to change.
pub fn change(records: &impl Archive, change: Change, now: i64) -> Option<Value> {
    let state = state(records).ok().flatten()?;
    let chosen = match change {
        Change::TakeBack(id) => {
            let experiment = records.read(&format!("experiments/{id}"))?;
            passed_as(records, state, text(experiment, "baselineRevisionId"))
        }
        Change::Use(id) => {
            let experiment = records.read(&format!("experiments/{id}"))?;
            let reference = json!({ "revisionId": experiment["candidateRevisionId"], "experimentId": id });
            evaluated(records, state, &reference).ok()?;
            Some(reference)
        }
    };
    let mut state = state.clone();
    let generation = number(&state["active"], "generation").max(number(&state, "lastGeneration"));
    let active = chosen.map(|mut chosen| {
        chosen["generation"] = json::number(generation + 1.0);
        chosen["activatedAt"] = time::format(now).into();
        chosen
    });
    // Numbers go on where they were, so that the web app never takes a later choice for an earlier one.
    state["lastGeneration"] = json::number(generation + if active.is_some() { 1.0 } else { 0.0 });
    state["chosenAt"] = time::format(now).into();
    state["active"] = active.unwrap_or_default();
    Some(state)
}

/// What a learner can do about a rule, by the name of its experiment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change<'a> {
    TakeBack(&'a str),
    Use(&'a str),
}

/// How a revision came into use, unless it is the tutor without any rule.
fn passed_as(records: &impl Archive, state: &Value, revision: &str) -> Option<Value> {
    // A hypothesis carries the name of its experiment.
    list(state, "hypotheses").iter().rev().find_map(|hypothesis| {
        let reference = json!({ "revisionId": revision, "experimentId": hypothesis["id"] });
        evaluated(records, state, &reference).is_ok().then_some(reference)
    })
}

/// The states of two pages of the web app as one. `theirs` was used later.
pub fn joined(ours: &Value, theirs: &Value) -> Value {
    let mut state = ours.clone();
    for field in ["consumedHoldouts", "consumedHoldoutFamilies", "hypotheses"] {
        let mut all = list(ours, field).to_vec();
        for item in list(theirs, field) {
            let is_known = |known: &Value| if item.is_object() { known["id"] == item["id"] } else { known == item };
            match all.iter_mut().find(|known| is_known(known)) {
                Some(known) => *known = item.clone(),
                None => all.push(item.clone()),
            }
        }
        state[field] = all.into();
    }
    let at = |value: &Value| value.as_str().and_then(time::parse).unwrap_or(i64::MIN);
    if at(&theirs["lastRunAt"]) > at(&ours["lastRunAt"]) {
        for field in ["lastRunAt", "wikiRevisionId", "frontier"] {
            if let Some(value) = theirs.get(field) {
                state[field] = value.clone();
            }
        }
    }
    // A rule that the learner took back stays so, unless a newer one came into use after that.
    let ours_at = at(&ours["active"]["activatedAt"]).max(at(&ours["chosenAt"]));
    if at(&theirs["active"]["activatedAt"]) > ours_at {
        state["active"] = theirs["active"].clone();
    }
    state
}
