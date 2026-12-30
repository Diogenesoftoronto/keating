//! One field for any link to a paper, a number, or a file. It says what it
//! recognised before it opens anything.

use std::path::PathBuf;

use gpui::{
    App, Context, Entity, ExternalPaths, FocusHandle, Focusable, PathPromptOptions, Render, SharedString, Task, Window,
    base::input::InputEvent,
    component::{
        Sizable as _,
        input::{Input, InputState},
    },
    div,
    prelude::*,
    px,
};
use keating_frame::{Place, go, work};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress::SEMIBOLD, hint, icon, named, rem};
use serde::Deserialize;
use serde_json::json;

use crate::{PATH, paper::Recognised, parts::link, reader};

const LABEL: &str = "A paper on arXiv, bioRxiv, medRxiv, PubMed Central or OpenReview, a DOI, or a PDF";
/// Whoever drags a file over this group sees the field wait for it.
pub(crate) const DROP: &str = "papers-drop";
pub(crate) const NO_READER: &str =
    "The part of Keating that reads papers did not start. Try again, and start Keating anew if that does not help.";

pub(crate) struct OpenField {
    text: Entity<InputState>,
    before: String,
    found: Option<Recognised>,
    problem: Option<SharedString>,
    _finding: Task<()>,
}

impl Focusable for OpenField {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.text.focus_handle(cx)
    }
}

impl OpenField {
    pub(crate) fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let text = cx.new(|cx| InputState::new(window, cx).placeholder("arxiv.org/abs/2201.11903"));
        cx.subscribe_in(&text, window, |field, _, event: &InputEvent, window, cx| match event {
            InputEvent::Change => field.recognise(false, window, cx),
            InputEvent::PressEnter { .. } => field.recognise(true, window, cx),
            _ => {}
        })
        .detach();
        Self { text, before: String::new(), found: None, problem: None, _finding: Task::ready(()) }
    }

    /// Finds out what the text is, and opens it when the learner has asked for that.
    fn recognise(&mut self, is_sure: bool, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.text.read(cx).value().trim().to_owned();
        let before = std::mem::replace(&mut self.before, text.clone());
        self.problem = None;
        if text.is_empty() {
            (self.found, self._finding) = (None, Task::ready(()));
            return cx.notify();
        }
        // Words that arrive at once were pasted, so they are all there is.
        let is_whole = is_sure || (before.is_empty() && text.chars().count() > 3);
        let reader = reader(cx);
        let finding =
            work(async move { reader.ask::<Recognised>("paper.recognise", json!({ "text": text })).await }, cx);
        self._finding = cx.spawn_in(window, async move |this, cx| {
            let found = finding.await;
            this.update_in(cx, |field, window, cx| {
                match found {
                    Ok(found) if found.ok && is_sure => open(&found, window, cx),
                    Ok(found) => {
                        field.problem = (!found.ok && is_whole).then(|| found.message.clone());
                        field.found = Some(found);
                    }
                    Err(cause) => {
                        eprintln!("keating: {cause}");
                        field.problem = Some(NO_READER.into());
                    }
                }
                cx.notify();
            })
            .ok();
        });
        cx.notify();
    }

    fn choose(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let chosen = choose_pdf(cx);
        self._finding = cx.spawn_in(window, async move |this, cx| {
            if let Some(file) = chosen.await {
                this.update_in(cx, |field, window, cx| field.take(file, window, cx)).ok();
            }
        });
    }

    /// Opens a file of the learner's own.
    pub(crate) fn take(&mut self, file: PathBuf, window: &mut Window, cx: &mut Context<Self>) {
        self.problem = None;
        let holding = hold(file, cx);
        self._finding = cx.spawn_in(window, async move |this, cx| {
            let held = holding.await;
            this.update_in(cx, |field, window, cx| {
                match held {
                    Ok(paper) => go(Place::new(PATH, paper), window, cx),
                    Err(problem) => field.problem = Some(problem),
                }
                cx.notify();
            })
            .ok();
        });
        cx.notify();
    }
}

fn open(found: &Recognised, window: &mut Window, cx: &mut App) {
    // They have read which site will be asked, and pressed Open.
    if found.source == "web" {
        crate::allow(&found.paper, cx);
    }
    go(Place::new(PATH, found.paper.clone()), window, cx);
}

/// Asks the system for one file. Nothing when the learner chose none.
pub(crate) fn choose_pdf(cx: &App) -> Task<Option<PathBuf>> {
    let options =
        PathPromptOptions { files: true, directories: false, multiple: false, prompt: Some("Choose a PDF".into()) };
    let chosen = cx.prompt_for_paths(options);
    cx.spawn(async move |_| chosen.await.ok()?.ok()??.pop())
}

/// Has the reader look at a file of the learner's, and gives the address it opens by, or what is wrong with it.
pub(crate) fn hold(file: PathBuf, cx: &App) -> Task<Result<String, SharedString>> {
    #[derive(Deserialize)]
    struct Held {
        paper: Option<String>,
        failure: Option<SharedString>,
    }
    let reader = reader(cx);
    work(
        async move {
            let held: Held = reader.ask("paper.hold", json!({ "file": file })).await.map_err(|cause| {
                eprintln!("keating: {cause}");
                SharedString::from(NO_READER)
            })?;
            held.paper.ok_or_else(|| held.failure.unwrap_or_else(|| "That file could not be read.".into()))
        },
        cx,
    )
}

/// The first PDF among files that were dropped.
pub(crate) fn dropped(paths: &ExternalPaths) -> Option<PathBuf> {
    paths.paths().first().cloned()
}

impl Render for OpenField {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let has_keyboard = self.text.focus_handle(cx).is_focused(window);
        let is_empty = self.text.read(cx).value().trim().is_empty();
        let field = div()
            .flex()
            .items_center()
            .gap(rem(0.5))
            .py(rem(0.3))
            .pr(rem(0.3))
            .pl(rem(0.62))
            .border(px(1.5))
            .border_color(of.line_strong)
            .rounded(rem(0.24))
            .bg(of.card)
            .raised(cx)
            .when(has_keyboard, |this| this.focus_line(cx))
            .group_drag_over::<ExternalPaths>(DROP, |style| style.border_color(of.green_deep).bg(of.wash))
            .child(div().flex_none().text_color(of.green_deep).child(icon(Glyph::Link).size(18.0)))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .font_family(cx.look().fonts.code.clone())
                    .text_size(rem(0.721))
                    .child(Input::new(&self.text).aria_label(LABEL).appearance(false).xsmall().px_0()),
            )
            .child(
                button("open-paper", "Open")
                    .primary()
                    .disabled(is_empty)
                    .on_click(cx.listener(|field, _, window, cx| field.recognise(true, window, cx))),
            );
        let says = match (&self.problem, &self.found) {
            (Some(problem), _) => {
                hint(problem.clone(), cx).role(gpui::Role::Alert).text_color(of.red).font_weight(SEMIBOLD)
            }
            (None, Some(found)) if found.ok => hint(found.plan.clone(), cx).text_color(of.ink_soft),
            _ => hint("Paste a link or an id, such as 10.1371/journal.pmed.0020124.", cx).text_color(of.ink_soft),
        };
        let choose = cx.listener(|field, _: &(), window, cx| field.choose(window, cx));
        div()
            .flex()
            .flex_col()
            .w_full()
            .max_w(rem(37.0))
            .gap(rem(0.34))
            .child(div().mono(0.5288, cx).font_weight(SEMIBOLD).text_color(of.ink_soft).child(LABEL))
            .child(field)
            .child(says.ui(0.5769, cx))
            .child(
                named("choose", gpui::Role::Group, "A file of your own")
                    .flex()
                    .flex_wrap()
                    .gap_x(rem(0.16))
                    .ui(0.5769, cx)
                    .text_color(of.ink_soft)
                    .child("Or")
                    .child(link("choose-pdf", "choose a PDF", move |window, cx| choose(&(), window, cx)))
                    .child("from this computer, or drop one here. It is not uploaded."),
            )
    }
}

/// The learner's own folder, where a file dialog begins.
pub(crate) fn home() -> PathBuf {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    home.map(Into::into).unwrap_or_default()
}
