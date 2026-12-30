//! Everything a learner has, as one file: out of this app and back in, and to and from the web app.

use std::path::PathBuf;

use gpui::{
    AnyView, App, Context, ExternalPaths, IntoElement, Render, SharedString, Task, WeakEntity, Window, div, prelude::*,
};
use keating_core::failure::{Failure, Result};
use keating_frame::{ActiveKeating as _, files, models, sentence as in_words, work};
use keating_kit::{ActiveLook as _, Glyph, Status, button, loading, rem};
use keating_store::portable::{Added, Exported, FILE_NAME};

use crate::{
    parts::sentence,
    rows::{outcome, row, rows},
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Way {
    Out,
    In,
}

struct YourData {
    /// What is being done now. It ends when the page is left, but a file that is read by then is still brought in.
    now: Option<(Way, Task<()>)>,
    notice: Option<(Status, SharedString)>,
}

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    cx.new(|_| YourData { now: None, notice: None }).into()
}

fn count(number: usize, one: &str, many: &str) -> String {
    if number == 1 { format!("1 {one}") } else { format!("{number} {many}") }
}

fn told_out(exported: Exported, name: &str) -> String {
    let conversations = count(exported.conversations, "conversation", "conversations");
    let records = count(exported.records, "record of your work", "records of your work");
    let left = match exported.files_left {
        0 => String::new(),
        left => format!(
            " {} that you handed in stay on this computer, only their names are in it.",
            count(left, "file", "files")
        ),
    };
    format!("Saved {conversations} and {records} in {name}.{left}")
}

fn told_in(added: Added) -> String {
    let mut told = if added.conversations + added.records == 0 {
        "Everything in this file was here already.".to_owned()
    } else {
        let conversations = count(added.conversations, "conversation", "conversations");
        format!("Added {conversations} and {}.", count(added.records, "record of your work", "records of your work"))
    };
    if added.unreadable > 0 {
        let entries = count(added.unreadable, "entry", "entries");
        told.push_str(&format!(" {entries} could not be read and stayed in the file."));
    }
    if added.has_sandbox {
        told.push_str(" The files of the code sandbox stayed in the file, because only the web app has one.");
    }
    if let Some(rest) = added.not_shown {
        told.push(' ');
        told.push_str(&rest);
    }
    told
}

impl YourData {
    fn export(&mut self, cx: &mut Context<Self>) {
        let choosing = files::choose_new_file(FILE_NAME, cx);
        self.run(Way::Out, choosing, "The file could not be written. Try another folder.", cx);
    }

    fn import(&mut self, cx: &mut Context<Self>) {
        let choosing = files::choose_file("Import", cx);
        self.run(Way::In, choosing, "The file could not be read. Try again.", cx);
    }

    fn run(
        &mut self,
        way: Way,
        choosing: Task<Result<Option<PathBuf>>>,
        general: &'static str,
        cx: &mut Context<Self>,
    ) {
        if self.now.is_some() {
            return;
        }
        self.notice = None;
        let task = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = async {
                let Some(file) = choosing.await? else { return Ok(None) };
                let working = this.update(cx, |_, cx| {
                    let store = cx.keating().store.clone();
                    let known: Vec<_> = models::offered(cx).into_iter().flat_map(|(_, models)| models).collect();
                    let work = work(
                        async move {
                            let name = file.file_name().unwrap_or_default().to_string_lossy().into_owned();
                            match way {
                                Way::Out => store.export(&file).await.map(|exported| told_out(exported, &name)),
                                Way::In => store.bring_in(&file, &known).await.map(told_in),
                            }
                        },
                        cx,
                    );
                    cx.notify();
                    work
                });
                working.map_err(Failure::hidden)?.await.map(Some)
            };
            let result = result.await;
            this.update(cx, |page, cx| {
                page.now = None;
                page.notice = match result {
                    Ok(told) => told.map(|told| (Status::Good, told.into())),
                    Err(failure) => Some((Status::Bad, in_words(failure, general))),
                };
                cx.notify();
            })
            .ok();
        });
        self.now = Some((way, task));
        cx.notify();
    }
}

impl Render for YourData {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let now = self.now.as_ref().map(|(way, _)| *way);
        let export = button("export", "Export").line().disabled(now.is_some());
        let import = button("import", "Import").line().disabled(now.is_some());
        let export = row("sd-everything-on-this-device")
            .control(export.on_click(cx.listener(|page, _, _, cx| page.export(cx))))
            .when(now == Some(Way::Out), |this| this.child(div().flex().child(loading("Exporting", cx))));
        let import = row("sd-bring-data-in")
            .control(import.on_click(cx.listener(|page, _, _, cx| page.import(cx))))
            .when(now == Some(Way::In), |this| this.child(div().flex().child(loading("Importing", cx))));
        let drop = cx.listener(|page, dropped: &ExternalPaths, _, cx| {
            let file = dropped.paths().first().cloned();
            page.run(Way::In, Task::ready(Ok(file)), "The file could not be read. Try again.", cx);
        });
        div()
            .id("your-data")
            .flex()
            .flex_col()
            .gap(rem(0.55))
            .drag_over::<ExternalPaths>(move |style, _, _, _| style.bg(of.wash))
            .on_drop(drop)
            .child(rows([export.into_any_element(), import.into_any_element()], cx))
            .children(self.notice.clone().map(|(state, told)| outcome(state, told, cx)))
            .child(sentence(
                "The file is the one of the web app, so you can go on there with what you have here, and the other way \
                 round. Whoever has it can read your conversations, so keep it where only you can.",
                cx,
            ))
            .child(div().flex().child(
                button("where", "What Keating remembers").ghost().small().after(Glyph::Right).on_click(
                    |_, window, cx| {
                        let place = keating_frame::Place::new(crate::SCREEN.path, "learning.recall");
                        keating_frame::go(place, window, cx);
                    },
                ),
            ))
    }
}
