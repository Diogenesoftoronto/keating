//! What a Keating desktop app does with the computer: the workspace and its
//! programs, credentials, sign-ins, the offline tutor and the host process. It
//! knows no window.
//!
//! `desktop/contract` says how these parts behave; the tests here run the same
//! cases as those of the Electron app.

pub mod about;
pub mod credentials;
pub mod environment;
pub mod failure;
pub mod folders;
pub mod host;
pub mod json;
pub mod keyring;
pub mod links;
pub mod log;
mod loopback;
pub mod oauth;
pub mod offline;
pub mod pages;
pub mod picture;
mod random;
pub mod reader;
pub mod safe_storage;
pub mod tree;
pub mod vault;
pub mod workspace;
