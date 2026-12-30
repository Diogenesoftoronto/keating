//! How a repository grew, drawn: a stream for each part, running wide where much was changed, with the chapters of its
//! history above and its turning points pinned between them.

use std::{rc::Rc, time::Duration};

use gpui::{
    AnyElement, App, Context, EventEmitter, FocusHandle, IntoElement, KeyDownEvent, MouseButton, Pixels, Render, Role,
    SharedString, Task, Window, base, div, prelude::*, px, relative,
};
use keating_kit::tip::Tip as _;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, named, rem, words};

use crate::{
    blocks::{self, quiet, stream},
    data::{Block, Overview, Pin, Stream, Time},
    dress::{Reading as _, measure},
    study::Go,
};

/// Pixels between two pins side by side, and how many can stand above one another.
const PIN_GAP: f32 = 15.0;
const PIN_ROWS: usize = 3;
/// Pixels a label on the time line needs.
const TICK: f32 = 62.0;
/// Pixels of the bubble that names a pin.
const NAMED: f32 = 270.0;
/// A whole history plays in about this long, however many steps it has, and one step no longer or shorter than this.
const PLAY: (f32, f32, f32) = (13_000.0, 45.0, 280.0);
/// Under so many of the web app's rem the names stand over their streams.
const NARROW: f32 = 32.0;

pub(crate) enum TimelineEvent {
    /// A chapter, to read it below.
    Chapter(String),
    Moment(String),
    /// A part to follow through time, or none.
    Follow(Option<String>),
}

pub(crate) struct Timeline {
    overview: Rc<Overview>,
    go: Go,
    /// The part being followed.
    followed: Option<String>,
    /// The chapter being read below.
    chapter: Option<String>,
    /// The step being looked at, and whether it stays when the pointer leaves.
    at: Option<usize>,
    is_held: bool,
    /// The pin under the pointer.
    pointed: Option<usize>,
    /// How wide the drawing is.
    width: Pixels,
    room: f32,
    focus: FocusHandle,
    _playing: Option<Task<()>>,
}

impl EventEmitter<TimelineEvent> for Timeline {}

/// Pins close together stand one above the other instead of hiding each other.
fn stack(places: impl Iterator<Item = f32>, gap: f32) -> Vec<usize> {
    let mut last: Vec<f32> = Vec::new();
    places
        .map(|place| {
            let row = last.iter().position(|end| place - end >= gap).unwrap_or_else(|| {
                if last.len() < PIN_ROWS {
                    last.push(f32::MIN);
                    last.len() - 1
                } else {
                    (0..last.len()).min_by(|a, b| last[*a].total_cmp(&last[*b])).unwrap_or(0)
                }
            });
            last[row] = place;
            row
        })
        .collect()
}

impl Timeline {
    pub(crate) fn new(overview: Rc<Overview>, go: Go, cx: &mut Context<Self>) -> Self {
        Self {
            overview,
            go,
            followed: None,
            chapter: None,
            at: None,
            is_held: false,
            pointed: None,
            width: px(640.0),
            room: 40.0,
            focus: cx.focus_handle().tab_stop(true),
            _playing: None,
        }
    }

    pub(crate) fn set_place(&mut self, chapter: Option<String>, followed: Option<String>, cx: &mut Context<Self>) {
        if (&self.chapter, &self.followed) != (&chapter, &followed) {
            (self.chapter, self.followed) = (chapter, followed);
            cx.notify();
        }
    }

    fn time(&self) -> Option<&Time> {
        self.overview.time.as_ref()
    }

    fn steps(&self) -> usize {
        self.time().map_or(1, |time| time.steps as usize).max(1)
    }

    fn look_at(&mut self, step: Option<usize>, is_held: bool, cx: &mut Context<Self>) {
        self._playing = None;
        if (self.at, self.is_held) != (step, is_held) {
            (self.at, self.is_held) = (step, is_held);
            cx.notify();
        }
    }

    /// Plays on from here, or stops. Where motion is not wanted it goes to the beginning, and the keys move it on.
    fn play(&mut self, cx: &mut Context<Self>) {
        if self._playing.take().is_some() {
            self.is_held = true;
            return cx.notify();
        }
        let steps = self.steps();
        self.at = Some(self.at.filter(|at| at + 1 < steps).unwrap_or(0));
        self.is_held = true;
        if !cx.reduce_motion() {
            let (whole, quickest, slowest) = PLAY;
            let pause = Duration::from_millis((whole / steps as f32).clamp(quickest, slowest) as u64);
            self._playing = Some(cx.spawn(async move |this, cx| {
                loop {
                    cx.background_executor().timer(pause).await;
                    let goes_on = this.update(cx, |timeline, cx| {
                        let next = timeline.at.map_or(0, |at| at + 1);
                        cx.notify();
                        if next < steps {
                            timeline.at = Some(next);
                            return true;
                        }
                        (timeline.at, timeline.is_held, timeline._playing) = (None, false, None);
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

    fn press(&mut self, event: &KeyDownEvent, cx: &mut Context<Self>) {
        let last = self.steps() - 1;
        let now = self.at.unwrap_or(last);
        let next = match event.keystroke.key.as_str() {
            "left" => now.saturating_sub(1),
            "right" => (now + 1).min(last),
            "home" => 0,
            "end" => last,
            "escape" if self.at.is_some() => {
                cx.stop_propagation();
                return self.look_at(None, false, cx);
            }
            _ => return,
        };
        cx.stop_propagation();
        self.look_at(Some(next), true, cx);
    }

    fn across(&self, place: f32) -> Pixels {
        self.width * (place / self.steps() as f32)
    }

    fn chapters(&self, time: &Time, marked: Option<&str>, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let look = cx.look();
        let pen = look.fonts.margin.clone();
        let weight = if look.choices.high_contrast { dress::SEMIBOLD } else { gpui::FontWeight::NORMAL };
        let size = window.rem_size();
        div()
            .relative()
            .w_full()
            .h(rem(3.2))
            .children(time.eras.iter().enumerate().map(|(index, era)| {
                let (left, width) = (self.across(era.from), self.across(era.to - era.from));
                // A title that does not fit beside its neighbours leaves its number to stand for it.
                let room = f32::from(width - rem(1.35).to_pixels(size));
                let letter = f32::from(rem(0.8173).to_pixels(size)) * 0.42;
                let longest = era.title.split(' ').map(|word| word.chars().count()).max().unwrap_or(0) as f32 * letter;
                let fits = longest <= room && (era.title.chars().count() as f32 * letter / room).ceil() * 1.15 <= 3.0;
                let id = era.id.clone();
                let is_marked = marked == Some(&era.id);
                base::Button::new(("chapter", index))
                    .accessibility_label(format!("Chapter {}: {}, {}", index + 1, era.title, era.when))
                    .absolute()
                    .left(left)
                    .w(width)
                    .h_full()
                    .flex()
                    .items_end()
                    .justify_start()
                    .gap(rem(0.2))
                    .pl(rem(0.24))
                    .pr(rem(0.3))
                    .pb(rem(0.5))
                    .font_family(pen.clone())
                    .font_weight(weight)
                    .text_color(of.green_deep)
                    .cursor_pointer()
                    .hover(|style| style.text_color(of.ink))
                    .focus_visible(|style| style.inner_focus_line(of.green_deep))
                    .on_click(cx.listener(move |_, _, _, cx| cx.emit(TimelineEvent::Chapter(id.clone()))))
                    .when(!fits, |this| this.tip(era.title.clone()))
                    .child(
                        div()
                            .flex_none()
                            .text_size(rem(1.1))
                            .line_height(relative(0.95))
                            .child(format!("{}", index + 1)),
                    )
                    .when(fits, |this| {
                        this.child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .text_left()
                                .text_size(rem(0.8173))
                                .line_height(relative(1.05))
                                .child(era.title.clone()),
                        )
                    })
                    .child(
                        div()
                            .absolute()
                            .bottom_0()
                            .left(px(2.0))
                            .right(px(3.0))
                            .h(rem(0.3))
                            .border(px(1.75))
                            .border_b(px(0.0))
                            .rounded_t(rem(0.25))
                            .border_color(of.green_deep.opacity(if is_marked { 1.0 } else { 0.55 })),
                    )
            }))
            .into_any_element()
    }

    fn pins(&self, pins: &[(usize, &Pin, usize)], rows: usize, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let size = rem(1.1539);
        named("pins", Role::Toolbar, "Turning points")
            .relative()
            .w_full()
            .h(rem(0.8 * rows as f32 + 0.3))
            .children(pins.iter().map(|(index, pin, row)| {
                let index = *index;
                let moment = self.overview.moments.iter().find(|moment| moment.id == pin.id);
                let name =
                    moment.map(|moment| format!("{}: {}, {}", moment.kind, plain_title(&moment.title), moment.day));
                let is_quiet = self.followed.as_ref().is_some_and(|part| !pin.boxes.contains(part));
                let is_hidden = self._playing.is_some() && self.at.is_some_and(|at| pin.place > at as f32 + 1.0);
                let is_pointed = self.pointed == Some(index);
                let colour = if is_pointed { of.green_deep } else { of.ink };
                let id = pin.id.clone();
                base::Button::new(("pin", index))
                    .accessibility_label(name.unwrap_or_default())
                    .absolute()
                    .left(self.across(pin.place) - rem(0.577).to_pixels(cx.look().text_size()))
                    .bottom(rem(*row as f32 * 0.8 - 0.1))
                    .size(size)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded_full()
                    .cursor_pointer()
                    .when(is_quiet, |this| this.opacity(0.28))
                    .when(is_hidden, |this| this.invisible())
                    .focus_visible(|style| style.inner_focus_line(of.green_deep))
                    .on_hover(cx.listener(move |timeline, is_over: &bool, _, cx| {
                        let pointed = is_over.then_some(index);
                        if *is_over || timeline.pointed == Some(index) {
                            timeline.pointed = pointed;
                            cx.notify();
                        }
                    }))
                    .on_click(cx.listener(move |_, _, _, cx| cx.emit(TimelineEvent::Moment(id.clone()))))
                    .child(mark(pin.is_wrong, colour, cx).when(is_pointed, |this| this.size(rem(0.65))))
            }))
            .into_any_element()
    }

    fn stream_row(
        &self,
        index: usize,
        one: &Stream,
        most: f32,
        pins: &[(usize, &Pin, usize)],
        is_narrow: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let of = cx.colours();
        let is_followed = one.part.is_some() && one.part == self.followed;
        let lit = self.pointed.and_then(|index| pins.iter().find(|(at, ..)| *at == index)).map(|(_, pin, _)| *pin);
        let is_lit = |pin: &Pin| one.part.as_ref().is_some_and(|part| pin.boxes.contains(part));
        let is_faint =
            (self.followed.is_some() && !is_followed) || lit.is_some_and(|pin| !is_lit(pin) && one.part.is_some());
        let colour = match () {
            () if is_followed => of.green_deep,
            () if is_faint => of.paper.blend(of.ink_faint.opacity(0.34)),
            () => quiet(cx),
        };
        let says = self.at.map_or(one.total, |at| one.counts.get(at).copied().unwrap_or(0.0));
        // While it plays, only what has been is there.
        let shown = match (self._playing.is_some(), self.at) {
            (true, Some(at)) => self.across(at as f32 + 1.0),
            _ => self.width,
        };
        let name = part_name(index, one, is_followed, cx);
        let count = div()
            .mono(0.5048, cx)
            .text_right()
            .text_color(if says > 0.0 { of.ink_soft } else { of.ink_faint })
            .child(number(says));
        let beads = pins.iter().filter(|(_, pin, _)| is_lit(pin)).map(|(at, pin, _)| {
            let is_now = self.pointed == Some(*at);
            let size = if is_now { px(8.0) } else { px(3.0) };
            div()
                .absolute()
                .left(self.across(pin.place) - size / 2.0)
                .top(relative(0.5))
                .mt(-size / 2.0)
                .size(size)
                .rounded_full()
                .bg(if is_now { of.green_deep } else { of.paper })
        });
        let drawing = div()
            .relative()
            .w_full()
            .h(rem(1.7308))
            .child(
                div()
                    .h_full()
                    .w(shown)
                    .overflow_hidden()
                    .child(stream(one.counts.clone(), one.from as usize, most, colour).h_full().w(self.width)),
            )
            .children(beads);
        if is_narrow {
            let head = div().flex().justify_between().mt(rem(0.24)).child(name.text_left()).child(count);
            return div().flex().flex_col().child(head).child(drawing).into_any_element();
        }
        div()
            .flex()
            .items_center()
            .h(rem(1.3462))
            .gap(rem(0.5))
            .child(div().flex_none().w(rem(7.2)).flex().justify_end().child(name))
            .child(div().flex_1().min_w_0().child(drawing))
            .child(div().flex_none().w(rem(2.6)).child(count))
            .into_any_element()
    }

    fn axis(&self, time: &Time, cx: &App) -> AnyElement {
        let of = cx.colours();
        // As many labels as fit.
        let fits = (f32::from(self.width) / (TICK * cx.look().scale())) as usize;
        let ticks = time.ticks.iter().rfind(|ticks| ticks.room <= fits).or(time.ticks.first());
        div()
            .relative()
            .w_full()
            .h(rem(1.25))
            .mt(rem(0.2))
            .border_t_1()
            .border_color(of.line)
            .mono(0.4808, cx)
            .text_color(of.ink_faint)
            .children(ticks.into_iter().flat_map(|ticks| &ticks.marks).map(|tick| {
                div()
                    .absolute()
                    .left(self.across(tick.place))
                    .top_0()
                    .pt(rem(0.3))
                    .pl(rem(0.2))
                    .whitespace_nowrap()
                    .child(div().absolute().left_0().top_0().w(px(1.0)).h(rem(0.3)).bg(of.line))
                    .when(tick.year, |this| this.text_color(of.ink).font_weight(dress::SEMIBOLD))
                    .child(tick.label.clone())
            }))
            .into_any_element()
    }

    /// The lines between chapters, the step being looked at, and the name of the pin under the pointer.
    fn over(
        &self,
        time: &Time,
        marked: Option<&str>,
        pins: &[(usize, &Pin, usize)],
        rows: usize,
        cx: &App,
    ) -> AnyElement {
        let of = cx.colours();
        let line = |place: f32, colour| {
            div().absolute().left(self.across(place)).top(rem(3.2)).bottom_0().w(px(1.0)).bg(colour)
        };
        let named = self.pointed.and_then(|index| pins.iter().find(|(at, ..)| *at == index)).and_then(|(_, pin, _)| {
            let moment = self.overview.moments.iter().find(|moment| moment.id == pin.id)?;
            let most = (self.width - px(NAMED)).max(px(0.0));
            let left = (self.across(pin.place) - px(NAMED / 2.0)).clamp(px(0.0), most);
            Some(
                div()
                    .absolute()
                    .left(left)
                    .top(rem(3.6 + rows as f32 * 0.8))
                    .w(px(NAMED))
                    .flex()
                    .flex_col()
                    .gap(rem(0.1))
                    .px(rem(0.48))
                    .py(rem(0.34))
                    .border(px(1.5))
                    .border_color(of.line_strong)
                    .rounded(rem(0.1923))
                    .bg(of.paper)
                    .raised(cx)
                    .child(
                        div()
                            .mono(0.4808, cx)
                            .text_color(of.ink_faint)
                            .child(format!("{} · {}", moment.kind, moment.day)),
                    )
                    .child(div().ui(0.601, cx).font_weight(dress::SEMIBOLD).child(plain_title(&moment.title))),
            )
        });
        let washed = time.eras.iter().find(|era| marked == Some(&era.id));
        div()
            .absolute()
            .inset_0()
            .children(washed.map(|era| {
                div()
                    .absolute()
                    .left(self.across(era.from))
                    .w(self.across(era.to - era.from))
                    .top(rem(3.2))
                    .bottom_0()
                    .bg(of.wash.opacity(0.42))
            }))
            .children(time.eras.iter().skip(1).map(|era| line(era.from, of.line_soft)))
            .children(self.at.map(|at| line(at as f32 + 0.5, of.ink)))
            .children((time.known > 0.0).then(|| {
                div()
                    .absolute()
                    .left_0()
                    .w(self.across(time.known))
                    .top(rem(3.5 + rows as f32 * 0.8 + 1.3462))
                    .bottom_0()
                    .flex()
                    .items_center()
                    .justify_end()
                    .border_r_1()
                    .border_dashed()
                    .border_color(of.ink_faint)
                    .child(
                        div()
                            .px(rem(0.5))
                            .mono(0.4808, cx)
                            .text_right()
                            .text_color(of.ink_faint)
                            .child("Which files changed was not read"),
                    )
            }))
            .children(named)
            .into_any_element()
    }

    fn readout(&self, time: &Time, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let step = &time.step;
        let rest = if time.is_brief || time.streams.len() < 2 {
            format!("The stream runs wide where much was changed. Point at a {step} to read it.")
        } else {
            format!(
                "Each stream is a part of the code, and runs wide where that part was changed a lot. Point at a {step} \
                 to read it, or choose a part to follow it."
            )
        };
        let dressed = |says: String| words(says).ui(0.601, cx).line_height(relative(1.5)).text_color(of.ink_soft);
        let Some((at, named)) = self.at.and_then(|at| Some((at, time.names.get(at)?))) else {
            return dressed(rest).into_any_element();
        };
        let era = usize::try_from(named.era).ok().and_then(|era| Some((era, time.eras.get(era)?)));
        let chapter = era.map_or_else(String::new, |(era, one)| format!(" · chapter {}, {}", era + 1, one.title));
        let last = self.steps() - 1;
        let here: Vec<_> =
            time.pins.iter().filter(|pin| (pin.place as usize).min(last) == at).map(|pin| pin.id.clone()).collect();
        let here = here.into_iter().enumerate().filter_map(|(index, id)| {
            let title = plain_title(&self.overview.moments.iter().find(|moment| moment.id == id)?.title);
            Some(
                base::Button::new(("moment here", index))
                    .accessibility_label(title.clone())
                    .role(Role::Link)
                    .flex()
                    .justify_start()
                    .text_left()
                    .ui(0.601, cx)
                    .text_color(of.green_deep)
                    .underline()
                    .cursor_pointer()
                    .focus_visible(|style| style.focus_line(cx))
                    .on_click(cx.listener(move |_, _, _, cx| cx.emit(TimelineEvent::Moment(id.clone()))))
                    .child(title),
            )
        });
        let here: Vec<_> = here.collect();
        named_status(format!("{} · {}{chapter}", named.name, named.commits))
            .child(dressed(format!("{} · {}{chapter}", named.name, named.commits)).text_color(of.ink))
            .children(here)
            .into_any_element()
    }

    fn marks(&self, time: &Time, cx: &App) -> AnyElement {
        let of = cx.colours();
        let entry = |drawing: AnyElement, says: String| {
            div().flex().items_center().gap(rem(0.34)).child(drawing).child(words(says))
        };
        let most = time.most;
        let widest = vec![1.0, (most / 9.0).round().max(1.0), most, most];
        let drawing = stream(widest, 0, most, quiet(cx)).w(px(44.0)).h(px(14.0));
        let says = match most {
            ..=1.0 => format!("1 change a {}", time.step),
            most => format!("1 to {} changes a {}", number(most), time.step),
        };
        let has = |is_wrong: bool| time.pins.iter().any(|pin| pin.is_wrong == is_wrong);
        div()
            .flex()
            .flex_wrap()
            .gap_x(rem(1.0))
            .gap_y(rem(0.1))
            .mono(0.4808, cx)
            .line_height(relative(1.5))
            .text_color(of.ink_faint)
            .child(entry(drawing.into_any_element(), says))
            .when(has(false), |this| {
                this.child(entry(mark(false, of.ink, cx).into_any_element(), "a turning point".into()))
            })
            .when(has(true), |this| {
                this.child(entry(mark(true, of.ink, cx).into_any_element(), "something broke or was taken back".into()))
            })
            .into_any_element()
    }

    /// Where the latest work went, for a record that names the changed files only in its latest part.
    fn lately(&self, title: &str, streams: &[Stream], indent: gpui::Rems, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let most = streams.first().map_or(1.0, |stream| stream.total.max(1.0));
        let is_narrow = self.room < NARROW;
        let rows: Vec<_> = streams
            .iter()
            .enumerate()
            .map(|(index, one)| {
                let is_followed = one.part.is_some() && one.part == self.followed;
                let bar = div()
                    .h(rem(0.5))
                    .min_w(px(2.0))
                    .w(relative(one.total / most))
                    .rounded_r(px(4.0))
                    .bg(if is_followed { of.green_deep } else { quiet(cx) });
                let name = part_name(100 + index, one, is_followed, cx);
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.5))
                    .min_h(rem(1.15))
                    .child(
                        div()
                            .flex_none()
                            .w(rem(if is_narrow { 6.0 } else { 7.2 }))
                            .flex()
                            .when(!is_narrow, |this| this.justify_end())
                            .child(name),
                    )
                    .child(div().flex_1().min_w_0().child(bar))
                    .child(
                        div()
                            .flex_none()
                            .w(rem(2.6))
                            .mono(0.5048, cx)
                            .text_right()
                            .text_color(of.ink_soft)
                            .child(number(one.total)),
                    )
            })
            .collect();
        div()
            .flex()
            .flex_col()
            .gap(rem(0.3))
            .child(words(title.to_owned()).pl(indent).ui(0.5769, cx).font_weight(dress::SEMIBOLD))
            .child(div().flex().flex_col().children(rows))
            .into_any_element()
    }
}

/// The name of a part, which can be followed. All of it together cannot.
fn part_name(index: usize, one: &Stream, is_followed: bool, cx: &mut Context<Timeline>) -> gpui::Stateful<gpui::Div> {
    let host = div().id(("part", index)).min_w_0().max_w_full().code(0.5529, cx).line_height(relative(1.3));
    let Some(part) = one.part.clone() else { return host.text_right().child(words(one.name.clone())) };
    let next = (!is_followed).then(|| part.clone());
    host.child(
        base::Button::new(("follow", index))
            .accessibility_label(if is_followed { format!("Stop following {part}") } else { format!("Follow {part}") })
            .max_w_full()
            .cursor_pointer()
            .hover(|style| style.underline())
            .when(is_followed, |this| this.font_weight(dress::BOLD))
            .focus_visible(|style| style.focus_line(cx))
            .on_click(cx.listener(move |_, _, _, cx| cx.emit(TimelineEvent::Follow(next.clone()))))
            .child(div().truncate().line_height(relative(1.6)).child(one.name.clone())),
    )
}

fn named_status(says: String) -> keating_kit::Named {
    named("readout", Role::Status, says).flex().flex_col().items_start()
}

/// The round mark of a turning point. An empty one says that something broke.
fn mark(is_wrong: bool, colour: gpui::Hsla, cx: &App) -> gpui::Div {
    let fill = if is_wrong { cx.colours().paper } else { colour };
    div().flex_none().size(rem(0.5)).rounded_full().border(px(1.75)).border_color(colour).bg(fill)
}

/// A title in which code stands between backticks, as words.
fn plain_title(title: &str) -> String {
    title.replace('`', "")
}

/// A count, with a comma between the thousands.
pub fn number(count: f32) -> SharedString {
    let digits = (count.round() as i64).to_string();
    let mut grouped = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) && digit.is_ascii_digit() {
            grouped.push(',');
        }
        grouped.push(digit);
    }
    grouped.into()
}

impl Render for Timeline {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let overview = self.overview.clone();
        let Some(time) = &overview.time else { return div().into_any_element() };
        let of = cx.colours();
        let steps = self.steps();
        let gap = PIN_GAP / f32::from(self.width).max(1.0) * steps as f32;
        let rows = stack(time.pins.iter().map(|pin| pin.place), gap);
        let pins: Vec<_> =
            time.pins.iter().zip(&rows).enumerate().map(|(index, (pin, row))| (index, pin, *row)).collect();
        let rows = rows.iter().max().map_or(1, |row| row + 1);
        let marked = match self.at {
            Some(at) => time.names.get(at).and_then(|named| time.eras.get(usize::try_from(named.era).ok()?)),
            None => time.eras.iter().find(|era| self.chapter.as_ref() == Some(&era.id)),
        };
        let marked = marked.map(|era| era.id.as_str());
        let is_narrow = self.room < NARROW;
        let (names, counts) = if is_narrow { (0.0, 0.0) } else { (7.7, 3.1) };
        let view = cx.weak_entity();
        let measured = measure(move |size, window, cx| {
            let view = view.clone();
            let is_new = view.upgrade().is_some_and(|view| (view.read(cx).width - size.width).abs() > px(0.5));
            if is_new {
                window.defer(cx, move |_, cx| {
                    view.update(cx, |timeline, cx| {
                        timeline.width = size.width;
                        cx.notify();
                    })
                    .ok();
                });
            }
        });
        let counted = if self.at.is_some() { format!("that {}", time.step) } else { "changes".to_owned() };
        let streams: Vec<_> = time
            .streams
            .iter()
            .enumerate()
            .map(|(index, one)| self.stream_row(index, one, time.most, &pins, is_narrow, cx))
            .collect();
        let top = div()
            .relative()
            .ml(rem(names))
            .mr(rem(counts))
            .child(measured)
            .child(self.chapters(time, marked, window, cx))
            .child(self.pins(&pins, rows, cx))
            .when(!is_narrow, |this| {
                this.child(
                    div()
                        .absolute()
                        .bottom(rem(0.2))
                        .right(rem(-counts))
                        .w(rem(2.6))
                        .mono(0.4808, cx)
                        .text_right()
                        .text_color(of.ink_faint)
                        .child(counted),
                )
            });
        let over = div()
            .absolute()
            .top_0()
            .bottom(rem(1.45))
            .left(rem(names))
            .right(rem(counts))
            .child(self.over(time, marked, &pins, rows, cx));
        // The pointer reads the step it is over, and a press keeps it.
        let step_at = {
            let left = rem(names).to_pixels(window.rem_size());
            move |timeline: &Self, position: gpui::Point<Pixels>, bounds: gpui::Bounds<Pixels>| {
                let along = position.x - bounds.left() - left;
                (along >= px(0.0) && along <= timeline.width)
                    .then(|| ((along / timeline.width * steps as f32) as usize).min(steps - 1))
            }
        };
        let place = std::rc::Rc::new(std::cell::Cell::new(gpui::Bounds::default()));
        let keep = place.clone();
        let where_it_is = gpui::canvas(move |bounds, _, _| keep.set(bounds), |_, (), _, _| ()).absolute().size_full();
        let (moved, pressed) = (place.clone(), place);
        let says = self.at.and_then(|at| time.names.get(at)).map(|named| format!(", {}", named.name));
        let chart = named("chart", Role::Slider, format!("Look at one {}{}", time.step, says.unwrap_or_default()))
            .relative()
            .track_focus(&self.focus)
            .rounded(px(2.0))
            .focus_visible(|style| style.focus_line(cx))
            .on_key_down(cx.listener(|timeline, event, _, cx| timeline.press(event, cx)))
            .on_mouse_move(cx.listener(move |timeline, event: &gpui::MouseMoveEvent, _, cx| {
                if !timeline.is_held && timeline._playing.is_none() {
                    let step = step_at(timeline, event.position, moved.get()).filter(|_| timeline.pointed.is_none());
                    timeline.look_at(step, false, cx);
                }
            }))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |timeline, event: &gpui::MouseDownEvent, _, cx| {
                    if timeline.pointed.is_none()
                        && let Some(step) = step_at(timeline, event.position, pressed.get())
                    {
                        let is_same = timeline.is_held && timeline.at == Some(step);
                        timeline.look_at((!is_same).then_some(step), !is_same, cx);
                    }
                }),
            )
            .on_hover(cx.listener(|timeline, is_over: &bool, _, cx| {
                if !is_over && !timeline.is_held && timeline._playing.is_none() {
                    timeline.look_at(None, false, cx);
                }
            }))
            .child(where_it_is)
            .child(over)
            .child(top)
            .child(div().relative().children(streams))
            .child(div().relative().ml(rem(names)).mr(rem(counts)).child(self.axis(time, cx)));
        let is_playing = self._playing.is_some();
        let (glyph, label) = match (is_playing, self.at) {
            (true, _) => (Glyph::Pause, "Pause"),
            (false, Some(_)) if self.is_held => (Glyph::Play, "Play on"),
            _ => (Glyph::Play, "Watch it grow"),
        };
        let play =
            button("play", label).small().glyph(glyph).on_click(cx.listener(|timeline, _, _, cx| timeline.play(cx)));
        let all = (self.is_held && !is_playing).then(|| {
            button("all-of-it", "All of it")
                .small()
                .ghost()
                .on_click(cx.listener(|timeline, _, _, cx| timeline.look_at(None, false, cx)))
        });
        let below = div()
            .flex()
            .flex_col()
            .gap(rem(0.3))
            .pl(rem(names))
            .child(
                div()
                    .flex()
                    .items_start()
                    .gap(rem(0.72))
                    .min_h(rem(1.8))
                    .child(play)
                    .child(div().flex_1().min_w_0().child(self.readout(time, cx)))
                    .children(all),
            )
            .child(self.marks(time, cx));
        let lately = time.lately.as_ref().map(|lately| self.lately(&lately.title, &lately.streams, rem(names), cx));
        let numbers =
            Block::Fold { title: "The same as numbers".into(), blocks: vec![time.numbers.clone()], open: false };
        let page = blocks::Page::new("numbers", self.go.clone(), self.room - names);
        let numbers = div().pl(rem(names)).child(blocks::blocks(std::slice::from_ref(&numbers), &page, window, cx));
        let view = cx.weak_entity();
        let room = measure(move |size, window, cx| {
            let view = view.clone();
            let room = size.width / rem(1.0).to_pixels(window.rem_size());
            if view.upgrade().is_some_and(|view| (view.read(cx).room - room).abs() > 0.1) {
                window.defer(cx, move |_, cx| {
                    view.update(cx, |timeline, cx| {
                        timeline.room = room;
                        cx.notify();
                    })
                    .ok();
                });
            }
        });
        named("history", Role::Figure, "How it grew")
            .relative()
            .flex()
            .flex_col()
            .gap(rem(0.6))
            .child(room)
            .child(chart)
            .child(below)
            .children(lately)
            .child(numbers)
            .into_any_element()
    }
}

/// The words about a part while it is followed, with what they lead to.
pub(crate) fn following(time: &Time, part: &str) -> Vec<Block> {
    time.followed.get(part).cloned().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_that_are_close_stand_above_each_other() {
        assert_eq!(stack([0.0, 1.0, 2.0, 3.0, 40.0].into_iter(), 2.0), [0, 1, 0, 1, 0]);
        assert_eq!(stack([0.0, 0.1, 0.2, 0.3].into_iter(), 2.0), [0, 1, 2, 0]);
    }

    #[test]
    fn numbers_are_grouped() {
        assert_eq!(
            ["0", "999", "1,000", "36,777"],
            [0.0, 999.0, 1000.0, 36777.0].map(number).map(|n| n.to_string())[..]
        );
    }
}
