//! What a learner has shown on each topic, and how it came about: alone, with
//! help, or in a way that nobody wrote down. The web app has no such page. Its
//! records are read as `quiz-evidence.ts` and `learner-profile.ts` read them.
//!
//! This only sorts and counts. It never says that somebody knows a topic, and a
//! topic that was only met stays a topic about which nothing is known.

use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use serde_json::Value;

use super::{forget::is_forgotten, list, number, profile::quiz_score, text};
use crate::{srs::Rating, text::trim, topic};

/// How an answer came about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum How {
    /// The page watched for help, and there was none in view.
    Alone,
    /// A hint, the material or the tutor was in view.
    WithHelp,
    /// A lesson, a quiz or a game does not write down what was in view.
    NotNoted,
    /// A flashcard. The learner rated themselves.
    Card,
}

/// One thing that the learner did about a topic.
#[derive(Debug, Clone, PartialEq)]
pub struct Shown {
    pub how: How,
    /// From 0 to 1. Nothing while nobody has marked it. A card has 1 when it was recalled, else 0.
    pub credit: Option<f64>,
    /// A model marked it, and not the key.
    pub by_model: bool,
    /// How many questions a quiz had.
    pub questions: Option<usize>,
    /// What was asked, and what the learner answered. Empty when that was not kept.
    pub asked: String,
    pub answered: String,
    pub at: f64,
    pub lesson: Option<String>,
    /// The days over which a card had to be recalled.
    pub gap: Option<f64>,
}

/// The answers that came about in one way.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Tally {
    /// Those that have a mark.
    pub marked: usize,
    /// The average of their marks, from 0 to 1.
    pub right: f64,
    /// Those that wait for a mark.
    pub waiting: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Topic {
    pub key: String,
    pub name: String,
    /// The newest first. Empty for a topic that was only met.
    pub shown: Vec<Shown>,
    /// The last time the topic came up. Nothing when that was not kept.
    pub last_at: Option<f64>,
}

impl Topic {
    pub fn tally(&self, how: How) -> Tally {
        let mut tally = Tally::default();
        for shown in self.shown.iter().filter(|shown| shown.how == how) {
            match shown.credit {
                Some(credit) => {
                    tally.marked += 1;
                    tally.right += credit;
                }
                None => tally.waiting += 1,
            }
        }
        if tally.marked > 0 {
            tally.right /= tally.marked as f64;
        }
        tally
    }

    /// The longest time over which a card was recalled, in days.
    pub fn longest_gap(&self) -> Option<f64> {
        let recalled = self.shown.iter().filter(|shown| shown.how == How::Card && shown.credit == Some(1.0));
        recalled.filter_map(|shown| shown.gap).filter(|gap| *gap > 0.0).max_by(f64::total_cmp)
    }

    /// The topic came up, and the learner answered nothing about it.
    pub fn is_only_seen(&self) -> bool {
        self.shown.is_empty()
    }
}

/// The records that say something about topics.
#[derive(Debug, Clone, Copy)]
pub struct Records<'a> {
    pub quizzes: &'a [Value],
    pub checks: &'a [Value],
    pub reviews: &'a [Value],
    /// Plans, maps, animations: what lessons made about a topic.
    pub materials: &'a [&'a Value],
    pub learner: &'a Value,
}

impl Default for Records<'_> {
    fn default() -> Self {
        Self { quizzes: &[], checks: &[], reviews: &[], materials: &[], learner: &Value::Null }
    }
}

fn lesson(record: &Value) -> Option<String> {
    Some(text(record, "sessionId")).filter(|id| !id.is_empty()).map(str::to_owned)
}

fn of_check(check: &Value) -> Shown {
    // A page that watches for help says so when there was some. Only answers from outside a lesson come from such a
    // page: those about a paper, a repository or a course. An older copy may name the lesson that was open beside it.
    let id = text(check, "id");
    let is_from_lesson = check.get("source").is_some() || check.get("quiz").is_some() || lesson(check).is_some();
    let how = match () {
        () if check["assisted"] == true => How::WithHelp,
        () if is_from_lesson || id.starts_with("arcade:") => How::NotNoted,
        () => How::Alone,
    };
    Shown {
        how,
        credit: check["score"].as_f64().filter(|_| check["grading"] != "pending").map(|credit| credit.clamp(0.0, 1.0)),
        by_model: check["grading"] == "model",
        questions: None,
        asked: trim(text(check, "question")).to_owned(),
        answered: trim(text(check, "answer")).to_owned(),
        at: number(check, "createdAt"),
        lesson: lesson(check),
        gap: None,
    }
}

fn of_quiz(quiz: &Value) -> Option<Shown> {
    let credit = quiz_score(quiz);
    let grades = list(quiz, "openEndedGrades").len();
    let waiting = list(quiz, "pendingGradeQuestionIds").len();
    // Numbers that no quiz gives are no result.
    (credit.is_some() || waiting > 0).then(|| Shown {
        how: How::NotNoted,
        credit,
        by_model: grades > 0,
        questions: Some(quiz["totalQuestions"].as_u64().unwrap_or_default() as usize + grades + waiting),
        asked: String::new(),
        answered: String::new(),
        at: number(quiz, "createdAt"),
        lesson: lesson(quiz),
        gap: None,
    })
}

fn of_review(review: &Value) -> Option<Shown> {
    let rating = Rating::deserialize(&review["rating"]).ok()?;
    Some(Shown {
        how: How::Card,
        credit: Some(if rating == Rating::Again { 0.0 } else { 1.0 }),
        by_model: false,
        questions: None,
        asked: String::new(),
        answered: String::new(),
        at: number(review, "createdAt"),
        lesson: lesson(review),
        gap: review["previousIntervalDays"].as_f64(),
    })
}

/// Every topic with what was shown on it. The one that came up last is the first; those that were only seen come
/// after those with answers.
pub fn topics(records: Records) -> Vec<Topic> {
    let Records { quizzes, checks, reviews, materials, learner } = records;
    // The answers to a quiz are kept one by one as well. The quiz has them already.
    let known: HashSet<&str> = quizzes.iter().map(|quiz| text(quiz, "id")).collect();
    let is_part = |check: &&Value| check["quiz"]["resultId"].as_str().is_some_and(|id| known.contains(id));
    let checks = checks.iter().filter(|check| !is_part(check)).map(|check| (check, Some(of_check(check))));
    let quizzes = quizzes.iter().map(|quiz| (quiz, of_quiz(quiz)));
    let reviews = reviews.iter().map(|review| (review, of_review(review)));
    let mut names = Vec::new();
    let mut shown_of: HashMap<String, Vec<Shown>> = HashMap::new();
    for (record, shown) in checks.chain(quizzes).chain(reviews) {
        let (name, at) = (trim(text(record, "topic")), number(record, "createdAt"));
        let Some(shown) = shown.filter(|_| !name.is_empty() && !is_forgotten(learner, name, at)) else { continue };
        names.push(name);
        shown_of.entry(topic::key(name)).or_default().push(shown);
    }
    let mut met_at: HashMap<String, f64> = HashMap::new();
    let visits = list(learner, "sessions").iter().flat_map(|visit| {
        let topics = list(visit, "topicsCovered").iter().filter_map(Value::as_str);
        topics.map(move |name| (name, number(visit, "startedAt")))
    });
    let made = materials.iter().map(|made| (text(made, "topic"), number(made, "createdAt")));
    for (name, at) in made.chain(visits) {
        if !trim(name).is_empty() && !is_forgotten(learner, name, at) {
            names.push(trim(name));
            let last = met_at.entry(topic::key(name)).or_insert(at);
            *last = last.max(at);
        }
    }
    // These have no time. What was forgotten is not among them any more.
    names.extend(
        list(learner, "topicsExplored").iter().filter_map(Value::as_str).map(trim).filter(|name| !name.is_empty()),
    );
    let topics = topic::labels(names).into_iter().map(|(key, name)| {
        let mut shown = shown_of.remove(&key).unwrap_or_default();
        shown.sort_by(|left, right| right.at.total_cmp(&left.at));
        let last = shown.iter().map(|shown| shown.at).chain(met_at.get(&key).copied()).filter(|at| *at > 0.0);
        let last_at = last.max_by(f64::total_cmp);
        Topic { name: topic::title(name), key, shown, last_at }
    });
    let mut topics: Vec<_> = topics.collect();
    topics.sort_by(|left, right| {
        let last = |topic: &Topic| topic.last_at.unwrap_or_default();
        left.is_only_seen().cmp(&right.is_only_seen()).then(last(right).total_cmp(&last(left)))
    });
    topics
}
