//! One paper: being opened, not opened, or on the desk.

use std::path::PathBuf;

use gpui::{
    AnyWindowHandle, App, Context, Entity, Global, IntoElement, Render, SharedString, Task, Window, div, prelude::*,
};
use keating_contracts::paper::{Progress, record_of};
use keating_frame::{ActiveKeating as _, Place, everywhere, go, now, work};
use keating_kit::{Glyph, app_bar, button};
use keating_store::learning::PAPERS;
use serde::Deserialize;
use serde_json::json;

use crate::{
    PATH, Papers,
    desk::Desk,
    open::{NO_READER, choose_pdf},
    opening::{self, Ways},
    paper::{Failure, Opened, Paper, Stage},
    reader,
    workspace::Workspace,
};

pub(crate) struct PaperScreen {
    /// What follows `/papers/` in the web app's address.
    address: String,
    /// The lesson to open beside it.
    lesson: Option<String>,
    name: SharedString,
    page: Page,
    _opening: Option<Task<()>>,
}

enum Page {
    Opening(Stage),
    Failed(Failure),
    Open(Entity<Workspace>),
}

/// The paper that is open stays as it is while the learner looks at another screen.
struct Held {
    window: AnyWindowHandle,
    screen: Entity<PaperScreen>,
}

struct LastOpen(Option<Held>);

impl Global for LastOpen {}

/// The desk of a paper: the one from before, or a new one.
pub(crate) fn open(address: &str, lesson: Option<&str>, window: &mut Window, cx: &mut App) -> Entity<PaperScreen> {
    let held = cx.try_global::<LastOpen>().and_then(|last| last.0.as_ref());
    let held = held.filter(|held| held.window == window.window_handle()).map(|held| held.screen.clone());
    if let Some(screen) = held.filter(|screen| screen.read(cx).is_of(address, cx)) {
        if let (Some(lesson), Page::Open(workspace)) = (lesson, &screen.read(cx).page) {
            workspace.clone().update(cx, |workspace, cx| workspace.open_lesson(lesson, window, cx));
        }
        return screen;
    }
    let screen = cx.new(|cx| PaperScreen::new(address, lesson, window, cx));
    cx.set_global(LastOpen(Some(Held { window: window.window_handle(), screen: screen.clone() })));
    screen
}

/// Closes a paper whose file is about to go. With `forgets` it writes down nothing more, because its record goes too.
pub(crate) fn close(keys: &[String], forgets: bool, cx: &mut App) {
    let screen = cx.try_global::<LastOpen>().and_then(|last| last.0.as_ref()).map(|held| held.screen.clone());
    let Some(Page::Open(workspace)) = screen.as_ref().map(|screen| &screen.read(cx).page) else { return };
    let workspace = workspace.clone();
    if !keys.contains(&workspace.read(cx).paper(cx).key) {
        return;
    }
    if forgets {
        workspace.update(cx, |workspace, cx| workspace.forget(cx));
    }
    cx.set_global(LastOpen(None));
}

/// How the paper is to be opened this time.
#[derive(Default)]
struct Attempt {
    file: Option<PathBuf>,
    is_allowed: bool,
}

impl PaperScreen {
    fn new(address: &str, lesson: Option<&str>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let is_allowed = cx.global_mut::<Papers>().allowed.take().is_some_and(|allowed| allowed == address);
        let mut screen = Self {
            address: address.to_owned(),
            lesson: lesson.map(ToOwned::to_owned),
            name: "a paper".into(),
            page: Page::Opening(Stage::default()),
            _opening: None,
        };
        screen.try_to_open(Attempt { file: None, is_allowed }, window, cx);
        screen
    }

    fn is_of(&self, address: &str, cx: &App) -> bool {
        match &self.page {
            Page::Open(workspace) => self.address == address || workspace.read(cx).paper(cx).path == address,
            _ => false,
        }
    }

    fn try_to_open(&mut self, attempt: Attempt, window: &mut Window, cx: &mut Context<Self>) {
        self.page = Page::Opening(Stage::default());
        let (reader, store, address) = (reader(cx), cx.keating().store.clone(), self.address.clone());
        let mut params = json!({ "paper": address, "allowed": attempt.is_allowed });
        if let Some(file) = attempt.file {
            params["file"] = json!(file);
        }
        let mut events = reader.events();
        let opening = work(
            async move {
                let opened = reader.ask::<Opened>("paper.open", params).await?;
                let records = match &opened.paper {
                    Some(_) => store.learning().all(PAPERS).await,
                    None => Ok(Vec::new()),
                };
                Ok::<_, keating_core::host::Refusal>((opened, records))
            },
            cx,
        );
        self._opening = Some(cx.spawn_in(window, async move |this, cx| {
            let _telling = cx.spawn({
                let this = this.clone();
                async move |cx| {
                    while let Ok(event) = events.recv().await {
                        #[derive(Deserialize)]
                        struct Told {
                            paper: String,
                            name: SharedString,
                            #[serde(flatten)]
                            stage: Stage,
                        }
                        let Ok(told) = Told::deserialize(&event.payload) else { continue };
                        let heard = this.update(cx, |screen, cx| {
                            if told.paper == screen.address && matches!(screen.page, Page::Opening(_)) {
                                (screen.name, screen.page) = (told.name, Page::Opening(told.stage));
                                cx.notify();
                            }
                        });
                        if heard.is_err() {
                            return;
                        }
                    }
                }
            });
            let opened = opening.await;
            this.update_in(cx, |screen, window, cx| {
                let failure = |message: &str| Failure {
                    title: "This paper could not be opened".into(),
                    message: message.to_owned().into(),
                    retry: true,
                    ..Failure::default()
                };
                screen.page = match opened {
                    Err(cause) => {
                        eprintln!("keating: {cause}");
                        Page::Failed(failure(NO_READER))
                    }
                    // Without the record a new one would take the place of what the learner did.
                    Ok((Opened { paper: Some(_), .. }, Err(_))) => {
                        Page::Failed(failure("What you did here before could not be read. Try again."))
                    }
                    Ok((Opened { paper: Some(paper), .. }, Ok(records))) => {
                        let known = record_of(records, &paper.keys);
                        Page::Open(screen.workspace(paper, known, window, cx))
                    }
                    Ok((opened, _)) => {
                        if !opened.name.is_empty() {
                            screen.name = opened.name;
                        }
                        Page::Failed(opened.failure.unwrap_or_else(|| failure(NO_READER)))
                    }
                };
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn workspace(
        &self,
        paper: Paper,
        known: Option<Progress>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<Workspace> {
        let mut progress = known.unwrap_or_else(|| Progress::new(&paper.key, &paper.keys, &paper.title, now()));
        progress.open(&paper.keys, &paper.title, paper.to_read());
        let desk = cx.new(|cx| Desk::new(paper, progress, cx));
        let lesson = self.lesson.clone();
        cx.new(|cx| Workspace::new(desk, lesson, window, cx))
    }
}

impl Render for PaperScreen {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let page = match &self.page {
            Page::Open(workspace) => return workspace.clone().into_any_element(),
            Page::Opening(stage) => opening::opening(&self.name, stage, cx).into_any_element(),
            Page::Failed(failure) => {
                let again = |attempt: fn() -> Attempt| {
                    let view = cx.weak_entity();
                    Box::new(move |window: &mut Window, cx: &mut App| {
                        view.update(cx, |screen, cx| screen.try_to_open(attempt(), window, cx)).ok();
                    })
                };
                let take = {
                    let view = cx.weak_entity();
                    move |file: PathBuf, window: &mut Window, cx: &mut App| {
                        let attempt = Attempt { file: Some(file), is_allowed: false };
                        view.update(cx, |screen, cx| screen.try_to_open(attempt, window, cx)).ok();
                    }
                };
                let choose = cx.listener(|_, _: &(), window, cx| {
                    let chosen = choose_pdf(cx);
                    cx.spawn_in(window, async move |this, cx| {
                        if let Some(file) = chosen.await {
                            let attempt = Attempt { file: Some(file), is_allowed: false };
                            this.update_in(cx, |screen, window, cx| screen.try_to_open(attempt, window, cx)).ok();
                        }
                    })
                    .detach();
                });
                let ways = Ways {
                    again: again(Attempt::default),
                    allow: again(|| Attempt { file: None, is_allowed: true }),
                    choose: Box::new(move |window, cx| choose(&(), window, cx)),
                    take: Box::new(take),
                };
                opening::failed(failure, ways, cx).into_any_element()
            }
        };
        let mut name = self.name.chars();
        let name = name.next().into_iter().flat_map(char::to_uppercase).chain(name).collect::<String>();
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(app_bar(name).start(back()).child(everywhere(cx)))
            .child(div().flex_1().min_h_0().child(page))
            .into_any_element()
    }
}

/// The way back to the index.
pub(crate) fn back() -> impl IntoElement {
    button("back", "Papers").ghost().glyph(Glyph::Left).on_click(|_, window, cx| go(Place::at(PATH), window, cx))
}
