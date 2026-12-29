//! What can go wrong, and what of it a learner may read.

use std::{borrow::Cow, fmt, io};

pub type Result<T, E = Failure> = std::result::Result<T, E>;

/// A request that could not be done.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// A sentence made for the learner. The page shows it as it is.
    Told(Cow<'static, str>),
    /// For the log only. It can name a file, a program or a server, so the page
    /// gets a general sentence in its place.
    Hidden(String),
}

pub fn told(message: impl Into<Cow<'static, str>>) -> Failure {
    Failure::Told(message.into())
}

impl Failure {
    pub fn hidden(cause: impl fmt::Display) -> Self {
        Self::Hidden(cause.to_string())
    }

    /// The sentence for the page: its own, or `general` when the real cause must not leave the shell.
    pub fn for_page(self, general: &'static str) -> Cow<'static, str> {
        match self {
            Self::Told(message) => message,
            Self::Hidden(cause) => {
                eprintln!("keating: {general} {cause}");
                general.into()
            }
        }
    }

    /// Why the system refused to work with a file, without naming the file.
    pub fn file(error: &io::Error) -> Self {
        use io::ErrorKind::*;
        told(match error.kind() {
            NotFound => "The file or folder does not exist.",
            AlreadyExists => "A file or folder with this name already exists.",
            PermissionDenied | ReadOnlyFilesystem => "The system does not allow this change.",
            NotADirectory => "Part of the path is a file, not a folder.",
            IsADirectory => "This is a folder, not a file.",
            DirectoryNotEmpty => "The folder is not empty.",
            StorageFull | QuotaExceeded => "There is no space left on the disk.",
            FilesystemLoop => "The path contains links that lead back to themselves.",
            InvalidFilename => "The system does not accept this name.",
            ResourceBusy | ExecutableFileBusy => "Another program is using this file.",
            _ => "The system could not complete this file operation.",
        })
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Told(message) => formatter.write_str(message),
            Self::Hidden(cause) => formatter.write_str(cause),
        }
    }
}

impl std::error::Error for Failure {}
