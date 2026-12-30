//! The files that belong to a piece of work: added, taken out again, and saved somewhere else.

use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
};

use gpui::{
    Context, Entity, EventEmitter, IntoElement, Render, Role, SharedString, WeakEntity, Window, div, prelude::*,
};
use keating_contracts::activity::Attachment;
use keating_core::failure::Result;
use keating_frame::{
    ActiveKeating as _,
    files::{choose_files, choose_new_file},
    sentence, work,
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, hint, icon, icon_button, named, rem, warning, words};

use crate::{desk::Desk, parts};

const MOST: usize = 10;
const NOT_SAVED: &str = "Could not save this file. Try again.";

/// What the learner added to a draft.
#[derive(Default)]
pub struct Attached {
    list: Vec<Attachment>,
    /// The one that is being copied, and the ones after it.
    waiting: VecDeque<PathBuf>,
    is_busy: bool,
    trouble: Option<SharedString>,
}

pub struct FilesChanged;

impl EventEmitter<FilesChanged> for Attached {}

impl Attached {
    /// Shows the files of a draft.
    pub fn show(&mut self, list: Vec<Attachment>, cx: &mut Context<Self>) {
        *self = Self { list, ..Self::default() };
        cx.notify();
    }

    pub fn list(&self) -> &[Attachment] {
        &self.list
    }

    pub fn is_busy(&self) -> bool {
        self.is_busy
    }

    pub fn add(&mut self, files: Vec<PathBuf>, cx: &mut Context<Self>) {
        if self.is_busy || files.is_empty() {
            return;
        }
        if self.list.len() + files.len() > MOST {
            self.trouble = Some("Up to 10 files per submission. Choose fewer files.".into());
        } else {
            self.waiting = files.into();
            self.go_on(cx);
        }
        cx.notify();
    }

    /// Copies one file after the other. One that fails stays where it is, for another try.
    fn go_on(&mut self, cx: &mut Context<Self>) {
        self.trouble = None;
        let Some(file) = self.waiting.front().cloned() else { return };
        self.is_busy = true;
        let files = cx.keating().store.files().clone();
        let copying = work(async move { files.add(&file).await }, cx);
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let copied = copying.await;
            this.update(cx, |this, cx| {
                this.is_busy = false;
                match copied {
                    Ok(attachment) => {
                        this.list.push(attachment);
                        this.waiting.pop_front();
                        cx.emit(FilesChanged);
                        this.go_on(cx);
                    }
                    Err(failure) => {
                        let name = this.waiting.front().map(|file| name(file)).unwrap_or_default();
                        this.trouble = Some(format!("{name}: {}", sentence(failure, NOT_SAVED)).into());
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn remove(&mut self, id: &str, cx: &mut Context<Self>) {
        self.list.retain(|file| file.id != id);
        cx.emit(FilesChanged);
        let (files, id) = (cx.keating().store.files().clone(), id.to_owned());
        // A copy that cannot be removed does no harm.
        work(async move { files.remove(&id).await }, cx).detach();
        cx.notify();
    }

    fn choose(&mut self, cx: &mut Context<Self>) {
        let choosing = choose_files("Attach", cx);
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let chosen = choosing.await;
            this.update(cx, |this, cx| match chosen {
                Ok(files) => this.add(files, cx),
                Err(failure) => {
                    this.trouble = Some(sentence(failure, NOT_SAVED));
                    cx.notify();
                }
            })
            .ok();
        })
        .detach();
    }
}

impl Render for Attached {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let is_full = self.list.len() >= MOST;
        let add = button("attach", if self.is_busy { "Attaching…" } else { "Attach files" })
            .small()
            .glyph(Glyph::Clip)
            .disabled(self.is_busy || is_full)
            .on_click(cx.listener(|this, _, _, cx| this.choose(cx)));
        let limits = if is_full { "10-file limit reached" } else { "Up to 10 files, 25 MB each" };
        let rows = self.list.iter().enumerate().map(|(index, file)| {
            let id = file.id.clone();
            let label = format!("{}, {}", file.name, size(file));
            named(SharedString::from(format!("file {id}")), Role::ListItem, label)
                .aria_position_in_set(index + 1)
                .aria_size_of_set(self.list.len())
                .flex()
                .items_center()
                .gap(rem(0.3))
                .py(rem(0.15))
                .when(index > 0, |this| this.border_t_1().border_color(of.line_soft))
                .child(div().flex_none().child(icon(Glyph::Doc).size(14.0)))
                .child(div().min_w_0().truncate().child(file.name.clone()))
                .child(div().flex_1().flex_none().ui(0.5529, cx).text_color(of.ink_soft).child(size(file)))
                .child(
                    icon_button(SharedString::from(format!("remove {id}")), Glyph::X, format!("Remove {}", file.name))
                        .small()
                        .disabled(self.is_busy)
                        .on_click(cx.listener(move |this, _, _, cx| this.remove(&id, cx))),
                )
        });
        let rows: Vec<_> = rows.collect();
        let again = (!self.waiting.is_empty() && !self.is_busy).then(|| {
            let label = if self.waiting.len() == 1 { "Retry file" } else { "Retry files" };
            let again = button("retry-files", label).ghost().small().glyph(Glyph::Refresh);
            again.on_click(cx.listener(|this, _, _, cx| this.go_on(cx)))
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.3))
            .child(div().flex().items_center().gap(rem(0.5)).child(add).child(hint(limits, cx)))
            .children((!rows.is_empty()).then(|| {
                named("attached-files", Role::List, format!("Attached files: {}", parts::count(rows.len(), "file")))
                    .flex()
                    .flex_col()
                    .children(rows)
            }))
            .children(self.trouble.clone().map(|trouble| warning(trouble, cx)))
            .children(again.map(|again| div().flex().child(again)))
    }
}

/// Files that were handed in. Each can be saved somewhere else, and opened there.
pub fn links(name: &str, files: &[Attachment], desk: &Entity<Desk>) -> Option<impl IntoElement + use<>> {
    let rows = files.iter().map(|file| {
        let (desk, kept) = (desk.clone(), file.clone());
        let (id, label) = (SharedString::from(format!("save {}", file.id)), format!("Save a copy of {}", file.name));
        let save = icon_button(id, Glyph::Save, label).small().on_click(move |_, _, cx| save_as(&desk, &kept, cx));
        div()
            .flex()
            .items_center()
            .gap(rem(0.3))
            .child(div().flex_none().child(icon(Glyph::Clip).size(13.0)))
            .child(words(format!("{} ({})", file.name, size(file))).min_w_0().truncate())
            .child(save)
    });
    let rows: Vec<_> = rows.collect();
    (!rows.is_empty())
        .then(|| named(SharedString::from(name.to_owned()), Role::Group, "Files").flex().flex_col().children(rows))
}

fn save_as(desk: &Entity<Desk>, file: &Attachment, cx: &mut gpui::App) {
    let (files, id, name) = (cx.keating().store.files().clone(), file.id.clone(), file.name.clone());
    let choosing = choose_new_file(&name, cx);
    let desk = desk.downgrade();
    cx.spawn(async move |cx| {
        let saved: Result<Option<String>> = async {
            let Some(place) = choosing.await? else { return Ok(None) };
            let to = place.clone();
            cx.update(|cx| work(async move { files.save_as(&id, &to).await }, cx)).await?;
            Ok(Some(format!("{name} is saved as {}.", place.display())))
        }
        .await;
        desk.update(cx, |desk, cx| match saved {
            Ok(None) => {}
            Ok(Some(words)) => desk.say(words, cx),
            Err(failure) => {
                desk.complain(sentence(failure, "The file could not be saved there. Try another folder."), cx);
            }
        })
        .ok();
    })
    .detach();
}

fn name(path: &Path) -> String {
    path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned()
}

fn size(file: &Attachment) -> String {
    const MB: u64 = 1024 * 1024;
    if file.size_bytes >= MB {
        format!("{:.1} MB", file.size_bytes as f64 / MB as f64)
    } else {
        format!("{} KB", file.size_bytes.div_ceil(1024).max(1))
    }
}
