//! What came into view while a question was waiting for its answer. An answer
//! given after looking at the paper, the code or the tutor is still worth giving,
//! but it shows something else than one given from memory.
//!
//! The web app's `keating/codebase/help.ts`.

use std::collections::HashMap;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Help {
    pub hint_shown: bool,
    pub material_visible: bool,
}

impl Help {
    pub fn was_given(self) -> bool {
        self.hint_shown || self.material_visible
    }
}

#[derive(Debug, Default)]
pub struct HelpLog {
    waiting: HashMap<String, Help>,
    is_in_view: bool,
}

impl HelpLog {
    /// Says whether something that explains the matter is on screen now.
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
        self.waiting.get(id).copied().unwrap_or(self.now())
    }

    /// The question was answered. What comes into view from now on is no help with it.
    pub fn settle(&mut self, id: &str) {
        self.waiting.remove(id);
    }

    fn now(&self) -> Help {
        Help { hint_shown: false, material_visible: self.is_in_view }
    }

    fn of(&mut self, id: &str) -> &mut Help {
        let now = self.now();
        self.waiting.entry(id.to_owned()).or_insert(now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_seen_stays_seen_until_the_answer() {
        let mut log = HelpLog::default();
        log.ask("a");
        assert!(!log.since("a").was_given());
        log.see(true);
        log.see(false);
        log.ask("a");
        assert!(log.since("a").was_given(), "it was seen while the question waited");
        assert!(!log.since("b").was_given(), "nothing is in view now");
        log.settle("a");
        log.ask("a");
        assert!(!log.since("a").was_given());
        log.hint("a");
        assert_eq!(log.since("a"), Help { hint_shown: true, material_visible: false });
        log.reveal("b");
        assert!(log.since("b").material_visible);
    }
}
