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
    desk::{Desk, Kind, Said},
    pen::{at, distance, zoom},
};

/// A press that slips by less than this is not a drag.
const SLIP: f32 = 4.0;
/// Letting go farther than this from the drawing puts a thing back.
const REACH: f32 = 24.0;
/// How long a thing takes to its place.
const GLIDE: Duration = Duration::from_millis(170);

/// How to do it with the keyboard, for the note beside a board. `what` is the thing to begin with.
pub(crate) fn keys(what: &str) -> String {
    format!("Without dragging: press Enter on {what}, choose its place with the arrow keys, and press Enter again.")
}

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

    /// Whether it was picked up to stay in the hand, and has not been moved yet by the pointer.
    pub fn is_waiting(&self) -> bool {
        matches!(self.hand, Hand::Keys | Hand::Pointer { is_pressed: false, has_moved: false, .. })
    }

    /// Whether it is at the pointer.
    pub fn is_dragged(&self) -> bool {
        matches!(self.hand, Hand::Pointer { has_moved: true, .. })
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
    /// The place where nothing else is, for a thing that can lie anywhere. Its middle is there.
    fn anywhere(&self, _thing: Self::Thing, _middle: Point) -> Option<Self::Place> {
        None
    }
    /// The place a little to one side of another one, for the arrow keys with Shift.
    fn beside(&self, _thing: Self::Thing, _place: Option<Self::Place>, _way: [f32; 2]) -> Option<Self::Place> {
        None
    }
    /// What to do with a thing that the keyboard has picked up.
    fn help(&self, _thing: Self::Thing) -> &'static str {
        "Choose a place with the arrow keys and press Enter."
    }
    /// How far the pointer is from a place for this thing. Nothing when it is too far away to let go of it there.
    fn distance(&self, thing: Self::Thing, place: Self::Place, pointer: Point) -> Option<f32>;
    /// A place in words, such as `Step 2`.
    fn words(&self, thing: Self::Thing, place: Self::Place) -> String;
    /// Whoever takes something off the board that has the keyboard gives the keyboard to something else.
    fn put(
        desk: &mut Desk<Self>,
        thing: Self::Thing,
        place: Self::Place,
        window: &mut Window,
        cx: &mut Context<Desk<Self>>,
    ) -> Option<Said>;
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
            window.on_mouse_event(move |event: &MouseDownEvent, phase, window, cx| {
                if phase == DispatchPhase::Capture {
                    let is_here = event.button == MouseButton::Left && bounds.contains(&event.position);
                    let is_taken = desk.update(cx, |desk, cx| desk.press(is_here, window, cx)).unwrap_or(false);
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
        let place = nearest.map(|(_, place)| place).or_else(|| {
            let Area { width, height, .. } = self.kind.area(thing).filter(|_| is_near)?;
            let corner = self.kind.held()?.corner(width, height)?;
            self.kind.anywhere(thing, Point { x: corner.x + width / 2.0, y: corner.y + height / 2.0 })
        });
        if let Some(held) = self.kind.hand() {
            held.place = place;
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
            return self.put_down(window, cx);
        }
        let thing = *thing;
        self.picked_up(thing, window, cx);
    }

    /// The pointer pressed somewhere. Whether that put down what it held.
    fn press(&mut self, is_here: bool, window: &mut Window, cx: &mut Context<Self>) -> bool {
        match self.kind.held() {
            Some(Held { hand: Hand::Pointer { is_pressed: false, .. }, .. }) if is_here => self.put_down(window, cx),
            Some(_) => self.leave(cx),
            None => return false,
        }
        true
    }

    fn pick_up_or_put_down(&mut self, thing: K::Thing, window: &mut Window, cx: &mut Context<Self>) {
        if self.kind.held().is_some() {
            return self.put_down(window, cx);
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
        let words = format!("{}, picked up. {}", self.kind.name(thing), self.kind.help(thing));
        self.tell(Some(words), cx);
    }

    fn steer(&mut self, thing: K::Thing, event: &KeyDownEvent, cx: &mut Context<Self>) {
        let Some(held) = self.kind.held().filter(|held| held.thing == thing) else { return };
        let (key, stops) = (event.keystroke.key.as_str(), self.kind.stops(thing));
        let way = match key {
            _ if !event.keystroke.modifiers.shift => None,
            "left" => Some([-1.0, 0.0]),
            "right" => Some([1.0, 0.0]),
            "up" => Some([0.0, -1.0]),
            "down" => Some([0.0, 1.0]),
            _ => None,
        };
        if let Some(place) = way.and_then(|way| self.kind.beside(thing, held.place, way)) {
            cx.stop_propagation();
            return self.aim(thing, place, cx);
        }
        let (now, last) = (stops.iter().position(|stop| Some(*stop) == held.place), stops.len().saturating_sub(1));
        let next = match key {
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
        if let Some(place) = stops.get(next) {
            self.aim(thing, *place, cx);
        }
    }

    /// The keyboard chose a place.
    fn aim(&mut self, thing: K::Thing, place: K::Place, cx: &mut Context<Self>) {
        if let Some(held) = self.kind.hand() {
            (held.place, held.hand) = (Some(place), Hand::Keys);
        }
        let words = self.kind.words(thing, place);
        self.tell(Some(words), cx);
    }

    fn put_down(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(held) = self.kind.hand().take() else { return };
        match held.place.and_then(|place| K::put(self, held.thing, place, window, cx)) {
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
