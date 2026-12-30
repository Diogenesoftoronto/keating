//! The files that belong to a piece of work. While it is a draft they are added and taken out again; what was handed
//! in can be saved somewhere else.

use std::{collections::VecDeque, path::PathBuf};

use gpui::{
    AsyncApp, Context, EventEmitter, IntoElement, Render, Role, SharedString, WeakEntity, Window, div, prelude::*,
};
use keating_contracts::activity::Attachment;
use keating_core::failure::Result;
use keating_frame::{
    ActiveKeating as _,
    files::{choose_files, choose_new_file},
    sentence, work,
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, hint, icon, icon_button, named, rem, warning};

/// A piece of work takes so many files.
const MOST: usize = 10;
const NOT_KEPT: &str = "Could not save this file. Try again.";
const NOT_COPIED: &str = "The file could not be saved there. Try another folder.";

#[derive(Default)]
pub struct Attached {
    list: Vec<Attachment>,
    is_locked: bool,
    /// The one that is being copied, and the ones after it.
    waiting: VecDeque<PathBuf>,
    is_busy: bool,
    /// Where a copy went that the learner asked for.
    said: Option<SharedString>,
    trouble: Option<SharedString>,
}

/// A file was added or taken out.
pub struct FilesChanged;

impl EventEmitter<FilesChanged> for Attached {}

impl Attached {
    /// The files of work that was handed in.
    pub fn handed_in(list: Vec<Attachment>) -> Self {
        Self { list, is_locked: true, ..Self::default() }
    }

    /// Shows other files.
    pub fn show(&mut self, list: Vec<Attachment>, is_locked: bool, cx: &mut Context<Self>) {
        *self = Self { list, is_locked, ..Self::default() };
        cx.notify();
    }

    pub fn list(&self) -> &[Attachment] {
        &self.list
    }

    /// Whether a file is being copied.
    pub fn is_busy(&self) -> bool {
        self.is_busy
    }

    pub fn is_locked(&self) -> bool {
        self.is_locked
    }

    /// Adds copies of these files. Later changes to the originals do not reach the learner's work.
    pub fn add(&mut self, files: Vec<PathBuf>, cx: &mut Context<Self>) {
        if self.is_busy || self.is_locked || files.is_empty() {
            return;
        }
        if self.list.len() + files.len() > MOST {
            self.trouble = Some(format!("Up to {MOST} files fit to one piece of work. Choose fewer files.").into());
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
                        let name = this.waiting.front().and_then(|file| file.file_name()).unwrap_or_default();
                        let why = sentence(failure, NOT_KEPT);
                        this.trouble = Some(format!("{}: {why}", name.to_string_lossy()).into());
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
                    this.trouble = Some(sentence(failure, NOT_KEPT));
                    cx.notify();
                }
            })
            .ok();
        })
        .detach();
    }

    fn save_a_copy(&mut self, file: &Attachment, cx: &mut Context<Self>) {
        let (files, id, name) = (cx.keating().store.files().clone(), file.id.clone(), file.name.clone());
        let choosing = choose_new_file(&name, cx);
        cx.spawn(async move |this: WeakEntity<Self>, cx: &mut AsyncApp| {
            let saved: Result<Option<PathBuf>> = async {
                let Some(place) = choosing.await? else { return Ok(None) };
                let to = place.clone();
                cx.update(|cx| work(async move { files.save_as(&id, &to).await }, cx)).await?;
                Ok(Some(place))
            }
            .await;
            this.update(cx, |this, cx| {
                (this.said, this.trouble) = match saved {
                    Ok(place) => (place.map(|place| format!("{name} is saved as {}.", place.display()).into()), None),
                    Err(failure) => (None, Some(sentence(failure, NOT_COPIED))),
                };
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn row(&self, index: usize, file: &Attachment, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (id, kept) = (file.id.clone(), file.clone());
        let act = if self.is_locked {
            icon_button(SharedString::from(format!("save {id}")), Glyph::Save, format!("Save a copy of {}", file.name))
                .on_click(cx.listener(move |this, _, _, cx| this.save_a_copy(&kept, cx)))
        } else {
            icon_button(SharedString::from(format!("remove {id}")), Glyph::X, format!("Remove {}", file.name))
                .disabled(self.is_busy)
                .on_click(cx.listener(move |this, _, _, cx| this.remove(&id, cx)))
        };
        named(SharedString::from(format!("file {}", file.id)), Role::ListItem, format!("{}, {}", file.name, size(file)))
            .aria_position_in_set(index + 1)
            .aria_size_of_set(self.list.len())
            .flex()
            .items_center()
            .gap(rem(0.3))
            .py(rem(0.12))
            .when(index > 0, |this| this.border_t_1().border_color(of.line_soft))
            .child(div().flex_none().text_color(of.ink_soft).child(icon(Glyph::Doc).size(13.0)))
            .child(div().min_w_0().truncate().ui(0.6, cx).child(file.name.clone()))
            .child(div().flex_1().mono(0.5, cx).text_color(of.ink_soft).child(size(file)))
            .child(act.small())
    }
}

impl Render for Attached {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let is_full = self.list.len() >= MOST;
        let rows: Vec<_> = self.list.iter().enumerate().map(|(index, file)| self.row(index, file, cx)).collect();
        let count = if rows.len() == 1 { "1 file".to_owned() } else { format!("{} files", rows.len()) };
        let rows = (!rows.is_empty())
            .then(|| named("files", Role::List, format!("Attached files: {count}")).flex().flex_col().children(rows));
        let add = (!self.is_locked).then(|| {
            let add = button("attach", if self.is_busy { "Attaching…" } else { "Attach files" })
                .small()
                .glyph(Glyph::Clip)
                .disabled(self.is_busy || is_full)
                .on_click(cx.listener(|this, _, _, cx| this.choose(cx)));
            let limits = if is_full { "10-file limit reached" } else { "Up to 10 files, 25 MB each" };
            div().flex().items_center().gap(rem(0.4)).child(add).child(hint(limits, cx))
        });
        let again = (!self.waiting.is_empty() && !self.is_busy).then(|| {
            let label = if self.waiting.len() == 1 { "Retry file" } else { "Retry files" };
            let again = button("retry-files", label).ghost().small().glyph(Glyph::Refresh);
            div().flex().child(again.on_click(cx.listener(|this, _, _, cx| this.go_on(cx))))
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.24))
            .children(rows)
            .children(add)
            .children(self.said.clone().map(|said| hint(said, cx)))
            .children(self.trouble.clone().map(|trouble| warning(trouble, cx)))
            .children(again)
    }
}

fn size(file: &Attachment) -> String {
    const MB: u64 = 1024 * 1024;
    if file.size_bytes >= MB {
        format!("{:.1} MB", file.size_bytes as f64 / MB as f64)
    } else {
        format!("{} KB", file.size_bytes.div_ceil(1024).max(1))
    }
}
