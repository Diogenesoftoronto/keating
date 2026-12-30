//! What a learner's work says about each topic. The Rust version of
//! `web/src/keating/learner-profile.ts`, `quiz-evidence.ts` and of
//! `refreshDerivedLearnerProfile` in `storage.ts`.
//!
//! It is always made anew from the answers, quizzes, reviews and remarks
//! themselves, and it is cautious: a remark is not knowledge.

use std::collections::HashMap;

use serde::{Deserialize, Serialize, Serializer};
use serde_json::Value;

use super::{list, number, text};
use crate::{
    question::Verdict,
    text::{is_blank, trim},
    topic,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Feedback,
    Quiz,
    /// A single question, with or without help.
    Diagnostic,
    /// A flashcard.
    Review,
}

/// One thing that says something about a topic.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub topic: String,
    pub kind: Kind,
    /// From 0 to 1.
    pub score: f64,
    pub created_at: f64,
    pub weight: f64,
    #[serde(default)]
    pub note: Option<String>,
    /// For a rating that the learner gave: whether it says that they are confused.
    #[serde(default)]
    pub confused: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopicProfile {
    pub topic: String,
    /// Nothing until the learner has answered or reviewed something.
    #[serde(serialize_with = "write_any")]
    pub mastery: Option<f64>,
    #[serde(serialize_with = "write_any")]
    pub retention: Option<f64>,
    #[serde(serialize_with = "crate::number::write")]
    pub confidence: f64,
    pub evidence_count: usize,
    #[serde(serialize_with = "crate::number::write")]
    pub last_evidence_at: f64,
    /// Trouble that the learner told of or the tutor found, never guessed from a score.
    pub reported_challenges: Vec<String>,
    pub status: Status,
}

fn write_any<S: Serializer>(number: &Option<f64>, writer: S) -> Result<S::Ok, S::Error> {
    match number {
        Some(number) => crate::number::write(number, writer),
        None => writer.serialize_none(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Insufficient,
    Strong,
    Developing,
    NeedsReview,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Summary {
    pub topics: Vec<TopicProfile>,
    pub strengths: Vec<String>,
    pub weaknesses: Vec<String>,
}

fn mean<'a>(evidence: impl Iterator<Item = &'a Evidence> + Clone) -> Option<f64> {
    let weight: f64 = evidence.clone().map(|item| item.weight).sum();
    let score: f64 = evidence.map(|item| item.score * item.weight).sum();
    (weight > 0.0).then(|| (score / weight).clamp(0.0, 1.0))
}

pub fn derive(evidence: Vec<Evidence>) -> Summary {
    let is_usable = |item: &Evidence| !is_blank(&item.topic) && item.score.is_finite() && item.weight > 0.0;
    let mut usable: Vec<_> = evidence.into_iter().filter(is_usable).collect();
    usable.sort_by(|left, right| left.created_at.total_cmp(&right.created_at));
    for item in &mut usable {
        item.score = item.score.clamp(0.0, 1.0);
    }
    // A quiz files its topic under a short name, a deck under a title, a remark
    // under the tutor's words. They are one topic when they mean the same.
    let mut by_topic: HashMap<String, Vec<&Evidence>> = HashMap::new();
    for item in &usable {
        by_topic.entry(topic::key(&item.topic)).or_default().push(item);
    }
    let names = topic::labels(usable.iter().map(|item| item.topic.as_str()));
    let mut topics: Vec<_> = names.into_iter().map(|(key, name)| profile_of(name, &by_topic[&key])).collect();
    topics.sort_by(|left, right| right.last_evidence_at.total_cmp(&left.last_evidence_at));
    let with = |status: Status| {
        topics.iter().filter(|topic| topic.status == status).map(|topic| topic.topic.clone()).collect()
    };
    Summary { strengths: with(Status::Strong), weaknesses: with(Status::NeedsReview), topics }
}

fn profile_of(name: &str, evidence: &[&Evidence]) -> TopicProfile {
    let of = |kinds: &'static [Kind]| evidence.iter().copied().filter(|item| kinds.contains(&item.kind));
    let (reactions, checks) = (of(&[Kind::Feedback]), of(&[Kind::Quiz, Kind::Diagnostic]));
    let reviews = of(&[Kind::Review]);
    // A review says something about knowledge while there is no direct check, but it must not drown one out.
    let has_checks = checks.clone().next().is_some();
    let shown = checks.filter(|_| has_checks).chain(reviews.clone().filter(|_| !has_checks));
    let mastery = shown.clone().next().and_then(|_| mean(reactions.clone().chain(shown)));
    let retention = mean(reviews);
    let confidence = (evidence.iter().map(|item| item.weight).sum::<f64>() / 5.0).clamp(0.0, 1.0);
    let is_confused = reactions.filter_map(|item| item.confused).next_back() == Some(true);
    let mut challenges: Vec<String> = Vec::new();
    for item in of(&[Kind::Feedback, Kind::Diagnostic]).filter(|item| item.score <= 0.5) {
        let note = trim(item.note.as_deref().unwrap_or_default());
        if !note.is_empty() && !challenges.iter().any(|known| known == note) {
            challenges.push(note.to_owned());
        }
    }
    let status = match mastery {
        None if is_confused => Status::NeedsReview,
        None => Status::Insufficient,
        Some(mastery) if mastery < 0.45 || retention.is_some_and(|retention| retention < 0.45) => Status::NeedsReview,
        Some(mastery)
            if confidence >= 0.35 && mastery >= 0.75 && retention.is_none_or(|retention| retention >= 0.65) =>
        {
            Status::Strong
        }
        Some(_) => Status::Developing,
    };
    TopicProfile {
        topic: name.to_owned(),
        mastery,
        retention,
        confidence,
        evidence_count: evidence.len(),
        last_evidence_at: evidence.iter().map(|item| item.created_at).fold(f64::NEG_INFINITY, f64::max),
        reported_challenges: challenges.split_off(challenges.len().saturating_sub(3)),
        status,
    }
}

/// The credit for the graded part of a quiz, from 0 to 1. Nothing while nothing
/// is graded, and for numbers that no quiz gives: neither is a score of zero.
pub fn quiz_score(quiz: &Value) -> Option<f64> {
    let is_verified = |grade: &&Value| quiz["mathVerification"].get(text(grade, "questionId")).is_some();
    let grades: Vec<_> = list(quiz, "openEndedGrades").iter().filter(|grade| !is_verified(grade)).collect();
    let questions = quiz["totalQuestions"].as_f64()?;
    let graded = questions + grades.len() as f64;
    let is_possible = |points: &f64| (0.0..=questions + 1e-6).contains(points);
    let points = ["partialCreditPoints", "score"].into_iter().filter_map(|field| quiz[field].as_f64());
    let points = points.into_iter().find(is_possible)?;
    let credit = |grade: &&Value| Verdict::deserialize(&grade["verdict"]).map_or(0.0, Verdict::credit);
    (graded > 0.0).then(|| ((points + grades.iter().map(credit).sum::<f64>()) / graded).min(1.0))
}

/// Everything that the learner did, as evidence.
pub fn evidence(feedback: &[Value], quizzes: &[Value], checks: &[Value], reviews: &[Value]) -> Vec<Evidence> {
    let make = |record: &Value, kind: Kind, score: f64, weight: f64| Evidence {
        topic: text(record, "topic").to_owned(),
        kind,
        score,
        created_at: number(record, "createdAt"),
        weight,
        note: None,
        confused: None,
    };
    let feedback = feedback.iter().map(|entry| {
        let signal = text(entry, "signal");
        let (score, is_guess) = (
            match signal {
                "thumbs-up" => 0.85,
                "confused" => 0.35,
                _ => 0.15,
            },
            entry["source"] == "turn-analysis",
        );
        Evidence {
            note: entry["evidence"].as_str().map(str::to_owned),
            confused: (!is_guess).then_some(signal == "confused"),
            ..make(entry, Kind::Feedback, score, if entry["source"] == "explicit" { 0.25 } else { 0.1 })
        }
    });
    let quizzes = quizzes.iter().filter_map(|quiz| Some(make(quiz, Kind::Quiz, quiz_score(quiz)?, 1.2)));
    let checks = checks.iter().filter_map(|check| {
        let weight = if check["assisted"] == true { 0.3 } else { 0.8 };
        let note = check["misconception"].as_str().map(str::to_owned);
        Some(Evidence { note, ..make(check, Kind::Diagnostic, check["score"].as_f64()?, weight) })
    });
    let reviews = reviews.iter().map(|review| {
        let score = match review["rating"].as_f64() {
            Some(0.0) => 0.05,
            Some(1.0) => 0.45,
            Some(2.0) => 0.75,
            _ => 0.9,
        };
        // Recalling over a longer time says more.
        let weight = 0.3 + (number(review, "previousIntervalDays").max(0.0) / 21.0).min(0.7);
        make(review, Kind::Review, score, weight)
    });
    feedback.chain(quizzes).chain(checks).chain(reviews).collect()
}
