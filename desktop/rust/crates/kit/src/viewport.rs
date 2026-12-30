//! A stage for a drawing that can be larger than its place on the page. The learner drags it, scrolls it, and
//! makes it larger or smaller, also with the keyboard: arrows, plus, minus, and zero for the size it had first.
//!
//! A view keeps an `Entity<Viewport>`. It puts [`Viewport::tools`] where its buttons belong and draws
//! [`Viewport::stage`] with the drawing in the size that it is told.

use gpui::{
    AnyElement, App, Bounds, Context, CursorStyle, Div, FocusHandle, KeyDownEvent, MouseButton, MouseDownEvent,
    MouseMoveEvent, MouseUpEvent, Pixels, Point, Role, ScrollHandle, SharedString, Size, canvas, div, point,
    prelude::*, px, size,
};

use crate::{
    ActiveLook as _,
    button::icon_button,
    dress::Dress as _,
    glyph::Glyph,
    look::rem,
    pattern,
    words::{Named, named},
};

const SMALLEST: f32 = 0.5;
const LARGEST: f32 = 3.0;
const STEP: f32 = 0.25;
/// A drawing that is too wide for its place is made smaller, down to this. More than that nobody can read.
const LEGIBLE: f32 = 0.7;

pub struct Viewport {
    /// Nothing until the learner chose one.
    zoom: Option<f32>,
    /// Whether a small drawing is enlarged until it fills its place.
    is_filled: bool,
    /// The size of the place, once it is on the page.
    place: Size<Pixels>,
    scroll: ScrollHandle,
    /// Where the pointer took hold, and where the drawing was then.
    grip: Option<(Point<Pixels>, Point<Pixels>)>,
    focus: FocusHandle,
}

impl Viewport {
    pub fn new(cx: &mut Context<Self>) -> Self {
        Self {
            zoom: None,
            is_filled: false,
            place: Size::default(),
            scroll: ScrollHandle::new(),
            grip: None,
            focus: cx.focus_handle(),
        }
    }

    /// For a place that is there for this drawing alone. A small one is enlarged until it fills the place.
    pub fn filled(cx: &mut Context<Self>) -> Self {
        Self { is_filled: true, ..Self::new(cx) }
    }

    /// How large a drawing of this size is drawn.
    pub fn zoom(&self, drawing: Size<Pixels>) -> f32 {
        let fitting = || {
            if self.place.width <= px(0.0) || drawing.width <= px(0.0) {
                return 1.0;
            }
            let (width, height) = (self.place.width / drawing.width, self.place.height / drawing.height);
            if self.is_filled { width.min(height).clamp(LEGIBLE, 2.0) } else { width.clamp(LEGIBLE, 1.0) }
        };
        self.zoom.unwrap_or_else(fitting)
    }

    fn set_zoom(&mut self, zoom: f32, drawing: Size<Pixels>, cx: &mut Context<Self>) {
        let before = self.zoom(drawing);
        let zoom = zoom.clamp(SMALLEST, LARGEST);
        // What was in the middle stays in the middle.
        let middle = point(self.place.width / 2.0, self.place.height / 2.0);
        let offset = self.scroll.offset();
        let grown = |offset: Pixels, middle: Pixels| (middle - (middle - offset) * (zoom / before)).min(px(0.0));
        self.scroll.set_offset(point(grown(offset.x, middle.x), grown(offset.y, middle.y)));
        self.zoom = Some(zoom);
        cx.notify();
    }

    fn pan(&mut self, by: Point<Pixels>, cx: &mut Context<Self>) {
        self.move_to(self.scroll.offset() + by, cx);
    }

    fn move_to(&mut self, offset: Point<Pixels>, cx: &mut Context<Self>) {
        let furthest = self.scroll.max_offset();
        let within = |offset: Pixels, furthest: Pixels| offset.min(px(0.0)).max(-furthest);
        self.scroll.set_offset(point(within(offset.x, furthest.x), within(offset.y, furthest.y)));
        cx.notify();
    }

    fn press(&mut self, event: &KeyDownEvent, drawing: Size<Pixels>, cx: &mut Context<Self>) {
        let held = event.keystroke.modifiers;
        if held.control || held.alt || held.platform {
            return;
        }
        let (step, zoom) = (px(60.0), self.zoom(drawing));
        match event.keystroke.key.as_str() {
            "left" => self.pan(point(step, px(0.0)), cx),
            "right" => self.pan(point(-step, px(0.0)), cx),
            "up" => self.pan(point(px(0.0), step), cx),
            "down" => self.pan(point(px(0.0), -step), cx),
            "+" | "=" => self.set_zoom(zoom + STEP, drawing, cx),
            "-" => self.set_zoom(zoom - STEP, drawing, cx),
            "0" => {
                self.zoom = None;
                self.scroll.set_offset(Point::default());
                cx.notify();
            }
            _ => return,
        }
        cx.stop_propagation();
    }

    /// The buttons that move the drawing and change its size. `drawing` is its size at 100 %.
    pub fn tools(&self, name: &str, drawing: Size<Pixels>, cx: &mut Context<Self>) -> Div {
        let zoom = self.zoom(drawing);
        let id = |tool: &str| SharedString::from(format!("{name} {tool}"));
        let step = px(120.0);
        let pan = |tool, glyph, label, by: Point<Pixels>, cx: &mut Context<Self>| {
            let act = cx.listener(move |stage: &mut Self, _, _, cx| stage.pan(by, cx));
            icon_button(id(tool), glyph, label).small().on_click(act)
        };
        let scale = |tool, glyph, label, by: f32, is_at_end: bool, cx: &mut Context<Self>| {
            let act = cx.listener(move |stage: &mut Self, _, _, cx| stage.set_zoom(zoom + by, drawing, cx));
            icon_button(id(tool), glyph, label).small().disabled(is_at_end).on_click(act)
        };
        let share = format!("{} %", (zoom * 100.0).round());
        div()
            .flex()
            .items_center()
            .gap(rem(0.1))
            .child(pan("left", Glyph::Left, "Move left", point(step, px(0.0)), cx))
            .child(pan("right", Glyph::Right, "Move right", point(-step, px(0.0)), cx))
            .child(scale("smaller", Glyph::Minus, "Zoom out", -STEP, zoom <= SMALLEST, cx))
            .child(
                named(id("zoom"), Role::Status, share.clone())
                    .min_w(rem(1.6))
                    .text_center()
                    .mono(0.5, cx)
                    .text_color(cx.colours().ink_soft)
                    .child(share),
            )
            .child(scale("larger", Glyph::Plus, "Zoom in", STEP, zoom >= LARGEST, cx))
    }

    /// The drawing on its grid. `draw` gets the size at which it is drawn, where 1 is 100 %. What it gives back
    /// fills a box of `drawing` times that. The caller sets the height of the stage.
    pub fn stage(
        &self,
        name: &str,
        label: impl Into<SharedString>,
        drawing: Size<Pixels>,
        draw: impl FnOnce(f32) -> AnyElement,
        cx: &mut Context<Self>,
    ) -> Named {
        let zoom = self.zoom(drawing);
        let (width, height) = (drawing.width * zoom, drawing.height * zoom);
        let is_held = self.grip.is_some();
        let measure = {
            let (stage, known) = (cx.weak_entity(), self.place);
            move |bounds: Bounds<Pixels>, _: &mut gpui::Window, cx: &mut App| {
                if bounds.size != known {
                    let stage = stage.clone();
                    cx.defer(move |cx| {
                        stage
                            .update(cx, |stage, cx| {
                                stage.place = bounds.size;
                                cx.notify();
                            })
                            .ok();
                    });
                }
            }
        };
        let take = cx.listener(|stage: &mut Self, event: &MouseDownEvent, _, cx| {
            stage.grip = Some((event.position, stage.scroll.offset()));
            cx.notify();
        });
        let drag = cx.listener(|stage: &mut Self, event: &MouseMoveEvent, _, cx| match stage.grip {
            Some((from, offset)) if event.pressed_button == Some(MouseButton::Left) => {
                stage.move_to(offset + (event.position - from), cx);
            }
            // The button was let go where the stage could not see it.
            Some(_) => stage.let_go(cx),
            None => {}
        });
        let let_go = |stage: &mut Self, _: &MouseUpEvent, _: &mut gpui::Window, cx: &mut Context<Self>| {
            stage.let_go(cx);
        };
        let press = cx.listener(move |stage: &mut Self, event: &KeyDownEvent, _, cx| stage.press(event, drawing, cx));
        let of = cx.colours();
        named(SharedString::from(format!("{name} stage")), Role::Image, label)
            .relative()
            .overflow_hidden()
            .bg(of.paper)
            .track_focus(&self.focus)
            .tab_index(0)
            .on_key_down(press)
            .focus_visible(|style| style.inner_focus_line(of.green_deep))
            .child(pattern::grid(cx))
            .child(canvas(measure, |_, (), _, _| {}).absolute().inset_0().size_full())
            .child(
                div()
                    .id(SharedString::from(format!("{name} drawing")))
                    .size_full()
                    .overflow_scroll()
                    .track_scroll(&self.scroll)
                    .cursor(if is_held { CursorStyle::ClosedHand } else { CursorStyle::OpenHand })
                    .on_mouse_down(MouseButton::Left, take)
                    .on_mouse_move(drag)
                    .on_mouse_up(MouseButton::Left, cx.listener(let_go))
                    .on_mouse_up_out(MouseButton::Left, cx.listener(let_go))
                    .child(
                        div()
                            .flex()
                            .min_w_full()
                            .min_h_full()
                            .w(width)
                            .child(div().relative().flex_none().m_auto().w(width).h(height).child(draw(zoom))),
                    ),
            )
    }

    fn let_go(&mut self, cx: &mut Context<Self>) {
        self.grip = None;
        cx.notify();
    }
}

/// The height of a stage for a drawing of this size: as high as the drawing, if that leaves room for the lesson.
pub fn stage_height(drawing: Size<Pixels>, zoom: f32, most: Pixels) -> Pixels {
    (drawing.height * zoom).min(most).max(px(80.0))
}

/// A drawing with some room around it.
pub fn with_margin(drawing: Size<Pixels>, margin: Pixels) -> Size<Pixels> {
    size(drawing.width + margin * 2.0, drawing.height + margin * 2.0)
}
