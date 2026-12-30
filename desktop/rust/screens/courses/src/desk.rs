//! The learner's courses, read from the disk and kept fresh. All pages of this screen look at the same one.

use std::{collections::HashMap, rc::Rc, time::Duration};

use gpui::{
    App, AppContext as _, AsyncApp, Context, Entity, Global, ScrollHandle, SharedString, Task, WeakEntity, Window,
};
use keating_contracts::course::{View, change::Change};
use keating_core::failure::Result;
use keating_frame::{ActiveKeating as _, sentence, work};
use keating_store::courses::{Shelf, Way};
use serde_json::{Map, Value};
use tokio::sync::oneshot;

use crate::{assembler::Assembler, step::Step, workspace::Workspace};

/// What came of something the learner did.
#[derive(Clone, Debug, PartialEq)]
pub struct Notice {
    pub words: SharedString,
    pub is_problem: bool,
}

/// Which courses the list shows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Filter {
    #[default]
    All,
    Learning,
    Teaching,
}

/// A course that the learner opened, as it was read last.
#[derive(Default)]
pub struct Opened {
    pub view: Option<Rc<View>>,
    /// Why it could not be read.
    pub failure: Option<SharedString>,
    /// It is not on this computer.
    pub is_missing: bool,
    /// What can be taken back, and done again.
    pub way: Way,
    /// So many changes are on their way to the disk.
    pub saving: usize,
    pub saved_at: Option<i64>,
    /// What the learner began to write here and has not saved, by what it belongs to.
    drafts: Map<String, Value>,
    has_drafts: bool,
    /// The change that was made last. The next one waits for it.
    last: Option<Task<()>>,
    _keeping: Option<Task<()>>,
}

/// Under which name the drafts of a course are kept.
fn drafts_of(course: &str) -> String {
    format!("keating:course-draft:{course}")
}

const NOT_SAVED: &str = "This change could not be saved. The course is as it was before.";

#[derive(Default)]
pub struct Desk {
    /// Nothing until it was read.
    pub shelf: Option<Shelf>,
    /// Why nothing could be read.
    pub failure: Option<SharedString>,
    pub notice: Option<Notice>,
    pub filter: Filter,
    pub query: SharedString,
    /// A course that the learner puts together by hand. It stays while they look at something else.
    pub assembler: Option<Entity<Assembler>>,
    /// The course that the learner works in. It stays as they left it while they look at something else.
    pub workspace: Option<Entity<Workspace>>,
    opened: HashMap<String, Opened>,
    scrolls: HashMap<String, ScrollHandle>,
    _reading: Option<Task<()>>,
    _watching: Option<Task<()>>,
}

struct Shared(Entity<Desk>);

impl Global for Shared {}

impl Desk {
    /// It is read once, stays as long as the app runs, and follows what changes.
    pub fn shared(cx: &mut App) -> Entity<Self> {
        if let Some(shared) = cx.try_global::<Shared>() {
            return shared.0.clone();
        }
        let desk = cx.new(|cx| {
            let mut desk = Self::default();
            desk.watch(cx);
            desk.read_again(cx);
            cx.on_app_quit(|desk, cx| {
                desk.keep_all_drafts(cx);
                async {}
            })
            .detach();
            desk
        });
        cx.set_global(Shared(desk.clone()));
        desk
    }

    fn watch(&mut self, cx: &mut Context<Self>) {
        let mut changes = cx.keating().store.courses().changes();
        self._watching = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while changes.changed().await.is_ok() {
                let read = this.update(cx, |desk, cx| {
                    desk.read_again(cx);
                    // A change of this screen says itself what came of it. Another one comes from Keating.
                    let waiting = desk.opened.iter().filter(|(_, course)| course.saving == 0);
                    let ids: Vec<_> = waiting.map(|(id, _)| id.clone()).collect();
                    ids.iter().for_each(|id| desk.read_course(id, cx));
                });
                if read.is_err() {
                    return;
                }
            }
        }));
    }

    /// Reads the list. Another Keating can have changed it on this computer, so every visit asks for it.
    pub fn read_again(&mut self, cx: &mut Context<Self>) {
        let courses = cx.keating().store.courses().clone();
        let reading = work(async move { courses.list().await }, cx);
        self._reading = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let read = reading.await;
            this.update(cx, |desk, cx| {
                match read {
                    Ok(shelf) => (desk.shelf, desk.failure) = (Some(shelf), None),
                    Err(failure) => {
                        desk.failure =
                            Some(sentence(failure, "Your courses could not be read. Nothing in them was changed."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    pub fn course(&self, id: &str) -> Option<&Opened> {
        self.opened.get(id)
    }

    pub fn view(&self, id: &str) -> Option<&Rc<View>> {
        self.opened.get(id)?.view.as_ref()
    }

    /// Reads a course, with what the learner began to write in it.
    pub fn read_course(&mut self, id: &str, cx: &mut Context<Self>) {
        self.opened.entry(id.to_owned()).or_default();
        let (store, course) = (cx.keating().store.clone(), id.to_owned());
        let reading = work(
            async move {
                let view = store.courses().open(&course).await?;
                let name = drafts_of(&course);
                let drafts = store.activities().texts([name.clone()]).await?.remove(&name);
                Result::Ok((view, drafts))
            },
            cx,
        );
        let id = id.to_owned();
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let read = reading.await;
            this.update(cx, |desk, cx| {
                let way = cx.keating().store.courses().way(&id);
                let course = desk.opened.entry(id).or_default();
                match read {
                    Ok((view, drafts)) => {
                        if !std::mem::replace(&mut course.has_drafts, true) {
                            let drafts = drafts.and_then(|drafts| serde_json::from_str::<Map<_, _>>(&drafts).ok());
                            course.drafts.extend(drafts.unwrap_or_default());
                        }
                        course.is_missing = view.is_none();
                        course.show(view, way);
                    }
                    Err(failure) => {
                        course.failure =
                            Some(sentence(failure, "This course could not be read. Nothing in it was changed."));
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// Changes a course, after everything that was changed before. `make` says what is to be changed, by the course as
    /// it is then: Keating can have changed it since the learner looked. False when nothing came of it, and then the
    /// notice says why.
    pub fn change(
        &mut self,
        id: &str,
        make: impl Fn(&View) -> Option<Change> + 'static,
        cx: &mut Context<Self>,
    ) -> Task<bool> {
        self.take(id, Step::Change(Box::new(make)), cx)
    }

    pub fn take(&mut self, id: &str, step: Step, cx: &mut Context<Self>) -> Task<bool> {
        let (tell, heard) = oneshot::channel();
        let course = self.opened.entry(id.to_owned()).or_default();
        let before = course.last.take();
        course.saving += 1;
        let of = id.to_owned();
        let taking = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            if let Some(before) = before {
                before.await;
            }
            let taken = Self::go(&this, &of, &step, cx).await;
            let is_taken = taken.is_ok();
            this.update(cx, |desk, cx| {
                if let Some(course) = desk.opened.get_mut(&of) {
                    course.saving -= 1;
                }
                match taken {
                    Ok(()) if desk.notice.as_ref().is_some_and(|notice| notice.is_problem) => desk.notice = None,
                    Ok(()) => {}
                    Err(words) => desk.notice = Some(Notice { words, is_problem: true }),
                }
                cx.notify();
            })
            .ok();
            tell.send(is_taken).ok();
        });
        if let Some(course) = self.opened.get_mut(id) {
            course.last = Some(taking);
        }
        cx.notify();
        cx.background_executor().spawn(async move { heard.await.unwrap_or(false) })
    }

    async fn go(this: &WeakEntity<Self>, id: &str, step: &Step, cx: &mut AsyncApp) -> Result<(), SharedString> {
        let gone = |_| SharedString::from(NOT_SAVED);
        let mut is_second = false;
        loop {
            let (revision, going) = this
                .update(cx, |desk, cx| {
                    let view = desk.view(id)?.clone();
                    let courses = cx.keating().store.courses().clone();
                    let going = step.go(courses, &view)?;
                    Some((view.course.revision, work(going, cx)))
                })
                .map_err(gone)?
                .ok_or("This part of the course is not there any more. What is there now is on the page.")?;
            let failure = match going.await {
                Ok(view) => {
                    return this
                        .update(cx, |desk, cx| {
                            let courses = cx.keating().store.courses().clone();
                            if let Some(course) = desk.opened.get_mut(id) {
                                course.show(Some(view), courses.way(id));
                                course.saved_at = Some(keating_frame::now());
                            }
                            cx.notify();
                        })
                        .map_err(gone);
                }
                Err(failure) => failure,
            };
            // Somebody else changed the course since it was read. Then the change is made again, for what is there now.
            let reading = this.update(cx, |_, cx| {
                let (courses, id) = (cx.keating().store.courses().clone(), id.to_owned());
                work(async move { courses.open(&id).await }, cx)
            });
            let now = reading.map_err(gone)?.await.ok().flatten();
            let has_changed = now.as_ref().is_some_and(|now| now.course.revision != revision);
            this.update(cx, |desk, cx| {
                let way = cx.keating().store.courses().way(id);
                if let (Some(course), Some(now)) = (desk.opened.get_mut(id), now) {
                    course.show(Some(now), way);
                }
            })
            .map_err(gone)?;
            if is_second || !has_changed {
                return Err(sentence(failure, NOT_SAVED));
            }
            is_second = true;
        }
    }

    pub fn draft(&self, course: &str, name: &str) -> Option<&Value> {
        self.opened.get(course)?.drafts.get(name)
    }

    /// Keeps what the learner began to write, also when the app ends now. Nothing forgets it.
    pub fn keep_draft(&mut self, id: &str, name: &str, draft: Option<Value>, cx: &mut Context<Self>) {
        let Some(course) = self.opened.get_mut(id) else { return };
        if course.drafts.get(name) == draft.as_ref() {
            return;
        }
        match draft {
            Some(draft) => drop(course.drafts.insert(name.to_owned(), draft)),
            None => drop(course.drafts.remove(name)),
        }
        // Not at every letter.
        let of = id.to_owned();
        course._keeping = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            cx.background_executor().timer(Duration::from_millis(400)).await;
            this.update(cx, |desk, cx| desk.write_drafts(&of, cx)).ok();
        }));
    }

    fn write_drafts(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(course) = self.opened.get_mut(id).filter(|course| course.has_drafts) else { return };
        course._keeping = None;
        let (activities, name) = (cx.keating().store.activities(), drafts_of(id));
        // What cannot be written is kept and tried again, and the window says so.
        let saving = match course.drafts.is_empty() {
            true => activities.remove(&name),
            false => activities.set(&name, &Value::Object(course.drafts.clone()).to_string()),
        };
        drop(saving);
    }

    fn keep_all_drafts(&mut self, cx: &mut Context<Self>) {
        let waiting = self.opened.iter().filter(|(_, course)| course._keeping.is_some());
        let ids: Vec<_> = waiting.map(|(id, _)| id.clone()).collect();
        ids.iter().for_each(|id| self.write_drafts(id, cx));
    }

    /// Says something along the bottom of the window.
    pub fn say(&mut self, words: impl Into<SharedString>, is_problem: bool, cx: &mut Context<Self>) {
        self.notice = Some(Notice { words: words.into(), is_problem });
        cx.notify();
    }

    /// Opens the page on which the learner puts a course together, as they left it.
    pub fn assemble(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.assembler.is_none() {
            let desk = cx.entity();
            self.assembler = Some(cx.new(|cx| Assembler::new(desk, window, cx)));
        }
        cx.notify();
    }

    /// Where the learner was on a page when they left it.
    pub fn scroll(&mut self, page: &str) -> ScrollHandle {
        self.scrolls.entry(page.to_owned()).or_default().clone()
    }
}

impl Opened {
    /// Two readings can overtake each other. The course with the later change counts.
    fn show(&mut self, view: Option<View>, way: Way) {
        self.failure = None;
        self.way = way;
        let known = self.view.as_ref().map(|view| view.course.revision);
        if view.is_none() || view.as_ref().map(|view| view.course.revision) >= known {
            self.view = view.map(Rc::new);
        }
    }
}
