//! Something that goes on in another of Keating's apps.

use gpui::{Context, EventEmitter, IntoElement, Render, Window, div, prelude::*, relative};
use keating_contracts::{
    activity::Deed,
    document::{Handoff, Surface},
};
use keating_frame::browse;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, rem, words};

use crate::{Act, Known, Working, frame, parts::kept};

/// Keating in a browser.
const WEB: &str = "https://chat.keating.help/";

pub struct HandoffView {
    handoff: Handoff,
    is_open: bool,
    is_done: bool,
}

impl EventEmitter<Act> for HandoffView {}

impl HandoffView {
    pub(crate) fn new(handoff: Handoff, known: &Known) -> Self {
        let is_done = known.work.done(&handoff.id, |deed| *deed == Deed::OpenHandoff).is_some();
        Self { handoff, is_open: known.is_open(), is_done }
    }

    fn open(&mut self, cx: &mut Context<Self>) {
        if self.handoff.target == Surface::Web {
            browse(WEB, cx);
        }
        if !self.is_done {
            let sentence = format!("Opened {} handoff", name(self.handoff.target));
            cx.emit(Act { node: self.handoff.id.clone(), deed: Deed::OpenHandoff, sentence });
        }
    }
}

fn name(target: Surface) -> &'static str {
    match target {
        Surface::Web => "web",
        Surface::Desktop => "desktop",
        Surface::Mobile => "mobile",
        Surface::Terminal => "terminal",
    }
}

impl Working for HandoffView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        *self = Self::new(self.handoff.clone(), known);
        cx.notify();
    }
}

impl Render for HandoffView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (target, is_web) = (name(self.handoff.target), self.handoff.target == Surface::Web);
        let glyph = if is_web { Glyph::Ext } else { Glyph::Screen };
        let label = if is_web { "Open Keating web".to_owned() } else { format!("Open {target} handoff") };
        frame(glyph, "Continue elsewhere")
            .title(format!("Continue on {target}"))
            .child(words(self.handoff.reason.clone()).ui(0.6, cx).line_height(relative(1.5)))
            .child(
                words(self.handoff.context.clone())
                    .mono(0.5, cx)
                    .line_height(relative(1.5))
                    .text_color(cx.colours().ink_soft),
            )
            .footer(div().children(self.is_done.then(|| kept("Handoff recorded.", cx))))
            .footer(div().flex_1().min_w(rem(0.3)))
            .footer(
                button("open handoff", label)
                    .primary()
                    .small()
                    .glyph(glyph)
                    .disabled(!self.is_open || (self.is_done && !is_web))
                    .on_click(cx.listener(|view, _, _, cx| view.open(cx))),
            )
    }
}
