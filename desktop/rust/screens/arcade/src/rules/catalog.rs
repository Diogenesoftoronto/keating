//! Every game that the arcade has, in one list: what it trains, how it plays, and what it needs from a lesson.

use super::{
    bookmoth,
    content::{Content, Skill},
    misprint,
    session::GameId,
    trace,
};

pub struct Info {
    pub id: GameId,
    pub name: &'static str,
    /// What the learner does, in one line.
    pub play: &'static str,
    pub trains: &'static [Skill],
    /// A usual session.
    pub minutes: &'static str,
    /// Shown before the first game, and from the card of a pause.
    pub rules: [&'static str; 3],
    /// What to ask Keating for when a lesson cannot feed the game yet.
    pub feed: &'static str,
}

pub const GAMES: [Info; 3] = [
    Info {
        id: GameId::Trace,
        name: "Trace",
        play: "Wire the steps in order before the pulse runs out of wire.",
        trains: &[Skill::Ordering],
        minutes: "1–3 min",
        rules: [
            "Pick the step that comes next to run the wire to it. The last step lights the lamp.",
            "The pulse follows your wire. If it meets a loose end, or you pick a wrong step, a fuse blows. Three fuses to a circuit.",
            "Some steps belong to another circuit, so leave them out. A circuit you miss comes round once more at the end.",
        ],
        feed: "Walk me through the main process in this topic as a numbered list of short steps, in the order they happen.",
    },
    Info {
        id: GameId::Misprint,
        name: "Misprint",
        play: "Strike the wrong lines before the press takes them.",
        trains: &[Skill::Discrimination],
        minutes: "2–3 min",
        rules: [
            "Lines from the lesson come off the press. Strike the ones that are wrong and leave the true ones alone.",
            "A misprint that goes under the roller costs a drop of ink, and so does a true line struck out. Five clean strikes win a drop back.",
            "On a page proof exactly one line is wrong. Find it.",
        ],
        feed: "Summarise what we have covered so far as six short, plain statements.",
    },
    Info {
        id: GameId::Bookmoth,
        name: "Bookmoth",
        play: "Put back the words a moth is eating. No clock, only turns.",
        trains: &[Skill::Recall, Skill::Transfer],
        minutes: "2–4 min",
        rules: [
            "Each bite is a line with its words missing. Put the right slip in the hole before the bite lands.",
            "Sure of a slip? Say so first: it shakes off twice the dust, and costs a page if you are wrong.",
            "Right answers earn sparks for the lamp, smoke and tape. Three in a row daze the moth for a turn.",
        ],
        feed: "List the key terms from this topic, each with a one-line meaning.",
    },
];

impl GameId {
    pub fn info(self) -> &'static Info {
        &GAMES[self as usize]
    }
}

/// What Keating sets in the chat, or what waits in Coming up.
pub struct Activity {
    pub name: &'static str,
    pub play: &'static str,
    pub minutes: &'static str,
    /// Asks Keating for one, as a draft that the learner can edit before sending.
    pub ask: &'static str,
}

pub const ACTIVITIES: [Activity; 3] = [
    Activity {
        name: "Quiz round",
        play: "Keating writes the questions, marks them and explains what you missed.",
        minutes: "3–5 min",
        ask: "Quiz me on the current topic, one question at a time.",
    },
    Activity {
        name: "Flashcard recall",
        play: "Say the answer, turn the card, rate yourself. Cards come back when they are due.",
        minutes: "1–5 min",
        ask: "Make flashcards to help me review the current topic.",
    },
    Activity {
        name: "Language practice",
        play: "Type, choose or say the phrase, in the language you are learning.",
        minutes: "3 min",
        ask: "Set me a short round of language practice on the phrases from this chat.",
    },
];

impl Skill {
    pub fn label(self) -> &'static str {
        match self {
            Self::Recall => "Recall",
            Self::Ordering => "Ordering",
            Self::Discrimination => "Telling apart",
            Self::Transfer => "Using it",
        }
    }
}

/// How much a lesson gives a game to work with, and what it would need when that is not enough.
#[derive(Clone, Debug, PartialEq)]
pub struct Fit {
    pub is_ready: bool,
    /// Sequences, statements or cards.
    pub count: usize,
    /// "3 sequences", for the list of the arcade.
    pub has: String,
    pub needs: &'static str,
}

pub fn fit(id: GameId, content: Option<&Content>) -> Fit {
    let count = content.map_or(0, |content| match id {
        GameId::Trace => content.sequences().count(),
        GameId::Misprint => misprint::prints(content).len() + content.faults().count(),
        GameId::Bookmoth => bookmoth::cards(content).len(),
    });
    let is_ready = content.is_some_and(|content| match id {
        GameId::Trace => trace::is_ready(content),
        GameId::Misprint => misprint::is_ready(content),
        GameId::Bookmoth => bookmoth::is_ready(content),
    });
    let (one, many, needs) = match id {
        GameId::Trace => ("sequence", "sequences", "Needs steps in an order: a process, a timeline or a method."),
        GameId::Misprint => {
            ("line to proofread", "lines to proofread", "Needs a few more plain statements to get wrong.")
        }
        GameId::Bookmoth => ("card", "cards", "Needs a few more terms or questions to make cards of."),
    };
    Fit { is_ready, count, has: format!("{count} {}", if count == 1 { one } else { many }), needs }
}
