//! Ways to what a learner usually sets first, and the keys of the app.

use gpui::{AnyElement, AnyView, App, IntoElement, SharedString, Window, div, prelude::*};
use keating_frame::{ActiveKeating as _, Place, browse, go};
use keating_kit::{Glyph, button, facts, heading, key, rem};

use crate::interface::Page;

pub(crate) const DOCUMENTATION: &str = "https://docs.keating.help/";

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    Page::open(draw, cx)
}

fn draw(_: &mut Window, cx: &mut App) -> AnyElement {
    let way = |id: &'static str, label: &'static str, address: &'static str| {
        button(id, label)
            .ghost()
            .after(Glyph::Right)
            .on_click(move |_, window, cx| go(Place::new(crate::SCREEN.path, address), window, cx))
    };
    let screens = cx.keating().screens.iter().filter_map(|screen| Some((screen.name, screen.keys?)));
    let general = [
        ("Back", "alt-left"),
        ("Find a setting", "/"),
        ("Larger text", "secondary-+"),
        ("Smaller text", "secondary-−"),
        ("Usual text", "secondary-0"),
        ("Close the window", "secondary-w"),
        ("Quit", "secondary-q"),
    ];
    let keys =
        screens.chain(general).map(|(name, keys)| (SharedString::from(name), div().flex().child(key(shown(keys), cx))));
    div()
        .flex()
        .flex_col()
        .items_start()
        .gap(rem(0.3))
        .child(way("display-link", "Tune the interface", "interface.display"))
        .child(
            button("docs-link", "Documentation")
                .ghost()
                .after(Glyph::Ext)
                .on_click(|_, _, cx| browse(DOCUMENTATION, cx)),
        )
        .child(heading(3, "Keys", cx).mt(rem(0.6)))
        .child(facts(keys.collect::<Vec<_>>(), cx))
        .into_any_element()
}

/// Keys as they are written on this computer's keyboard.
pub(crate) fn shown(keys: &str) -> SharedString {
    let is_mac = cfg!(target_os = "macos");
    let part = |part: &str| match part {
        "secondary" if is_mac => "Cmd".to_owned(),
        "secondary" => "Ctrl".to_owned(),
        "alt" if is_mac => "Option".to_owned(),
        "left" => "←".to_owned(),
        part if part.chars().count() == 1 => part.to_uppercase(),
        part => part[..1].to_uppercase() + &part[1..],
    };
    keys.split('-').map(part).collect::<Vec<_>>().join(" ").into()
}
