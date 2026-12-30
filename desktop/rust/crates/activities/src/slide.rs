//! What moves a point along a line of numbers: the mouse, a finger, the keyboard and a screen reader.

use std::rc::Rc;

use gpui::{
    App, Context, DispatchPhase, ElementId, Entity, FocusHandle, HitboxBehavior, IntoElement, KeyDownEvent,
    MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point, Role, SharedString, TouchDragEvent,
    TouchPhase, Window,
    accesskit::{Action, ActionData, Orientation},
    canvas,
    prelude::*,
    px,
};
use keating_contracts::scale::Scale;
use keating_kit::{Named, named};

use crate::pen::{Ground, zoom};

/// Hears each number that the learner chooses, also when it is the same again.
pub(crate) type OnChange = Rc<dyn Fn(f64, &mut Window, &mut App)>;

/// What stays from one frame to the next.
struct Rail {
    focus: FocusHandle,
    ground: Ground,
    grip: Option<Grip>,
}

/// The point in the learner's hand.
#[derive(Clone, Copy)]
struct Grip {
    /// So far right of its middle.
    off: f32,
    /// Where the finger came down. A mouse has no such place.
    finger: Option<Point<Pixels>>,
}

/// A slider as it was drawn last, for whatever moves it.
#[derive(Clone)]
pub(crate) struct Slide {
    rail: Entity<Rail>,
    pub scale: Scale,
    pub value: f64,
    /// Half as wide as the point, in the web app's pixels.
    half: f32,
    /// So many presses of an arrow key are one of Page Up.
    page: f64,
    on_change: OnChange,
}

impl Slide {
    pub fn new(
        id: impl Into<ElementId>,
        scale: Scale,
        value: f64,
        half: f32,
        on_change: OnChange,
        window: &mut Window,
        cx: &mut App,
    ) -> Self {
        let start = |_: &mut Window, cx: &mut Context<Rail>| Rail {
            focus: cx.focus_handle(),
            ground: Ground::default(),
            grip: None,
        };
        let rail = window.use_keyed_state(id, cx, start);
        Self { rail, scale, value, half, page: scale.page(), on_change }
    }

    pub fn page(mut self, presses: f64) -> Self {
        self.page = presses;
        self
    }

    pub fn set(&self, value: f64, window: &mut Window, cx: &mut App) {
        (self.on_change)(value, window, cx);
    }

    /// Whether the point is in the learner's hand.
    pub fn is_held(&self, cx: &App) -> bool {
        self.rail.read(cx).grip.is_some()
    }

    /// Whether the keyboard moves it now.
    pub fn has_keyboard(&self, window: &Window, cx: &App) -> bool {
        self.rail.read(cx).focus.is_focused(window) && window.last_input_was_keyboard()
    }

    /// Takes the point. A press beside it brings it there.
    fn take(&self, position: Point<Pixels>, finger: Option<Point<Pixels>>, window: &mut Window, cx: &mut App) {
        let ground = self.rail.read(cx).ground.clone();
        let off = ground.spot(position).x - self.scale.share(self.value) as f32 * ground.size().width;
        let is_beside = off.abs() > self.half;
        self.hold(Some(Grip { off: if is_beside { 0.0 } else { off }, finger }), cx);
        if is_beside {
            self.follow(position, window, cx);
        }
    }

    fn hold(&self, grip: Option<Grip>, cx: &mut App) {
        self.rail.update(cx, |rail, cx| {
            rail.grip = grip;
            cx.notify();
        });
    }

    fn follow(&self, position: Point<Pixels>, window: &mut Window, cx: &mut App) {
        let rail = self.rail.read(cx);
        let (Some(grip), width) = (rail.grip, rail.ground.size().width) else { return };
        if width > 0.0 {
            let share = (rail.ground.spot(position).x - grip.off) / width;
            self.set(self.scale.at(f64::from(share).clamp(0.0, 1.0)), window, cx);
        }
    }

    /// Goes so many presses of an arrow key farther.
    fn go(&self, presses: f64, window: &mut Window, cx: &mut App) {
        self.set(self.scale.farther(self.value, presses), window, cx);
    }

    fn press(&self, event: &KeyDownEvent, window: &mut Window, cx: &mut App) {
        if event.keystroke.modifiers.modified() {
            return;
        }
        match event.keystroke.key.as_str() {
            "left" | "down" => self.go(-1.0, window, cx),
            "right" | "up" => self.go(1.0, window, cx),
            "pagedown" => self.go(-self.page, window, cx),
            "pageup" => self.go(self.page, window, cx),
            "home" => self.set(self.scale.at(0.0), window, cx),
            "end" => self.set(self.scale.at(1.0), window, cx),
            _ => return,
        }
        cx.stop_propagation();
    }

    /// The slider itself, with everything that a screen reader says of it. Whoever draws it puts a [`Self::rail`] in.
    pub fn control(
        &self,
        id: impl Into<ElementId>,
        name: impl Into<SharedString>,
        shown: SharedString,
        is_free: bool,
        cx: &App,
    ) -> Named {
        let steer = |presses: f64| {
            let slide = self.clone();
            move |_: Option<&ActionData>, window: &mut Window, cx: &mut App| slide.go(presses, window, cx)
        };
        let (taking, pressing, setting) = (self.clone(), self.clone(), self.clone());
        named(id, Role::Slider, name)
            .track_focus(&self.rail.read(cx).focus.clone().tab_stop(is_free))
            .aria_orientation(Orientation::Horizontal)
            .aria_value(shown)
            .aria_numeric_value(self.value)
            .aria_min_numeric_value(self.scale.min)
            .aria_max_numeric_value(self.scale.max)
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
                            setting.set(setting.scale.nearest(*value), window, cx);
                        }
                    })
            })
    }

    /// Follows the mouse, or a finger, wherever it goes. It fills its parent, which reaches from the least number to
    /// the greatest.
    pub fn rail(&self) -> impl IntoElement + use<> {
        let slide = self.clone();
        let place = {
            let slide = slide.clone();
            move |bounds: gpui::Bounds<Pixels>, window: &mut Window, cx: &mut App| {
                slide.rail.read(cx).ground.set(bounds, window);
                window.insert_hitbox(bounds.dilate(px(slide.half * zoom(window))), HitboxBehavior::Normal)
            }
        };
        let listen = move |_, hitbox: gpui::Hitbox, window: &mut Window, _: &mut App| {
            let is_with_mouse = |slide: &Self, cx: &App| {
                matches!(slide.rail.read(cx).grip, Some(Grip { finger: None, .. })) //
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
                if slide.rail.read(cx).grip.is_none_or(|grip| grip.finger != finger) {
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
