//! Words that only a screen reader says.

use gpui::{IntoElement, Role, SharedString, prelude::*, px};
use keating_kit::{AloudExt as _, named};

/// They are said whenever they change.
pub(crate) fn aloud(said: SharedString) -> impl IntoElement {
    named("said", Role::Status, said).absolute().size(px(1.0)).overflow_hidden().aloud()
}
