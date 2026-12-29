//! What Keating's web, mobile, terminal and desktop apps agree on. Pure rules:
//! no files, no network, no clock.
//!
//! Each module is the Rust version of a TypeScript one and is held to the same
//! recorded cases, in `desktop/contract/rules`.

pub mod message;
pub mod model;
pub mod number;
pub mod srs;
pub mod time;
