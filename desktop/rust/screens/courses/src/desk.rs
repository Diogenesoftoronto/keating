//! The learner's courses, read from the disk and kept fresh. All pages of this screen look at the same one.

use std::collections::HashMap;

use gpui::{App, AppContext as _, Context, Entity, Global, ScrollHandle, SharedString, Task, WeakEntity, Window};
use keating_frame::{ActiveKeating as _, sentence, work};
use keating_store::courses::Shelf;

use crate::assembler::Assembler;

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
            desk
        });
        cx.set_global(Shared(desk.clone()));
        desk
    }

    fn watch(&mut self, cx: &mut Context<Self>) {
        let mut changes = cx.keating().store.courses().changes();
        self._watching = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while changes.changed().await.is_ok() {
                if this.update(cx, |desk, cx| desk.read_again(cx)).is_err() {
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
