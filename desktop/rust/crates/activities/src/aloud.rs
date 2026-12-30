//! What a screen reader says by itself.

use gpui::{AnyElement, Element, IntoElement, Role, SharedString, prelude::*, px};
use keating_kit::{AloudExt as _, named};

/// Words that are only said, whenever they change.
pub(crate) fn aloud(said: SharedString) -> impl IntoElement {
    named("said", Role::Status, said).absolute().size(px(1.0)).overflow_hidden().aloud()
}

/// Lets something say its name when that is news. What stands on the page from the beginning is none.
pub(crate) fn aloud_if(is_news: bool, element: impl Element) -> AnyElement {
    if is_news { element.aloud().into_any_element() } else { element.into_any_element() }
}
