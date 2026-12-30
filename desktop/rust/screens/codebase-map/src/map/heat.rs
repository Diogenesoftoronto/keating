//! The time that the map shows: the record of the part in view, a handle to move along it, and what the shades mean.

use std::{cell::Cell, rc::Rc, time::Duration};

use gpui::{
    AnyElement, App, Bounds, Context, KeyDownEvent, MouseButton, Pixels, Role, Window, canvas, div, linear_color_stop,
    linear_gradient, prelude::*, px, relative,
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, named, rem, tip::Tip as _};
use keating_screen_codebases::blocks::{quiet, stream};

use super::{MapPage, data::Heat};
use crate::paint::{hot, ink};

/// A whole history plays in about this long, however many steps it has, and one step no longer or shorter than this.
const PLAY: (f32, f32, f32) = (13_000.0, 45.0, 280.0);
/// With fewer steps there is no time to move through.
const FEWEST: usize = 4;

impl MapPage {
    /// The step that is shown: the one the learner chose, or the last.
    pub(super) fn step(&self, heat: &Heat) -> usize {
        self.at.unwrap_or(usize::MAX).min(heat.steps.saturating_sub(1))
    }

    fn look_at(&mut self, step: usize, cx: &mut Context<Self>) {
        (self.at, self.playing) = (Some(step), None);
        self.tell(cx);
        cx.notify();
    }

    /// Plays on from here, or stops. Where motion is not wanted it goes to the beginning, and the handle moves it on.
    fn play(&mut self, steps: usize, cx: &mut Context<Self>) {
        if self.playing.take().is_some() {
            self.tell(cx);
            return cx.notify();
        }
        self.at = Some(self.at.filter(|at| at + 1 < steps).unwrap_or(0));
        if !cx.reduce_motion() {
            let (whole, quickest, slowest) = PLAY;
            let pause = Duration::from_millis((whole / steps as f32).clamp(quickest, slowest) as u64);
            self.playing = Some(cx.spawn(async move |this, cx| {
                loop {
                    cx.background_executor().timer(pause).await;
                    let goes_on = this.update(cx, |page, cx| {
                        cx.notify();
                        let next = page.at.map_or(0, |at| at + 1);
                        if next < steps {
                            page.at = Some(next);
                            return true;
                        }
                        // It comes to rest at the end.
                        (page.at, page.playing) = (None, None);
                        page.tell(cx);
                        false
                    });
                    if !goes_on.unwrap_or(false) {
                        return;
                    }
                }
            }));
        }
        cx.notify();
    }

    fn move_handle(&mut self, event: &KeyDownEvent, steps: usize, cx: &mut Context<Self>) {
        let now = self.at.unwrap_or(steps - 1).min(steps - 1);
        let next = match event.keystroke.key.as_str() {
            "left" | "down" => now.saturating_sub(1),
            "right" | "up" => (now + 1).min(steps - 1),
            "pagedown" => now.saturating_sub(steps.div_ceil(10)),
            "pageup" => (now + steps.div_ceil(10)).min(steps - 1),
            "home" => 0,
            "end" => steps - 1,
            _ => return,
        };
        cx.stop_propagation();
        self.look_at(next, cx);
    }

    pub(super) fn reel(&self, heat: &Rc<Heat>, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let is_narrow = window.viewport_size().width < px(900.0);
        let (steps, step) = (heat.steps, self.step(heat));
        let when = &heat.when[step];
        let moves = (steps >= FEWEST).then(|| {
            let (glyph, label) = match (self.playing.is_some(), self.at) {
                (true, _) => (Glyph::Pause, "Pause"),
                (false, Some(_)) => (Glyph::Play, "Play on"),
                (false, None) => (Glyph::Play, "Watch it change"),
            };
            let play = button("play", label).small().glyph(glyph);
            let play = play.on_click(cx.listener(move |page, _, _, cx| page.play(steps, cx)));
            div()
                .flex()
                .items_start()
                .gap(rem(0.8))
                .child(div().flex_none().min_w(rem(6.4)).child(play))
                .child(self.record(heat, step, cx))
        });
        let mut said = when.clone();
        if let Some(first) = said.get_mut(..1) {
            first.make_ascii_uppercase();
        }
        let chapter = &heat.chapters[step];
        let chapter = if chapter.is_empty() { String::new() } else { format!(" · {chapter}") };
        let ramp = linear_gradient(90.0, linear_color_stop(of.card, 0.0), linear_color_stop(hot(cx), 1.0));
        let shades = named("shades", Role::Group, "What the shades mean")
            .flex()
            .flex_wrap()
            .gap_x(rem(0.8))
            .child(
                div()
                    .id("ramp")
                    .flex()
                    .items_center()
                    .gap(rem(0.34))
                    .tip("A quarter of the edits is shown half as dark")
                    .child("no edits")
                    .child(
                        div()
                            .w(rem(3.4))
                            .h(rem(0.5288))
                            .border_1()
                            .border_color(ink(0.38, cx))
                            .rounded(px(2.0))
                            .bg(ramp),
                    )
                    .child(heat.most_says.clone()),
            )
            .when(heat.knows_beginnings, |this| {
                let mark = div().w(rem(0.7212)).h(rem(0.5288)).border_1().border_dashed().border_color(of.ink_soft);
                this.child(
                    div().flex().items_center().gap(rem(0.34)).child(mark.rounded(px(2.0))).child("not there yet"),
                )
            });
        let says = format!("{said}{chapter}");
        let now = named("time shown", Role::Label, says)
            .flex()
            .flex_1()
            .flex_wrap()
            .min_w_0()
            .child(div().text_color(of.ink).font_weight(dress::SEMIBOLD).child(said))
            .child(chapter);
        div()
            .flex()
            .flex_none()
            .flex_col()
            .gap(rem(0.1))
            .px(rem(0.82))
            .pt(rem(0.38))
            .pb(rem(0.29))
            .border_t_1()
            .border_color(of.line_soft)
            .mono(0.5048, cx)
            .line_height(relative(1.4))
            .text_color(of.ink_soft)
            .children(moves)
            .child(div().flex().gap_x(rem(0.8)).when(is_narrow, |this| this.flex_col()).child(now).child(shades))
            .into_any_element()
    }

    /// The record of the part in view, with the handle on it.
    fn record(&self, heat: &Rc<Heat>, step: usize, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let steps = heat.steps;
        let across = move |place: f32| relative(place / steps as f32);
        let from = (step + 1).saturating_sub(heat.span);
        let tall = rem(1.15);
        let shown = div()
            .absolute()
            .top_0()
            .h(tall)
            .left(across(from as f32))
            .w(across((step + 1 - from) as f32))
            .rounded(px(2.0))
            .border_1()
            .border_color(ink(0.45, cx))
            .bg(hot(cx).opacity(0.45));
        // The middle of the handle stands over the middle of its step.
        let handle = div()
            .absolute()
            .top_0()
            .h(tall)
            .left(across(step as f32 + 0.5))
            .ml(rem(-0.36))
            .w(rem(0.72))
            .border_2()
            .border_color(of.paper)
            .rounded(rem(0.3))
            .bg(of.ink);
        let ticks = heat.ticks.iter().map(|tick| {
            div()
                .absolute()
                .left(across(tick.place))
                .pl(rem(0.2))
                .border_l_1()
                .border_color(of.line)
                .whitespace_nowrap()
                .when(tick.year, |this| this.text_color(of.ink).font_weight(dress::SEMIBOLD))
                .child(tick.label.clone())
        });
        let ticks: Vec<_> = ticks.collect();
        let place: Rc<Cell<Bounds<Pixels>>> = Rc::default();
        let keep = place.clone();
        let step_at = move |x: Pixels| {
            let bounds = place.get();
            let along = (x - bounds.left()) / bounds.size.width.max(px(1.0));
            ((along * steps as f32).max(0.0) as usize).min(steps - 1)
        };
        let pulled = step_at.clone();
        let label = format!("The time the map shows: {}", heat.when[step]);
        named("time", Role::Slider, label)
            .relative()
            .flex_1()
            .min_w_0()
            .h(rem(1.9))
            .rounded(px(2.0))
            .track_focus(&self.reel)
            .cursor_ew_resize()
            .focus_visible(|style| style.focus_line(cx))
            .on_key_down(cx.listener(move |page, event, _, cx| page.move_handle(event, steps, cx)))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |page, event: &gpui::MouseDownEvent, _, cx| {
                    page.look_at(step_at(event.position.x), cx)
                }),
            )
            .on_mouse_move(cx.listener(move |page, event: &gpui::MouseMoveEvent, _, cx| {
                if event.dragging() {
                    page.look_at(pulled(event.position.x), cx);
                }
            }))
            .child(canvas(move |bounds, _, _| keep.set(bounds), |_, (), _, _| ()).absolute().inset_0().size_full())
            .child(
                stream(heat.record.counts.clone(), heat.record.from, heat.record.most, quiet_here(cx))
                    .absolute()
                    .top_0()
                    .left_0()
                    .w_full()
                    .h(tall),
            )
            .child(shown)
            .child(handle)
            .child(
                div().absolute().top(rem(1.2)).left_0().right_0().h(rem(0.7)).text_color(of.ink_faint).children(ticks),
            )
            .into_any_element()
    }
}

fn quiet_here(cx: &App) -> gpui::Hsla {
    quiet(cx).opacity(0.8)
}
