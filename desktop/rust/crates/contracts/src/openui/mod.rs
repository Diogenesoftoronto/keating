//! The activities in a tutor's reply. The tutor writes them in a small language
//! between two fences, or as JSON:
//!
//! ````text
//! ```openui lifecycle=resumable id=tides
//! root = LearningSurface([check], "Tides")
//! check = Question([{question: "What pulls the water?", type: "text"}])
//! ```
//! ````

mod compile;
mod counting;
mod language;
mod reply;
pub mod segments;
pub mod shown;
pub mod tags;

pub use compile::{LocalClock, Settings, compile};
pub use language::{Problem, ProblemKind};
pub use reply::{ARRIVING, Activity, NOT_SHOWN, Part, Reply, State, from_json};
pub use segments::{Block, Form, Header, Retention, Scope, Segment, prose, split};
