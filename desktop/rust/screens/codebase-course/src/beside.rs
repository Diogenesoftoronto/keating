//! The lines that a lesson is about, and the ones that a learner looks up beside a question.

use std::rc::Rc;

use gpui::{
    AnyElement, Context, Entity, IntoElement, Render, Role, SharedString, Task, Window, div, prelude::*, px, relative,
};
use keating_frame::sentence;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, empty, loading_block, named, rem};
use keating_screen_codebases::{
    Study,
    code::{CodeEvent, CodePane, Lines},
    data::{FileText, Spot},
    dress::Reading as _,
};
use serde_json::json;

/// What the learner can do to leave these lines.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Lead {
    /// The lesson is about them.
    None,
    Back,
    Close,
}

enum Shown {
    Loading,
    File(Entity<CodePane>),
    Missing(SharedString),
    Failed(SharedString),
}

pub(crate) struct Beside {
    study: Entity<Study>,
    spot: Spot,
    lead: Lead,
    shown: Shown,
    _opening: Option<Task<()>>,
}

fn lines(spot: &Spot) -> Option<Lines> {
    spot.start_line.map(|from| Lines::new(from, spot.end_line.unwrap_or(from)))
}

impl Beside {
    pub(crate) fn new(
        study: &Entity<Study>,
        spot: Spot,
        lead: Lead,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut beside = Self { study: study.clone(), spot, lead, shown: Shown::Loading, _opening: None };
        beside.open(window, cx);
        beside
    }

    /// Goes to other lines. In the file that is open it only moves there.
    pub(crate) fn show(&mut self, spot: &Spot, lead: Lead, window: &mut Window, cx: &mut Context<Self>) {
        if (&self.spot, self.lead) == (spot, lead) {
            return;
        }
        let is_same_file = self.spot.path == spot.path;
        (self.spot, self.lead) = (spot.clone(), lead);
        match &self.shown {
            Shown::File(pane) if is_same_file => {
                if let Some(lines) = lines(spot) {
                    pane.update(cx, |pane, cx| {
                        pane.pick(None, cx);
                        pane.reveal(lines, window, cx);
                    });
                }
            }
            _ => self.open(window, cx),
        }
        cx.notify();
    }

    fn open(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.shown = Shown::Loading;
        let asking = self.study.read(cx).ask::<FileText>("code.file", json!({ "path": self.spot.path }), cx);
        self._opening = Some(cx.spawn_in(window, async move |this, cx| {
            let answer = asking.await;
            this.update_in(cx, |beside, window, cx| {
                beside.shown = match answer {
                    Ok(file) if file.is_missing => Shown::Missing(
                        format!("{} is not among the files Keating read at commit {}.", file.path, file.commit).into(),
                    ),
                    Ok(file) => match file.problem.clone() {
                        Some(problem) => Shown::Failed(problem.into()),
                        None => Shown::File(beside.pane(file, window, cx)),
                    },
                    Err(failure) => Shown::Failed(sentence(failure, "This file could not be read. Try again.")),
                };
                cx.notify();
            })
            .ok();
        }));
    }

    fn pane(&self, file: FileText, window: &mut Window, cx: &mut Context<Self>) -> Entity<CodePane> {
        let pane = cx.new(|cx| {
            let mut pane = CodePane::new(&self.study, Rc::new(file), cx);
            if let Some(lines) = lines(&self.spot) {
                pane.reveal(lines, window, cx);
            }
            pane
        });
        cx.subscribe(&pane, |_, _, _: &CodeEvent, cx| cx.notify()).detach();
        pane
    }

    fn head(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let path = &self.spot.path;
        let (within, name) = path.rsplit_once('/').map_or(("", path.as_str()), |(within, name)| (within, name));
        let within = if within.is_empty() { String::new() } else { format!("{within}/") };
        let leave = cx.listener(|beside: &mut Self, _: &gpui::ClickEvent, _, cx| {
            beside.study.update(cx, |study, cx| study.close_detour(cx));
        });
        let lead = match self.lead {
            Lead::None => None,
            Lead::Back => Some(button("back-to-lesson", "Back to the lesson").small().glyph(Glyph::Left)),
            Lead::Close => Some(button("close-code", "Close").small().glyph(Glyph::X)),
        };
        named("file", Role::Heading, path.clone())
            .aria_level(2)
            .flex()
            .flex_none()
            .items_center()
            .gap(rem(0.48))
            .min_h(rem(1.8269))
            .px(rem(0.58))
            .py(rem(0.24))
            .border_b_1()
            .border_color(of.line_soft)
            .bg(of.paper)
            .children(lead.map(|lead| lead.on_click(leave)))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .code(0.601, cx)
                    .line_height(relative(1.4))
                    .whitespace_nowrap()
                    .child(
                        div().min_w_0().overflow_hidden().text_ellipsis_start().text_color(of.ink_faint).child(within),
                    )
                    .child(div().flex_none().font_weight(dress::SEMIBOLD).child(name.to_owned())),
            )
    }

    fn body(&self, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        match &self.shown {
            Shown::Loading => {
                let name = self.spot.path.rsplit('/').next().unwrap_or_default();
                loading_block(format!("Opening {name}"), cx).into_any_element()
            }
            Shown::File(pane) => pane.clone().into_any_element(),
            Shown::Missing(says) => {
                empty("That file is not here").glyph(Glyph::Folder).sentence(says.clone()).into_any_element()
            }
            Shown::Failed(says) => named("unread", Role::Alert, says.clone())
                .p(rem(1.0))
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.5))
                .ui(0.673, cx)
                .text_color(of.ink_soft)
                .child(says.clone())
                .child(button("again", "Try again").glyph(Glyph::Refresh).on_click(cx.listener(
                    |beside, _, window, cx| {
                        beside.open(window, cx);
                        cx.notify();
                    },
                )))
                .into_any_element(),
        }
    }
}

impl Render for Beside {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let picked = match &self.shown {
            Shown::File(pane) => CodePane::picked_bar(pane, cx),
            _ => None,
        };
        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(cx.colours().card)
            .child(self.head(cx))
            .child(div().flex_1().min_h(px(0.0)).child(self.body(cx)))
            .children(picked)
    }
}
