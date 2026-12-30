//! The tutors that run on this computer.

use gpui::{AnyView, App, AppContext as _, Window};
use keating_chat::OfflineTutors;
use keating_frame::offline;

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    // Something may have changed since the app started.
    offline::look(cx);
    cx.new(|_| OfflineTutors::default()).into()
}
