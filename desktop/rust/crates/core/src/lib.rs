//! Everything a Keating desktop app does outside its window. It knows no window
//! toolkit, so another window can be put around it.
//!
//! `desktop/contract` describes what the page expects; the tests here run the
//! same cases as those of the Electron app.

pub mod channel;
pub mod credentials;
pub mod environment;
pub mod failure;
pub mod json;
pub mod keyring;
pub mod navigation;
pub mod oauth;
pub mod permissions;
mod random;
pub mod requests;
pub mod safe_storage;
pub mod store;
pub mod tree;
pub mod vault;
pub mod workspace;
