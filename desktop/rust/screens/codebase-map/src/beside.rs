//! Code that stands beside what the learner watches or reads, and goes along with it.

use std::rc::Rc;

use gpui::{
    AnyElement, Context, Entity, EventEmitter, IntoElement, Render, Role, SharedString, Task, Window, div, prelude::*,
};
use keating_frame::sentence;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, empty, icon_button, loading_block, named, rem};
use keating_screen_codebases::{
    Address, Study,
    code::{CodePane, Lines},
    data::{FileText, Spot},
};
use serde_json::json;

/// The learner closed it.
pub struct Closed;

impl EventEmitter<Closed> for Beside {}

pub(crate) struct Beside {
    study: Entity<Study>,
    spot: Spot,
    pane: Option<Entity<CodePane>>,
    trouble: Option<SharedString>,
    /// Lines that wait until the page is drawn, which is when it knows how high it is.
    wanted: Option<Lines>,
    _reading: Option<Task<()>>,
}

impl Beside {
    pub fn new(study: &Entity<Study>, _: &mut Window, _: &mut Context<Self>) -> Self {
        Self { study: study.clone(), spot: Spot::default(), pane: None, trouble: None, wanted: None, _reading: None }
    }

    /// Opens lines of a file, or goes to them when the file is open.
    pub fn show(&mut self, spot: Spot, cx: &mut Context<Self>) {
        if spot == self.spot && self.trouble.is_none() {
            return;
        }
        let is_there = self.pane.is_some() && self.spot.path == spot.path;
        self.wanted = spot.start_line.map(|from| Lines::new(from, spot.end_line.unwrap_or(from)));
        self.spot = spot;
        cx.notify();
        if is_there {
            return;
        }
        (self.pane, self.trouble) = (None, None);
        let asking = self.study.read(cx).ask::<FileText>("code.file", json!({ "path": self.spot.path }), cx);
        self._reading = Some(cx.spawn(async move |this, cx| {
            let answer = asking.await;
            this.update(cx, |beside, cx| {
                match answer {
                    Ok(file) if file.is_missing => {
                        beside.trouble = Some("This file is not in the code of today.".into());
                    }
                    Ok(FileText { problem: Some(problem), .. }) => beside.trouble = Some(problem.into()),
                    Ok(file) => {
                        let study = beside.study.clone();
                        beside.pane = Some(cx.new(|cx| CodePane::new(&study, Rc::new(file), cx)));
                    }
                    Err(failure) => {
                        beside.trouble = Some(sentence(failure, "This file could not be read. Try again."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    fn body(&self, cx: &mut Context<Self>) -> AnyElement {
        match (&self.pane, &self.trouble) {
            (Some(pane), _) => pane.clone().into_any_element(),
            (None, Some(trouble)) => empty("The code could not be read")
                .sentence(trouble.clone())
                .child(button("read again", "Try again").glyph(Glyph::Refresh).on_click(cx.listener(
                    |beside, _, _, cx| {
                        let spot = beside.spot.clone();
                        beside.show(spot, cx);
                    },
                )))
                .into_any_element(),
            (None, None) => loading_block("Reading the file", cx).into_any_element(),
        }
    }
}

impl Render for Beside {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Some((pane, lines)) = self.pane.clone().zip(self.wanted) {
            self.wanted = None;
            pane.update(cx, |pane, cx| pane.reveal(lines, window, cx));
        }
        let of = cx.colours();
        let (within, name) =
            self.spot.path.rsplit_once('/').map_or(("", &*self.spot.path), |(within, name)| (within, name));
        let whole = self.spot.clone();
        let head = div()
            .flex_none()
            .flex()
            .items_center()
            .gap(rem(0.34))
            .min_h(rem(1.8269))
            .py(rem(0.24))
            .px(rem(0.58))
            .border_b_1()
            .border_color(of.line_soft)
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .mono(0.601, cx)
                    .child(div().min_w_0().truncate().text_color(of.ink_faint).child(if within.is_empty() {
                        String::new()
                    } else {
                        format!("{within}/")
                    }))
                    .child(div().flex_none().font_weight(dress::SEMIBOLD).child(name.to_owned())),
            )
            .child(icon_button("to files", Glyph::Folder, "Open it in Files").small().on_click(cx.listener(
                move |beside, _, _, cx| {
                    let address = Address::Code(whole.clone());
                    beside.study.update(cx, |study, cx| study.go(address, cx));
                },
            )))
            .child(
                icon_button("close code", Glyph::X, "Close the code")
                    .small()
                    .on_click(cx.listener(|_, _, _, cx| cx.emit(Closed))),
            );
        named("beside", Role::Complementary, format!("Code of {}", self.spot.path))
            .size_full()
            .flex()
            .flex_col()
            .bg(of.card)
            .child(head)
            .child(div().flex_1().min_h_0().child(self.body(cx)))
    }
}
