//! Uses the gallery's controls as a learner would, and photographs it.

#[path = "../examples/gallery/view.rs"]
mod view;

use keating_kit::{
    Choices, Scheme, TextScale,
    gpui::{AppContext as _, px, size, test::TestWindowExt as _},
    studio::{Stage, Studio},
};

fn open(studio: &mut Studio) -> Stage<view::Gallery> {
    studio.open(size(px(1280.0), px(1500.0)), |window, cx| cx.new(|cx| view::Gallery::new(window, cx)))
}

#[test]
fn every_control_in_every_look() {
    let mut studio = Studio::new();
    let page = open(&mut studio);
    studio.photograph_both(&page, "kit");
    for (name, choices) in [
        ("kit-midnight", Choices { scheme: Scheme::Midnight, ..Choices::default() }),
        ("kit-phosphor", Choices { scheme: Scheme::Phosphor, ..Choices::default() }),
        ("kit-contrast", Choices { high_contrast: true, text_scale: TextScale::Larger, ..Choices::default() }),
        ("kit-dyslexia", Choices { dyslexia_font: true, ..Choices::default() }),
    ] {
        studio.choose(&page, choices);
        studio.photograph(&page, name);
    }
}

#[test]
fn the_menu_and_the_sheet_work_with_the_keyboard() {
    let mut studio = Studio::new();
    let page = open(&mut studio);
    studio.act(&page, |window, cx| window.click("look", cx));
    studio.photograph(&page, "kit-menu");
    studio.act(&page, |window, cx| window.press("down", cx));
    studio.act(&page, |window, cx| window.press("enter", cx));
    assert_eq!(studio.act(&page, |_, cx| keating_kit::ActiveLook::look(cx).choices.scheme), Scheme::Dark);

    studio.act(&page, |window, cx| window.click("edit", cx));
    studio.photograph(&page, "kit-sheet");
    studio.act(&page, |window, cx| window.press("escape", cx));
    studio.photograph(&page, "kit-sheet-closed");
}
