//! The activities in a tutor's reply. The tutor writes them in a small language
//! between two fences, or as JSON:
//!
//! ````text
//! ```openui lifecycle=resumable id=tides
//! root = LearningSurface([check], "Tides")
//! check = Question([{question: "What pulls the water?", type: "text"}])
//! ```
//! ````

pub mod segments;
pub mod shown;
pub mod tags;

pub use segments::{Block, Form, Header, Retention, Scope, Segment, prose, split};
