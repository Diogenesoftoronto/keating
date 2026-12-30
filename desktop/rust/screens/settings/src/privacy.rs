//! What leaves this computer, and to whom it goes.

use gpui::{AnyElement, AnyView, App, IntoElement, SharedString, TaskExt as _, Window, div, prelude::*, relative};
use keating_frame::{ActiveKeating as _, Place, browse, go, models, pictures};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, hint, rem, words};
use keating_tutor::{notorganic, offline};

use crate::{
    interface::Page,
    rows::{row, rows},
};

const POLICY: &str = "https://keating.help/privacy";

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    Page::open(draw, cx)
}

/// Who gets it, in the place of a control.
fn goes_to(whom: impl Into<SharedString>, cx: &App) -> impl IntoElement {
    let of = cx.colours();
    div()
        .max_w(rem(11.0))
        .flex()
        .flex_col()
        .child(div().mono(0.49, cx).text_color(of.ink_soft).child("Goes to"))
        .child(words(whom).ui(0.58, cx).line_height(relative(1.4)))
}

/// Who teaches now, by the name that the learner knows.
fn teacher(cx: &App) -> String {
    let Some((model, _)) = models::chosen(cx) else { return "Your teaching model’s provider".to_owned() };
    match model.provider() {
        notorganic::ID => notorganic::NAME.to_owned(),
        offline::ID => "Nobody. Your tutor runs on this computer.".to_owned(),
        id => match keating_tutor::models::provider(id) {
            Some(provider) => provider.name.clone(),
            None => format!("Your own server {id}"),
        },
    }
}

fn picture_sites(cx: &App) -> AnyElement {
    let mut sites = pictures::sites(cx);
    sites.sort_unstable();
    sites.dedup();
    let setting = row("sd-picture-sites");
    if sites.is_empty() {
        return setting.child(hint("Keating asks before loading pictures from any site.", cx)).into_any_element();
    }
    setting
        .children(sites.into_iter().map(|site| {
            let ask = button(SharedString::from(format!("ask-again-{site}")), "Ask again")
                .small()
                .named(format!("Ask again for {site}"));
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .justify_between()
                .gap(rem(0.4))
                .child(words(site.clone()).mono(0.56, cx).max_w_full())
                .child(ask.on_click(move |_, _, cx| pictures::forget(&site, cx).detach_and_log_err(cx)))
        }))
        .into_any_element()
}

fn draw(_: &mut Window, cx: &mut App) -> AnyElement {
    let way = |id: &'static str, label: &'static str, address: &'static str| {
        button(id, label)
            .ghost()
            .small()
            .after(Glyph::Right)
            .on_click(move |_, window, cx| go(Place::new(crate::SCREEN.path, address), window, cx))
    };
    let mut list = vec![
        row("sd-lessons")
            .control(goes_to(teacher(cx), cx))
            .child(div().flex().flex_wrap().gap(rem(0.2)).children([
                way("to-models", "Choose the model", "models.jobs"),
                way("to-profile", "Your profile", "learning.profile"),
                way("to-memory", "What Keating remembers", "learning.recall"),
            ]))
            .into_any_element(),
    ];
    if cx.keating().search.is_some() {
        let search = row("sd-search").control(goes_to("The provider that searches", cx));
        list.push(
            search.child(div().flex().child(way("to-search", "Web search", "models.web-search"))).into_any_element(),
        );
    }
    list.extend([
        row("sd-account").control(goes_to(notorganic::NAME, cx)).into_any_element(),
        row("sd-new-models").control(goes_to("models.dev", cx)).into_any_element(),
        row("sd-fetched").control(goes_to("The site it lies on", cx)).into_any_element(),
        picture_sites(cx),
        row("sd-analytics").control(goes_to("Nobody", cx)).into_any_element(),
        row("sd-crash").control(goes_to("Nobody, until you send it", cx)).into_any_element(),
    ]);
    div()
        .flex()
        .flex_col()
        .items_start()
        .gap(rem(0.55))
        .child(div().w_full().child(rows(list, cx)))
        .child(hint("Everything else stays on this computer.", cx))
        .child(
            button("policy", "Privacy policy")
                .ghost()
                .small()
                .after(Glyph::Ext)
                .on_click(|_, _, cx| browse(POLICY, cx)),
        )
        .into_any_element()
}
