//! The lessons beside the page: begin one, find one, go on with one.

use std::sync::Arc;

use gpui::{
    App, Context, Entity, EventEmitter, IntoElement, Render, SharedString, Task, WeakEntity, Window, base,
    base::input::InputEvent, component::input::InputState, div, prelude::*, relative, uniform_list,
};
use keating_contracts::{session::SessionSummary, session_list::Query};
use keating_frame::{ActiveKeating as _, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Entry, Glyph, button, confirm, dress, empty, hint, icon, icon_button, item, menu, rem,
    search_field, sheet, text_field,
};

pub(crate) enum ListEvent {
    Open(String),
    New,
}

/// What is asked about a lesson in the list.
enum Asking {
    Name { id: String, name: Entity<InputState> },
    Remove { id: String, title: String },
}

pub(crate) struct List {
    sessions: Arc<Vec<SessionSummary>>,
    /// The ones that the search found. Nothing while nobody searches.
    found: Option<Arc<Vec<SessionSummary>>>,
    current: Option<String>,
    search: Entity<InputState>,
    asking: Option<Asking>,
    problem: Option<SharedString>,
    _searching: Option<Task<()>>,
    _watching: Task<()>,
}

impl EventEmitter<ListEvent> for List {}

impl List {
    pub(crate) fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut list = cx.keating().store.sessions().list();
        let sessions = list.borrow_and_update().clone();
        let watching = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while list.changed().await.is_ok() {
                let sessions = list.borrow_and_update().clone();
                if this
                    .update(cx, |list, cx| {
                        list.sessions = sessions;
                        cx.notify()
                    })
                    .is_err()
                {
                    return;
                }
            }
        });
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Find a lesson"));
        cx.subscribe(&search, |list, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                list.search(cx);
            }
        })
        .detach();
        Self {
            sessions,
            found: None,
            current: None,
            search,
            asking: None,
            problem: None,
            _searching: None,
            _watching: watching,
        }
    }

    pub(crate) fn set_current(&mut self, id: Option<String>, cx: &mut Context<Self>) {
        if self.current != id {
            self.current = id;
            cx.notify();
        }
    }

    /// Looks in titles at once, and in everything that was said a moment later.
    fn search(&mut self, cx: &mut Context<Self>) {
        let words = self.search.read(cx).value().to_string();
        let query = Query::new(&words);
        if query.is_empty() {
            (self.found, self._searching) = (None, None);
            cx.notify();
            return;
        }
        let titles = self.sessions.iter().filter(|session| query.finds(session, None)).cloned();
        self.found = Some(Arc::new(titles.collect()));
        let store = cx.keating().store.clone();
        let searching = work(async move { store.sessions().search(&words).await }, cx);
        self._searching = Some(cx.spawn(async move |this, cx| {
            if let Ok(found) = searching.await {
                this.update(cx, |list, cx| {
                    list.found = Some(Arc::new(found));
                    cx.notify();
                })
                .ok();
            }
        }));
        cx.notify();
    }

    fn ask(&mut self, asking: Asking, cx: &mut Context<Self>) {
        self.asking = Some(asking);
        cx.notify();
    }

    /// Waits for a change in the store and says when it did not work.
    fn after(&mut self, saving: impl Future<Output = keating_frame::Saved> + 'static, cx: &mut Context<Self>) {
        self.asking = None;
        cx.spawn(async move |this, cx| {
            let failure = saving.await.err();
            this.update(cx, |list, cx| {
                list.problem = failure.map(|failure| sentence(failure, "This change could not be saved. Try again."));
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn row(&self, session: &SessionSummary, index: usize, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let id = session.id().to_owned();
        let is_current = self.current.as_deref() == Some(session.id());
        let title = match session.title() {
            "" => "Untitled lesson".to_owned(),
            title => title.to_owned(),
        };
        let count = session.message_count();
        let facts = format!(
            "{} · {count} {}",
            keating_frame::day_or_time(session.last_modified()),
            if count == 1 { "message" } else { "messages" }
        );
        let home = session.home();
        let label = match &home {
            Some(home) => format!("{title}, about {}. {facts}", home.name()),
            // Many lessons are called by their first question.
            None if title.ends_with(['.', '?', '!', '…']) => format!("{title} {facts}"),
            None => format!("{title}. {facts}"),
        };
        let home = home.map(|home| {
            let glyph = if home.page().starts_with("/code/") { Glyph::Code } else { Glyph::Book };
            div()
                .min_w_0()
                .flex()
                .items_center()
                .gap(rem(0.15))
                .child(icon(glyph).size(12.0))
                .child(div().truncate().child(home.name().to_owned()))
        });
        let open = {
            let id = id.clone();
            cx.listener(move |_, _: &gpui::ClickEvent, _, cx| cx.emit(ListEvent::Open(id.clone())))
        };
        let view = cx.weak_entity();
        let rename = {
            let (view, id, title) = (view.clone(), id.clone(), title.clone());
            item("Rename", move |window, cx| {
                let name = cx.new(|cx| InputState::new(window, cx).default_value(title.clone()));
                view.update(cx, |list, cx| list.ask(Asking::Name { id: id.clone(), name }, cx)).ok();
            })
        };
        let remove = {
            let title = title.clone();
            item("Delete", move |_, cx| {
                let asking = Asking::Remove { id: id.clone(), title: title.clone() };
                view.update(cx, |list, cx| list.ask(asking, cx)).ok();
            })
        };
        div()
            .relative()
            .h(rem(2.5))
            .w_full()
            .child(
                base::Button::new(("lesson", index))
                    .accessibility_label(label)
                    .size_full()
                    .flex_col()
                    .items_start()
                    .justify_center()
                    .gap(rem(0.1))
                    .pl(rem(0.55))
                    .pr(rem(1.5))
                    .border_l(gpui::px(3.0))
                    .border_color(if is_current { of.green } else { gpui::transparent_black() })
                    .when(is_current, |this| this.bg(of.wash))
                    .hover(|style| style.bg(of.wash))
                    .focus_visible(|style| style.inner_focus_line(of.green_deep))
                    .cursor_pointer()
                    .on_click(open)
                    .child(
                        div()
                            .w_full()
                            .truncate()
                            .ui(0.625, cx)
                            .font_weight(dress::SEMIBOLD)
                            .line_height(relative(1.35))
                            .child(title),
                    )
                    .child(
                        div()
                            .w_full()
                            .flex()
                            .items_center()
                            .gap(rem(0.4))
                            .mono(0.4808, cx)
                            .text_color(of.ink_faint)
                            .line_height(relative(1.35))
                            .child(div().flex_none().child(facts))
                            .children(home),
                    ),
            )
            .child(div().absolute().top(rem(0.65)).right(rem(0.2)).child(menu(
                format!("lesson menu {index}"),
                "What to do with this lesson",
                icon_button(("lesson more", index), Glyph::More, "Rename or delete").small(),
                [Entry::from(rename.glyph(Glyph::Edit)), Entry::from(remove.glyph(Glyph::Trash))],
            )))
    }
}

impl Render for List {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let shown = self.found.clone().unwrap_or_else(|| self.sessions.clone());
        let count = shown.len();
        let asking = self.asking.as_ref().map(|asking| {
            let view = cx.weak_entity();
            let close = {
                let view = view.clone();
                move |cx: &mut App| {
                    view.update(cx, |list, cx| {
                        list.asking = None;
                        cx.notify();
                    })
                    .ok();
                }
            };
            match asking {
                Asking::Name { id, name } => {
                    let (id, field) = (id.clone(), name.clone());
                    let save = cx.listener(move |list, _: &gpui::ClickEvent, _, cx| {
                        let title = field.read(cx).value().trim().to_owned();
                        if !title.is_empty() {
                            let saving = cx.keating().store.sessions().rename(&id, &title, false);
                            list.after(saving, cx);
                        }
                    });
                    sheet("rename", "Rename this lesson", move |_, cx| close(cx))
                        .width(17.0)
                        .child(text_field("Name", name))
                        .footer(button("save-name", "Save").primary().on_click(save))
                }
                Asking::Remove { id, title } => {
                    let id = id.clone();
                    let question = format!("“{title}” and everything in it will be gone. This cannot be undone.");
                    confirm("remove", "Delete this lesson?", question, "Delete", move |is_sure, _, cx| {
                        if is_sure {
                            view.update(cx, |list, cx| {
                                if list.current.as_deref() == Some(&id) {
                                    cx.emit(ListEvent::New);
                                }
                                let (store, id) = (cx.keating().store.clone(), id.clone());
                                let removing = async move {
                                    store.sessions().remove(&id).await?;
                                    store.learning().remove_session(&id).await
                                };
                                list.after(work(removing, cx), cx);
                            })
                            .ok();
                        } else {
                            close(cx);
                        }
                    })
                }
            }
        });
        let rows = uniform_list(
            "lessons",
            count,
            cx.processor(move |list, range: std::ops::Range<usize>, _, cx| {
                range.map(|index| list.row(&shown[index], index, cx)).collect::<Vec<_>>()
            }),
        );
        let nothing = if self.found.is_some() {
            empty("Nothing found").sentence("Try another word from the lesson.")
        } else {
            empty("No lessons yet").glyph(Glyph::Message).sentence("What you ask Keating is kept here.")
        };
        div()
            .size_full()
            .flex()
            .flex_col()
            .border_r_1()
            .border_color(of.line)
            .child(
                div()
                    .flex()
                    .flex_none()
                    .flex_col()
                    .gap(rem(0.4))
                    .p(rem(0.5))
                    .child(
                        button("new-lesson", "New lesson")
                            .wide()
                            .glyph(Glyph::Plus)
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(ListEvent::New))),
                    )
                    .child(search_field("Find a lesson", &self.search)),
            )
            .children(
                self.problem.clone().map(|problem| div().px(rem(0.5)).child(hint(problem, cx).text_color(of.red))),
            )
            .child(if count == 0 {
                div().p(rem(0.5)).child(nothing).into_any_element()
            } else {
                rows.flex_1().min_h_0().into_any_element()
            })
            .children(asking)
    }
}
