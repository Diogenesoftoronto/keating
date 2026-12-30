//! A film with its controls, its chapters and all of its words.

use std::{cell::Cell, rc::Rc, time::Duration, time::Instant};

use gpui::{
    AnyElement, Bounds, Context, EventEmitter, FocusHandle, IntoElement, KeyDownEvent, MouseButton, MouseDownEvent,
    MouseMoveEvent, MouseUpEvent, Pixels, Render, Role, ScrollHandle, SharedString, Task, Window, base, canvas, div,
    prelude::*, px, relative,
};
use keating_activities::drawing::mix;
use keating_kit::{
    ActiveLook as _, Dress as _, Entry, Glyph, button, choice, dress, icon, icon_button, item, key, menu, named, rem,
    tabs, tip::Tip as _,
};
use keating_screen_codebases::{
    blocks::LineOf,
    dress::{Reading as _, measure, scrolls},
    inline::plain,
};

use super::{
    data::{Chapter, Reel},
    paint::{Moment, film},
};

/// Below this width a caption in the picture is too small to read. It then stands under it.
const READABLE: f32 = 660.0;
/// So long a chapter has to be there before the page hears of it: whoever drags past one does not open its file.
const DWELL: Duration = Duration::from_millis(150);
/// Into a chapter, going back means its start. Near the start it means the chapter before.
const REWIND: f32 = 3.0;
const SPEEDS: [f32; 6] = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];
/// The list of chapters stands beside the film from this width on, in the web app's rem.
const BESIDE: f32 = 46.3;

pub fn clock(seconds: f32) -> String {
    let seconds = seconds.max(0.0) as u32;
    format!("{}:{:02}", seconds / 60, seconds % 60)
}

/// The same for someone who hears it.
pub fn spoken(seconds: f32) -> String {
    let seconds = seconds.max(0.0) as u32;
    let part =
        |count: u32, name: &str| (count > 0).then(|| format!("{count} {name}{}", if count == 1 { "" } else { "s" }));
    let parts: Vec<_> = [part(seconds / 60, "minute"), part(seconds % 60, "second")].into_iter().flatten().collect();
    parts.join(" ")
}

/// The chapter that is on screen at a moment; the last one once the film is over.
fn chapter_at(chapters: &[Chapter], time: f32) -> usize {
    chapters.iter().rposition(|chapter| chapter.start <= time).unwrap_or(0)
}

/// The film has come to this chapter, or the learner picked it.
pub struct Reached(pub usize);

impl EventEmitter<Reached> for Player {}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Tab {
    Chapters,
    Transcript,
}

struct Running {
    since: Instant,
    from: f32,
}

pub struct Player {
    reel: Rc<Reel>,
    at: f32,
    running: Option<Running>,
    speed: f32,
    has_captions: bool,
    /// The film has been started, or a moment of it was looked for.
    is_open: bool,
    tab: Tab,
    /// The learner holds the bar.
    is_held: bool,
    pub(super) focus: FocusHandle,
    bar: FocusHandle,
    list: ScrollHandle,
    told: Option<usize>,
    width: f32,
    /// How wide the film and what stands beside it are together, in the web app's rem.
    room: f32,
    _telling: Option<Task<()>>,
}

impl Player {
    /// `at` is the chapter to open at. It opens at the beginning without one.
    pub fn new(reel: Rc<Reel>, at: Option<&str>, cx: &mut Context<Self>) -> Self {
        let from = at.and_then(|at| reel.chapters.iter().position(|chapter| chapter.id == at)).filter(|at| *at > 0);
        Self {
            at: from.map_or(0.0, |at| reel.chapters[at].settled),
            is_open: from.is_some(),
            told: from,
            reel,
            running: None,
            speed: 1.0,
            has_captions: true,
            tab: Tab::Chapters,
            is_held: false,
            focus: cx.focus_handle(),
            bar: cx.focus_handle().tab_stop(true),
            list: ScrollHandle::new(),
            width: 0.0,
            room: 0.0,
            _telling: None,
        }
    }

    /// Shows the same film in other colours. It goes on where it was.
    pub fn repaint(&mut self, reel: Rc<Reel>, cx: &mut Context<Self>) {
        self.reel = reel;
        cx.notify();
    }

    fn total(&self) -> f32 {
        self.reel.picture.seconds
    }

    pub fn chapter(&self) -> usize {
        chapter_at(&self.reel.chapters, self.at)
    }

    /// How many there are.
    pub fn chapters_count(&self) -> usize {
        self.reel.chapters.len()
    }

    pub fn at(&self, chapter: usize) -> Option<&Chapter> {
        self.reel.chapters.get(chapter)
    }

    pub fn is_open(&self) -> bool {
        self.is_open
    }

    /// Moves the clock on. The film ends by itself.
    fn tick(&mut self, now: Instant, cx: &mut Context<Self>) {
        let Some(running) = &self.running else { return };
        self.at = running.from + (now - running.since).as_secs_f32() * self.speed;
        if self.at >= self.total() {
            (self.at, self.running) = (self.total(), None);
        }
        self.listen(cx);
    }

    /// Lets the page know of another chapter once it has stayed for a moment.
    fn listen(&mut self, cx: &mut Context<Self>) {
        let chapter = self.chapter();
        if !self.is_open || self.told == Some(chapter) {
            return;
        }
        self.told = Some(chapter);
        self._telling = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(DWELL).await;
            this.update(cx, |player, cx| {
                if player.told == Some(chapter) {
                    player.show_in_list(chapter);
                    cx.emit(Reached(chapter));
                    cx.notify();
                }
            })
            .ok();
        }));
    }

    fn show_in_list(&self, chapter: usize) {
        self.list.scroll_to_item(chapter);
    }

    fn play(&mut self, cx: &mut Context<Self>) {
        if self.at >= self.total() - 0.05 {
            self.at = 0.0;
        }
        self.is_open = true;
        self.running = Some(Running { since: cx.background_executor().now(), from: self.at });
        self.listen(cx);
        cx.notify();
    }

    pub fn pause(&mut self, cx: &mut Context<Self>) {
        self.running = None;
        cx.notify();
    }

    fn toggle(&mut self, cx: &mut Context<Self>) {
        if self.running.is_some() { self.pause(cx) } else { self.play(cx) }
    }

    fn seek(&mut self, to: f32, cx: &mut Context<Self>) {
        self.at = to.clamp(0.0, self.total());
        self.is_open = true;
        if let Some(running) = &mut self.running {
            *running = Running { since: cx.background_executor().now(), from: self.at };
        }
        self.listen(cx);
        cx.notify();
    }

    /// Goes to a chapter. A still one is seen best when it has faded in.
    pub fn turn(&mut self, chapter: usize, cx: &mut Context<Self>) {
        let Some(Chapter { start, settled, .. }) = self.reel.chapters.get(chapter) else { return };
        let to = if self.running.is_some() { *start } else { *settled };
        self.seek(to, cx);
    }

    fn back(&mut self, cx: &mut Context<Self>) {
        let chapter = self.chapter();
        let is_far = self.reel.chapters.get(chapter).is_some_and(|one| self.at - one.start > REWIND);
        self.turn(if is_far { chapter } else { chapter.saturating_sub(1) }, cx);
    }

    fn next(&mut self, cx: &mut Context<Self>) {
        self.turn(self.chapter() + 1, cx);
    }

    /// Plays from a chapter that the learner picked. The page hears of it even when it was on screen already.
    fn pick(&mut self, chapter: usize, cx: &mut Context<Self>) {
        let Some(start) = self.reel.chapters.get(chapter).map(|chapter| chapter.start) else { return };
        // With less motion a chapter is a still picture, until the learner lets it play.
        if cx.reduce_motion() && self.running.is_none() {
            self.turn(chapter, cx);
        } else {
            self.at = start;
            self.play(cx);
        }
        (self.told, self._telling) = (Some(chapter), None);
        cx.emit(Reached(chapter));
    }

    fn set_speed(&mut self, speed: f32, cx: &mut Context<Self>) {
        self.speed = speed;
        if let Some(running) = &mut self.running {
            *running = Running { since: cx.background_executor().now(), from: self.at };
        }
        cx.notify();
    }

    fn press(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = &event.keystroke;
        if key.modifiers.modified() {
            return;
        }
        // Space and the arrows also mean something to the control that has the keyboard.
        let is_own = self.focus.is_focused(window) || self.bar.is_focused(window);
        match key.key.as_str() {
            "space" if is_own => self.toggle(cx),
            "k" => self.toggle(cx),
            "left" if is_own => self.seek(self.at - 5.0, cx),
            "right" if is_own => self.seek(self.at + 5.0, cx),
            "j" => self.seek(self.at - 10.0, cx),
            "l" => self.seek(self.at + 10.0, cx),
            "home" if is_own => self.seek(0.0, cx),
            "end" if is_own => self.seek(self.total(), cx),
            "p" => self.back(cx),
            "n" => self.next(cx),
            "c" => {
                self.has_captions = !self.has_captions;
                cx.notify();
            }
            _ => return,
        }
        cx.stop_propagation();
    }

    fn is_narrow(&self) -> bool {
        self.width > 0.0 && self.width < READABLE
    }

    fn stage(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let reel = self.reel.clone();
        let moment =
            Moment { time: self.at, is_calm: cx.reduce_motion(), has_caption: self.has_captions && !self.is_narrow() };
        let drawn =
            canvas(|_, _, _| (), move |bounds, (), window, cx| film(&reel.picture, &moment, bounds, window, cx));
        let page = cx.weak_entity();
        let known = self.width;
        let measured = measure(move |size, window, cx| {
            let width = f32::from(size.width) / (window.rem_size() / px(16.0));
            if (width - known).abs() > 0.5 {
                let page = page.clone();
                window.defer(cx, move |_, cx| {
                    page.update(cx, |player, cx| {
                        player.width = width;
                        cx.notify();
                    })
                    .ok();
                });
            }
        });
        let start = (!self.is_open).then(|| {
            div()
                .absolute()
                .left(relative(0.05))
                .bottom(relative(0.08))
                .flex()
                .items_center()
                .gap(rem(0.34))
                .py(rem(0.34))
                .pl(rem(0.43))
                .pr(rem(0.62))
                .rounded(rem(0.1923))
                .bg(of.ink)
                .text_color(of.paper)
                .shadow(vec![gpui::BoxShadow {
                    offset: gpui::point(px(3.0), px(3.0)),
                    color: of.green,
                    blur_radius: px(0.0),
                    spread_radius: px(0.0),
                    inset: false,
                }])
                .mono(0.673, cx)
                .font_weight(dress::SEMIBOLD)
                .child(icon(Glyph::Play).size(18.0).inverse(true))
                .child("Play")
                .child(div().font_weight(dress::MEDIUM).child(clock(self.total())))
        });
        named("stage", Role::Image, format!("{}, the film", self.reel.title))
            .relative()
            .w_full()
            .aspect_ratio(16.0 / 9.0)
            .overflow_hidden()
            .border_1()
            .border_color(of.line)
            .cursor_pointer()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|player, _, window, cx| {
                    player.focus.focus(window, cx);
                    player.toggle(cx);
                }),
            )
            .child(measured)
            .child(drawn.absolute().inset_0().size_full())
            .children(start)
    }

    /// The bar, in as many pieces as the film has chapters.
    fn seek_bar(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let total = self.total().max(0.1);
        let share = (self.at / total).clamp(0.0, 1.0);
        let chapter = self.reel.chapters.get(self.chapter()).map(|chapter| plain(&chapter.title)).unwrap_or_default();
        let place: Rc<Cell<Bounds<Pixels>>> = Rc::default();
        let (keep, down, moved) = (place.clone(), place.clone(), place);
        let to = move |position: Pixels, place: &Cell<Bounds<Pixels>>| {
            let place = place.get();
            ((position - place.left()) / place.size.width.max(px(1.0))).clamp(0.0, 1.0) * total
        };
        let ticks = self.reel.chapters.iter().skip(1).map(|chapter| {
            div().absolute().top_0().left(relative(chapter.start / total)).ml(px(-1.5)).w(px(3.0)).h_full().bg(of.paper)
        });
        let bar = div()
            .relative()
            .w_full()
            .h(rem(0.3846))
            .bg(mix(of.ink, 0.24, of.paper))
            .child(div().h_full().w(relative(share)).bg(of.green_deep))
            .children(ticks)
            .child(canvas(move |bounds, _, _| keep.set(bounds), |_, (), _, _| ()).absolute().inset_0().size_full());
        let thumb = div()
            .absolute()
            .left(relative(share))
            .ml(px(-6.0))
            .w(px(12.0))
            .h(rem(0.7))
            .border(px(1.5))
            .border_color(of.paper)
            .rounded(px(2.0))
            .bg(of.green_deep);
        named("position", Role::Slider, format!("Position in the film, {}", clock(self.at)))
            .track_focus(&self.bar)
            .aria_numeric_value(f64::from(self.at.round()))
            .aria_min_numeric_value(0.0)
            .aria_max_numeric_value(f64::from(total.round()))
            .tip(format!("{} of {}, {chapter}", clock(self.at), clock(total)))
            .relative()
            .flex_1()
            .min_w(rem(5.0))
            .h(rem(1.2))
            .flex()
            .items_center()
            .cursor_pointer()
            .rounded(px(2.0))
            .focus_visible(|style| style.focus_line(cx))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |player, event: &MouseDownEvent, window, cx| {
                    player.is_held = true;
                    player.bar.focus(window, cx);
                    player.seek(to(event.position.x, &down), cx);
                }),
            )
            .on_mouse_move(cx.listener(move |player, event: &MouseMoveEvent, _, cx| {
                if player.is_held && event.pressed_button == Some(MouseButton::Left) {
                    player.seek(to(event.position.x, &moved), cx);
                }
            }))
            .on_mouse_up(MouseButton::Left, cx.listener(|player, _: &MouseUpEvent, _, _| player.is_held = false))
            .on_mouse_up_out(MouseButton::Left, cx.listener(|player, _: &MouseUpEvent, _, _| player.is_held = false))
            .child(bar)
            .child(thumb)
    }

    fn controls(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_playing = self.running.is_some();
        let is_last = self.chapter() + 1 >= self.reel.chapters.len();
        let (glyph, says) = if is_playing { (Glyph::Pause, "Pause") } else { (Glyph::Play, "Play") };
        let page = cx.weak_entity();
        let speeds = SPEEDS.iter().map(|speed| -> Entry {
            let (page, speed) = (page.clone(), *speed);
            item(name_of(speed), move |_, cx| {
                page.update(cx, |player, cx| player.set_speed(speed, cx)).ok();
            })
            .chosen(speed == self.speed)
            .into()
        });
        let speeds: Vec<_> = speeds.collect();
        let word = |id: &'static str, words: SharedString, name: SharedString, is_on: bool| {
            base::Button::new(id)
                .accessibility_label(name.clone())
                .flex_none()
                .h(rem(1.1538))
                .px(rem(0.29))
                .rounded(rem(0.1442))
                .cursor_pointer()
                .mono(0.5048, cx)
                .font_weight(dress::BOLD)
                .text_color(if is_on { of.ink } else { of.ink_soft })
                .when(is_on, |this| this.bg(of.wash))
                .hover(|style| style.bg(of.paper_deep))
                .focus_visible(|style| style.focus_line(cx))
                .tip(name)
                .child(words)
        };
        let captions = word("captions", "CC".into(), "Captions".into(), self.has_captions)
            .aria_toggled(self.has_captions.into())
            .on_click(cx.listener(|player, _, _, cx| {
                player.has_captions = !player.has_captions;
                cx.notify();
            }));
        let time = div().flex_none().mono(0.57, cx).text_color(of.ink_soft).child(format!(
            "{} / {}",
            clock(self.at),
            clock(self.total())
        ));
        let row = |id: &'static str| {
            named(id, Role::Group, if id == "playback" { "Playback" } else { "The bar" })
                .flex()
                .items_center()
                .gap(rem(0.1923))
        };
        let main = row("playback")
            .child(
                icon_button("play", glyph, says).bordered().on_click(cx.listener(|player, _, _, cx| player.toggle(cx))),
            )
            .child(
                icon_button("before", Glyph::Chevl, "Previous chapter")
                    .on_click(cx.listener(|player, _, _, cx| player.back(cx))),
            )
            .child(
                icon_button("after", Glyph::Chevr, "Next chapter")
                    .disabled(is_last)
                    .on_click(cx.listener(|player, _, _, cx| player.next(cx))),
            );
        let speed = menu(
            "speed",
            "Speed",
            button("speed button", name_of(self.speed))
                .ghost()
                .small()
                .named(format!("Speed: {}", name_of(self.speed))),
            speeds,
        );
        if self.is_narrow() {
            let main = main.child(div().flex_1()).child(time).child(speed).child(captions);
            return div().flex().flex_col().child(div().flex().child(self.seek_bar(cx))).child(main);
        }
        div().child(
            main.child(div().w(rem(0.3)))
                .child(self.seek_bar(cx))
                .child(div().w(rem(0.3)))
                .child(time)
                .child(speed)
                .child(captions),
        )
    }

    fn chapters(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let of = cx.colours();
        let current = self.chapter();
        let row = |(index, chapter): (usize, &Chapter)| {
            let is_now = index == current;
            let title = plain(&chapter.title);
            base::Button::new(("chapter", index))
                .accessibility_label(format!(
                    "{}. {title}, {}{}",
                    index + 1,
                    clock(chapter.start),
                    if is_now { ", on screen now" } else { "" }
                ))
                .w_full()
                .flex()
                .items_start()
                .justify_start()
                .text_left()
                .gap(rem(0.38))
                .py(rem(0.29))
                .pl(rem(0.29))
                .pr(rem(0.38))
                .border_l(px(3.0))
                .border_color(if is_now { of.green_deep } else { gpui::transparent_black() })
                .when(is_now, |this| this.bg(of.wash))
                .cursor_pointer()
                .hover(|style| style.bg(mix(of.wash, 0.5, of.paper)))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .on_click(cx.listener(move |player, _, _, cx| player.pick(index, cx)))
                .child(
                    div()
                        .flex_none()
                        .w(rem(1.0))
                        .pt(rem(0.05))
                        .text_right()
                        .mono(0.5048, cx)
                        .font_weight(dress::SEMIBOLD)
                        .text_color(of.ink_faint)
                        .child((index + 1).to_string()),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(
                            div()
                                .ui(0.601, cx)
                                .line_height(relative(1.4))
                                .font_weight(if is_now { dress::BOLD } else { dress::MEDIUM })
                                .child(LineOf(chapter.title.clone())),
                        )
                        .when(!chapter.r#where.is_empty(), |this| {
                            let place = chapter.r#where.rsplit_once('/').map_or(&*chapter.r#where, |(_, name)| name);
                            this.child(
                                div()
                                    .ui(0.5288, cx)
                                    .line_height(relative(1.45))
                                    .text_color(of.ink_soft)
                                    .child(place.to_owned()),
                            )
                        }),
                )
                .child(div().flex_none().mono(0.5048, cx).text_color(of.ink_soft).child(clock(chapter.start)))
                .into_any_element()
        };
        self.reel.chapters.iter().enumerate().map(row).collect()
    }

    fn transcript(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let of = cx.colours();
        let current = self.chapter();
        let part = |(index, chapter): (usize, &Chapter)| {
            let is_now = index == current;
            let title = plain(&chapter.title);
            let head = base::Button::new(("said", index))
                .accessibility_label(format!("{title}, {}", clock(chapter.start)))
                .justify_start()
                .text_left()
                .cursor_pointer()
                .flex()
                .gap(rem(0.24))
                .hover(|style| style.underline())
                .focus_visible(|style| style.focus_line(cx))
                .on_click(cx.listener(move |player, _, _, cx| player.pick(index, cx)))
                .child(
                    div()
                        .ui(0.601, cx)
                        .line_height(relative(1.4))
                        .font_weight(dress::SEMIBOLD)
                        .child(LineOf(chapter.title.clone())),
                )
                .child(div().flex_none().mono(0.5048, cx).text_color(of.ink_soft).child(clock(chapter.start)));
            named(("words", index), Role::Paragraph, plain(&chapter.says))
                .py(rem(0.29))
                .px(rem(0.48))
                .border_l(px(3.0))
                .border_color(if is_now { of.green_deep } else { gpui::transparent_black() })
                .when(is_now, |this| this.bg(of.wash))
                .child(div().flex().child(head))
                .child(div().reading(0.673, cx).line_height(relative(1.6)).child(LineOf(chapter.says.clone())))
                .into_any_element()
        };
        self.reel.chapters.iter().enumerate().map(part).collect()
    }

    fn side(&self, is_beside: bool, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let page = cx.weak_entity();
        let row = tabs(
            "about film",
            "About this film",
            [choice(Tab::Chapters, "Chapters").count(self.reel.chapters.len()), choice(Tab::Transcript, "Transcript")],
            self.tab,
            move |tab, _, cx| {
                page.update(cx, |player, cx| {
                    player.tab = tab;
                    player.show_in_list(player.chapter());
                    cx.notify();
                })
                .ok();
            },
        );
        let (id, body) = match self.tab {
            Tab::Chapters => ("chapters", self.chapters(cx)),
            Tab::Transcript => ("transcript", self.transcript(cx)),
        };
        let pressed = |name: &'static str| key(name, cx);
        let keys = div()
            .flex_none()
            .flex()
            .flex_wrap()
            .items_center()
            .gap_x(rem(0.2))
            .gap_y(rem(0.15))
            .pt(rem(0.38))
            .px(rem(0.38))
            .border_t_1()
            .border_color(of.line_soft)
            .ui(0.5288, cx)
            .text_color(of.ink_soft)
            .children([
                pressed("Space"),
                div().child("plays,"),
                pressed("←"),
                pressed("→"),
                div().child("move 5 seconds,"),
            ])
            .children([
                pressed("P"),
                pressed("N"),
                div().child("change chapter,"),
                pressed("C"),
                div().child("shows captions."),
            ]);
        div()
            .flex()
            .flex_col()
            .min_w_0()
            .map(|this| {
                if is_beside {
                    this.flex_none().w(rem(13.5)).absolute().top_0().bottom_0().right_0()
                } else {
                    this.w_full().h(rem(15.0))
                }
            })
            .child(row)
            .child(div().flex_1().min_h_0().child(scrolls(id).track_scroll(&self.list).py(rem(0.1923)).children(body)))
            .child(keys)
    }
}

fn name_of(speed: f32) -> SharedString {
    format!("{speed}×").into()
}

impl Render for Player {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.tick(cx.background_executor().now(), cx);
        if self.running.is_some() {
            window.request_animation_frame();
        }
        let under = (self.has_captions && self.is_narrow()).then(|| {
            let said = self.reel.picture.captions.iter().find(|one| (one.start..one.end).contains(&self.at));
            let said = said.map(|caption| caption.lines.join(" ")).unwrap_or_default();
            named("caption", Role::Label, said.clone())
                .min_h(rem(0.7212 * 1.45 * 3.0))
                .px(rem(0.38))
                .ui(0.7212, cx)
                .line_height(relative(1.45))
                .text_center()
                .child(said)
        });
        let known = self.room;
        let page = cx.weak_entity();
        let measured = measure(move |size, window, cx| {
            let room = size.width / window.rem_size() / rem_share();
            if (room - known).abs() > 0.1 {
                let page = page.clone();
                window.defer(cx, move |_, cx| {
                    page.update(cx, |player, cx| {
                        player.room = room;
                        cx.notify();
                    })
                    .ok();
                });
            }
        });
        let is_beside = self.room >= BESIDE;
        let film = div()
            .flex()
            .flex_col()
            .gap(rem(0.38))
            .min_w_0()
            .when(is_beside, |this| this.mr(rem(13.5 + 0.77)))
            .child(self.stage(cx))
            .children(under)
            .child(self.controls(cx));
        named("player", Role::Region, self.reel.title.clone())
            .relative()
            .w_full()
            .flex()
            .flex_col()
            .gap(rem(0.58))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::press))
            .child(measured)
            .child(film)
            .child(self.side(is_beside, cx))
    }
}

/// One of the web app's rem in one of the window's.
fn rem_share() -> f32 {
    crate::map::REM / 16.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chapter_stays_until_the_next_one_begins() {
        let at = |start: f32| Chapter { start, ..Chapter::default() };
        let chapters = [at(0.0), at(4.0), at(9.5)];
        assert_eq!([0.0, 3.9, 4.0, 9.6, 400.0].map(|time| chapter_at(&chapters, time)), [0, 0, 1, 2, 2]);
    }

    #[test]
    fn a_length_is_written_and_said() {
        assert_eq!((clock(110.4), clock(9.9)), ("1:50".to_owned(), "0:09".to_owned()));
        assert_eq!((spoken(61.0), spoken(120.0)), ("1 minute 1 second".to_owned(), "2 minutes".to_owned()));
    }
}
