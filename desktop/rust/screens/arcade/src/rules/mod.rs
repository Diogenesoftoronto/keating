//! What the games do, without a screen: the Rust version of `web/src/keating/arcade`, which is the specification. A
//! state goes in with what the learner did, and the next one comes out. Nothing here reads a clock or draws. The tests
//! hold every game to sessions that were recorded from the TypeScript, move by move.

pub mod bookmoth;
pub mod catalog;
pub mod content;
pub mod deck;
pub mod marks;
pub mod memory;
pub mod misprint;
pub mod recommend;
pub mod record;
pub mod rng;
pub mod session;
pub mod trace;
