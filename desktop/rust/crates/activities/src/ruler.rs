//! A slider that looks like a ruler. Its number stands beside its name, and can be typed as well.

use std::rc::Rc;

use gpui::{
    App, BoxShadow, Context, DispatchPhase, ElementId, Entity, FocusHandle, HitboxBehavior, Hsla, IntoElement,
    KeyDownEvent, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point, RenderOnce, Role,
    SharedString, Subscription, TouchDragEvent, TouchPhase, Window,
    accesskit::{Action, ActionData, Orientation},
    base::{self, A11yDisabledExt as _, input::InputEvent},
    canvas,
    component::{
        Sizable as _,
        input::{Escape, Input, InputState},
    },
    div, point,
    prelude::*,
    px, relative,
};
use keating_contracts::{document::chart::Area, number, scale::Scale};
use keating_kit::{ActiveLook as _, Colours, Dress as _, dress, named, rem, tip::Tip as _};

use crate::pen::{Ground, picture, zoom};

/// Half as wide as the thumb. The rail begins and ends so far from the sides.
const HALF: f32 = 6.0;

type OnChange = Rc<dyn Fn(f64, &mut Window, &mut App)>;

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

struct State {
    /// The two parts that can have the keyboard.
    rail: FocusHandle,
    number: FocusHandle,
    ground: Ground,
    grip: Option<Grip>,
    /// Open while the learner types a number.
    field: Option<(Entity<InputState>, Subscription)>,
}

/// The thumb in the learner's hand.
#[derive(Clone, Copy)]
struct Grip {
    /// So far right of its middle.
    off: f32,
    /// Where the finger came down. A mouse has no such place.
    finger: Option<Point<Pixels>>,
}

impl State {
    fn new(cx: &mut Context<Self>) -> Self {
        Self { rail: cx.focus_handle(), number: cx.focus_handle(), ground: Ground::default(), grip: None, field: None }
    }

    /// What is typed counts as soon as the learner goes on.
    fn open(&mut self, slide: &Slide, window: &mut Window, cx: &mut Context<Self>) {
        let written = number::text(slide.value);
        let field = cx.new(|cx| InputState::new(window, cx).default_value(written.clone()));
        field.update(cx, |field, cx| {
            field.focus(window, cx);
            field.select_all(window, cx);
        });
        let (scale, on_change) = (slide.scale, slide.on_change.clone());
        let hearing = cx.subscribe_in(&field, window, move |state, field, event: &InputEvent, window, cx| {
            let has_confirmed = matches!(event, InputEvent::PressEnter { .. });
            if !has_confirmed && !matches!(event, InputEvent::Blur) {
                return;
            }
            let typed = field.read(cx).value();
            if let Some(value) = scale.typed(&typed).filter(|_| typed != written.as_str()) {
                on_change(value, window, cx);
            }
            state.close(has_confirmed, window, cx);
        });
        self.field = Some((field, hearing));
        cx.notify();
    }

    fn close(&mut self, keeps_keyboard: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.field = None;
        if keeps_keyboard {
            window.focus(&self.number, cx);
        }
        cx.notify();
    }
}

/// The slider as it was drawn last, for whatever moves it.
#[derive(Clone)]
struct Slide {
    state: Entity<State>,
    scale: Scale,
    value: f64,
    on_change: OnChange,
}

impl Slide {
    /// Takes the thumb. A press beside it brings it there.
    fn take(&self, position: Point<Pixels>, finger: Option<Point<Pixels>>, window: &mut Window, cx: &mut App) {
        let ground = self.state.read(cx).ground.clone();
        let off = ground.spot(position).x - self.scale.share(self.value) as f32 * ground.size().width;
        let is_beside = off.abs() > HALF;
        self.hold(Some(Grip { off: if is_beside { 0.0 } else { off }, finger }), cx);
        if is_beside {
            self.follow(position, window, cx);
        }
    }

    fn hold(&self, grip: Option<Grip>, cx: &mut App) {
        self.state.update(cx, |state, cx| {
            state.grip = grip;
            cx.notify();
        });
    }

    fn follow(&self, position: Point<Pixels>, window: &mut Window, cx: &mut App) {
        let state = self.state.read(cx);
        let (Some(grip), width) = (state.grip, state.ground.size().width) else { return };
        if width > 0.0 {
            let share = (state.ground.spot(position).x - grip.off) / width;
            (self.on_change)(self.scale.at(f64::from(share).clamp(0.0, 1.0)), window, cx);
        }
    }

    /// Goes so many presses of an arrow key farther.
    fn go(&self, presses: f64, window: &mut Window, cx: &mut App) {
        (self.on_change)(self.scale.farther(self.value, presses), window, cx);
    }

    fn press(&self, event: &KeyDownEvent, window: &mut Window, cx: &mut App) {
        if event.keystroke.modifiers.modified() {
            return;
        }
        match event.keystroke.key.as_str() {
            "left" | "down" => self.go(-1.0, window, cx),
            "right" | "up" => self.go(1.0, window, cx),
            "pagedown" => self.go(-self.scale.page(), window, cx),
            "pageup" => self.go(self.scale.page(), window, cx),
            "home" => (self.on_change)(self.scale.at(0.0), window, cx),
            "end" => (self.on_change)(self.scale.at(1.0), window, cx),
            _ => return,
        }
        cx.stop_propagation();
    }

    /// Follows the mouse, or a finger, wherever it goes. It lies on the rail and fills it.
    fn watch(&self) -> impl IntoElement + use<> {
        let slide = self.clone();
        let place = {
            let slide = slide.clone();
            move |bounds, window: &mut Window, cx: &mut App| {
                slide.state.read(cx).ground.set(bounds, window);
                window.insert_hitbox(bounds.dilate(px(HALF * zoom(window))), HitboxBehavior::Normal)
            }
        };
        let listen = move |_, hitbox: gpui::Hitbox, window: &mut Window, _: &mut App| {
            let is_with_mouse = |slide: &Self, cx: &App| {
                matches!(slide.state.read(cx).grip, Some(Grip { finger: None, .. })) //
            };
            let moving = slide.clone();
            window.on_mouse_event(move |event: &MouseMoveEvent, phase, window, cx| {
                if phase == DispatchPhase::Capture && is_with_mouse(&moving, cx) {
                    match event.pressed_button {
                        Some(MouseButton::Left) => moving.follow(event.position, window, cx),
                        // It was let go where this window could not see it.
                        _ => moving.hold(None, cx),
                    }
                }
            });
            let leaving = slide.clone();
            window.on_mouse_event(move |event: &MouseUpEvent, phase, _, cx| {
                let is_left = phase == DispatchPhase::Capture && event.button == MouseButton::Left;
                if is_left && is_with_mouse(&leaving, cx) {
                    leaving.hold(None, cx);
                }
            });
            window.on_mouse_event(move |event: &TouchDragEvent, phase, window, cx| {
                if phase != DispatchPhase::Bubble {
                    return;
                }
                let finger = Some(event.start_position);
                if event.phase == TouchPhase::Started {
                    if window.default_prevented() || !hitbox.is_hovered(window) {
                        return;
                    }
                    // Else the page would scroll.
                    window.prevent_default();
                    slide.take(event.start_position, finger, window, cx);
                }
                if slide.state.read(cx).grip.is_none_or(|grip| grip.finger != finger) {
                    return;
                }
                cx.stop_propagation();
                match event.phase {
                    TouchPhase::Started | TouchPhase::Moved => slide.follow(event.position, window, cx),
                    TouchPhase::Ended | TouchPhase::Cancelled => slide.hold(None, cx),
                }
            });
        };
        canvas(place, listen).absolute().inset_0().size_full()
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
        let state = window.use_keyed_state(self.id.clone(), cx, |_, cx| State::new(cx));
        let slide = Slide { state, scale: self.scale, value: self.value, on_change: self.on_change.clone() };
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
            .child(self.number(&slide, &shown, cx));
        div()
            .id(self.id.clone())
            .flex()
            .flex_col()
            .gap(rem(0.1))
            .min_w_0()
            .when(self.is_disabled, |this| this.opacity(0.54))
            .child(row)
            .child(self.track(&slide, &shown, window, cx))
    }
}

impl Ruler {
    /// The number beside the name, or the field to type another one.
    fn number(&self, slide: &Slide, shown: &SharedString, cx: &App) -> gpui::AnyElement {
        let (of, state) = (cx.colours(), slide.state.read(cx));
        if let Some((field, _)) = &state.field {
            let slide = slide.clone();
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
                    slide.state.update(cx, |state, cx| state.close(true, window, cx));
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
            .track_focus(&state.number)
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
            .on_click(move |_, window, cx| slide.state.update(cx, |state, cx| state.open(&slide, window, cx)))
            .child(shown.clone())
            .into_any_element()
    }

    /// The rail with its thumb.
    fn track(&self, slide: &Slide, shown: &SharedString, window: &Window, cx: &App) -> impl IntoElement + use<> {
        let (of, state, zoom) = (cx.colours(), slide.state.read(cx), zoom(window));
        let unit = move |length: f32| px(length * zoom);
        let (is_held, is_free) = (state.grip.is_some(), !self.is_disabled);
        let has_keyboard = state.rail.is_focused(window) && window.last_input_was_keyboard();
        let share = self.scale.share(self.value) as f32;
        let start = self.start.map(|start| self.scale.share(start) as f32);

        let rail = picture(zoom, move |pen| {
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
        let steer = |presses: f64| {
            let slide = slide.clone();
            move |_: Option<&ActionData>, window: &mut Window, cx: &mut App| slide.go(presses, window, cx)
        };
        let (taking, pressing, setting) = (slide.clone(), slide.clone(), slide.clone());
        named("track", Role::Slider, self.label.clone())
            .group("ruler")
            .relative()
            .h(unit(22.0))
            .track_focus(&state.rail.clone().tab_stop(is_free))
            .aria_orientation(Orientation::Horizontal)
            .aria_value(shown.clone())
            .aria_numeric_value(self.value)
            .aria_min_numeric_value(self.scale.min)
            .aria_max_numeric_value(self.scale.max)
            .when_some(started, |this, started| this.aria_description(started))
            .when(is_free, |this| {
                this.cursor_pointer()
                    .on_mouse_down(MouseButton::Left, move |event: &MouseDownEvent, window, cx| {
                        taking.take(event.position, None, window, cx);
                    })
                    .on_key_down(move |event, window, cx| pressing.press(event, window, cx))
                    .on_a11y_action(Action::Increment, steer(1.0))
                    .on_a11y_action(Action::Decrement, steer(-1.0))
                    .on_a11y_action(Action::SetValue, move |data, window, cx| {
                        if let Some(ActionData::NumericValue(value)) = data {
                            (setting.on_change)(setting.scale.nearest(*value), window, cx);
                        }
                    })
            })
            .child(
                div()
                    .absolute()
                    .top_0()
                    .bottom_0()
                    .left(unit(HALF))
                    .right(unit(HALF))
                    .child(rail)
                    .when(is_free, |this| this.child(slide.watch()))
                    .child(thumb),
            )
            .a11y_disabled(self.is_disabled)
    }
}
