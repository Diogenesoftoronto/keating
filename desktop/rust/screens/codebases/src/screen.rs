//! The screen itself: the first page, a codebase that is being opened, or the one that is open.

use gpui::{Context, Entity, Focusable as _, IntoElement, Render, Task, Window, div, prelude::*};
use keating_core::failure::Result;
use keating_frame::{Place, everywhere, go, place, sentence};
use keating_kit::{Glyph, app_bar, button};
use serde_json::json;

use crate::{
    data::{About, Outcome, Stage, Trouble},
    opening,
    reader::Reader,
    shelf::ShelfPage,
    study::{progress_of, study},
    workspace::{self, Workspace},
};

pub struct Codebases {
    /// What the place names: the link of a codebase. Empty for the first page.
    link: String,
    /// The conversation about it that is to be opened too.
    lesson: Option<String>,
    page: Page,
    _opening: Option<Task<()>>,
}

enum Page {
    Shelf(Entity<ShelfPage>),
    Opening(Stage),
    Failed(Trouble),
    Open(Entity<Workspace>),
}

impl Codebases {
    pub(crate) fn new(detail: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let (link, lesson) = place::split(detail);
        let page = match link {
            "" => Page::Shelf(cx.new(|cx| ShelfPage::new(window, cx))),
            link => match workspace::open_one(link, window, cx) {
                Some(workspace) => Page::Open(workspace),
                None => Page::Opening(Stage::default()),
            },
        };
        let lesson = lesson.map(str::to_owned);
        let mut screen = Self { link: link.to_owned(), lesson, page, _opening: None };
        match &screen.page {
            Page::Opening(_) => screen.open(window, cx),
            Page::Open(workspace) => screen.go_on(&workspace.clone(), window, cx),
            _ => {}
        }
        // The keys of the workspace work wherever the learner is in it, also when what had the keyboard is gone.
        cx.on_focus_lost(window, |screen, window, cx| {
            if let Page::Open(workspace) = &screen.page {
                window.focus(&workspace.focus_handle(cx), cx);
            }
        })
        .detach();
        screen
    }

    fn go_on(&self, workspace: &Entity<Workspace>, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&workspace.focus_handle(cx), cx);
        if let Some(lesson) = &self.lesson {
            workspace.update(cx, |workspace, cx| workspace.open_lesson(lesson, window, cx));
        }
    }

    fn open(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let reader = Reader::of(cx);
        self.page = Page::Opening(Stage::default());
        let this = cx.weak_entity();
        let on_stage = move |stage: Stage, cx: &mut gpui::AsyncApp| {
            this.update(cx, |screen, cx| {
                if matches!(screen.page, Page::Opening(_)) {
                    screen.page = Page::Opening(stage);
                    cx.notify();
                }
            })
            .ok();
        };
        let opening = reader.job::<About>("code.open", json!({ "link": self.link }), on_stage, cx);
        self._opening = Some(cx.spawn_in(window, async move |this, cx| {
            let opened = opening.await;
            let progress = match &opened {
                Ok(Outcome::Done(about)) => {
                    let Ok(reading) = cx.update(|_, cx| progress_of(&about.progress_key, cx)) else { return };
                    reading.await
                }
                _ => Ok(None),
            };
            this.update_in(cx, |screen, window, cx| {
                screen.show(reader, opened, progress, window, cx);
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn show(
        &mut self,
        reader: Reader,
        opened: Result<Outcome<About>>,
        progress: Result<Option<serde_json::Value>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let hidden = |failure, general| Trouble {
            title: "This codebase could not be opened".to_owned(),
            message: sentence(failure, general).to_string(),
            retry: true,
            folders: Vec::new(),
        };
        self.page = match (opened, progress) {
            // Without the record a new one would take the place of what the learner did.
            (Ok(Outcome::Done(_)), Err(failure)) => {
                Page::Failed(hidden(failure, "What you did here before could not be read. Try again."))
            }
            (Ok(Outcome::Done(about)), Ok(progress)) => {
                let study = study(reader, about, progress, cx);
                let workspace = workspace::keep(&self.link, study, window, cx);
                self.go_on(&workspace, window, cx);
                Page::Open(workspace)
            }
            (Ok(Outcome::Failed(trouble)), _) => Page::Failed(trouble),
            (Ok(Outcome::Stopped), _) => return go(Place::at(crate::SCREEN.path), window, cx),
            (Err(failure), _) => Page::Failed(hidden(failure, "Something went wrong while reading it. Try again.")),
        };
    }

    /// The name in the link, until the reader knows a better one.
    fn name(&self) -> &str {
        self.link.trim_end_matches('/').rsplit(['/', '\\']).next().filter(|name| !name.is_empty()).unwrap_or(&self.link)
    }
}

impl Render for Codebases {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let page = match &self.page {
            Page::Shelf(shelf) => return shelf.clone().into_any_element(),
            Page::Open(workspace) => return workspace.clone().into_any_element(),
            // Leaving the page drops the job, and that stops it.
            Page::Opening(stage) => {
                let stop = |window: &mut Window, cx: &mut gpui::App| go(Place::at(crate::SCREEN.path), window, cx);
                opening::opening(self.name(), stage, stop, cx)
            }
            Page::Failed(trouble) => {
                let view = cx.weak_entity();
                let again = move |window: &mut Window, cx: &mut gpui::App| {
                    view.update(cx, |screen, cx| screen.open(window, cx)).ok();
                };
                opening::failed(trouble, again, cx)
            }
        };
        let back = button("back", "Codebases")
            .ghost()
            .glyph(Glyph::Left)
            .on_click(|_, window, cx| go(Place::at(crate::SCREEN.path), window, cx));
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(app_bar(self.name().to_owned()).start(back).child(everywhere(cx)))
            .child(div().flex_1().min_h_0().child(page))
            .into_any_element()
    }
}
