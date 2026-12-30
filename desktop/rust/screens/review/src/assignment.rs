//! One piece of work that a lesson gave the learner: what it asks, its steps,
//! the field for their own words, and what the tutor said about it.
//!
//! What the learner does here goes the way it would go in the chat: the lesson
//! that gave the task is opened behind the page, keeps the deed, and tells the
//! tutor.

use std::{collections::BTreeMap, time::Duration};

use gpui::{
    AnyElement, AppContext as _, Context, Entity, ExternalPaths, IntoElement, Render, Role, SharedString, Subscription,
    Task, WeakEntity, Window,
    component::input::{InputEvent, InputState, TextareaState},
    div,
    prelude::*,
    relative,
};
use keating_contracts::{
    activity::{Deed, TaskWork, Work, keep::TaskDraft},
    document::task::{SubmissionFormat, TaskItem, TaskKind},
    learning::homework::{self, Assignment},
};
use keating_frame::{ActiveKeating as _, Lesson, Place, go, leave};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, app_bar, button, checkbox, dress, empty, heading, hint, icon, icon_button,
    loading, named, rem, text_area, text_field, warning, words,
};

use crate::{
    SCREEN,
    assignments::{Names, facts, facts_row, names},
    attached::{Attached, FilesChanged, links},
    behind::{Behind, BehindEvent},
    card_text::tutor_text,
    desk::Desk,
    dues::{day_and_time, time_of_day},
    parts,
};

/// So long after the last key the draft is saved.
const PAUSE: Duration = Duration::from_millis(600);
const GONE: &str = "The lesson that gave you this is not there any more, so there is nobody to hand it in to. You can \
                    still read it.";

pub struct AssignmentView {
    desk: Entity<Desk>,
    key: String,
    behind: Option<Entity<Behind>>,
    /// The document whose draft is in the fields.
    document: Option<String>,
    lines: Entity<TextareaState>,
    line: Entity<InputState>,
    /// Notes on the steps, by the names of the steps. Only those that the learner opened.
    notes: BTreeMap<String, Entity<InputState>>,
    files: Entity<Attached>,
    /// There is something in the fields that is not saved yet.
    is_changed: bool,
    saved_at: Option<i64>,
    is_handing_in: bool,
    /// Which earlier rounds are open.
    opened: Vec<usize>,
    _saving: Option<Task<()>>,
    _watching: Vec<Subscription>,
    _sessions: Task<()>,
}

impl AssignmentView {
    pub fn new(desk: Entity<Desk>, key: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let lines = cx.new(|cx| TextareaState::new(window, cx).auto_grow(7, 24));
        let line = cx.new(|cx| InputState::new(window, cx));
        let mut watching = vec![
            cx.observe_in(&desk, window, |this, _, window, cx| {
                this.follow(window, cx);
                cx.notify();
            }),
            cx.on_release(|this, cx| this.save_draft(cx)),
        ];
        watching.push(cx.subscribe(&lines, |this, _, event: &InputEvent, cx| this.written(event, cx)));
        watching.push(cx.subscribe(&line, |this, _, event: &InputEvent, cx| this.written(event, cx)));
        let files = cx.new(|_| Attached::default());
        watching.push(cx.observe(&files, |_, _, cx| cx.notify()));
        watching.push(cx.subscribe(&files, |this, _, _: &FilesChanged, cx| this.changed(cx)));
        // The answer of the tutor arrives in the lesson, which is saved then.
        let mut list = cx.keating().store.sessions().list();
        let sessions = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while list.changed().await.is_ok() {
                let again = this.update(cx, |this, cx| this.desk.update(cx, |desk, cx| desk.read_again(cx)));
                if again.is_err() {
                    return;
                }
            }
        });
        let mut this = Self {
            desk,
            key,
            behind: None,
            document: None,
            lines,
            line,
            notes: BTreeMap::new(),
            files,
            is_changed: false,
            saved_at: None,
            is_handing_in: false,
            opened: Vec::new(),
            _saving: None,
            _watching: watching,
            _sessions: sessions,
        };
        this.follow(window, cx);
        this
    }

    fn entry<'a>(&self, cx: &'a gpui::App) -> Option<&'a Assignment> {
        self.desk.read(cx).homework.iter().find(|entry| entry.key == self.key)
    }

    /// Shows the round that counts now, with what the learner had written.
    fn follow(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(entry) = self.entry(cx).cloned() else { return };
        let document = entry.work.document.id.clone();
        if self.document.as_ref() == Some(&document) {
            return;
        }
        self.document = Some(document);
        self.notes.clear();
        let draft = entry.draft.clone().unwrap_or_default();
        self.saved_at = keating_contracts::time::parse(&draft.saved_at);
        let ask = entry.task.submission.as_ref().and_then(|wanted| wanted.placeholder.clone());
        let ask_for_link = ask.clone().unwrap_or_else(|| "https://".to_owned());
        let ask = ask.unwrap_or_else(|| "Your work".to_owned());
        self.lines.update(cx, |lines, cx| {
            lines.set_placeholder(ask, window, cx);
            lines.set_value(draft.submission.clone(), window, cx);
        });
        self.line.update(cx, |line, cx| {
            line.set_placeholder(ask_for_link, window, cx);
            line.set_value(draft.submission.clone(), window, cx);
        });
        for (item, note) in draft.notes {
            self.open_note(&item, note, window, cx);
        }
        self.files.update(cx, |files, cx| files.show(draft.attachments, cx));
        self.is_changed = false;
        let behind = cx.new(|cx| Behind::new(&entry.session, entry.work.document.id.clone(), GONE, cx));
        self._watching.push(cx.observe(&behind, |_, _, cx| cx.notify()));
        self._watching.push(cx.subscribe(&behind, |this, _, event: &BehindEvent, cx| this.hear(event, cx)));
        self.behind = Some(behind);
    }

    fn hear(&mut self, event: &BehindEvent, cx: &mut Context<Self>) {
        match event {
            BehindEvent::Kept if self.is_handing_in => {
                self.is_handing_in = false;
            }
            BehindEvent::Refused => self.is_handing_in = false,
            _ => {}
        }
        self.desk.update(cx, |desk, cx| desk.read_again(cx));
        cx.notify();
    }

    fn written(&mut self, event: &InputEvent, cx: &mut Context<Self>) {
        if matches!(event, InputEvent::Change) {
            self.changed(cx);
        }
    }

    fn changed(&mut self, cx: &mut Context<Self>) {
        (self.is_changed, self.saved_at) = (true, None);
        self._saving = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            cx.background_executor().timer(PAUSE).await;
            this.update(cx, |this, cx| this.save_draft(cx)).ok();
        }));
        cx.notify();
    }

    fn submission(&self, entry: &Assignment, cx: &gpui::App) -> String {
        let is_link = entry.task.submission.as_ref().is_some_and(|wanted| wanted.format == SubmissionFormat::Link);
        if is_link { self.line.read(cx).value().to_string() } else { self.lines.read(cx).value().to_string() }
    }

    /// Keeps what is in the fields, also when the learner leaves the page.
    fn save_draft(&mut self, cx: &mut gpui::App) {
        let Some(entry) = self.entry(cx).filter(|entry| self.is_changed && entry.handed_in.is_none()) else { return };
        let now = self.desk.read(cx).now.max(cx.keating().store.learning().now());
        let notes = self.notes.iter().map(|(item, note)| (item.clone(), note.read(cx).value().to_string()));
        let draft = TaskDraft {
            submission: self.submission(entry, cx),
            notes: notes.collect(),
            attachments: self.files.read(cx).list().to_vec(),
            saved_at: keating_contracts::time::format(now).unwrap_or_default(),
        };
        // A draft that the disk refuses is kept in memory and tried again, and the window says so.
        let task = &entry.task;
        drop(cx.keating().store.tasks().keep(&entry.work.document.id, &task.id, task.round, draft.clone()));
        (self.is_changed, self.saved_at) = (false, Some(now));
        self.desk.update(cx, |desk, cx| {
            // The learner can come back before it is read again.
            if let Some(entry) = desk.homework.iter_mut().find(|entry| entry.key == self.key) {
                entry.draft = Some(draft).filter(|draft| !draft.is_blank());
            }
            desk.read_again(cx);
        });
    }

    fn act(&mut self, deed: Deed, sentence: String, cx: &mut Context<Self>) {
        let node = self.entry(cx).map(|entry| entry.task.id.clone());
        if let Some((behind, node)) = self.behind.clone().zip(node) {
            behind.update(cx, |behind, cx| behind.act(node, deed, sentence, cx));
        }
    }

    /// What the learner did, as the lesson has it.
    fn lesson_work<'a>(&self, cx: &'a gpui::App) -> Option<&'a Work> {
        self.behind.as_ref()?.read(cx).work(cx)
    }

    fn trouble(&self, cx: &gpui::App) -> Option<SharedString> {
        self.behind.as_ref()?.read(cx).trouble().cloned()
    }

    fn tick(&mut self, item: &TaskItem, is_done: bool, cx: &mut Context<Self>) {
        let note = self.notes.get(&item.id).map(|note| note.read(cx).value().trim().to_owned());
        let note = note.filter(|note| !note.is_empty());
        let word = if is_done { "Completed" } else { "Reopened" };
        let deed = Deed::CompleteTaskItem { item_id: item.id.clone(), completed: is_done, note };
        self.act(deed, format!("{word}: {}", item.title), cx);
    }

    fn hand_in(&mut self, cx: &mut Context<Self>) {
        let Some(entry) = self.entry(cx) else { return };
        let (submission, verb) = (self.submission(entry, cx).trim().to_owned(), names(entry.task.kind).verb);
        let (round, sentence) = (entry.task.round, format!("{verb}: {}", entry.task.title));
        let files = self.files.read(cx).list().to_vec();
        if !(submission.is_empty() && files.is_empty()) && !self.is_handing_in {
            self.is_handing_in = true;
            let attachments = (!files.is_empty()).then_some(files);
            self.act(Deed::SubmitTask(TaskWork { submission, attachments, round }), sentence, cx);
        }
    }

    fn open_note(&mut self, item: &str, text: String, window: &mut Window, cx: &mut Context<Self>) {
        let ask = "What happened? (optional)";
        let note = cx.new(|cx| InputState::new(window, cx).placeholder(ask).default_value(text));
        self._watching.push(cx.subscribe(&note, |this, _, event: &InputEvent, cx| this.written(event, cx)));
        self.notes.insert(item.to_owned(), note);
        cx.notify();
    }

    fn is_done(&self, entry: &Assignment, item: &str, cx: &gpui::App) -> bool {
        let ticked = self.lesson_work(cx).and_then(|work| {
            work.done(&entry.task.id, |deed| matches!(deed, Deed::CompleteTaskItem { item_id, .. } if item_id == item))
        });
        match ticked.map(|receipt| &receipt.action.deed) {
            Some(Deed::CompleteTaskItem { completed, .. }) => *completed,
            _ => entry.done.iter().any(|done| done == item),
        }
    }

    fn steps(&self, entry: &Assignment, names: &Names, cx: &mut Context<Self>) -> Option<AnyElement> {
        let items = entry.task.items.as_ref().filter(|items| !items.is_empty())?;
        let of = cx.colours();
        let is_over = entry.handed_in.is_some();
        let is_open = !is_over && self.lesson_work(cx).is_some();
        let done = items.iter().filter(|item| self.is_done(entry, &item.id, cx)).count();
        let rows: Vec<_> = items
            .iter()
            .enumerate()
            .map(|(index, item)| {
                let is_done = self.is_done(entry, &item.id, cx);
                let (view, kept) = (cx.weak_entity(), item.clone());
                let tick = checkbox(
                    SharedString::from(format!("step {}", item.id)),
                    item.title.clone(),
                    is_done,
                    move |is_done, _, cx| {
                        view.update(cx, |this, cx| this.tick(&kept, is_done, cx)).ok();
                    },
                )
                .disabled(!is_open);
                let note = self.notes.get(&item.id).filter(|_| !is_done && !is_over);
                let may_note = !is_done && !is_over && note.is_none();
                let id = item.id.clone();
                let add_note = may_note.then(|| {
                    button(SharedString::from(format!("note {id}")), "Add a note")
                        .ghost()
                        .small()
                        .glyph(Glyph::Note)
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.open_note(&id, String::new(), window, cx);
                            if let Some(note) = this.notes.get(&id) {
                                note.update(cx, |note, cx| note.focus(window, cx));
                            }
                        }))
                });
                let recorded = item.note.as_ref().map(|note| format!("Recorded: {note}"));
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.2))
                    .py(rem(0.3))
                    .when(index > 0, |this| this.border_t_1().border_color(of.line_soft))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(rem(0.5))
                            .child(div().flex_1().min_w_0().child(tick))
                            .children(add_note),
                    )
                    .children(
                        item.detail
                            .clone()
                            .map(|detail| words(detail).pl(rem(1.0)).ui(0.5769, cx).text_color(of.ink_soft)),
                    )
                    .children(recorded.map(|note| hint(note, cx).pl(rem(1.0))))
                    .children(note.map(|note| {
                        div().pl(rem(1.0)).child(text_field(format!("Note for {}", item.title), note).bare())
                    }))
            })
            .collect();
        let count = format!("{done} of {} done", items.len());
        Some(
            div()
                .flex()
                .flex_col()
                .child(section(names.items_glyph, names.items, Some(count.clone()), cx))
                .child(named("steps", Role::List, format!("{}: {count}", names.items)).flex().flex_col().children(rows))
                .into_any_element(),
        )
    }

    /// The field, or what was handed in.
    fn work(&self, entry: &Assignment, names: &Names, cx: &mut Context<Self>) -> Option<AnyElement> {
        let wanted = entry.task.submission.as_ref().filter(|wanted| wanted.format != SubmissionFormat::None);
        let panel = parts::panel(cx).p(rem(0.8)).gap(rem(0.5));
        if let Some(handed_in) = &entry.handed_in {
            return Some(panel.children(self.handed_in(entry, handed_in, cx)).into_any_element());
        }
        let wanted = wanted?;
        if entry.task.diagram.is_some() {
            let no = "This task wants a diagram, and there is no way to draw one in this window. Ask Keating in the \
                      lesson for the same task in words.";
            return Some(panel.child(words(no)).child(self.to_lesson(entry, false)).into_any_element());
        }
        let files = self.files.read(cx);
        let is_ready = self.lesson_work(cx).is_some() && !self.is_handing_in && !files.is_busy();
        let is_empty = files.list().is_empty();
        let written = self.submission(entry, cx);
        let count = written.split_whitespace().count();
        let target = wanted.target_words.map(|target| format!("{count} of about {target} words"));
        let label = wanted.label.clone().unwrap_or_else(|| "Your submission".to_owned());
        let field = match wanted.format {
            SubmissionFormat::Link => text_field(label, &self.line),
            _ => text_area(label, &self.lines),
        };
        let paper = match (&wanted.capture, wanted.format) {
            (Some(_), _) => Some(
                "Record it with a program of your own and attach the file. The tutor only sees its name, so write here what \
                          you noticed.",
            ),
            (None, SubmissionFormat::Text) if entry.task.kind != TaskKind::Draft => Some(
                "Worked on paper? Attach a photo or scan of your pages. The file is kept with your submission, but \
                     the tutor only sees its name, so add a line above about what you did.",
            ),
            _ => None,
        };
        let saved = self.saved_at.map(|at| format!("Draft saved {}", time_of_day(at)));
        let submit = button("hand-in", if self.is_handing_in { "Saving…" } else { names.verb })
            .primary()
            .glyph(names.submit_glyph)
            .disabled(!is_ready || entry.is_not_yet_open || (is_empty && written.trim().is_empty()))
            .on_click(cx.listener(|this, _, _, cx| this.hand_in(cx)));
        Some(
            panel
                .child(field.disabled(self.is_handing_in))
                .children(target.map(|target| hint(target, cx)))
                .children(paper.map(|paper| hint(paper, cx)))
                .child(self.files.clone())
                .children(self.trouble(cx).map(|trouble| warning(trouble, cx)))
                .child(div().flex().items_center().gap(rem(0.5)).child(submit).children(saved.map(|saved| {
                    named("draft-saved", Role::Status, saved.clone())
                        .mono(0.5048, cx)
                        .text_color(cx.colours().ink_faint)
                        .child(saved)
                })))
                .into_any_element(),
        )
    }

    fn handed_in(&self, entry: &Assignment, handed_in: &homework::HandedIn, cx: &Context<Self>) -> Vec<AnyElement> {
        let of = cx.colours();
        let when = Some(day_and_time(handed_in.submitted_at));
        let mut parts = vec![section(Glyph::Doc, "You handed in", when, cx).into_any_element()];
        parts.extend((!handed_in.text.is_empty()).then(|| quoted(&handed_in.text, cx).into_any_element()));
        parts.extend(links("handed-in files", &handed_in.attachments, &self.desk).map(IntoElement::into_any_element));
        match &entry.feedback {
            Some(feedback) => {
                parts.push(
                    section(Glyph::Message, "Tutor's reply", Some(day_and_time(feedback.at)), cx)
                        .mt(rem(0.3))
                        .into_any_element(),
                );
                let id = SharedString::from(format!("feedback {} {}", entry.key, feedback.text.len()));
                parts.push(tutor_text(id, &feedback.text, cx).into_any_element());
            }
            None => {
                let lesson = self.behind.as_ref().and_then(|behind| behind.read(cx).lesson(cx));
                let is_busy = lesson.is_some_and(Lesson::is_busy);
                let words = match lesson {
                    Some(lesson) if lesson.trouble().is_some() || !lesson.has_model() => {
                        "Your work is saved, but Keating could not answer. Open the lesson to ask again."
                    }
                    _ => "Your work is saved. The answer will stand here and in the lesson.",
                };
                if is_busy {
                    parts.push(loading("Keating is reading your work", cx).into_any_element());
                } else {
                    let line = named("waiting", Role::Status, words).text_color(of.ink_soft).child(words);
                    parts.push(line.into_any_element());
                }
            }
        }
        parts.push(self.to_lesson(entry, true).into_any_element());
        parts
    }

    fn to_lesson(&self, entry: &Assignment, is_main: bool) -> impl IntoElement + use<> {
        let session = entry.session.clone();
        let open = button("open-lesson", "Open in session").glyph(Glyph::Message).on_click(move |_, window, cx| {
            go(Place::new("lesson", session.clone()), window, cx);
        });
        div().flex().child(if is_main { open.line() } else { open.ghost() })
    }

    fn earlier(&self, entry: &Assignment, cx: &mut Context<Self>) -> Option<AnyElement> {
        if entry.earlier.is_empty() {
            return None;
        }
        let of = cx.colours();
        let rounds = entry.earlier.iter().enumerate().map(|(index, round)| {
            let is_open = self.opened.contains(&index);
            let what = match (&round.handed_in, &round.feedback) {
                (Some(_), Some(_)) => "your work and the tutor's feedback",
                (Some(_), None) => "your work, no reply recorded yet",
                (None, _) => "not handed in",
            };
            let title = format!("Round {}: {what}", round.round);
            let trigger =
                button(SharedString::from(format!("round {index}")), title).ghost().small().after(Glyph::Chev);
            let trigger = trigger.on_click(cx.listener(move |this, _, _, cx| {
                match this.opened.iter().position(|open| *open == index) {
                    Some(place) => drop(this.opened.remove(place)),
                    None => this.opened.push(index),
                }
                cx.notify();
            }));
            let inside = is_open.then(|| {
                let work = round.handed_in.as_ref().map(|work| {
                    let when = format!("You handed in, {}", day_and_time(work.submitted_at));
                    let files = links(&format!("files of round {index}"), &work.attachments, &self.desk);
                    div().child(hint(when, cx)).child(quoted(&work.text, cx)).children(files)
                });
                let reply = round.feedback.as_ref().map(|reply| {
                    let when = format!("Tutor's reply, {}", day_and_time(reply.at));
                    let id = SharedString::from(format!("earlier feedback {index}"));
                    div().child(hint(when, cx)).child(tutor_text(id, &reply.text, cx))
                });
                let none = "No submission was recorded for this round on this device.";
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.4))
                    .pl(rem(1.0))
                    .pb(rem(0.4))
                    .children(round.handed_in.is_none().then(|| words(none).text_color(of.ink_soft)))
                    .children(work)
                    .children(reply)
            });
            div().flex().flex_col().items_start().gap(rem(0.2)).child(trigger).children(inside)
        });
        let rounds: Vec<_> = rounds.collect();
        Some(
            parts::panel(cx)
                .p(rem(0.8))
                .gap(rem(0.25))
                .child(section(Glyph::Clock, "Earlier rounds", None, cx))
                .children(rounds)
                .into_any_element(),
        )
    }

    fn brief(&self, entry: &Assignment, names: &Names, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let now = self.desk.read(cx).now;
        let id = SharedString::from(format!("brief {}", entry.work.document.id));
        let about = facts(entry, now);
        let steps = self.steps(entry, names, cx);
        let of = cx.colours();
        let opens = entry.available_from.filter(|_| entry.is_not_yet_open);
        let opens = opens.map(|from| format!("Opens {}. You can read the brief now.", day_and_time(from)));
        let criteria = (!entry.task.criteria.is_empty()).then(|| {
            let glyph = if entry.task.kind == TaskKind::Person { Glyph::Link } else { Glyph::Target };
            let rows = entry.task.criteria.iter().map(|criterion| {
                div()
                    .flex()
                    .items_start()
                    .gap(rem(0.3))
                    .child(div().flex_none().mt(rem(0.12)).text_color(of.ink_faint).child(icon(glyph).size(13.0)))
                    .child(words(criterion.clone()).flex_1().min_w_0())
            });
            div()
                .flex()
                .flex_col()
                .gap(rem(0.2))
                .child(section(glyph, names.criteria, None, cx))
                .children(rows.collect::<Vec<_>>())
        });
        parts::panel(cx)
            .p(rem(0.8))
            .gap(rem(0.6))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.15))
                    .child(heading(1, entry.task.title.clone(), cx).ui(0.95, cx).font_weight(dress::BOLD))
                    .child(div().ui(0.5769, cx).child(facts_row(about, of))),
            )
            .children(opens.map(|opens| {
                let said = opens.clone();
                named("opens", Role::Status, said).text_color(of.amber).child(opens)
            }))
            .child(
                div()
                    .children((entry.task.kind == TaskKind::Connect).then(|| hint("Your idea", cx)))
                    .child(tutor_text(id, &entry.task.brief, cx)),
            )
            .children(steps)
            .children(criteria)
    }
}

/// The line above a part of the page.
fn section(glyph: Glyph, title: &str, beside: Option<String>, cx: &gpui::App) -> gpui::Div {
    let of = cx.colours();
    div()
        .group(keating_kit::glyph::HOST)
        .flex()
        .items_center()
        .gap(rem(0.25))
        .child(icon(glyph).size(14.0))
        .child(heading(2, title.to_owned(), cx).text_size(rem(0.6731)))
        .child(div().flex_1())
        .children(beside.map(|beside| words(beside).mono(0.5048, cx).text_color(of.ink_soft)))
}

/// The learner's own words, as they wrote them.
fn quoted(text: &str, cx: &gpui::App) -> impl IntoElement + use<> {
    let lines: Vec<_> = text.lines().map(|line| div().min_h(rem(0.6)).child(line.to_owned())).collect();
    named("own-words", Role::Blockquote, text.to_owned())
        .border_l_2()
        .border_color(cx.colours().green)
        .pl(rem(0.5))
        .line_height(relative(1.5))
        .children(lines)
}

impl Render for AssignmentView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let entry = self.entry(cx).cloned();
        let bar = match &entry {
            Some(entry) => app_bar(names(entry.task.kind).kind).subtitle(entry.task.title.clone()),
            None => app_bar("Assignment"),
        };
        let bar = bar.start(
            icon_button("back", Glyph::Left, "Back to what is coming up")
                .on_click(|_, window, cx| leave(Place::new(SCREEN.path, ""), window, cx)),
        );
        let takes_files = entry.as_ref().is_some_and(|entry| {
            entry.handed_in.is_none() && entry.task.diagram.is_none() && entry.task.submission.is_some()
        });
        let page = parts::page(&format!("assignment {}", self.key), &self.desk, cx).for_reading();
        let page = match (parts::not_read(&self.desk, cx), entry) {
            (Some(waiting), _) => page.child(waiting),
            (None, None) => page.child(
                empty("This assignment is gone")
                    .sentence("Its lesson was removed, and the work with it. Everything else is one step back."),
            ),
            (None, Some(entry)) => {
                let names = names(entry.task.kind);
                let brief = self.brief(&entry, &names, cx).into_any_element();
                let earlier = self.earlier(&entry, cx);
                let work = self.work(&entry, &names, cx);
                // Without a field the reason stands alone.
                let alone = work.is_none() || entry.handed_in.is_some() || entry.task.diagram.is_some();
                let trouble = self.trouble(cx).filter(|_| alone).map(|trouble| warning(trouble, cx));
                page.child(brief).children(earlier).children(work).children(trouble)
            }
        };
        let files = self.files.clone();
        let whole = div().size_full().flex().flex_col().child(bar).child(page).when(takes_files, |this| {
            this.on_drop(move |dropped: &ExternalPaths, _, cx| {
                files.update(cx, |files, cx| files.add(dropped.paths().to_vec(), cx));
            })
        });
        whole.children(parts::notice(&self.desk, cx))
    }
}
