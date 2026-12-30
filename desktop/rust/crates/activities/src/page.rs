//! What the tutor wrote in HTML: a page to try things out in, or an animation. The app draws no HTML, so this card
//! leads to the learner's browser.

use std::rc::Rc;

use gpui::{
    App, AsyncApp, Context, IntoElement, Render, RenderOnce, SharedString, Task, WeakEntity, Window, div, prelude::*,
    relative,
};
use keating_contracts::{
    page::{Kind, Page, Purpose},
    text::cut,
};
use keating_core::failure::Result;
use keating_frame::{pages, sentence};
use keating_kit::{ActiveLook as _, AloudExt as _, Dress as _, Glyph, alarm, button, rem, words};

use crate::{frame, parts::well};

/// So much of what the tutor wrote is shown as text.
const MOST_CODE: usize = 20_000;

/// A page with the way to it. `name` tells the card from all others on the screen.
#[derive(IntoElement)]
pub struct PageCard {
    name: SharedString,
    page: Rc<Page>,
}

pub fn page_card(name: impl Into<SharedString>, page: Rc<Page>) -> PageCard {
    PageCard { name: name.into(), page }
}

impl RenderOnce for PageCard {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let Self { name, page } = self;
        let shown = page.clone();
        let view = window.use_keyed_state(name, cx, |_, _| PageView {
            page: shown,
            shows_code: false,
            said: None,
            trouble: None,
        });
        // When an answer is read again, another page can stand in this place.
        view.update(cx, |view, _| view.page = page);
        view
    }
}

struct PageView {
    page: Rc<Page>,
    shows_code: bool,
    said: Option<SharedString>,
    trouble: Option<SharedString>,
}

impl PageView {
    fn open(&mut self, cx: &mut Context<Self>) {
        let opening = pages::open(&self.page, cx);
        let opened = cx.background_executor().spawn(async move { opening.await.map(|()| None) });
        self.follow(opened, "This could not be opened. Save it as a file, then open the file.", cx);
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let saving = pages::save(&self.page, cx);
        let saved = cx
            .background_executor()
            .spawn(async move { Ok(saving.await?.map(|place| format!("Saved as {}", place.display()).into())) });
        self.follow(saved, "The file could not be saved there. Try another folder.", cx);
    }

    /// Says what came of it.
    fn follow(&mut self, work: Task<Result<Option<SharedString>>>, general: &'static str, cx: &mut Context<Self>) {
        (self.said, self.trouble) = (None, None);
        cx.spawn(async move |this: WeakEntity<Self>, cx: &mut AsyncApp| {
            let done = work.await;
            this.update(cx, |this, cx| {
                match done {
                    Ok(said) => this.said = said,
                    Err(failure) => this.trouble = Some(sentence(failure, general)),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }
}

impl Render for PageView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let Page { title, about, html, kind } = &*self.page;
        const HAND_IN: &str = "This page opens in your browser. When you are done, copy your result there before you \
                               close the tab, and paste it into your message here.";
        let (glyph, name, way, verb) = match kind {
            Kind::Animation => {
                (Glyph::Video, "Animation", "Your browser plays this animation.", "Watch in the browser")
            }
            Kind::Interactive { purpose: Purpose::Explore, .. } => {
                (Glyph::Screen, "Interactive page", "This page opens in your browser.", "Open in the browser")
            }
            Kind::Interactive { .. } => (Glyph::Screen, "Interactive page", HAND_IN, "Open in the browser"),
        };
        let code = self.shows_code.then(|| {
            let shown = cut(html, MOST_CODE);
            let more = if shown.len() < html.len() { "\n…" } else { "" };
            div()
                .id("code of the page")
                .max_h(rem(14.0))
                .overflow_y_scroll()
                .child(well(cx).child(words(format!("{shown}{more}")).mono(0.53, cx).line_height(relative(1.55))))
        });
        // An answer can have two such cards, and a screen reader has to tell their buttons apart.
        let action =
            |id: &'static str, label: &'static str| button(id, label).small().named(format!("{label}: {title}"));
        frame(glyph, name)
            .when(!title.is_empty(), |card| card.title(title.clone()))
            .when(!about.is_empty(), |card| card.child(words(about.clone())))
            .child(words(way).ui(0.6, cx).text_color(of.ink_soft))
            .children(code)
            .children(self.trouble.clone().map(|trouble| alarm(trouble, cx)))
            .children(self.said.clone().map(|said| words(said).ui(0.6, cx).text_color(of.green_deep).aloud()))
            .footer(
                action("open", verb).primary().glyph(Glyph::Ext).on_click(cx.listener(|this, _, _, cx| this.open(cx))),
            )
            .footer(
                action("save", "Save as a file")
                    .glyph(Glyph::Save)
                    .on_click(cx.listener(|this, _, _, cx| this.save(cx))),
            )
            .footer(div().flex_1())
            .footer(action("code", "View the code").ghost().expanded(self.shows_code).on_click(cx.listener(
                |this, _, _, cx| {
                    this.shows_code = !this.shows_code;
                    cx.notify();
                },
            )))
    }
}
