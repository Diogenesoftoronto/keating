//! What helped with a question about code. The Rust version of `shared/codebase/help.ts`.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

/// What help was in view when an answer was given.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Help {
    pub hint_shown: bool,
    /// The explanation, the code or the answer itself could be seen, or the tutor was asked.
    pub material_visible: bool,
}

impl Help {
    pub fn was_given(self) -> bool {
        self.hint_shown || self.material_visible
    }
}

/// What came into view while a question was waiting for its answer. An answer given after looking at the code, the
/// map, the files or the tutor is still worth giving, but it shows something else than one given from memory.
#[derive(Debug, Default)]
pub struct HelpLog {
    waiting: HashMap<String, Help>,
    is_in_view: bool,
}

impl HelpLog {
    /// Says whether something that explains the code is on screen now.
    pub fn see(&mut self, is_in_view: bool) {
        self.is_in_view = is_in_view;
        if is_in_view {
            self.waiting.values_mut().for_each(|help| help.material_visible = true);
        }
    }

    /// A question comes on screen. Coming back to it does not undo what was seen since the first time.
    pub fn ask(&mut self, id: &str) {
        self.of(id);
    }

    pub fn hint(&mut self, id: &str) {
        self.of(id).hint_shown = true;
    }

    /// The answer itself was shown, so giving it back says nothing yet.
    pub fn reveal(&mut self, id: &str) {
        self.of(id).material_visible = true;
    }

    /// What helped since the question was first shown.
    pub fn since(&self, id: &str) -> Help {
        self.waiting.get(id).copied().unwrap_or(self.at_first())
    }

    /// The question was answered. What comes into view from now on is no help with it.
    pub fn settle(&mut self, id: &str) {
        self.waiting.remove(id);
    }

    fn at_first(&self) -> Help {
        Help { hint_shown: false, material_visible: self.is_in_view }
    }

    fn of(&mut self, id: &str) -> &mut Help {
        let first = self.at_first();
        self.waiting.entry(id.to_owned()).or_insert(first)
    }
}
