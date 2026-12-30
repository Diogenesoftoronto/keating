//! What Keating's web, mobile, terminal and desktop apps agree on. Pure rules:
//! no files, no network, no clock.
//!
//! Each module is the Rust version of a TypeScript one and is held to the same
//! recorded cases, in `desktop/contract/rules`.

pub mod activity;
pub mod attachment_text;
pub mod chat_home;
pub mod code_help;
pub mod course;
pub mod document;
mod fields;
pub mod first_run;
pub mod help;
pub mod interactive;
pub mod json;
pub mod learner_response;
pub mod learning;
pub mod message;
pub mod model;
pub mod number;
pub mod openui;
pub mod page;
pub mod paper;
pub mod passage_quote;
pub mod profile;
pub mod pursuit;
pub mod question;
pub mod quote_draft;
pub mod review_notice;
pub mod scale;
pub mod session;
pub mod session_list;
pub mod sound;
pub mod srs;
pub mod text;
pub mod time;
pub mod topic;
pub mod ui_settings;
