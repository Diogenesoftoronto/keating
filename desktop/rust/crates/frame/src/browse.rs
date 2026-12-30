//! The way from the app to the learner's browser.

use std::rc::Rc;

use gpui::App;
use keating_core::links;

use crate::ActiveKeating as _;

pub type Browser = Rc<dyn Fn(&str, &mut App)>;

/// Opens a page of the web, or a letter, where the learner reads such things. A link can come from an answer, a paper
/// or a repository, so nothing else passes.
pub fn browse(address: &str, cx: &mut App) {
    if let Some(address) = links::for_browser(address) {
        visit(&address, cx);
    }
}

/// Opens a page that the app made itself.
pub(crate) fn visit(address: &str, cx: &mut App) {
    let browser = cx.keating().browser.clone();
    browser(address, cx);
}
