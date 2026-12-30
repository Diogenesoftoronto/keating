//! Picking things up and putting them down.
//!
//! With the pointer: drag a thing, or press it once, choose a place and press again. With the keyboard: Enter, the
//! arrow keys, and Enter. Escape leaves a thing where it was. A screen reader hears where it would go.

use std::{cell::Cell, rc::Rc, time::Duration};

use gpui::{
    App, Bounds, ClickEvent, Context, CursorStyle, DispatchPhase, ElementId, IntoElement, KeyDownEvent, MouseButton,
    MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Subscription, Window, base,
    base::motion::{Transition, transition},
    canvas, point,
    prelude::*,
    px, size,
};
use keating_contracts::document::chart::{Area, Point};

use super::{
    desk::{Desk, Kind},
    pen::{at, distance, zoom},
};

/// A press that slips by less than this is not a drag.
const SLIP: f32 = 4.0;
/// Letting go farther than this from the drawing puts a thing back.
const REACH: f32 = 24.0;
/// How long a thing takes to its place.
const GLIDE: Duration = Duration::from_millis(170);

/// How to do it with the keyboard, for the note beside a board.
pub(crate) const KEYS: &str =
    "Without dragging: press Enter on one, choose its place with the arrow keys, and press Enter again.";

/// Where a drawing stands in the window, and how large a pixel of the web app is there.
#[derive(Clone, Default)]
pub(crate) struct Ground(Rc<Cell<(Bounds<Pixels>, f32)>>);

impl Ground {
    fn spot(&self, position: gpui::Point<Pixels>) -> Point {
        let (bounds, zoom) = self.0.get();
        let from_corner = position - bounds.origin;
        at(f32::from(from_corner.x) / zoom, f32::from(from_corner.y) / zoom)
    }

    /// Whether a spot is on the drawing, or close to it.
    fn is_near(&self, spot: Point) -> bool {
        let (bounds, zoom) = self.0.get();
        let is_within = |spot: f32, length: Pixels| (-REACH..=f32::from(length) / zoom + REACH).contains(&spot);
        is_within(spot.x, bounds.size.width) && is_within(spot.y, bounds.size.height)
    }
}

/// Lets a thing slide to a new place. What is in the hand is there at once.
pub(crate) fn glide(id: impl Into<ElementId>, area: Area, is_in_hand: bool, window: &mut Window, cx: &mut App) -> Area {
    let wanted = Bounds::new(point(px(area.x), px(area.y)), size(px(area.width), px(area.height)));
    let time = if is_in_hand { Duration::ZERO } else { GLIDE };
    let now = transition((id, "place"), wanted, Transition::new(time), window, cx);
    Area {
        x: now.origin.x.into(),
        y: now.origin.y.into(),
        width: now.size.width.into(),
        height: now.size.height.into(),
    }
}

/// Something in the learner's hand, and where it goes when they let go of it now.
pub(crate) struct Held<T, P> {
    pub thing: T,
    pub place: Option<P>,
    hand: Hand,
    /// Whoever goes on to another control lets go of it.
    _keyboard: Option<Subscription>,
}

enum Hand {
    Keys,
    Pointer {
        /// The part of the thing that the pointer took: from 0 to 1, across and down.
        grip: [f32; 2],
        at: Point,
        from: Point,
        /// After a press without a drag, the thing stays with the pointer.
        is_pressed: bool,
        has_moved: bool,
    },
}

impl<T, P> Held<T, P> {
    /// Where a thing of this size hangs from the pointer. Nothing when the keyboard moves it.
    pub fn corner(&self, width: f32, height: f32) -> Option<Point> {
        match self.hand {
            Hand::Pointer { grip, at: pointer, has_moved: true, .. } => {
                Some(at(pointer.x - grip[0] * width, pointer.y - grip[1] * height))
            }
            _ => None,
        }
    }
}

/// A kind with things that can be put somewhere else.
pub(crate) trait Holding: Kind {
    type Thing: Copy + PartialEq + 'static;
    type Place: Copy + PartialEq + 'static;

    fn held(&self) -> Option<&Held<Self::Thing, Self::Place>>;
    fn hand(&mut self) -> &mut Option<Held<Self::Thing, Self::Place>>;

    fn name(&self, thing: Self::Thing) -> String;
    fn can_hold(&self, thing: Self::Thing) -> bool;
    /// What a screen reader says after the name.
    fn standing(&self, thing: Self::Thing) -> Option<String> {
        Some(self.words(thing, self.place(thing)?))
    }
    /// Where a thing is drawn.
    fn area(&self, thing: Self::Thing) -> Option<Area>;
    fn place(&self, thing: Self::Thing) -> Option<Self::Place>;
    /// Everywhere it could go.
    fn places(&self, thing: Self::Thing) -> Vec<Self::Place>;
    /// The places that the arrow keys go through.
    fn stops(&self, thing: Self::Thing) -> Vec<Self::Place> {
        self.places(thing)
    }
    /// How far the pointer is from a place for this thing. Nothing when it is too far away to let go of it there.
    fn distance(&self, thing: Self::Thing, place: Self::Place, pointer: Point) -> Option<f32>;
    /// A place in words, such as `Step 2`.
    fn words(&self, thing: Self::Thing, place: Self::Place) -> String;
    fn put(&mut self, thing: Self::Thing, place: Self::Place) -> Option<String>;
}

impl<K: Holding> Desk<K> {
    /// A thing that can be picked up. Whoever draws it gives it its area and its looks.
    pub fn thing(&self, id: impl Into<ElementId>, thing: K::Thing, cx: &Context<Self>) -> base::Button {
        let is_free = self.is_open && self.kind.can_hold(thing);
        let is_held = self.kind.held().is_some_and(|held| held.thing == thing);
        base::Button::new(id)
            .accessibility_label(self.kind.name(thing))
            .when_some(self.kind.standing(thing), |this, standing| this.aria_description(standing))
            .disabled(!is_free)
            .when(is_free, |this| {
                this.cursor(if is_held { CursorStyle::ClosedHand } else { CursorStyle::OpenHand })
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |desk, event: &MouseDownEvent, _, cx| desk.take(thing, event.position, cx)),
                    )
                    .on_click(cx.listener(move |desk, event, window, cx| {
                        // The pointer has done its part before the click.
                        if matches!(event, ClickEvent::Keyboard(_)) {
                            desk.pick_up_or_put_down(thing, window, cx);
                        }
                    }))
                    .on_key_down(cx.listener(move |desk, event, _, cx| desk.steer(thing, event, cx)))
            })
    }

    /// Follows the pointer over the drawing, and beyond it while something is held. It lies under the drawing and
    /// fills it.
    pub fn watch(&self, cx: &Context<Self>) -> impl IntoElement + use<K> {
        let (desk, ground) = (cx.weak_entity(), self.ground.clone());
        let place = move |bounds: Bounds<Pixels>, window: &mut Window, _: &mut App| {
            ground.0.set((bounds, zoom(window)));
        };
        let listen = move |bounds: Bounds<Pixels>, (), window: &mut Window, _: &mut App| {
            let watching = desk.clone();
            window.on_mouse_event(move |event: &MouseMoveEvent, phase, window, cx| {
                if phase == DispatchPhase::Capture {
                    let is_pressed = event.pressed_button == Some(MouseButton::Left);
                    watching.update(cx, |desk, cx| desk.follow(event.position, is_pressed, window, cx)).ok();
                }
            });
            let watching = desk.clone();
            window.on_mouse_event(move |event: &MouseUpEvent, phase, window, cx| {
                if phase == DispatchPhase::Capture && event.button == MouseButton::Left {
                    watching.update(cx, |desk, cx| desk.release(window, cx)).ok();
                }
            });
            window.on_mouse_event(move |event: &MouseDownEvent, phase, _, cx| {
                if phase == DispatchPhase::Capture {
                    let is_here = event.button == MouseButton::Left && bounds.contains(&event.position);
                    let is_taken = desk.update(cx, |desk, cx| desk.press(is_here, cx)).unwrap_or(false);
                    if is_taken {
                        cx.stop_propagation();
                    }
                }
            });
        };
        canvas(place, listen).absolute().inset_0().size_full()
    }

    fn take(&mut self, thing: K::Thing, position: gpui::Point<Pixels>, cx: &mut Context<Self>) {
        let pointer = self.ground.spot(position);
        let Some(area) = self.kind.area(thing).filter(|_| self.kind.held().is_none()) else { return };
        let grip = [(pointer.x - area.x) / area.width, (pointer.y - area.y) / area.height];
        let hand = Hand::Pointer { grip, at: pointer, from: pointer, is_pressed: true, has_moved: false };
        let place = self.kind.place(thing);
        *self.kind.hand() = Some(Held { thing, place, hand, _keyboard: None });
        cx.notify();
    }

    fn follow(&mut self, position: gpui::Point<Pixels>, is_down: bool, window: &mut Window, cx: &mut Context<Self>) {
        let pointer = self.ground.spot(position);
        let is_near = self.ground.is_near(pointer);
        let Some(held) = self.kind.hand() else { return };
        let Hand::Pointer { at, from, is_pressed, has_moved, .. } = &mut held.hand else { return };
        // The button was let go where this window could not see it.
        if *is_pressed && !is_down {
            return self.release(window, cx);
        }
        *at = pointer;
        *has_moved |= distance(*from, pointer) > SLIP;
        if !*has_moved {
            return;
        }
        let thing = held.thing;
        let far = |place| Some((self.kind.distance(thing, place, pointer)?, place));
        let places = if is_near { self.kind.places(thing) } else { vec![] };
        let nearest = places.into_iter().filter_map(far).min_by(|one, two| one.0.total_cmp(&two.0));
        if let Some(held) = self.kind.hand() {
            held.place = nearest.map(|(_, place)| place);
        }
        cx.notify();
    }

    fn release(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Held { thing, hand: Hand::Pointer { is_pressed, has_moved, .. }, .. }) = self.kind.hand() else {
            return;
        };
        if !std::mem::replace(is_pressed, false) {
            return;
        }
        if *has_moved {
            return self.put_down(cx);
        }
        let thing = *thing;
        self.picked_up(thing, window, cx);
    }

    /// The pointer pressed somewhere. Whether that put down what it held.
    fn press(&mut self, is_here: bool, cx: &mut Context<Self>) -> bool {
        match self.kind.held() {
            Some(Held { hand: Hand::Pointer { is_pressed: false, .. }, .. }) if is_here => self.put_down(cx),
            Some(_) => self.leave(cx),
            None => return false,
        }
        true
    }

    fn pick_up_or_put_down(&mut self, thing: K::Thing, window: &mut Window, cx: &mut Context<Self>) {
        if self.kind.held().is_some() {
            return self.put_down(cx);
        }
        let place = self.kind.place(thing);
        *self.kind.hand() = Some(Held { thing, place, hand: Hand::Keys, _keyboard: None });
        self.picked_up(thing, window, cx);
    }

    fn picked_up(&mut self, thing: K::Thing, window: &mut Window, cx: &mut Context<Self>) {
        let focus = window.focused(cx);
        if let Some(held) = self.kind.hand() {
            held._keyboard = focus.map(|focus| cx.on_blur(&focus, window, |desk, _, cx| desk.leave(cx)));
        }
        let name = self.kind.name(thing);
        self.tell(Some(format!("{name}, picked up. Choose a place with the arrow keys and press Enter.")), cx);
    }

    fn steer(&mut self, thing: K::Thing, event: &KeyDownEvent, cx: &mut Context<Self>) {
        let Some(held) = self.kind.held().filter(|held| held.thing == thing) else { return };
        let stops = self.kind.stops(thing);
        let (now, last) = (stops.iter().position(|stop| Some(*stop) == held.place), stops.len().saturating_sub(1));
        let next = match event.keystroke.key.as_str() {
            "right" | "down" => now.map_or(0, |now| if now == last { 0 } else { now + 1 }),
            "left" | "up" => now.map_or(last, |now| if now == 0 { last } else { now - 1 }),
            "home" => 0,
            "end" => last,
            "escape" => {
                cx.stop_propagation();
                return self.leave(cx);
            }
            _ => return,
        };
        cx.stop_propagation();
        let Some(place) = stops.get(next).copied() else { return };
        if let Some(held) = self.kind.hand() {
            (held.place, held.hand) = (Some(place), Hand::Keys);
        }
        let words = self.kind.words(thing, place);
        self.tell(Some(words), cx);
    }

    fn put_down(&mut self, cx: &mut Context<Self>) {
        let Some(held) = self.kind.hand().take() else { return };
        match held.place.and_then(|place| self.kind.put(held.thing, place)) {
            Some(said) => self.moved(Some(said), cx),
            None => self.say_left(held.thing, cx),
        }
    }

    /// Puts what is held back where it was.
    fn leave(&mut self, cx: &mut Context<Self>) {
        if let Some(held) = self.kind.hand().take() {
            self.say_left(held.thing, cx);
        }
    }

    fn say_left(&mut self, thing: K::Thing, cx: &mut Context<Self>) {
        let name = self.kind.name(thing);
        self.tell(Some(format!("{name} is where it was.")), cx);
    }
}
