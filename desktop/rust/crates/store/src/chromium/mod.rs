//! Reads what Chromium keeps for the pages of the Electron app: IndexedDB,
//! local storage and cookies. Every file is opened for reading only. Nothing
//! here repairs, locks or tidies up anything, and bytes that make no sense are
//! an error and never a panic: a page can have put anything there.

mod bytes;
pub mod cookies;
pub mod indexed_db;
mod leveldb;
pub mod local_storage;
pub mod sqlite;
pub mod v8;

use std::{fmt, io};

/// Files that cannot be read, or that are not what they seem to be.
#[derive(Debug)]
pub enum Unreadable {
    File(io::Error),
    /// The part of the format that did not make sense.
    Damaged(&'static str),
}

pub type Result<T> = std::result::Result<T, Unreadable>;

impl From<io::Error> for Unreadable {
    fn from(error: io::Error) -> Self {
        Self::File(error)
    }
}

impl fmt::Display for Unreadable {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            // The kind of error and not its text, which can name a file.
            Self::File(error) => write!(formatter, "a file could not be read: {}", error.kind()),
            Self::Damaged(part) => write!(formatter, "{part} is damaged"),
        }
    }
}

/// Turns "the bytes ended too early or made no sense" into an error that says where.
trait Sense<T> {
    fn or_damaged(self, part: &'static str) -> Result<T>;
}

impl<T> Sense<T> for Option<T> {
    fn or_damaged(self, part: &'static str) -> Result<T> {
        self.ok_or(Unreadable::Damaged(part))
    }
}
