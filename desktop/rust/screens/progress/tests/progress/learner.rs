//! Somebody who has studied for some weeks.

use keating_contracts::{session::Session, time};
use keating_frame::stage::Theatre;
use serde_json::{Value, json};

use crate::{DAY, NOW};

const HOUR: i64 = 3_600_000;

/// Days ago, title, first words, exchanges, model.
type Studied = (i64, &'static str, &'static str, i64, usize);

const CLAUDE: usize = 0;
const GEMINI: usize = 1;
const OWN: usize = 2;
const MODELS: [(&str, &str, &str, f64); 3] = [
    ("anthropic", "claude-sonnet-5", "Claude Sonnet 5", 0.021),
    ("google", "gemini-3.1-flash", "Gemini 3.1 Flash", 0.0016),
    ("ollama", "qwen3:8b", "Qwen3 8B on this computer", 0.0),
];

const LESSONS: [Studied; 14] = [
    (0, "Why tides come twice a day", "Why are there two high waters a day? I expected one.", 6, CLAUDE),
    (0, "Reading a tide table", "Can you teach me to read a tide table? I have one for my harbour.", 3, GEMINI),
    (1, "Bayes at the doctor's", "A test is right 99 times in 100. Why is a positive one often wrong?", 9, CLAUDE),
    (3, "Knots for a small boat", "Show me the bowline step by step.", 4, OWN),
    (4, "The French Revolution, 1789 to 1794", "What happened between the oath and the terror?", 7, CLAUDE),
    (4, "Cooking rice", "How much water does rice need?", 2, OWN),
    (8, "Derivatives as slopes", "What does a derivative tell me about a hill?", 12, CLAUDE),
    (9, "Photosynthesis", "Where does the wood of a tree come from?", 5, GEMINI),
    (13, "Borrowing in Rust", "Why can I not change a value while something borrows it?", 11, CLAUDE),
    (15, "Spanish past tenses", "When do I say fui and when iba?", 8, GEMINI),
    (22, "Slack water", "When does the water stand still?", 3, CLAUDE),
    (29, "Sourdough", "Why does my bread not rise?", 4, OWN),
    (47, "Vectors", "What is a vector good for?", 6, CLAUDE),
    (400, "How to learn", "How often should I repeat something?", 3, GEMINI),
];

pub fn lesson(index: usize) -> String {
    format!("lesson-{index}")
}

fn session(index: usize, (days, title, first, exchanges, model): Studied) -> Session {
    let (provider, id, name, price) = MODELS[model];
    let end = NOW - days * DAY - index as i64 * HOUR / 2;
    let mut messages = Vec::new();
    for exchange in 0..exchanges {
        let at = end - (exchanges - exchange) * HOUR / 20;
        let (input, output) = (900 + exchange * 640, 260 + exchange * 35);
        let asked = if exchange == 0 { first } else { "And what follows from that?" };
        messages.push(json!({ "role": "user", "content": [{ "type": "text", "text": asked }], "timestamp": at }));
        messages.push(json!({
            "role": "assistant", "content": [{ "type": "text", "text": "Let us look at one case first." }],
            "provider": provider, "model": id, "stopReason": "stop", "timestamp": at + 20_000,
            "usage": { "input": input, "output": output, "cacheRead": 0, "cacheWrite": 0, "totalTokens": input + output,
                "cost": { "input": price / 2.0, "output": price / 2.0, "cacheRead": 0, "cacheWrite": 0, "total": price } },
        }));
    }
    let session = json!({
        "id": lesson(index), "title": title, "aiGeneratedTitle": true, "thinkingLevel": "low",
        "model": { "provider": provider, "id": id, "name": name, "api": "any" },
        "createdAt": time::format(end - HOUR), "lastModified": time::format(end), "messages": messages,
    });
    serde_json::from_value(session).unwrap()
}

pub fn sessions() -> Vec<Session> {
    LESSONS.into_iter().enumerate().map(|(index, studied)| session(index, studied)).collect()
}

fn put(theatre: &Theatre, kind: &str, records: impl IntoIterator<Item = Value>) {
    for (index, mut record) in records.into_iter().enumerate() {
        let id = format!("{kind}-{index}");
        record["id"] = json!(id);
        theatre.memory.set(&format!("keating-db/{kind}"), &id, record);
    }
}

/// What lessons made, what the learner said, and when they studied what.
pub fn records(theatre: &Theatre) {
    let made = |topics: &[&str]| {
        topics.iter().map(|topic| json!({ "topic": topic, "createdAt": NOW - 5 * DAY })).collect::<Vec<_>>()
    };
    put(
        theatre,
        "lesson-plans",
        made(&["Tides", "Bayes' theorem", "Derivatives", "Rust ownership", "French Revolution", "Photosynthesis"]),
    );
    put(theatre, "lesson-maps", made(&["Tides", "Derivatives", "Spanish past tense vocabulary"]));
    put(theatre, "animations", made(&["Derivatives", "Tides"]));
    put(theatre, "verifications", made(&["Bayes' theorem", "Vector geometry"]));
    let remark = |signal: &str, topic: &str, days: i64, lesson_index: usize, evidence: Option<&str>| {
        let mut remark = json!({ "signal": signal, "topic": topic, "source": "explicit",
            "createdAt": NOW - days * DAY, "sessionId": lesson(lesson_index) });
        if let Some(evidence) = evidence {
            remark["evidence"] = json!(evidence);
        }
        remark
    };
    let remarks = [
        remark("thumbs-up", "Tides", 0, 0, Some("The picture with two bulges made it clear.")),
        remark("thumbs-up", "Bayes' theorem", 1, 2, None),
        remark("thumbs-up", "Derivatives", 8, 6, None),
        remark("thumbs-up", "Rust ownership", 13, 8, None),
        remark("confused", "Bayes' theorem", 1, 2, Some("I lost the thread at the second table.")),
        remark("confused", "Rust ownership", 13, 8, None),
        remark("thumbs-down", "Slack water", 22, 10, Some("Too long.")),
    ];
    put(theatre, "feedback", remarks);
    let studied =
        [(8, 1, 6, "Derivatives"), (4, 2, 4, "French Revolution"), (1, 3, 2, "Bayes' theorem"), (0, 2, 0, "Tides")];
    let mut sessions: Vec<_> = studied
        .iter()
        .map(|(days, hours, index, topic)| {
            let start = NOW - days * DAY - 4 * HOUR;
            json!({ "id": lesson(*index), "startedAt": start, "endedAt": start + hours * HOUR, "topicsCovered": [topic, "Practice"] })
        })
        .collect();
    sessions.push(json!({ "startedAt": NOW - 2 * DAY, "topicsCovered": ["Spanish past tenses"] }));
    theatre.memory.set(
        "keating-db/learner-state",
        "learner-state",
        json!({ "id": "learner-state", "sessions": sessions }),
    );
}

/// Quizzes, answers and flashcards: some alone, some with help, some where nobody wrote it down.
pub fn answers(theatre: &Theatre) {
    let at = |days: i64| NOW - days * DAY;
    let quiz = |topic: &str, right: u64, of: u64, days: i64, index: usize| {
        json!({ "topic": topic, "title": topic, "score": right, "totalQuestions": of, "createdAt": at(days),
            "sessionId": lesson(index) })
    };
    let waiting = json!({ "topic": "French Revolution", "score": 0, "totalQuestions": 0, "createdAt": at(4),
        "sessionId": lesson(4), "pendingGradeQuestionIds": ["1", "2"] });
    let quizzes = [
        quiz("Derivatives", 3, 4, 8, 6),
        quiz("Derivatives", 2, 4, 9, 6),
        quiz("Rust ownership", 5, 5, 13, 8),
        waiting,
    ];
    put(theatre, "quiz-results", quizzes);
    let check = |topic: &str, asked: &str, answered: &str, score: Option<f64>, days: i64, more: Value| {
        let mut check = json!({ "topic": topic, "question": asked, "answer": answered, "createdAt": at(days),
            "grading": if score.is_some() { "auto" } else { "pending" } });
        if let Some(score) = score {
            check["score"] = json!(score);
        }
        check.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        check
    };
    let in_lesson = |index: usize| json!({ "sessionId": lesson(index), "source": { "documentId": "d" } });
    let paper = "Attention Is All You Need";
    let checks = [
        check(
            "Tides",
            "Why are there two high waters a day?",
            "Because the Moon goes round twice.",
            Some(0.0),
            0,
            in_lesson(0),
        ),
        check(
            "Tides",
            "How long is it from one high water to the next?",
            "About 12 hours and 25 minutes.",
            Some(1.0),
            0,
            in_lesson(0),
        ),
        check("Tides", "What is slack water?", "The time when the stream stands still.", None, 0, in_lesson(0)),
        check(
            paper,
            "What does the softmax do here?",
            "It turns the scores into shares that add up to one.",
            Some(1.0),
            2,
            json!({ "grading": "model" }),
        ),
        check(
            paper,
            "Why are the scores divided by the root of the size?",
            "So that they stay small.",
            Some(0.5),
            2,
            json!({ "grading": "model", "assisted": true }),
        ),
        check(paper, "How many heads are there?", "8", Some(1.0), 3, json!({})),
        check(paper, "What replaces recurrence?", "Convolution", Some(0.0), 3, json!({})),
        check(
            "Acme/harbour",
            "Which file reads the tide table?",
            "src/table.ts",
            Some(1.0),
            5,
            json!({ "assisted": true }),
        ),
    ];
    put(theatre, "question-checks", checks);
    let review = |topic: &str, rating: u8, gap: f64, days: i64| {
        json!({ "topic": topic, "deckId": "deck", "cardId": "card", "rating": rating, "previousIntervalDays": gap,
            "nextIntervalDays": gap * 2.0, "createdAt": at(days) })
    };
    let words = "Spanish past tenses";
    let reviews =
        [review(words, 2, 6.0, 1), review(words, 2, 4.0, 1), review(words, 0, 12.0, 1), review(words, 3, 0.0, 15)];
    put(theatre, "card-reviews", reviews);
}

/// The recorded attempts to teach better, as if they had been made with the instructions that the tutor has now. Every
/// name of a revision comes from its content, so new ones take the place of the old ones wherever they stand.
pub fn tried(theatre: &mut Theatre) {
    use keating_contracts::learning::evolution::digest;
    use keating_frame::ActiveKeating as _;

    let usual = theatre.studio.cx.update(|cx| keating_tutor::prompt::usual(cx.keating().store.settings()));
    let recorded = include_str!("../../../../../contract/teaching-evolution.json");
    let mut records = serde_json::from_str::<Value>(recorded).unwrap()["records"].take();
    let mut names: Vec<(String, String)> = Vec::new();
    let renamed = |names: &[(String, String)], text: String| {
        let hash = |name: &str| name["sha256:".len()..].to_owned();
        names.iter().fold(text, |text, (old, new)| text.replace(&hash(old), &hash(new)))
    };
    loop {
        let known = |id: &Value| id.is_null() || names.iter().any(|(old, _)| id == old);
        let revisions = records.as_object().unwrap().iter().filter(|(key, _)| key.starts_with("revisions/"));
        let mut next = revisions.map(|(_, revision)| revision);
        let Some(next) = next.find(|revision| !known(&revision["id"]) && known(&revision["parentId"])) else { break };
        let parent = names.iter().find(|(old, _)| next["parentId"] == **old).map(|(_, new)| new);
        // The rules name the conversations that they come from, and those the revision that they were held with.
        let skills: Value = serde_json::from_str(&renamed(&names, next["skills"].to_string())).unwrap();
        let content = json!({ "schemaVersion": 1, "parentId": parent, "basePrompt": usual, "skills": skills });
        names.push((next["id"].as_str().unwrap().to_owned(), digest(&content)));
    }
    let old_base = json!("You are a tutor.\n\nAsk before you explain.").to_string();
    let text = records.to_string().replace(&old_base, &json!(usual).to_string());
    records = serde_json::from_str(&renamed(&names, text)).unwrap();
    for (key, value) in records.as_object().unwrap() {
        theatre.memory.set("keating-teaching-evolution/records", key, json!({ "id": key, "value": value }));
    }
}

/// What earlier versions of Keating tried.
pub fn older_runs(theatre: &Theatre) {
    let policy = |asks: f64, exercises: u64| {
        json!({ "name": "gentle", "analogyDensity": 0.4, "socraticRatio": asks, "formalism": 0.3, "retrievalPractice": 0.5,
            "exerciseCount": exercises, "diagramBias": 0.2, "reflectionBias": 0.4, "interdisciplinaryBias": 0.1,
            "challengeRate": 0.35 })
        .to_string()
    };
    let run = |topic: Option<&str>, score: f64, policy: String, days: i64| {
        let mut run = json!({ "bestScore": score, "policy": policy, "report": "# Evolution\n\nThe best of eight.",
            "createdAt": NOW - days * DAY });
        if let Some(topic) = topic {
            run["topic"] = json!(topic);
        }
        run
    };
    put(
        theatre,
        "evolutions",
        [run(None, 61.2, policy(0.6, 3), 80), run(Some("Derivatives"), 64.75, policy(0.75, 4), 61)],
    );
    put(theatre, "benchmarks", [json!({ "score": 58.4, "report": "", "createdAt": NOW - 81 * DAY })]);
    put(theatre, "improvements", [json!({ "accepted": true }), json!({ "accepted": false })]);
    put(
        theatre,
        "prompt-evolutions",
        [json!({ "promptName": "learn", "bestScore": 62, "bestPrompt": "Teach.",
        "report": "# Prompt\n\nShorter.", "createdAt": NOW - 90 * DAY })],
    );
}
