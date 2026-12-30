//! A number that is dragged, such as a volume.

use std::rc::Rc;

use gpui::{
    App, Context, Entity, IntoElement, RenderOnce, SharedString, Subscription, Window,
    component::slider::{self, SliderEvent, SliderState},
    div,
    prelude::*,
};

type Act = Rc<dyn Fn(f32, &mut Window, &mut App)>;

/// A slider over a range of numbers. The arrow keys move it one step, and a press beside the thumb brings it there.
#[derive(IntoElement)]
pub struct Slider {
    id: SharedString,
    label: SharedString,
    value: f32,
    range: (f32, f32),
    step: f32,
    is_disabled: bool,
    on_change: Act,
    on_settle: Act,
}

/// From 0 to 100 in steps of one, unless it says otherwise. `on_change` hears each value on the way.
pub fn slider(
    id: impl Into<SharedString>,
    label: impl Into<SharedString>,
    value: f32,
    on_change: impl Fn(f32, &mut Window, &mut App) + 'static,
) -> Slider {
    Slider {
        id: id.into(),
        label: label.into(),
        value,
        range: (0.0, 100.0),
        step: 1.0,
        is_disabled: false,
        on_change: Rc::new(on_change),
        on_settle: Rc::new(|_, _, _| {}),
    }
}

impl Slider {
    pub fn range(mut self, from: f32, to: f32) -> Self {
        self.range = (from, to);
        self
    }

    pub fn step(mut self, step: f32) -> Self {
        self.step = step;
        self
    }

    pub fn disabled(mut self, is_disabled: bool) -> Self {
        self.is_disabled = is_disabled;
        self
    }

    /// Hears the value once it was changed and the learner let go, by the mouse or by a key.
    pub fn on_settle(mut self, act: impl Fn(f32, &mut Window, &mut App) + 'static) -> Self {
        self.on_settle = Rc::new(act);
        self
    }
}

struct Held {
    state: Entity<SliderState>,
    on_change: Act,
    on_settle: Act,
    has_moved: bool,
    _hearing: Subscription,
}

impl Held {
    fn new(slider: &Slider, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let (from, to) = slider.range;
        let state = cx.new(|_| SliderState::new().min(from).max(to).step(slider.step).default_value(slider.value));
        let hearing = cx.subscribe_in(&state, window, |held, _, event, window, cx| match event {
            SliderEvent::Change(value) => {
                held.has_moved = true;
                (held.on_change.clone())(value.end(), window, cx);
            }
            SliderEvent::Release(value) if std::mem::take(&mut held.has_moved) => {
                (held.on_settle.clone())(value.end(), window, cx);
            }
            SliderEvent::Release(_) => {}
        });
        let (on_change, on_settle) = (slider.on_change.clone(), slider.on_settle.clone());
        Self { state, on_change, on_settle, has_moved: false, _hearing: hearing }
    }
}

impl RenderOnce for Slider {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let held = window.use_keyed_state(self.id.clone(), cx, |window, cx| Held::new(&self, window, cx));
        let state = held.update(cx, |held, _| {
            (held.on_change, held.on_settle) = (self.on_change, self.on_settle);
            held.state.clone()
        });
        if state.read(cx).value().end() != self.value {
            state.update(cx, |state, cx| state.set_value(self.value, window, cx));
        }
        div()
            .id(self.id)
            .flex_1()
            .min_w_0()
            .child(slider::Slider::new(&state).accessibility_label(self.label).disabled(self.is_disabled).w_full())
    }
}
