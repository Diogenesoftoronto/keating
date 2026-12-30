//! What a lesson can stand beside: a paper, a repository, a course.

use std::{borrow::Cow, rc::Rc, sync::Arc};

use gpui::{App, Window};
use keating_tutor::prompt::Beside;

use crate::Place;

/// Something that a screen shows and a lesson is about. The tutor gets tools to
/// read it, and the list of lessons leads back to it.
#[derive(Clone)]
pub struct Subject {
    /// The name under which the lessons about it are saved, for example
    /// `codebase:github.com/pallets/flask`. It is the web app's own, so that both apps find the same lessons.
    pub about: String,
    /// What the list of lessons calls it.
    pub name: String,
    /// Where it is shown, without a lesson. See [`Place::page`].
    pub place: Place,
    /// Its part of the tutor's instructions, and the tools that read it.
    pub tutor: Arc<dyn Beside>,
    pub citations: Option<Rc<dyn Citations>>,
}

/// Turns the references in an answer, such as `[src/app.py:12-30]` or `[p. 4]`, into links that open them.
pub trait Citations {
    /// The Markdown of an answer with its references as links, for example
    /// `[src/app.py:12-30](#code-src/app.py:12-30)`. It is called again for every
    /// piece of an answer that arrives. `written_at` is the time of the answer in milliseconds.
    /// One that must look them up elsewhere gives the text back as it is, and says later that it knows them, with
    /// [`crate::Lesson::cite_again`].
    fn link<'a>(&self, markdown: &'a str, written_at: Option<i64>) -> Cow<'a, str>;

    /// Opens such a link. False when it is an ordinary one, which then opens in the browser.
    fn open(&self, link: &str, window: &mut Window, cx: &mut App) -> bool;
}
