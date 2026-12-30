//! What the last run left for the next one: the list of conversations and the
//! settings. They are on the screen before the store is open, and the store
//! only has to say whether anything was written since.

use std::{fs, io::Write, path::PathBuf};

use keating_contracts::session::SessionSummary;
use keating_core::folders::DataFolder;
use serde::{Deserialize, Serialize};

use crate::settings::Entry;

/// The file in the data folder.
pub const START: &str = "desktop-start.json";
const VERSION: u32 = 1;

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Start {
    version: u32,
    /// How often something had been written in the store. The number only grows.
    pub length: u64,
    pub sessions: Vec<SessionSummary>,
    pub settings: Vec<Entry>,
}

fn file(data: &DataFolder) -> PathBuf {
    data.path().join(START)
}

impl Start {
    pub fn new(length: u64, sessions: Vec<SessionSummary>, settings: Vec<Entry>) -> Self {
        Self { version: VERSION, length, sessions, settings }
    }

    /// A missing or damaged file only means that the next start takes a moment longer.
    pub fn read(data: &DataFolder) -> Self {
        let content = fs::read(file(data)).ok();
        let start = content.and_then(|content| serde_json::from_slice::<Self>(&content).ok());
        start.filter(|start| start.version == VERSION).unwrap_or_default()
    }

    pub fn write(&self, data: &DataFolder) -> std::io::Result<()> {
        // Only the learner can read such a file, on every system.
        let mut new = tempfile::Builder::new().prefix(".desktop-start.").tempfile_in(data.path())?;
        new.write_all(&serde_json::to_vec(self)?)?;
        new.persist(file(data)).map(drop).map_err(|error| error.error)
    }
}
