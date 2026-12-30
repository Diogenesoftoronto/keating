//! What the arcade keeps between sessions, as the web app keeps it on a device: the best score of each game and the
//! level to pick up from, how the learner did on each kind of question, and whether games run against the clock. They
//! are conveniences and never evidence of learning. That is in the learner's record, and losing these only means
//! starting from the usual level again.

use std::collections::{BTreeMap, HashMap};

use keating_store::settings::Settings;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::session::{Check, Difficulty, GameId, Summary};

const GAMES: &str = "keating:arcade";
const MASTERY: &str = "keating:recess-mastery";
const CLOCK: &str = "keating:arcade-clock";
/// The web app keeps these for each account. This computer is one of them.
const SCOPE: &str = "device";
const FIRST_LEVEL: u8 = 2;
/// A new session counts fully, and older ones fade by half every two weeks.
const HALF_LIFE_MS: f64 = 14.0 * 24.0 * 60.0 * 60.0 * 1000.0;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Played {
    pub best: u32,
    pub level: u8,
    pub plays: u32,
    pub at: i64,
}

pub type Memory = HashMap<GameId, Played>;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Done {
    pub right: f64,
    pub missed: f64,
    pub at: f64,
}

/// By kind of question.
pub type Mastery = BTreeMap<String, Done>;

/// Everything under this name, and what this computer has of it.
fn all(settings: &Settings, name: &str) -> (Map<String, Value>, Map<String, Value>) {
    let mut all: Map<String, Value> = settings.get(name).unwrap_or_default();
    let mine = match all.remove(SCOPE) {
        Some(Value::Object(mine)) => mine,
        _ => Map::new(),
    };
    (all, mine)
}

fn keep(settings: &Settings, name: &str, mut all: Map<String, Value>, mine: Map<String, Value>) {
    all.insert(SCOPE.into(), mine.into());
    // A convenience: when it cannot be written, the window says so already.
    drop(settings.set(name, &all));
}

pub fn read(settings: &Settings) -> Memory {
    let (_, mine) = all(settings, GAMES);
    GameId::ALL.into_iter().filter_map(|id| Some((id, Played::deserialize(mine.get(id.key())?).ok()?))).collect()
}

/// Keeps a finished session, and gives back the best score with whether this session beat one. A session that was left
/// early still counts as played, but sets no best score.
pub fn remember(settings: &Settings, summary: &Summary, now: i64) -> (u32, bool) {
    let old = read(settings).get(&summary.game).copied();
    let before = old.map_or(0, |old| old.best);
    let best = if summary.quit { before } else { before.max(summary.score) };
    let level = Difficulty::new(summary.level).level;
    let (all, mut mine) = all(settings, GAMES);
    let played = Played { best, level, plays: old.map_or(0, |old| old.plays) + 1, at: now };
    mine.insert(summary.game.key().into(), json!(played));
    keep(settings, GAMES, all, mine);
    (best, best > before && before > 0)
}

/// One below where the last session ended, so that each one opens with something that goes well.
pub fn opening_level(memory: &Memory, game: GameId) -> u8 {
    memory.get(&game).map_or(FIRST_LEVEL, |last| Difficulty::new(last.level.saturating_sub(1)).level)
}

pub fn read_mastery(settings: &Settings, now: i64) -> Mastery {
    let (_, mine) = all(settings, MASTERY);
    let faded = |record: Done| {
        let share = 0.5_f64.powf((now as f64 - record.at).max(0.0) / HALF_LIFE_MS);
        Done { right: record.right * share, missed: record.missed * share, at: now as f64 }
    };
    mine.iter().filter_map(|(kind, record)| Some((kind.clone(), faded(Done::deserialize(record).ok()?)))).collect()
}

/// Adds the answers of a session, by kind. Running out of time counts as a miss: the learner did not have it in time.
pub fn add_to_mastery(settings: &Settings, checks: &[Check], now: i64) {
    let mut mastery = read_mastery(settings, now);
    for check in checks {
        let Some(kind) = &check.kind else { continue };
        let record = mastery.entry(kind.clone()).or_insert(Done { right: 0.0, missed: 0.0, at: now as f64 });
        *if check.ok { &mut record.right } else { &mut record.missed } += 1.0;
    }
    let (all, _) = all(settings, MASTERY);
    keep(settings, MASTERY, all, mastery.into_iter().map(|(kind, record)| (kind, json!(record))).collect());
}

/// Whether games run against the clock. They do until the learner takes it off.
pub fn has_clock(settings: &Settings) -> bool {
    settings.text(CLOCK).as_deref() != Some("off")
}

pub fn keep_clock(settings: &Settings, is_on: bool) {
    drop(if is_on { settings.remove(CLOCK) } else { settings.set_text(CLOCK, "off") });
}
