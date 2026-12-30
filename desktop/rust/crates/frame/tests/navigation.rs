//! The shell's screen shortcuts work even when a page has no field to focus.
#![cfg(feature = "driver")]

use gpui::{Context, FocusHandle, IntoElement, Render, Role, Window, prelude::*, px, size};
use keating_frame::{
    Place, Screen,
    stage::{Script, Theatre},
};
use keating_kit::{Glyph, named};

struct Page(&'static str, Option<FocusHandle>);

impl Render for Page {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        named("page", Role::Region, self.0)
            .size_full()
            .when_some(self.1.as_ref(), |page, focus| page.track_focus(focus))
    }
}

static SCREENS: [Screen; 3] = [
    Screen {
        path: "lesson",
        name: "Lesson",
        glyph: Glyph::Message,
        keys: Some("secondary-1"),
        open: |_, window, cx| {
            cx.new(|cx| {
                let focus = cx.focus_handle();
                window.focus(&focus, cx);
                Page("Lesson", Some(focus))
            })
            .into()
        },
    },
    Screen {
        path: "courses",
        name: "Courses",
        glyph: Glyph::Book,
        keys: Some("secondary-6"),
        open: |_, _, cx| cx.new(|_| Page("Courses", None)).into(),
    },
    Screen {
        path: "code",
        name: "Codebases",
        glyph: Glyph::Code,
        keys: Some("secondary-3"),
        open: |_, _, cx| cx.new(|_| Page("Codebases", None)).into(),
    },
];

#[test]
fn screen_shortcuts_survive_a_page_without_focus() {
    let mut theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::at("lesson"), size(px(900.0), px(660.0)));
    assert!(theatre.studio.has(&stage, "Lesson"));

    theatre.studio.press(&stage, "secondary-6");
    assert!(theatre.studio.has(&stage, "Courses"));
    theatre.studio.press(&stage, "secondary-3");
    assert!(theatre.studio.has(&stage, "Codebases"));
}
