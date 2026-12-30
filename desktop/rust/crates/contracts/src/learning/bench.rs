//! What a learner's own lessons hold about the models that taught them, and whether two models can be told apart.
//! The rules of `web/src/keating/bench-stats.ts`, of `answeredCards` in `quiz-evidence.ts`, and of the page
//! `web/src/pages/KeatingBench.tsx`.
//!
//! This counts records. It says nothing about which model teaches better, because no two models had the same
//! questions, and it gives no place to a model with too few of them.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{list, profile::quiz_score, text, words, words::Signal};
use crate::{
    message::{Message, Role},
    session::{self, Session},
    text::compare_names,
};

/// So many graded quizzes and answers a model needs before it is compared with another.
pub const ENOUGH: usize = 20;

/// An average, and the range that it lies in with a certainty of 95%.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Interval {
    #[serde(serialize_with = "crate::number::write")]
    pub mean: f64,
    #[serde(serialize_with = "crate::number::write")]
    pub low: f64,
    #[serde(serialize_with = "crate::number::write")]
    pub high: f64,
    pub n: usize,
}

impl Interval {
    /// From the observed spread of values between two bounds. With fewer than two values nothing is known about the
    /// spread, so the range is everything that is possible.
    pub fn of(values: &[f64], (least, most): (f64, f64)) -> Self {
        let values: Vec<_> = values.iter().copied().filter(|value| value.is_finite()).collect();
        let n = values.len();
        let count = n as f64;
        let mean = if n == 0 { 0.0 } else { values.iter().sum::<f64>() / count };
        if n < 2 {
            return Self { mean, low: least, high: most, n };
        }
        let variance = values.iter().map(|value| (value - mean).powi(2)).sum::<f64>() / (count - 1.0);
        // A few equal values are a small sample and no certainty. One that differs would give this spread.
        let floor = (most - least) / (2.0 * count.sqrt());
        let half = 1.96 * variance.sqrt().max(floor) / count.sqrt();
        Self { mean, low: least.max(mean - half), high: most.min(mean + half), n }
    }

    pub fn overlaps(&self, other: &Self) -> bool {
        self.low <= other.high && other.low <= self.high
    }
}

/// What a model is placed by.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Score {
    pub key: String,
    #[serde(serialize_with = "crate::number::write")]
    pub score: f64,
    pub interval: Interval,
    /// On how many graded things the score rests.
    pub signals: usize,
}

/// The place of a model, when it has enough to be placed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub rank: Option<usize>,
    /// The best placed model that this one cannot be told apart from.
    pub tied_with_rank: Option<usize>,
    /// How many graded things are missing.
    pub signals_needed: usize,
}

/// Places the models that have enough, the best first. The others come after them, those with the most first.
pub fn rank(mut rows: Vec<Score>, enough: usize) -> Vec<(Score, Place)> {
    rows.sort_by(|left, right| {
        let is_waiting = |row: &Score| row.signals < enough;
        let by_score = || right.score.total_cmp(&left.score);
        let by_signals = || right.signals.cmp(&left.signals);
        let first = if is_waiting(left) && is_waiting(right) {
            by_signals().then_with(by_score)
        } else {
            by_score().then_with(by_signals)
        };
        is_waiting(left).cmp(&is_waiting(right)).then(first).then_with(|| compare_names(&left.key, &right.key))
    });
    let place = |index: usize, row: &Score| {
        if row.signals < enough {
            return Place { signals_needed: enough - row.signals, ..Place::default() };
        }
        let above = rows[..index].iter().position(|other| other.interval.overlaps(&row.interval));
        Place { rank: Some(index + 1), tied_with_rank: above.map(|above| above + 1), signals_needed: 0 }
    };
    let places: Vec<_> = rows.iter().enumerate().map(|(index, row)| place(index, row)).collect();
    rows.into_iter().zip(places).collect()
}

/// What the places show and what they do not, in one or two sentences.
pub fn describe(places: &[Place], enough: usize) -> String {
    let placed = places.iter().filter(|place| place.rank.is_some()).count();
    let tied = places.iter().filter(|place| place.tied_with_rank == Some(1)).count();
    match placed {
        _ if places.is_empty() => "No sessions in this view yet.".to_owned(),
        0 => format!(
            "No model has enough evidence to be ranked yet. A model is ranked once it has {enough} graded checks."
        ),
        1 => "One model has enough evidence to be scored. Ranking needs a second one to compare it with.".to_owned(),
        _ if tied == 0 => "The first-placed model is ahead by more than the uncertainty in its score.".to_owned(),
        _ if tied == placed - 1 => {
            format!("All {placed} ranked models overlap: the current evidence cannot separate them.")
        }
        _ => format!("The top {} models overlap: the current evidence cannot separate them.", tied + 1),
    }
}

/// The answers on the cards of lessons, as finished quizzes: one for each time that somebody handed in a card. Answers
/// without a mark are left out.
pub fn answered_cards(checks: &[Value]) -> Vec<Value> {
    let mut places: HashMap<String, usize> = HashMap::new();
    let mut cards: Vec<Value> = Vec::new();
    for check in checks {
        let Some(score) = check["score"].as_f64() else { continue };
        let at = &check["createdAt"];
        let id = match &check["source"] {
            Value::Null => text(check, "id").to_owned(),
            source => format!("{}:{}:{at}", text(source, "documentId"), text(source, "nodeId")),
        };
        if let Some(place) = places.get(&id) {
            let card = &mut cards[*place];
            card["score"] = crate::json::number(card["score"].as_f64().unwrap_or_default() + score);
            card["totalQuestions"] = json!(card["totalQuestions"].as_u64().unwrap_or_default() + 1);
            continue;
        }
        let mut card = json!({
            "id": id, "topic": check["topic"], "createdAt": at, "score": check["score"], "totalQuestions": 1,
        });
        if let Some(lesson) = check.get("sessionId") {
            card["sessionId"] = lesson.clone();
        }
        places.insert(id, cards.len());
        cards.push(card);
    }
    cards
}

/// How often something was said, and when it was said last.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub struct Reactions {
    pub thumbs_up: usize,
    pub thumbs_down: usize,
    pub confused: usize,
    pub latest: Option<f64>,
}

impl Reactions {
    fn add(&mut self, signal: Signal, at: Option<f64>) {
        *match signal {
            Signal::ThumbsUp => &mut self.thumbs_up,
            Signal::ThumbsDown => &mut self.thumbs_down,
            Signal::Confused => &mut self.confused,
        } += 1;
        self.latest = [self.latest, at].into_iter().flatten().max_by(f64::total_cmp);
    }

    pub fn count(&self) -> usize {
        self.thumbs_up + self.thumbs_down + self.confused
    }
}

/// A sentence of the learner that sounds like a reaction to the answer before it.
#[derive(Debug, Clone, PartialEq)]
pub struct Remark {
    /// The lesson, and its title.
    pub lesson: String,
    pub title: String,
    pub signal: Signal,
    pub text: String,
    pub at: Option<f64>,
}

/// What this page needs of a lesson. The conversation itself can be put away after it.
#[derive(Debug, Clone, PartialEq)]
pub struct Lesson {
    pub id: String,
    pub created_at: String,
    /// The model that the lesson was set to last.
    pub provider: String,
    pub model: String,
    pub name: String,
    /// Another model answered in it as well.
    pub is_mixed: bool,
    pub turns: usize,
    pub tokens: u64,
    pub cost: f64,
    pub remarks: Vec<Remark>,
}

impl Lesson {
    pub fn read(session: &Session) -> Self {
        let model = session.get("model");
        let named = |field: &str| model[field].as_str().filter(|name| !name.is_empty());
        let id = named("id").unwrap_or("unlabeled-model");
        let messages = session.messages();
        let asked = || messages.iter().filter(|message| message.role() == Role::User);
        let provider = named("provider").unwrap_or("unknown");
        let mut answered = messages.iter().filter(|message| message.role() == Role::Assistant).map(Message::model);
        let is_mixed = answered.any(|by| !by.1.is_empty() && by != (provider, id));
        let remark = |message: &Message| {
            let text = words::of_message(message);
            Some(Remark {
                lesson: session.id().to_owned(),
                title: session.title().to_owned(),
                signal: words::signal(&text)?,
                text,
                at: message.timestamp().map(|at| at as f64),
            })
        };
        let usage = session::usage(messages);
        let tokens = if usage.total_tokens > 0 { usage.total_tokens } else { usage.input.saturating_add(usage.output) };
        Self {
            id: session.id().to_owned(),
            created_at: session.created_at().to_owned(),
            provider: provider.to_owned(),
            model: id.to_owned(),
            name: named("name").or(named("id")).unwrap_or("Unlabeled model").to_owned(),
            is_mixed,
            turns: asked().count(),
            tokens,
            cost: usage.cost.total,
            remarks: asked().filter_map(remark).collect(),
        }
    }
}

/// A graded quiz or card.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Check {
    /// The part of its answers that was right, from 0 to 1.
    #[serde(serialize_with = "crate::number::write")]
    pub share: f64,
    #[serde(serialize_with = "crate::number::write")]
    pub at: f64,
}

/// What the lessons of one model hold.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub key: String,
    pub name: String,
    pub provider: String,
    pub sessions: usize,
    /// Lessons in which another model answered as well.
    pub mixed_sessions: usize,
    pub turns: usize,
    pub tokens: u64,
    #[serde(serialize_with = "crate::number::write")]
    pub cost: f64,
    pub latest_at: String,
    pub checks: Vec<Check>,
    /// Those that say themselves that the learner had help. The others say nothing about it.
    pub with_help: usize,
    /// What the learner pressed, and remarks that sound like a reaction.
    pub ratings: Reactions,
    pub remarks: Reactions,
    /// The average of the checks, from 0 to 100. Nothing before the first.
    pub right: Option<f64>,
    /// Where the average lies. Nothing for a model without a place.
    pub interval: Option<Interval>,
    #[serde(flatten)]
    pub place: Place,
}

impl Model {
    fn new(key: String, lesson: &Lesson) -> Self {
        Self {
            key,
            name: lesson.name.clone(),
            provider: lesson.provider.clone(),
            sessions: 0,
            mixed_sessions: 0,
            turns: 0,
            tokens: 0,
            cost: 0.0,
            latest_at: lesson.created_at.clone(),
            checks: Vec::new(),
            with_help: 0,
            ratings: Reactions::default(),
            remarks: Reactions::default(),
            right: None,
            interval: None,
            place: Place::default(),
        }
    }

    fn add(&mut self, lesson: &Lesson) {
        self.sessions += 1;
        self.mixed_sessions += usize::from(lesson.is_mixed);
        self.turns += lesson.turns;
        self.tokens = self.tokens.saturating_add(lesson.tokens);
        self.cost += lesson.cost;
        if lesson.created_at > self.latest_at {
            self.latest_at.clone_from(&lesson.created_at);
        }
        lesson.remarks.iter().for_each(|remark| self.remarks.add(remark.signal, remark.at));
    }
}

/// The records that lessons left beside their conversations.
#[derive(Debug, Clone, Copy, Default)]
pub struct Records<'a> {
    pub quizzes: &'a [Value],
    pub checks: &'a [Value],
    /// What `learner-state` keeps as the history of remarks.
    pub feedback: &'a [Value],
}

/// Every model that taught, in the order of their places.
pub fn models(lessons: &[Lesson], records: Records) -> Vec<Model> {
    let mut models: Vec<Model> = Vec::new();
    let mut of_lesson: HashMap<&str, usize> = HashMap::new();
    for lesson in lessons {
        let key = format!("{}:{}", lesson.provider, lesson.model);
        let place = models.iter().position(|model| model.key == key).unwrap_or(models.len());
        if place == models.len() {
            models.push(Model::new(key, lesson));
        }
        models[place].add(lesson);
        of_lesson.insert(&lesson.id, place);
    }
    // A record belongs to the model of its lesson. One without a lesson is left out, and not given to somebody.
    let model_of = |record: &Value| record["sessionId"].as_str().and_then(|id| of_lesson.get(id)).copied();
    // The answers to a quiz are kept one by one as well. The quiz has them already.
    let known: HashSet<&str> = records.quizzes.iter().map(|quiz| text(quiz, "id")).collect();
    let is_part = |check: &Value| check["quiz"]["resultId"].as_str().is_some_and(|id| known.contains(id));
    let checks: Vec<Value> = records.checks.iter().filter(|check| !is_part(check)).cloned().collect();
    for record in records.quizzes.iter().chain(&answered_cards(&checks)) {
        if let (Some(share), Some(place)) = (quiz_score(record), model_of(record)) {
            models[place].checks.push(Check { share, at: super::number(record, "createdAt") });
        }
    }
    for check in checks.iter().filter(|check| check["assisted"] == true && check["score"].is_number()) {
        if let Some(place) = model_of(check) {
            models[place].with_help += 1;
        }
    }
    for entry in records.feedback.iter().filter(|entry| text(entry, "source") != "turn-analysis") {
        if let (Ok(signal), Some(place)) = (Signal::deserialize(&entry["signal"]), model_of(entry)) {
            models[place].ratings.add(signal, entry["createdAt"].as_f64());
        }
    }
    let scores = models.iter().map(|model| {
        let shares: Vec<_> = model.checks.iter().map(|check| check.share * 100.0).collect();
        let interval = Interval::of(&shares, (0.0, 100.0));
        Score { key: model.key.clone(), score: interval.mean, interval, signals: shares.len() }
    });
    let placed = rank(scores.collect(), ENOUGH).into_iter().filter_map(|(score, place)| {
        let at = models.iter().position(|model| model.key == score.key)?;
        let model = models.swap_remove(at);
        let right = (score.signals > 0).then_some(score.score);
        Some(Model { right, interval: place.rank.map(|_| score.interval), place, ..model })
    });
    placed.collect()
}

/// What the learner pressed under answers, as `learner-state` keeps it.
pub fn feedback(learner: &Value) -> &[Value] {
    list(learner, "feedbackHistory")
}
