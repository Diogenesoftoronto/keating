//! Keating's sounds. A screen that has something to announce says so, and this decides what, if anything, it sounds
//! like:
//!
//! ```
//! keating_sound::play("quiz.correct");
//! ```
//!
//! The names are those of the web app, and so are the recipes, the recordings, the levels and the rules about when it is
//! quiet (`docs/design/sound-identity.md`). It needs no window and no `cx`. Until [`start`] was called a cue does nothing,
//! so tests are silent, and on a computer without a sound device it stays that way. A sound never fails: with sound off,
//! nothing is lost, because a cue repeats something that the screen already says.

pub mod catalogue;
pub mod mixer;
pub mod player;
mod recipes;
pub mod recording;
mod speaker;

use std::{
    sync::{
        Mutex, PoisonError,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{Sender, channel},
    },
    time::Instant,
};

pub use keating_contracts::sound::{SoundCategory, SoundSettings};
use speaker::Command;

/// How this one time differs from the others.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Options {
    /// Scales the cue's own level, 0 to 1.
    pub intensity: f32,
    /// Where it comes from, -1 (left) to 1 (right).
    pub pan: f32,
    /// Semitones above or below the cue's own pitch, for runs that rise.
    pub pitch: f32,
}

impl Default for Options {
    fn default() -> Self {
        Self { intensity: 1.0, pan: 0.0, pitch: 0.0 }
    }
}

impl Options {
    pub fn intensity(intensity: f32) -> Self {
        Self { intensity, ..Self::default() }
    }

    pub fn pitch(pitch: f32) -> Self {
        Self { pitch, ..Self::default() }
    }

    pub fn pan(self, pan: f32) -> Self {
        Self { pan, ..self }
    }
}

static SPEAKER: Mutex<Option<Sender<Command>>> = Mutex::new(None);
static IS_TOUCHED: AtomicBool = AtomicBool::new(false);
static HOLDS: AtomicUsize = AtomicUsize::new(0);

fn send(command: Command) {
    if let Some(speaker) = &*SPEAKER.lock().unwrap_or_else(PoisonError::into_inner) {
        // It is only gone when the app ends.
        speaker.send(command).ok();
    }
}

/// Lets cues be heard. The app calls it once, when it starts.
pub fn start(settings: SoundSettings) {
    let (sender, commands) = channel();
    let thread = std::thread::Builder::new().name("sound".into());
    if thread.spawn(move || speaker::run(settings, &commands)).is_ok() {
        *SPEAKER.lock().unwrap_or_else(PoisonError::into_inner) = Some(sender);
    }
}

/// The learner has pressed something. Nothing plays before that.
pub fn touched() {
    IS_TOUCHED.store(true, Ordering::Relaxed);
}

/// Plays a cue: `play("quiz.correct")`. An event that the catalogue does not list falls back to a sound of its family, so
/// a new game can say `arcade.<game>.<event>` before anybody has thought about its sound.
pub fn play(id: &str) {
    play_with(id, Options::default());
}

pub fn play_with(id: &str, options: Options) {
    #[cfg(feature = "fake")]
    fake::note(id, options);
    if IS_TOUCHED.load(Ordering::Relaxed) {
        send(Command::Play(id.to_owned(), options, Instant::now()));
    }
}

/// Plays a cue because the learner pressed something to hear it. Only mute keeps it back.
pub fn preview(id: &str) {
    #[cfg(feature = "fake")]
    fake::note(id, Options::default());
    send(Command::Preview(id.to_owned(), Instant::now()));
}

/// Follows the learner's choices from now on.
pub fn configure(settings: SoundSettings) {
    send(Command::Configure(settings));
}

/// Keeps every sound back for as long as it lives, such as during a call. What is called for meanwhile is not played
/// later.
#[must_use = "the sounds come back when it is dropped"]
pub struct Hush(());

pub fn hush() -> Hush {
    if HOLDS.fetch_add(1, Ordering::Relaxed) == 0 {
        send(Command::Hold(true));
    }
    Hush(())
}

impl Drop for Hush {
    fn drop(&mut self) {
        if HOLDS.fetch_sub(1, Ordering::Relaxed) == 1 {
            send(Command::Hold(false));
        }
    }
}

/// The cue for how an answer went, from the credit it earned: 1 is right, 0 is wrong, anything between is partly there.
pub fn answer(credit: f64) -> &'static str {
    match credit {
        credit if credit >= 1.0 => "quiz.correct",
        credit if credit > 0.0 => "quiz.partial",
        _ => "quiz.wrong",
    }
}

/// The cue for the rating of a card, 0 (Again) to 3 (Easy).
pub fn grade(rating: u8) -> &'static str {
    ["flashcard.grade.again", "flashcard.grade.hard", "flashcard.grade.good", "flashcard.grade.easy"]
        [usize::from(rating.min(3))]
}

/// Listens in on the cues of a test.
#[cfg(feature = "fake")]
pub mod fake {
    use std::cell::RefCell;

    use crate::Options;

    thread_local! {
        static HEARD: RefCell<Vec<(String, Options)>> = const { RefCell::new(Vec::new()) };
    }

    pub(crate) fn note(id: &str, options: Options) {
        HEARD.with_borrow_mut(|heard| heard.push((id.to_owned(), options)));
    }

    /// The cues that this thread called for since the last time, with how they differed.
    pub fn heard_with() -> Vec<(String, Options)> {
        HEARD.take()
    }

    /// The names of the cues that this thread called for since the last time.
    pub fn heard() -> Vec<String> {
        heard_with().into_iter().map(|(id, _)| id).collect()
    }
}
