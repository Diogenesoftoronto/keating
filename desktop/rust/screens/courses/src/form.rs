//! What a learner writes about a part of a course, in one or more fields. What they wrote and did not save stays: it
//! is kept at every pause, and it is there again on the next day. Nothing that comes from elsewhere is written over
//! it: a field that somebody else changed too waits for the learner's word.

use std::{collections::HashMap, rc::Rc};

use gpui::{
    App, AppContext as _, Context, Entity, EventEmitter, IntoElement, SharedString, Task, Window,
    component::input::{InputEvent, InputState, TextareaState},
    div,
    prelude::*,
};
use keating_contracts::course::{View, change::Change};
use keating_kit::{button, field::Field, rem, text_area, text_field, warning};
use serde_json::{Map, Value, json};

use crate::desk::Desk;

/// The fields as they stand in the course. Nothing when their place is not there any more.
type Read = Rc<dyn Fn(&View) -> Option<Value>>;

enum Text {
    Line(Entity<InputState>),
    Lines(Entity<TextareaState>),
}

/// How a field looks. It is one line, or grows from some lines to more.
#[derive(Clone, Copy, Default)]
pub struct Shape {
    pub placeholder: &'static str,
    pub lines: Option<(usize, usize)>,
}

pub fn line(placeholder: &'static str) -> Shape {
    Shape { placeholder, lines: None }
}

pub fn lines(placeholder: &'static str, least: usize, most: usize) -> Shape {
    Shape { placeholder, lines: Some((least, most)) }
}

pub struct Form {
    desk: Entity<Desk>,
    course: String,
    /// Under which name it is kept until it is saved.
    name: String,
    read: Read,
    /// What stood in the course when the learner began to write.
    base: Map<String, Value>,
    /// What stands in the fields.
    mine: Map<String, Value>,
    /// The fields that somebody else changed too.
    quarrels: Vec<String>,
    /// What is on its way into the course.
    sent: Option<Map<String, Value>>,
    /// By the way to them, such as `title` or `questions/0/prompt`.
    texts: HashMap<String, Text>,
}

pub enum FormEvent {
    Changed,
    /// The return key in a field of one line.
    Entered,
}

impl EventEmitter<FormEvent> for Form {}

fn fields(value: Option<Value>) -> Option<Map<String, Value>> {
    match value? {
        Value::Object(fields) => Some(fields),
        _ => None,
    }
}

impl Form {
    /// `read` gives an object. A field for text is a text in it.
    pub fn new(
        desk: &Entity<Desk>,
        course: &str,
        name: impl Into<String>,
        read: impl Fn(&View) -> Option<Value> + 'static,
        window: &mut Window,
        cx: &mut App,
    ) -> Entity<Self> {
        let (name, there) = (name.into(), desk.read(cx));
        let now = there.view(course).and_then(|view| fields(read(view))).unwrap_or_default();
        let draft = there.draft(course, &name);
        let part = |field: &str| Some(draft?.get(field)?.as_object()?.clone());
        let (base, mine) = part("base").zip(part("mine")).unwrap_or_else(|| (now.clone(), now));
        let form = cx.new(|cx| {
            cx.observe_in(desk, window, |form: &mut Self, _, _, cx| form.follow(cx)).detach();
            Self {
                desk: desk.clone(),
                course: course.to_owned(),
                name,
                read: Rc::new(read),
                base,
                mine,
                quarrels: Vec::new(),
                sent: None,
                texts: HashMap::new(),
            }
        });
        form.update(cx, |form, cx| form.follow(cx));
        form
    }

    fn now(&self, cx: &App) -> Option<Map<String, Value>> {
        fields((self.read)(self.desk.read(cx).view(&self.course)?))
    }

    fn keep(&self, cx: &mut Context<Self>) {
        let draft = self.is_changed().then(|| json!({ "mine": self.mine, "base": self.base }));
        let (desk, course, name) = (self.desk.clone(), self.course.clone(), self.name.clone());
        // The desk may be telling its news just now.
        cx.defer(move |cx| desk.update(cx, |desk, cx| desk.keep_draft(&course, &name, draft, cx)));
    }

    /// Whether something stands here that is not in the course.
    pub fn is_changed(&self) -> bool {
        self.mine != self.base
    }

    /// How many fields are not saved.
    pub fn changes(&self) -> usize {
        self.mine.iter().filter(|(field, value)| self.base.get(*field) != Some(value)).count()
    }

    /// Whether the learner has to decide first what counts.
    pub fn is_disputed(&self) -> bool {
        !self.quarrels.is_empty()
    }

    pub fn value(&self, way: &str) -> &Value {
        let mut parts = way.split('/');
        let first = parts.next().and_then(|field| self.mine.get(field)).unwrap_or(&Value::Null);
        parts.fold(first, |value, part| match part.parse::<usize>() {
            Ok(index) if value.is_array() => &value[index],
            _ => &value[part],
        })
    }

    pub fn text(&self, way: &str) -> &str {
        self.value(way).as_str().unwrap_or_default()
    }

    pub fn is_empty(&self, way: &str) -> bool {
        self.text(way).trim().is_empty()
    }

    pub fn is_on(&self, way: &str) -> bool {
        self.value(way) == &Value::Bool(true)
    }

    pub fn list(&self, way: &str) -> &[Value] {
        self.value(way).as_array().map_or(&[], Vec::as_slice)
    }

    fn write(&mut self, way: &str, value: Value) {
        let mut parts = way.split('/');
        let Some(first) = parts.next() else { return };
        let mut there = self.mine.entry(first).or_insert(Value::Null);
        for part in parts {
            there = match part.parse::<usize>() {
                Ok(index) if there.is_array() => &mut there[index],
                _ => &mut there[part],
            };
        }
        *there = value;
    }

    /// Changes something without a field for text, such as a choice or a whole list.
    pub fn set(&mut self, way: &str, value: impl Into<Value>, cx: &mut Context<Self>) {
        self.write(way, value.into());
        // A field for text is made again with what stands there now.
        self.texts.retain(|field, _| field != way && !field.starts_with(&format!("{way}/")));
        self.keep(cx);
        cx.emit(FormEvent::Changed);
        cx.notify();
    }

    /// The field for a text. It is made when it is drawn first.
    pub fn field(
        &mut self,
        way: &str,
        label: impl Into<SharedString>,
        shape: Shape,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Field {
        if !self.texts.contains_key(way) {
            let text = self.text(way).to_owned();
            let made = match shape.lines {
                None => {
                    let state =
                        cx.new(|cx| InputState::new(window, cx).placeholder(shape.placeholder).default_value(text));
                    let of = way.to_owned();
                    cx.subscribe(&state, move |form, state, event, cx| {
                        let text = state.read(cx).value().to_string();
                        form.hear(&of, text, event, cx);
                    })
                    .detach();
                    Text::Line(state)
                }
                Some((least, most)) => {
                    let state = cx.new(|cx| {
                        let state = TextareaState::new(window, cx).auto_grow(least, most);
                        state.placeholder(shape.placeholder).default_value(text)
                    });
                    let of = way.to_owned();
                    cx.subscribe(&state, move |form, state, event, cx| {
                        let text = state.read(cx).value().to_string();
                        form.hear(&of, text, event, cx);
                    })
                    .detach();
                    Text::Lines(state)
                }
            };
            self.texts.insert(way.to_owned(), made);
        }
        match &self.texts[way] {
            Text::Line(state) => text_field(label, state),
            Text::Lines(state) => text_area(label, state),
        }
    }

    fn hear(&mut self, way: &str, text: String, event: &InputEvent, cx: &mut Context<Self>) {
        match event {
            InputEvent::Change if self.text(way) != text => {
                self.write(way, text.into());
                self.keep(cx);
                cx.emit(FormEvent::Changed);
                cx.notify();
            }
            InputEvent::PressEnter { .. } if matches!(self.texts.get(way), Some(Text::Line(_))) => {
                cx.emit(FormEvent::Entered);
            }
            _ => {}
        }
    }

    /// Puts the keyboard into a field that was drawn before.
    pub fn focus(&self, way: &str, window: &mut Window, cx: &mut Context<Self>) {
        match self.texts.get(way) {
            Some(Text::Line(state)) => state.update(cx, |state, cx| state.focus(window, cx)),
            Some(Text::Lines(state)) => state.update(cx, |state, cx| state.focus(window, cx)),
            None => {}
        }
    }

    /// Takes over what stands in the course now for one field.
    fn take(&mut self, field: &str, theirs: Option<Value>) {
        let theirs = theirs.unwrap_or(Value::Null);
        if self.mine.get(field) != Some(&theirs) {
            self.mine.insert(field.to_owned(), theirs.clone());
            self.texts.retain(|way, _| way != field && !way.starts_with(&format!("{field}/")));
        }
        self.base.insert(field.to_owned(), theirs);
    }

    /// The course was read again.
    fn follow(&mut self, cx: &mut Context<Self>) {
        if self.sent.is_some() {
            return;
        }
        let Some(now) = self.now(cx) else { return };
        let before = self.quarrels.len();
        self.quarrels.clear();
        let mut has_changed = false;
        for (field, theirs) in &now {
            let (base, mine) = (self.base.get(field), self.mine.get(field));
            if base == Some(theirs) {
                continue;
            }
            has_changed = true;
            if mine == base || mine == Some(theirs) {
                self.take(field, Some(theirs.clone()));
            } else {
                self.quarrels.push(field.clone());
            }
        }
        if has_changed || before != self.quarrels.len() {
            if self.quarrels.is_empty() {
                self.keep(cx);
            }
            cx.notify();
        }
    }

    /// What was sent is in the course. It can stand there a little differently, such as without a space at the end.
    fn land(&mut self, is_saved: bool, cx: &mut Context<Self>) {
        let Some(sent) = self.sent.take() else { return };
        if is_saved && let Some(now) = self.now(cx) {
            self.quarrels.clear();
            for (field, theirs) in now {
                if self.mine.get(&field) == sent.get(&field) {
                    self.take(&field, Some(theirs));
                } else {
                    // The learner went on writing in the meantime.
                    self.base.insert(field, theirs);
                }
            }
            self.keep(cx);
        }
        self.follow(cx);
        cx.notify();
    }

    /// Forgets what the learner wrote, and shows what is in the course.
    pub fn discard(&mut self, cx: &mut Context<Self>) {
        let now = self.now(cx).unwrap_or_else(|| self.base.clone());
        self.quarrels.clear();
        for (field, theirs) in now {
            self.take(&field, Some(theirs));
        }
        self.keep(cx);
        cx.emit(FormEvent::Changed);
        cx.notify();
    }

    /// Says that somebody else changed the same thing, and lets the learner decide. `what` begins the sentence.
    pub fn quarrel(&self, what: &str, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        if self.quarrels.is_empty() {
            return None;
        }
        let says = format!("{what} changed in the course while you were writing. What you wrote is still here.");
        let id = |button: &str| SharedString::from(format!("{button} {}", self.name));
        let mine = button(id("mine"), "Keep mine").small().on_click(cx.listener(|form, _, _, cx| {
            if let Some(now) = form.now(cx) {
                for field in std::mem::take(&mut form.quarrels) {
                    form.base.insert(field.clone(), now.get(&field).cloned().unwrap_or(Value::Null));
                }
            }
            form.keep(cx);
            cx.notify();
        }));
        let other = button(id("other"), "Take the other").small().on_click(cx.listener(|form, _, _, cx| {
            if let Some(now) = form.now(cx) {
                for field in std::mem::take(&mut form.quarrels) {
                    form.take(&field, now.get(&field).cloned());
                }
            }
            form.keep(cx);
            cx.notify();
        }));
        Some(
            div()
                .flex()
                .flex_col()
                .gap(rem(0.3))
                .child(warning(says, cx))
                .child(div().flex().gap(rem(0.3)).child(mine).child(other)),
        )
    }

    /// The fields as they are to be saved: those that the learner changed, and the others as they are in the course
    /// at that moment.
    fn merged(&self) -> impl Fn(&View) -> Option<Value> + use<> {
        let changed = self.mine.iter().filter(|(field, value)| self.base.get(*field) != Some(value));
        let changed: Map<_, _> = changed.map(|(field, value)| (field.clone(), value.clone())).collect();
        let read = self.read.clone();
        move |view| {
            let mut fields = fields(read(view))?;
            fields.extend(changed.clone());
            Some(Value::Object(fields))
        }
    }
}

/// Saves a form with one change of the course. `make` gets the course and the fields as they are to be. The form
/// stays as it is when that cannot be saved.
pub fn save(
    form: &Entity<Form>,
    make: impl Fn(&View, &Value) -> Option<Change> + 'static,
    window: &mut Window,
    cx: &mut App,
) -> Task<bool> {
    let (desk, course, merged) = form.update(cx, |form, _| {
        form.sent = Some(form.mine.clone());
        (form.desk.clone(), form.course.clone(), form.merged())
    });
    let taking = desk.update(cx, |desk, cx| desk.change(&course, move |view| make(view, &merged(view)?), cx));
    let form = form.downgrade();
    window.spawn(cx, async move |cx| {
        let is_saved = taking.await;
        form.update(cx, |form, cx| form.land(is_saved, cx)).ok();
        is_saved
    })
}
