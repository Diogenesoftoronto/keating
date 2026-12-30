//! A slider that looks like a ruler. Its number stands beside its name, and can be typed as well.

use std::rc::Rc;

use gpui::{
    App, BoxShadow, Context, ElementId, Entity, FocusHandle, Hsla, IntoElement, RenderOnce, SharedString, Subscription,
    Window,
    base::{self, A11yDisabledExt as _, input::InputEvent},
    component::{
        Sizable as _,
        input::{Escape, Input, InputState},
    },
    div, point,
    prelude::*,
    px, relative,
};
use keating_contracts::{document::chart::Area, number, scale::Scale};
use keating_kit::{ActiveLook as _, Colours, Dress as _, dress, rem, tip::Tip as _};

use crate::{
    pen::{picture, zoom},
    slide::{OnChange, Slide},
};

/// Half as wide as the thumb. The rail begins and ends so far from the sides.
const HALF: f32 = 6.0;

#[derive(IntoElement)]
pub(crate) struct Ruler {
    id: ElementId,
    label: SharedString,
    scale: Scale,
    value: f64,
    start: Option<f64>,
    format: Box<dyn Fn(f64) -> String>,
    is_disabled: bool,
    on_change: OnChange,
}

/// `on_change` hears each number that the learner chooses, also when it is the same again.
pub(crate) fn ruler(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    scale: Scale,
    value: f64,
    on_change: impl Fn(f64, &mut Window, &mut App) + 'static,
) -> Ruler {
    Ruler {
        id: id.into(),
        label: label.into(),
        scale,
        value,
        start: None,
        format: Box::new(number::text),
        is_disabled: false,
        on_change: Rc::new(on_change),
    }
}

impl Ruler {
    /// Marks where the author began, so that a learner sees how far they went.
    pub fn start(mut self, start: f64) -> Self {
        self.start = Some(start);
        self
    }

    /// How a number is written, with its unit.
    pub fn format(mut self, format: impl Fn(f64) -> String + 'static) -> Self {
        self.format = Box::new(format);
        self
    }

    pub fn disabled(mut self, is_disabled: bool) -> Self {
        self.is_disabled = is_disabled;
        self
    }
}

/// The number beside the name.
struct Number {
    focus: FocusHandle,
    /// Open while the learner types another one.
    field: Option<(Entity<InputState>, Subscription)>,
}

impl Number {
    /// What is typed counts as soon as the learner goes on.
    fn open(&mut self, slide: &Slide, window: &mut Window, cx: &mut Context<Self>) {
        let written = number::text(slide.value);
        let field = cx.new(|cx| InputState::new(window, cx).default_value(written.clone()));
        field.update(cx, |field, cx| {
            field.focus(window, cx);
            field.select_all(window, cx);
        });
        let slide = slide.clone();
        let hearing = cx.subscribe_in(&field, window, move |number, field, event: &InputEvent, window, cx| {
            let has_confirmed = matches!(event, InputEvent::PressEnter { .. });
            if !has_confirmed && !matches!(event, InputEvent::Blur) {
                return;
            }
            let typed = field.read(cx).value();
            if let Some(value) = slide.scale.typed(&typed).filter(|_| typed != written.as_str()) {
                slide.set(value, window, cx);
            }
            number.close(has_confirmed, window, cx);
        });
        self.field = Some((field, hearing));
        cx.notify();
    }

    fn close(&mut self, keeps_keyboard: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.field = None;
        if keeps_keyboard {
            window.focus(&self.focus, cx);
        }
        cx.notify();
    }
}

fn shade(colour: Hsla, offset: f32, spread: f32) -> BoxShadow {
    BoxShadow {
        color: colour,
        offset: point(px(offset), px(offset)),
        blur_radius: px(0.0),
        spread_radius: px(spread),
        inset: false,
    }
}

/// The thumb under the pointer, or in the learner's hand.
fn lifted<S: Styled>(thumb: S, zoom: f32, of: Colours) -> S {
    let shadow = vec![shade(of.green_deep, 3.0, 1.0), shade(of.paper, 0.0, 2.0)];
    thumb.ml(px((-HALF - 1.0) * zoom)).mt(px(-1.0)).shadow(shadow)
}

impl RenderOnce for Ruler {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let slide = Slide::new(self.id.clone(), self.scale, self.value, HALF, self.on_change.clone(), window, cx);
        let number = window
            .use_keyed_state((self.id.clone(), "number"), cx, |_, cx| Number { focus: cx.focus_handle(), field: None });
        let shown = SharedString::from((self.format)(self.value));
        let label = div()
            .min_w_0()
            .mono(0.48, cx)
            .line_height(relative(1.5))
            .text_color(cx.colours().ink_soft)
            .child(self.label.clone());
        let row = div()
            .flex()
            .items_baseline()
            .justify_between()
            .gap(rem(0.38))
            .child(label)
            .child(self.number(&number, &slide, &shown, cx));
        div()
            .id(self.id.clone())
            .flex()
            .flex_col()
            .gap(rem(0.1))
            .min_w_0()
            .when(self.is_disabled, |this| this.opacity(0.54))
            .child(row)
            .child(self.track(&slide, shown, window, cx))
    }
}

impl Ruler {
    /// The number beside the name, or the field to type another one.
    fn number(&self, number: &Entity<Number>, slide: &Slide, shown: &SharedString, cx: &App) -> gpui::AnyElement {
        let (of, state, number) = (cx.colours(), number.read(cx), number.clone());
        if let Some((field, _)) = &state.field {
            return div()
                .flex()
                .flex_none()
                .items_center()
                .w(rem(2.915))
                // As high as the number that it stands for.
                .h(rem(0.795))
                .overflow_hidden()
                .px(rem(0.144))
                .rounded(rem(0.096))
                .bg(of.paper_deep)
                .capture_action(move |_: &Escape, window, cx| {
                    cx.stop_propagation();
                    number.update(cx, |number, cx| number.close(true, window, cx));
                })
                .child(
                    Input::new(field)
                        .aria_label(format!("{} numeric value", self.label))
                        .appearance(false)
                        .xsmall()
                        .px_0()
                        .mono(0.53, cx)
                        .text_right(),
                )
                .into_any_element();
        }
        let slide = slide.clone();
        base::Button::new("number")
            .accessibility_label(format!("{shown}. Type an exact {}", self.label))
            .track_focus(&state.focus)
            .disabled(self.is_disabled)
            .flex_none()
            .px(rem(0.144))
            .mr(rem(-0.144))
            .mono(0.53, cx)
            .font_weight(dress::MEDIUM)
            .line_height(relative(1.5))
            .border_b_1()
            .border_dashed()
            .border_color(of.ink_faint)
            .when(!self.is_disabled, |this| {
                this.cursor_text().tip("Type an exact value").hover(|style| style.bg(of.wash))
            })
            .focus_visible(|style| style.focus_line(cx))
            .on_click(move |_, window, cx| number.update(cx, |number, cx| number.open(&slide, window, cx)))
            .child(shown.clone())
            .into_any_element()
    }

    /// The rail with its thumb.
    fn track(&self, slide: &Slide, shown: SharedString, window: &Window, cx: &App) -> impl IntoElement + use<> {
        let (of, zoom) = (cx.colours(), zoom(window));
        let unit = move |length: f32| px(length * zoom);
        let (is_held, is_free) = (slide.is_held(cx), !self.is_disabled);
        let has_keyboard = slide.has_keyboard(window, cx);
        let share = self.scale.share(self.value) as f32;
        let start = self.start.map(|start| self.scale.share(start) as f32);

        let marks = picture(zoom, move |pen| {
            let width = pen.size.width;
            let mut bar = |x: f32, y: f32, width: f32, height: f32, colour: Hsla| {
                pen.block(Area { x: x.round(), y, width, height }, 0.0, Some(colour), None);
            };
            bar(0.0, 9.0, width, 2.0, of.line);
            for tick in 0..=20 {
                let (height, colour) = if tick % 5 == 0 { (5.0, of.ink_faint) } else { (3.0, of.line) };
                bar(width * tick as f32 / 20.0, 15.0, 1.0, height, colour);
            }
            bar(0.0, 8.0, width * share, 4.0, of.green_deep);
            if let Some(start) = start {
                bar(width * start, 2.0, 1.0, 16.0, of.ink_faint.opacity(0.75));
            }
        });
        // It lies over what stands above, and pushes nothing away.
        let tag = (is_held || has_keyboard).then(|| {
            let words = div()
                .flex_none()
                .px(rem(0.24))
                .py(rem(0.048))
                .bg(of.ink)
                .text_color(of.paper)
                .mono(0.457, cx)
                .font_weight(dress::MEDIUM)
                .line_height(relative(1.4))
                .whitespace_nowrap()
                .child(shown.clone());
            div()
                .absolute()
                .bottom(relative(1.0))
                .left(relative(0.5))
                .w_0()
                .mb(unit(5.0))
                .flex()
                .justify_center()
                .child(words)
        });
        let thumb = div()
            .absolute()
            .top(unit(4.0))
            .left(relative(share))
            .ml(unit(-HALF))
            .size(unit(2.0 * HALF))
            .bg(of.ink)
            .shadow(vec![shade(of.paper, 0.0, 2.0)])
            .when(is_held, |this| lifted(this, zoom, of))
            .when(is_free && !is_held, |this| this.group_hover("ruler", |style| lifted(style, zoom, of)))
            .when(has_keyboard, |this| this.focus_line(cx))
            .children(tag);
        let started = self.start.filter(|start| *start != self.value);
        let started = started.map(|start| format!("It started at {}.", (self.format)(start)));
        slide
            .control("track", self.label.clone(), shown, is_free, cx)
            .group("ruler")
            .relative()
            .h(unit(22.0))
            .when_some(started, |this, started| this.aria_description(started))
            .child(
                div()
                    .absolute()
                    .top_0()
                    .bottom_0()
                    .left(unit(HALF))
                    .right(unit(HALF))
                    .child(marks)
                    .when(is_free, |this| this.child(slide.rail()))
                    .child(thumb),
            )
            .a11y_disabled(self.is_disabled)
    }
}
