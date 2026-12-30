//! The line above the text: the place, the ways to look at it, finding words, and what else there is to choose.

use std::path::PathBuf;

use gpui::{
    AnyElement, App, Context, Entity, Focusable as _, IntoElement, Role, Task, Window,
    base::input::InputEvent,
    component::{
        Sizable as _,
        input::{Input, InputState},
    },
    div,
    prelude::*,
    px,
};
use keating_contracts::paper::{SavedAs, page_of_source};
use keating_frame::{browse, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Entry, Glyph, button, choice, dress::SEMIBOLD, icon_button, item, menu, named, note,
    rem, segmented, warning, words,
};
use serde::Deserialize;
use serde_json::json;

use super::{PAIR, Read, Side, put};
use crate::{
    about::row,
    desk::{Request, Target, Wish},
    open::home,
    parts::{Reading as _, link, told},
    set::readable,
};

#[derive(Debug, Clone, Copy, Deserialize)]
pub(super) struct Hit {
    pub page: usize,
    pub block: usize,
    pub start: usize,
    pub end: usize,
}

/// Words that are looked for.
pub(super) struct Find {
    text: Entity<InputState>,
    hits: Vec<Hit>,
    chosen: usize,
    _finding: Task<()>,
}

impl Read {
    /// The place that was found and is shown.
    pub(super) fn hit(&self) -> Option<Hit> {
        self.find.as_ref().and_then(|find| find.hits.get(find.chosen).copied())
    }

    pub(super) fn bar(
        &mut self,
        is_narrow: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (page, section) = self.at;
        let name = self.paper.sections.get(section).map(|section| section.name.clone()).unwrap_or_default();
        let place = format!("p. {page} of {} · {name}", self.paper.pages.len());
        let trail = self.trail.clone().map(|(label, target)| {
            let view = cx.weak_entity();
            link("trail", format!("Back to {label}"), move |window, cx| {
                view.update(cx, |read, cx| read.go_to(&target, false, window, cx)).ok();
            })
        });
        let sides = (!self.paper.scanned).then(|| {
            let mut sides = vec![choice(Side::Text, "Text"), choice(Side::Page, "Page")];
            if window.viewport_size().width >= px(PAIR) * cx.look().scale() {
                sides.push(choice(Side::Both, "Both"));
            }
            let choose = cx.listener(|read, side: &Side, window, cx| read.choose_side(*side, window, cx));
            segmented("side", "Text or printed page", sides, self.side, told(choose)).small()
        });
        let find = (!self.paper.scanned).then(|| {
            icon_button("find", Glyph::Search, "Find in the paper").pressed(self.find.is_some()).on_click(cx.listener(
                |read, _, window, cx| {
                    if read.find.take().is_none() {
                        read.open_finder(window, cx);
                    }
                    cx.notify();
                },
            ))
        });
        div()
            .flex_none()
            .flex()
            .items_center()
            .gap(rem(0.4))
            .min_h(rem(1.8269))
            .pl(rem(0.8))
            .pr(rem(0.5))
            .py(rem(0.2))
            .border_b_1()
            .border_color(of.line_soft)
            .child(
                named("place", Role::Status, place.clone())
                    .flex_1()
                    .min_w_0()
                    .mono(0.5529, cx)
                    .text_color(of.ink_soft)
                    .truncate()
                    .child(place),
            )
            .children(trail.map(|trail| div().flex_none().ui(0.5769, cx).child(trail)))
            .children(sides)
            .children(find)
            .child(self.options(is_narrow, cx))
    }

    fn options(&self, is_narrow: bool, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let is_text = self.is_text();
        let act = |act: fn(&mut Self, &mut Window, &mut Context<Self>)| {
            let view = cx.weak_entity();
            move |window: &mut Window, cx: &mut App| {
                view.update(cx, |read, cx| act(read, window, cx)).ok();
            }
        };
        let mut entries: Vec<Entry> = vec![
            item(if is_text { "Larger text" } else { "Larger pages" }, act(|read, _, cx| read.set_zoom(0.1, cx)))
                .glyph(Glyph::Plus)
                .disabled(self.zoom >= 2.0)
                .into(),
            item(if is_text { "Smaller text" } else { "Smaller pages" }, act(|read, _, cx| read.set_zoom(-0.1, cx)))
                .glyph(Glyph::Minus)
                .disabled(self.zoom <= 0.7)
                .into(),
        ];
        if is_narrow {
            let contents = act(|read, _, cx| {
                read.shows_contents = true;
                cx.notify();
            });
            entries.push(item("Contents", contents).glyph(Glyph::Layers).into());
        }
        entries.push(Entry::Line);
        let is_quiet = self.desk.read(cx).progress().is_quiet();
        let quiet = act(|read, _, cx| {
            read.desk.update(cx, |desk, cx| {
                let is_quiet = desk.progress().is_quiet();
                desk.change(|progress| progress.set_quiet(!is_quiet), cx);
            });
            read.text.remeasure();
            read.sheets.remeasure();
        });
        let label = if is_quiet { "Ask me at the end of sections" } else { "No questions between sections" };
        entries.push(item(label, quiet).glyph(Glyph::Quiz).into());
        entries.push(Entry::Line);
        entries.push(item("Save a copy of the PDF", act(|read, _, cx| read.save_copy(cx))).glyph(Glyph::Down).into());
        let print = act(|read, _, cx| cx.open_with_system(&read.paper.file));
        entries.push(item("Open the PDF to print", print).glyph(Glyph::Print).into());
        if let Some(page) = self.paper.page.clone() {
            let open = move |_: &mut Window, cx: &mut App| browse(&page, cx);
            entries.push(item("Open its page at the source", open).glyph(Glyph::Ext).into());
        }
        let trigger = icon_button("options", Glyph::Gear, "Reading options");
        menu("reading-options", "Reading options", trigger, entries)
    }

    /// Writes the file where the learner wants it.
    fn save_copy(&mut self, cx: &mut Context<Self>) {
        let mut name: String = self
            .paper
            .title
            .chars()
            .map(|letter| if letter.is_alphanumeric() { letter } else { '-' })
            .take(80)
            .collect();
        while name.contains("--") {
            name = name.replace("--", "-");
        }
        let name = match name.trim_matches('-') {
            "" => "paper.pdf".to_owned(),
            name => format!("{name}.pdf"),
        };
        let chosen = cx.prompt_for_new_path(&home(), Some(&name));
        let file = self.paper.file.clone();
        self._saving = cx.spawn(async move |this, cx| {
            let Ok(Ok(Some(to))) = chosen.await else { return };
            let name = to.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let Ok(saving) = this.update(cx, |_, cx| work(copy(file, to), cx)) else { return };
            let saved = saving.await;
            this.update(cx, |read, cx| {
                read.note = Some(match saved {
                    Ok(()) => Ok(format!("The paper is in {name}.").into()),
                    Err(cause) => {
                        eprintln!("keating: a copy of a paper: {cause}");
                        Err("The paper could not be saved there. Choose another place and try again.".into())
                    }
                });
                cx.notify();
            })
            .ok();
        });
    }

    /// What came of saving a copy, and what is to know about a file without text.
    pub(super) fn notes(&self, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let scan =
            "This file holds pictures of its pages and no text, so Keating cannot quote from it or ask about it.";
        let scan = self.paper.scanned.then(|| note(scan, cx));
        let saved = self.note.as_ref().map(|saved| {
            let said = match saved {
                Ok(said) => note(said.clone(), cx),
                Err(said) => warning(said.clone(), cx),
            };
            let away = cx.listener(|read, _, _, cx| {
                read.note = None;
                cx.notify();
            });
            div()
                .flex()
                .items_center()
                .gap(rem(0.4))
                .child(div().flex_1().min_w_0().child(said))
                .child(icon_button("note-away", Glyph::X, "Close this note").small().on_click(away))
        });
        if scan.is_none() && saved.is_none() {
            return None;
        }
        let of = cx.colours();
        let notes = div().flex_none().flex().flex_col().gap(rem(0.4)).px(rem(0.8)).py(rem(0.5));
        Some(notes.border_b_1().border_color(of.line_soft).ui(0.673, cx).children(scan).children(saved))
    }

    // ── Finding words ───────────────────────────────────────────────────────

    pub(super) fn open_finder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(find) = &self.find {
            window.focus(&find.text.focus_handle(cx), cx);
            return;
        }
        let text = cx.new(|cx| InputState::new(window, cx));
        cx.subscribe_in(&text, window, |read, _, event: &InputEvent, window, cx| match event {
            InputEvent::Change => read.look_for(window, cx),
            InputEvent::PressEnter { shift, .. } => read.step_hit(!shift, window, cx),
            _ => {}
        })
        .detach();
        window.focus(&text.focus_handle(cx), cx);
        self.find = Some(Find { text, hits: Vec::new(), chosen: 0, _finding: Task::ready(()) });
        self.leave(cx);
    }

    fn look_for(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(find) = &mut self.find else { return };
        let query = find.text.read(cx).value().trim().to_owned();
        if query.is_empty() {
            (find.hits, find.chosen) = (Vec::new(), 0);
            return cx.notify();
        }
        let hits = self.desk.read(cx).ask::<Vec<Hit>>("paper.find", json!({ "query": query }), cx);
        find._finding = cx.spawn_in(window, async move |this, cx| {
            let hits = hits.await.unwrap_or_default();
            this.update_in(cx, |read, window, cx| {
                let Some(find) = &mut read.find else { return };
                (find.hits, find.chosen) = (hits, 0);
                read.show_hit(window, cx);
            })
            .ok();
        });
    }

    fn step_hit(&mut self, is_on: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(find) = self.find.as_mut().filter(|find| !find.hits.is_empty()) else { return };
        let count = find.hits.len();
        find.chosen = (find.chosen + if is_on { 1 } else { count - 1 }) % count;
        self.show_hit(window, cx);
    }

    fn show_hit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        cx.notify();
        let Some(hit) = self.hit() else { return };
        self.show(hit.page, Some(hit.block), window, cx);
        // In a long paragraph the words can lie far below its first line.
        let row = self.rows.of(hit.page, hit.block);
        let share = self
            .paper
            .block(hit.page, hit.block)
            .map_or(0.0, |block| hit.start as f32 / block.text.len().max(1) as f32);
        if share > 0.2 {
            let list = self.text.clone();
            put(
                &self.text,
                row,
                move |height| {
                    let down = list.bounds_for_item(row).map_or(px(0.0), |bounds| bounds.size.height * share);
                    height * super::LINE - down.min(height * 2.0)
                },
                window,
                cx,
            );
        }
    }

    pub(super) fn finder(&self, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let find = self.find.as_ref()?;
        let of = cx.colours();
        let is_asked = !find.text.read(cx).value().trim().is_empty();
        let count = if !is_asked {
            String::new()
        } else if find.hits.is_empty() {
            "0 of 0".to_owned()
        } else {
            format!("{} of {}", find.chosen + 1, find.hits.len())
        };
        let step = |id: &'static str, glyph, label: &'static str, is_on: bool| {
            icon_button(id, glyph, label)
                .small()
                .disabled(find.hits.is_empty())
                .on_click(cx.listener(move |read, _, window, cx| read.step_hit(is_on, window, cx)))
        };
        // The printed page cannot show where the words are, so they stand here.
        let around = self.hit().filter(|_| self.side == Side::Page).and_then(|hit| {
            let text = self.paper.block(hit.page, hit.block)?.text.clone();
            let from = text.char_indices().map(|(at, _)| at).filter(|at| *at + 40 >= hit.start).min()?;
            let to = text.char_indices().map(|(at, _)| at).find(|at| *at >= hit.end + 80).unwrap_or(text.len());
            let words_there = format!("p. {}: {}", hit.page, text.get(from..to)?);
            Some(words(readable(&words_there.into())).w_full().reading(0.5769, 1.45, cx).text_color(of.ink_soft))
        });
        let close = icon_button("find-away", Glyph::X, "Close search")
            .small()
            .on_click(cx.listener(|read, _, window, cx| read.close_finder(window, cx)));
        Some(
            named("finder", Role::Search, "Find words")
                .flex_none()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(rem(0.3))
                .px(rem(0.8))
                .py(rem(0.3))
                .border_b_1()
                .border_color(of.line_soft)
                .bg(of.paper_deep)
                .on_key_down(cx.listener(|read, event: &gpui::KeyDownEvent, window, cx| {
                    if event.keystroke.key == "escape" {
                        read.close_finder(window, cx);
                        cx.stop_propagation();
                    }
                }))
                .child(
                    div()
                        .flex_1()
                        .min_w(rem(8.0))
                        .px(rem(0.4))
                        .framed(of.line)
                        .bg(of.card)
                        .ui(0.673, cx)
                        .child(Input::new(&find.text).appearance(false).small().aria_label("Words to find")),
                )
                .child(
                    named("find-count", Role::Status, format!("Match {count}"))
                        .min_w(rem(3.4))
                        .text_right()
                        .mono(0.5288, cx)
                        .text_color(of.ink_soft)
                        .child(count),
                )
                .child(step("find-back", Glyph::Chevu, "Previous match", false))
                .child(step("find-on", Glyph::Chev, "Next match", true))
                .child(close)
                .children(around),
        )
    }

    fn close_finder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.find = None;
        window.focus(&self.focus, cx);
        cx.notify();
    }

    // ── Where they stopped ──────────────────────────────────────────────────

    pub(super) fn resume(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let desk = self.desk.read(cx);
        let place = desk.opened.place().filter(|_| self.resumes)?;
        let at = self.paper.section_named(&place.section)?;
        let of = cx.colours();
        let progress = desk.progress();
        let mut lost: Vec<_> = desk
            .passages()
            .into_iter()
            .filter(|(_, passage)| passage.kind == SavedAs::Lost)
            .map(|(_, saved)| saved)
            .collect();
        lost.drain(..lost.len().saturating_sub(3));
        let lost = lost.into_iter().enumerate().map(|(number, passage)| {
            let begins: String = passage.quote.exact.chars().take(40).collect();
            let target = Target {
                page: page_of_source(&self.paper.key, &passage.quote.source.id).unwrap_or(1),
                block: None,
                quote: Some(passage.quote.exact),
            };
            let desk = self.desk.clone();
            link(("lost-at", number), readable(&format!("Lost at “{begins}…”").into()), move |_, cx| {
                desk.update(cx, |_, cx| cx.emit(Wish::GoTo { target: target.clone(), returns: true }));
            })
        });
        let again = cx.listener(move |read, _, window, cx| read.go_to_section(at, window, cx));
        let away = cx.listener(|read, _, _, cx| {
            read.resumes = false;
            cx.notify();
        });
        let open = progress.open_question().map(|(question, _)| question.to_owned());
        let answer = open.is_some().then(|| {
            let desk = self.desk.clone();
            button("answer-open", "Answer it")
                .small()
                .on_click(move |_, _, cx| desk.update(cx, |_, cx| cx.emit(Wish::Ask(Request::default()))))
        });
        let stopped = format!("You stopped in {}, p. {}.", self.paper.sections[at].name, place.page);
        Some(
            named("resume", Role::Region, "Where you stopped")
                .relative()
                .flex_none()
                .flex()
                .flex_col()
                .gap(rem(0.35))
                .pl(rem(0.8))
                .pr(rem(2.2))
                .py(rem(0.5))
                .border_b_1()
                .border_color(of.line_soft)
                .bg(of.paper_deep)
                .ui(0.673, cx)
                .child(words(stopped).font_weight(SEMIBOLD))
                .children(open.map(|question| words(format!("Keating's last question: {question}"))))
                .child(
                    row()
                        .children(answer)
                        .children(lost)
                        .child(button("section-again", "Start this section again").small().ghost().on_click(again)),
                )
                .child(
                    div()
                        .absolute()
                        .top(rem(0.3))
                        .right(rem(0.3))
                        .child(icon_button("resume-away", Glyph::X, "Close").small().on_click(away)),
                )
                .into_any_element(),
        )
    }
}

async fn copy(from: PathBuf, to: PathBuf) -> std::io::Result<()> {
    // Copying a file onto itself would empty it.
    if tokio::fs::canonicalize(&to).await.ok() == tokio::fs::canonicalize(&from).await.ok() {
        return Ok(());
    }
    tokio::fs::copy(from, to).await.map(|_| ())
}
