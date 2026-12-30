//! The conversation with the tutor, as a view: what was said, the activities in
//! it, and where the learner writes.
//!
//! [`Chat::new`] is the ordinary lesson. [`Chat::beside`] stands beside
//! something that a screen shows, such as a paper or a repository:
//!
//! ```ignore
//! let subject = Subject {
//!     about: "paper:arxiv:2201.11903".into(),  // the web app's own name for its chats
//!     name: paper.title.clone(),
//!     place: Place::new("papers", "arxiv/2201.11903"),
//!     tutor: Arc::new(PaperTutor { .. }),      // its part of the prompt, and its tools
//!     citations: Some(Rc::new(Pages { .. })),  // [p. 4] becomes a link that opens page 4
//! };
//! let chat = cx.new(|cx| Chat::beside(subject, welcome, lesson, window, cx));
//! cx.subscribe_in(&chat, window, |screen, chat, event, window, cx| match event {
//!     ChatEvent::Reveal(quote) => screen.show(quote, cx),
//!     _ => {}
//! })
//! .detach();
//! ```
//!
//! `lesson` is the second half of `keating_frame::place::split(detail)`: the
//! list of lessons leads here with it. The screen draws `chat.clone()` in a pane
//! under a head of its own, with [`Chat::others`] in it for the other chats
//! about the same thing. From the page it asks with [`Chat::ask`], and hands
//! over a passage or some lines with [`Chat::quote`].
//!
//! [`Connect`] asks who should answer, and says who does from now on. A lesson
//! shows it by itself when nobody can.
//!
//! The tutor's tools run beside the window, on Tokio. One that shows something
//! sends that to the screen through a channel, and the screen reads it in a task
//! of its own (`cx.spawn`).

mod chat;
mod composer;
mod connect;
mod plan_change;
mod transcript;
mod welcome;

pub use chat::{Chat, ChatEvent, Way, Ways};
pub use connect::{Connect, ConnectEvent};
pub use welcome::{Starter, Welcome, starters_about};
