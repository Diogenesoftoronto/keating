//! Work that the learner does away from the lesson and hands in: an assignment, practice, a draft, fieldwork, an idea to
//! take to other people, or a person to learn from.
//!
//! What the learner writes is kept as a draft while they write it, so a task can be picked up on another day.

use std::{collections::BTreeMap, time::Duration};

use gpui::{
    AnyElement, App, AppContext as _, AsyncWindowContext, Context, ElementId, Entity, EventEmitter, ExternalPaths,
    FocusHandle, IntoElement, Render, Role, SharedString, Subscription, Task as Waiting, WeakEntity, Window,
    base::input::InputEvent,
    component::{
        Sizable as _,
        input::{Input, InputState, Textarea, TextareaState},
    },
    div,
    prelude::*,
    relative,
};
use keating_contracts::{
    activity::{Attachment, Deed, TaskWork, keep::TaskDraft},
    document::{
        Node, Task,
        task::{CaptureKind, SubmissionFormat, TaskItem, TaskKind},
    },
    time,
};
use keating_core::failure::Result;
use keating_frame::{ActiveKeating as _, day_and_time, day_or_time, due, now, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, hint, icon, named, note, rem, still_prose, warning, words,
};
use keating_store::tasks::{Earlier, Kept};

use crate::{
    Act, Known, Working,
    attached::{Attached, FilesChanged},
    frame,
    parts::{fact, field_title, kept, part_title, step, well},
};

/// So long after the last key a draft is kept.
const PAUSE: Duration = Duration::from_millis(600);
/// How long a recording can be when the task does not say it.
const RECORDING_SECONDS: u64 = 180;
const NOT_READ: &str = "Keating could not read what you wrote here before. Nothing was deleted. Close the lesson and \
                        open it again.";
const PAPER: &str = "Worked on paper? Attach a photo or scan of your pages. The file is kept with your submission, but \
                     the tutor only sees its name, so add a line above about what you did.";
const RECORD: &str = "Record it with a program of your own and attach the file. The tutor only sees its name, so write \
                      above what you noticed.";

/// What a kind of task is called, and its parts.
pub struct Names {
    pub kind: &'static str,
    /// The steps, where they are counted.
    pub noun: &'static str,
    /// The heading above the steps.
    pub items: &'static str,
    /// The button that hands the work in.
    pub verb: &'static str,
    /// The heading above what the work is judged by.
    pub criteria: &'static str,
    pub glyph: Glyph,
    pub items_glyph: Glyph,
    pub submit_glyph: Glyph,
}

pub fn names(kind: TaskKind) -> Names {
    let names = |kind, noun, items, verb, [glyph, items_glyph, submit_glyph]: [Glyph; 3]| Names {
        kind,
        noun,
        items,
        verb,
        criteria: "Judged on",
        glyph,
        items_glyph,
        submit_glyph,
    };
    let list = Glyph::Checklist;
    match kind {
        TaskKind::Assignment => names("Assignment", "steps", "Steps", "Submit assignment", [list, list, Glyph::Send]),
        TaskKind::Practice => {
            names("Practice", "exercises", "Exercises", "Log this session", [list, list, Glyph::Check])
        }
        TaskKind::Draft => names("Draft", "steps", "Steps", "Submit draft", [Glyph::Doc, list, Glyph::Send]),
        TaskKind::Fieldwork => {
            let glyphs = [Glyph::Globe, list, Glyph::Save];
            names("Fieldwork", "protocol steps", "Collection protocol", "Record findings", glyphs)
        }
        TaskKind::Connect => {
            let glyphs = [Glyph::People, Glyph::Share, Glyph::Send];
            let names = names("Connect", "ways to share", "Ways to share it", "Share what happened", glyphs);
            Names { criteria: "Keep in mind", ..names }
        }
        TaskKind::Person => {
            let glyphs = [Glyph::Person, Glyph::Help, Glyph::Send];
            let names = names("Person brief", "questions", "Questions to ask", "Save what you learned", glyphs);
            Names { criteria: "Sources", ..names }
        }
    }
}

/// Where the learner writes.
enum Field {
    Lines(Entity<TextareaState>),
    /// An address.
    Line(Entity<InputState>),
}

impl Field {
    fn text(&self, cx: &App) -> String {
        match self {
            Self::Lines(field) => field.read(cx).value().to_string(),
            Self::Line(field) => field.read(cx).value().to_string(),
        }
    }

    fn write(&self, text: String, window: &mut Window, cx: &mut App) {
        match self {
            Self::Lines(field) => field.update(cx, |field, cx| field.set_value(text, window, cx)),
            Self::Line(field) => field.update(cx, |field, cx| field.set_value(text, window, cx)),
        }
    }
}

pub struct TaskView {
    task: Task,
    /// The document that the task is a part of, and the lesson that gave it.
    document: String,
    session: String,
    is_open: bool,
    /// Whether it is known what the learner did here before.
    is_read: bool,
    field: Option<Field>,
    /// Notes on the steps, by the names of the steps. Only those that the learner opened.
    notes: BTreeMap<String, Entity<InputState>>,
    files: Entity<Attached>,
    /// There is something in the fields that is not kept yet.
    is_changed: bool,
    /// When the draft was kept last.
    kept_at: Option<String>,
    is_handing_in: bool,
    done: Option<(TaskWork, String)>,
    earlier: Vec<Earlier>,
    /// The earlier ones that the learner opened, with their files.
    opened: BTreeMap<usize, Entity<Attached>>,
    trouble: Option<SharedString>,
    focus: FocusHandle,
    _keeping: Option<Waiting<()>>,
    _reading: Option<Waiting<()>>,
    _fields: Vec<Subscription>,
}

impl EventEmitter<Act> for TaskView {}

/// The work that was handed in, as the activity knows it.
fn handed_in(task: &Task, known: &Known) -> Option<(TaskWork, String)> {
    let is_it = |deed: &Deed| matches!(deed, Deed::SubmitTask(work) if work.round == task.round);
    let receipt = known.work.done(&task.id, is_it)?;
    match &receipt.action.deed {
        Deed::SubmitTask(work) => Some((work.clone(), receipt.created_at.clone())),
        _ => None,
    }
}

fn files_of(work: &TaskWork) -> Vec<Attachment> {
    work.attachments.clone().unwrap_or_default()
}

impl Working for TaskView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        self.is_open = known.is_open();
        self.is_handing_in = false;
        if let Some(Node::Task(task)) = known.work.document.node(&self.task.id) {
            self.task = task.clone();
        }
        if let Some(done) = handed_in(&self.task, known) {
            self.lock(done, cx);
        }
        cx.notify();
    }
}

impl TaskView {
    pub(crate) fn new(task: Task, known: &Known, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let wanted = task.submission.as_ref();
        let placeholder = wanted.and_then(|wanted| wanted.placeholder.clone());
        let field = match wanted.map_or(SubmissionFormat::None, |wanted| wanted.format) {
            SubmissionFormat::None => None,
            SubmissionFormat::Text => Some(Field::Lines(cx.new(|cx| {
                let placeholder = placeholder.unwrap_or_else(|| "Your work".to_owned());
                TextareaState::new(window, cx).auto_grow(5, 24).placeholder(placeholder)
            }))),
            SubmissionFormat::Link => Some(Field::Line(cx.new(|cx| {
                InputState::new(window, cx).placeholder(placeholder.unwrap_or_else(|| "https://".to_owned()))
            }))),
        };
        let files = cx.new(|_| Attached::default());
        let mut fields = vec![
            cx.observe(&files, |_, _, cx| cx.notify()),
            cx.subscribe(&files, |this, _, _: &FilesChanged, cx| this.changed(cx)),
            // A learner who leaves in the middle of a sentence keeps it.
            cx.on_release(|this, cx| this.keep(cx)),
        ];
        match &field {
            Some(Field::Lines(field)) => {
                fields.push(cx.subscribe(field, |this, _, event: &InputEvent, cx| this.written(event, cx)));
            }
            Some(Field::Line(field)) => {
                fields.push(cx.subscribe(field, |this, _, event: &InputEvent, cx| this.written(event, cx)));
            }
            None => {}
        }
        let mut view = Self {
            document: known.work.document.id.clone(),
            session: known.session.clone(),
            is_open: known.is_open(),
            is_read: false,
            field,
            notes: BTreeMap::new(),
            files,
            is_changed: false,
            kept_at: None,
            is_handing_in: false,
            done: None,
            earlier: Vec::new(),
            opened: BTreeMap::new(),
            trouble: None,
            focus: cx.focus_handle(),
            _keeping: None,
            _reading: None,
            _fields: fields,
            task,
        };
        if let Some(done) = handed_in(&view.task, known) {
            view.lock(done, cx);
        }
        view.read(window, cx);
        view
    }

    /// Finds the draft, and everything from the rounds before.
    fn read(&mut self, window: &Window, cx: &mut Context<Self>) {
        let mut lessons = cx.keating().store.sessions().list();
        self._reading = Some(cx.spawn_in(window, async move |this: WeakEntity<Self>, cx: &mut AsyncWindowContext| {
            loop {
                lessons.borrow_and_update();
                let Ok(reading) = this.update(cx, |this, cx| this.look(cx)) else { return };
                let found = reading.await;
                let must_wait = this.update_in(cx, |this, window, cx| {
                    this.take(found, window, cx);
                    this.waits_for_reply()
                });
                if !must_wait.unwrap_or(false) || lessons.changed().await.is_err() {
                    return;
                }
            }
        }));
    }

    fn look(&self, cx: &App) -> Waiting<Result<(Option<Kept>, Vec<Earlier>)>> {
        let (tasks, task) = (cx.keating().store.tasks().clone(), self.task.clone());
        let (document, session) = (self.document.clone(), self.session.clone());
        let reading = async move {
            let kept = tasks.open(&document, &task.id, task.round).await?;
            Ok((kept, tasks.earlier(&session, &document, &task).await?))
        };
        work(reading, cx)
    }

    fn take(&mut self, found: Result<(Option<Kept>, Vec<Earlier>)>, window: &mut Window, cx: &mut Context<Self>) {
        match found {
            Ok((kept, earlier)) => {
                self.earlier = earlier;
                match kept.filter(|_| !self.is_read && self.done.is_none()) {
                    Some(Kept::HandedIn { work, saved_at }) => self.lock((work, saved_at), cx),
                    Some(Kept::Draft(draft)) => self.resume(draft, window, cx),
                    None => {}
                }
                self.is_read = true;
            }
            Err(failure) => self.trouble = Some(sentence(failure, NOT_READ)),
        }
        cx.notify();
    }

    /// Whether the tutor's words on the last round are still missing. A new round stands in the same answer, which is
    /// saved a moment later.
    fn waits_for_reply(&self) -> bool {
        let mut handed_in =
            self.earlier.iter().rev().filter(|earlier| matches!(earlier.work, Some(Kept::HandedIn { .. })));
        self.is_read && handed_in.next().is_some_and(|earlier| earlier.reply.is_none())
    }

    fn resume(&mut self, draft: TaskDraft, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(field) = &self.field {
            field.write(draft.submission, window, cx);
        }
        for (item, note) in draft.notes.into_iter().filter(|(_, note)| !note.is_empty()) {
            self.open_note(&item, note, window, cx);
        }
        self.files.update(cx, |files, cx| files.show(draft.attachments, false, cx));
        (self.is_changed, self.kept_at) = (false, Some(draft.saved_at));
    }

    /// Shows what was handed in. It cannot be changed any more.
    fn lock(&mut self, done: (TaskWork, String), cx: &mut Context<Self>) {
        let files = files_of(&done.0);
        self.files.update(cx, |list, cx| {
            if !list.is_locked() {
                list.show(files, true, cx);
            }
        });
        (self.done, self.is_changed, self._keeping) = (Some(done), false, None);
    }

    fn written(&mut self, event: &InputEvent, cx: &mut Context<Self>) {
        if matches!(event, InputEvent::Change) {
            self.changed(cx);
        }
    }

    fn changed(&mut self, cx: &mut Context<Self>) {
        // The fields say the same when a draft comes back from the disk.
        if !self.is_read || self.done.is_some() {
            return;
        }
        (self.is_changed, self.kept_at) = (true, None);
        self._keeping = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(PAUSE).await;
            this.update(cx, |this, cx| this.keep(cx)).ok();
        }));
        cx.notify();
    }

    fn submission(&self, cx: &App) -> String {
        self.field.as_ref().map(|field| field.text(cx)).unwrap_or_default()
    }

    /// Keeps the draft as it stands, if there is something new in it.
    fn keep(&mut self, cx: &mut App) {
        if !std::mem::take(&mut self.is_changed) {
            return;
        }
        let notes = self.notes.iter().map(|(item, note)| (item.clone(), note.read(cx).value().to_string()));
        let draft = TaskDraft {
            submission: self.submission(cx),
            notes: notes.collect(),
            attachments: self.files.read(cx).list().to_vec(),
            saved_at: String::new(),
        };
        // A draft that the disk refuses is kept in memory and tried again, and the window says so.
        drop(cx.keating().store.tasks().keep(&self.document, &self.task.id, self.task.round, draft));
        self.kept_at = time::format(now());
    }

    fn open_note(&mut self, item: &str, text: String, window: &mut Window, cx: &mut Context<Self>) {
        let note =
            cx.new(|cx| InputState::new(window, cx).placeholder("What happened? (optional)").default_value(text));
        self._fields.push(cx.subscribe(&note, |this, _, event: &InputEvent, cx| this.written(event, cx)));
        self.notes.insert(item.to_owned(), note);
        cx.notify();
    }

    fn tick(&mut self, item: &TaskItem, cx: &mut Context<Self>) {
        let is_done = !is_done(item);
        let note = self.notes.get(&item.id).map(|note| note.read(cx).value().trim().to_owned());
        let note = note.filter(|note| !note.is_empty());
        let word = if is_done { "Completed" } else { "Reopened" };
        let deed = Deed::CompleteTaskItem { item_id: item.id.clone(), completed: is_done, note };
        cx.emit(Act { node: self.task.id.clone(), deed, sentence: format!("{word}: {}", item.title) });
    }

    fn hand_in(&mut self, cx: &mut Context<Self>) {
        let submission = self.submission(cx).trim().to_owned();
        let files = self.files.read(cx).list().to_vec();
        if self.is_handing_in || submission.is_empty() && files.is_empty() {
            return;
        }
        // If it is refused, the draft has everything.
        self.keep(cx);
        self.is_handing_in = true;
        let work = TaskWork { submission, attachments: (!files.is_empty()).then_some(files), round: self.task.round };
        let sentence = format!("{}: {}", names(self.task.kind).verb, self.task.title);
        cx.emit(Act { node: self.task.id.clone(), deed: Deed::SubmitTask(work), sentence });
        cx.notify();
    }

    /// When this can be handed in, if that is still to come.
    fn opens_at(&self) -> Option<i64> {
        self.task.available_from.as_deref().and_then(time::parse).filter(|opens| *opens > now())
    }

    /// The facts at the right of the head.
    fn facts(&self, cx: &App) -> Vec<AnyElement> {
        let limit = self.task.submission.as_ref().and_then(|wanted| wanted.capture.as_ref()).map(|capture| {
            let seconds = capture.time_limit_seconds.unwrap_or(RECORDING_SECONDS);
            if seconds < 60 { format!("up to {seconds} s") } else { format!("up to {} min", (seconds + 30) / 60) }
        });
        let minutes = self.task.estimated_minutes.map(|minutes| format!("~{minutes} min")).or(limit);
        let round = self.task.round.map(|round| fact(format!("Round {round}"), cx).into_any_element());
        let clock = |time: String| {
            let of = cx.colours();
            let picture = div().flex_none().text_color(of.ink_soft).child(icon(Glyph::Clock).size(13.0));
            div().flex().items_center().gap(rem(0.15)).child(picture).child(fact(time, cx)).into_any_element()
        };
        round.into_iter().chain(minutes.map(clock)).collect()
    }

    /// When it is wanted, and the task itself.
    fn brief(&self, cx: &App) -> AnyElement {
        let of = cx.colours();
        let line = |id: &'static str, said: String, colour| {
            named(id, Role::Status, said.clone()).mono(0.5, cx).text_color(colour).child(said)
        };
        let opens = self.opens_at().map(|opens| {
            line("opens", format!("Opens {}. You can read the brief now.", day_and_time(opens)), of.amber)
        });
        let wanted = self.task.due_at.as_deref().and_then(time::parse).map(|at| {
            let is_over = at < now();
            let said = match (self.task.kind, is_over) {
                (TaskKind::Person, true) => format!("The meeting was on {}", day_and_time(at)),
                (TaskKind::Person, false) => format!("Meeting on {}", day_and_time(at)),
                _ => due(at, now()),
            };
            // Late work is welcome, so nothing is red once it is handed in.
            line("due", said, if is_over && self.done.is_none() { of.red } else { of.ink_soft })
        });
        let id = ElementId::Name(format!("brief {} {}", self.document, self.task.id).into());
        div()
            .flex()
            .flex_col()
            .gap(rem(0.3))
            .children(opens)
            .children(wanted)
            .children((self.task.kind == TaskKind::Connect).then(|| fact("Your idea", cx)))
            .child(still_prose(id, self.task.brief.clone(), cx))
            .into_any_element()
    }

    fn steps(&self, names: &Names, cx: &mut Context<Self>) -> Option<AnyElement> {
        let items = self.task.items.as_ref().filter(|items| !items.is_empty())?;
        let done = items.iter().filter(|item| is_done(item)).count();
        let count = format!("{done} of {} done", items.len());
        let rows: Vec<_> = items.iter().map(|item| self.step(item, cx)).collect();
        Some(
            div()
                .flex()
                .flex_col()
                .child(part_title(names.items_glyph, names.items, Some(count), cx).pb(rem(0.2)))
                .children(rows)
                .into_any_element(),
        )
    }

    fn step(&self, item: &TaskItem, cx: &mut Context<Self>) -> AnyElement {
        let name = |what: &str| ElementId::Name(format!("{what} {} {}", self.task.id, item.id).into());
        let (view, ticked) = (cx.weak_entity(), item.clone());
        let is_open = self.is_open && self.done.is_none();
        let can_note = is_open && self.is_read && !is_done(item);
        let field = self.notes.get(&item.id).filter(|_| can_note);
        let add = (can_note && field.is_none()).then(|| {
            let id = item.id.clone();
            button(name("note"), "Add a note")
                .named(format!("Add a note to {}", item.title))
                .ghost()
                .small()
                .glyph(Glyph::Note)
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.open_note(&id, String::new(), window, cx);
                    this.notes[&id].clone().update(cx, |note, cx| note.focus(window, cx));
                }))
        });
        let field = field.map(|field| {
            let label = format!("Note for {}", item.title);
            div().pl(rem(1.1)).pb(rem(0.3)).child(
                well(cx)
                    .child(Input::new(field).appearance(false).xsmall().px_0().aria_label(SharedString::from(label))),
            )
        });
        let recorded = item.note.as_ref().map(|note| hint(format!("Recorded: {note}"), cx).pl(rem(1.1)).pb(rem(0.3)));
        div()
            .border_t_1()
            .border_color(cx.colours().line_soft)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.35))
                    .child(
                        step(name("step"), item.title.clone())
                            .strong()
                            .detail(item.detail.clone())
                            .done(is_done(item))
                            .locked(!is_open)
                            .on_tick(move |_, cx| drop(view.update(cx, |view, cx| view.tick(&ticked, cx)))),
                    )
                    .children(add),
            )
            .children(recorded)
            .children(field)
            .into_any_element()
    }

    fn criteria(&self, names: &Names, cx: &App) -> Option<AnyElement> {
        let glyph = if self.task.kind == TaskKind::Person { Glyph::Link } else { Glyph::Target };
        let rows = self.task.criteria.iter().map(|criterion| {
            div()
                .flex()
                .gap(rem(0.3))
                .py(rem(0.2))
                .border_t_1()
                .border_color(cx.colours().line_soft)
                .child(div().flex_none().mt(rem(0.08)).text_color(cx.colours().ink_soft).child(icon(glyph).size(13.0)))
                .child(words(criterion.clone()).flex_1().min_w_0().ui(0.6, cx).line_height(relative(1.45)))
        });
        let rows: Vec<_> = rows.collect();
        let title = part_title(glyph, names.criteria, None, cx).pb(rem(0.2));
        (!rows.is_empty()).then(|| div().flex().flex_col().child(title).children(rows).into_any_element())
    }

    /// What was done in this task before: earlier rounds, and versions of this one that another app has.
    fn earlier(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let this = self.task.round.unwrap_or(1.0);
        let rows: Vec<_> = self
            .earlier
            .iter()
            .enumerate()
            .map(|(index, earlier)| {
                let what = match (&earlier.work, &earlier.reply) {
                    (Some(Kept::HandedIn { .. }), Some(_)) => "your work and the tutor’s feedback",
                    (Some(Kept::HandedIn { .. }), None) => "your work, no reply recorded yet",
                    (Some(Kept::Draft(_)), _) => "your draft, not handed in",
                    (None, _) => "not handed in",
                };
                let round = if earlier.round < this {
                    format!("Round {}", earlier.round)
                } else {
                    "Another version of this".to_owned()
                };
                let files = self.opened.get(&index).cloned();
                let trigger = button(("earlier", index), format!("{round}: {what}"))
                    .ghost()
                    .small()
                    .expanded(files.is_some())
                    .on_click(cx.listener(move |this, _, _, cx| this.open_earlier(index, cx)));
                let inside = files.map(|files| inside(index, earlier, files, cx));
                div()
                    .flex()
                    .flex_col()
                    .items_start()
                    .border_t_1()
                    .border_color(cx.colours().line_soft)
                    .py(rem(0.1))
                    .child(trigger)
                    .children(inside)
            })
            .collect();
        let title = part_title(Glyph::Clock, "From before", None, cx).pb(rem(0.2));
        (!rows.is_empty()).then(|| div().flex().flex_col().child(title).children(rows).into_any_element())
    }

    fn open_earlier(&mut self, index: usize, cx: &mut Context<Self>) {
        if self.opened.remove(&index).is_none() {
            let files = match self.earlier.get(index).and_then(|earlier| earlier.work.as_ref()) {
                Some(Kept::HandedIn { work, .. }) => files_of(work),
                Some(Kept::Draft(draft)) => draft.attachments.clone(),
                None => Vec::new(),
            };
            self.opened.insert(index, cx.new(|_| Attached::handed_in(files)));
        }
        cx.notify();
    }

    /// The field for the work, or what was handed in.
    fn work(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let part = |title: AnyElement| div().flex().flex_col().gap(rem(0.3)).child(title);
        if let Some((work, at)) = &self.done {
            let said = (!work.submission.is_empty()).then(|| own_words("own-words", &work.submission, cx));
            let count = match self.files.read(cx).list().len() {
                0 => String::new(),
                1 => " · 1 file attached".to_owned(),
                count => format!(" · {count} files attached"),
            };
            let title = part_title(Glyph::Doc, "You handed in", None, cx).into_any_element();
            let part = part(title).children(said).child(self.files.clone());
            return Some(part.child(kept(format!("Submitted {}{count}", day_or_time(at)), cx)).into_any_element());
        }
        let (wanted, field) = self.task.submission.as_ref().zip(self.field.as_ref())?;
        let label = SharedString::from(wanted.label.clone().unwrap_or_else(|| "Your submission".to_owned()));
        let count = wanted
            .target_words
            .map(|target| format!("{} of about {target} words", self.submission(cx).split_whitespace().count()));
        let is_locked = !self.is_open || !self.is_read || self.is_handing_in;
        let field = match field {
            Field::Lines(field) => Textarea::new(field)
                .appearance(false)
                .xsmall()
                .disabled(is_locked)
                .aria_label(label.clone())
                .into_any_element(),
            Field::Line(field) => Input::new(field)
                .appearance(false)
                .xsmall()
                .px_0()
                .disabled(is_locked)
                .aria_label(label.clone())
                .into_any_element(),
        };
        let advice = match (&wanted.capture, wanted.format) {
            (Some(_), _) => Some(RECORD),
            (None, SubmissionFormat::Text) => Some(PAPER),
            _ => None,
        };
        let glyph = if self.task.kind == TaskKind::Assignment { Glyph::Doc } else { Glyph::Pen };
        Some(
            part(field_title(glyph, label, count, cx).into_any_element())
                .child(well(cx).child(field))
                .children(advice.map(|advice| note(advice, cx)))
                .child(self.files.clone())
                .into_any_element(),
        )
    }
}

fn is_done(item: &TaskItem) -> bool {
    item.status == Some(keating_contracts::document::Progress::Done)
}

/// The learner's own words, as they wrote them.
fn own_words(id: impl Into<ElementId>, text: &str, cx: &App) -> AnyElement {
    named(id, Role::Blockquote, text.to_owned())
        .border_l_2()
        .border_color(cx.colours().green)
        .pl(rem(0.4))
        .ui(0.6, cx)
        .line_height(relative(1.5))
        .children(text.lines().map(|line| div().min_h(rem(0.6)).child(line.to_owned())).collect::<Vec<_>>())
        .into_any_element()
}

/// What the learner did in an earlier round, and what the tutor said to it.
fn inside(index: usize, earlier: &Earlier, files: Entity<Attached>, cx: &App) -> AnyElement {
    let work = earlier.work.as_ref().map(|work| {
        let at = time::parse(work.saved_at()).map(day_and_time).unwrap_or_default();
        let (text, when) = match work {
            Kept::HandedIn { work, .. } => (&work.submission, format!("You handed in on {at}")),
            Kept::Draft(draft) => (&draft.submission, format!("You wrote on {at}")),
        };
        let said = (!text.is_empty()).then(|| own_words(("earlier-words", index), text, cx));
        div().flex().flex_col().gap(rem(0.2)).child(fact(when, cx)).children(said).child(files)
    });
    let reply = earlier.reply.as_ref().map(|reply| {
        let when = format!("The tutor replied on {}", day_and_time(reply.at));
        let said = still_prose(("earlier-reply", index), reply.text.clone(), cx);
        div().flex().flex_col().gap(rem(0.2)).child(fact(when, cx)).child(said)
    });
    let none = earlier.work.is_none().then(|| hint("Nothing was handed in for this round on this device.", cx));
    div()
        .flex()
        .flex_col()
        .gap(rem(0.4))
        .w_full()
        .pl(rem(0.6))
        .py(rem(0.2))
        .children(none)
        .children(work)
        .children(reply)
        .into_any_element()
}

impl Render for TaskView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let names = names(self.task.kind);
        let capture = self.task.submission.as_ref().and_then(|wanted| wanted.capture.as_ref());
        let (glyph, kind) = match capture.map(|capture| capture.kind) {
            Some(CaptureKind::Audio) => (Glyph::Mic, "Audio response"),
            Some(CaptureKind::Video) => (Glyph::Video, "Video response"),
            None => (names.glyph, names.kind),
        };
        let mut card = frame(glyph, kind).title(self.task.title.clone());
        for fact in self.facts(cx) {
            card = card.tool(fact);
        }
        card = card
            .child(self.brief(cx))
            .children(self.earlier(cx))
            .children(self.steps(&names, cx))
            .children(self.criteria(&names, cx))
            .children(self.work(cx))
            .children(self.trouble.clone().map(|trouble| warning(trouble, cx)));
        let takes_work = self.field.is_some() && self.done.is_none();
        if takes_work {
            let files = self.files.read(cx);
            let is_empty = files.list().is_empty() && self.submission(cx).trim().is_empty();
            let waits = files.is_busy() || self.is_handing_in || !self.is_read;
            let stands = match &self.kept_at {
                _ if self.is_changed => None,
                Some(at) => Some(format!("Draft saved {}", day_or_time(at))),
                None => None,
            };
            let hand_in = button("hand-in", if self.is_handing_in { "Saving…" } else { names.verb })
                .primary()
                .glyph(names.submit_glyph)
                .disabled(!self.is_open || waits || is_empty || self.opens_at().is_some())
                .on_click(cx.listener(|this, _, _, cx| this.hand_in(cx)));
            card = card
                .footer(div().children(stands.map(|stands| fact(stands, cx))))
                .footer(div().flex_1())
                .footer(hand_in);
        }
        let files = self.files.clone();
        div()
            .id(ElementId::Name(format!("task {}", self.task.id).into()))
            .track_focus(&self.focus)
            .when(takes_work && self.is_open && self.is_read, |this| {
                this.on_drop(move |dropped: &ExternalPaths, _, cx| {
                    files.update(cx, |files, cx| files.add(dropped.paths().to_vec(), cx));
                })
            })
            .child(card)
    }
}
