//! The sources of a course: a document, a picture or a link. What this app can show opens beside the lesson.

use std::{path::PathBuf, sync::Arc};

use gpui::{
    AnyElement, App, Context, Entity, ImageSource, IntoElement, ObjectFit, Render, RenderImage, SharedString,
    WeakEntity, Window, base, div, img, prelude::*, px, relative,
};
use keating_contracts::{course::Material, text::cut};
use keating_core::failure::{Failure, Result};
use keating_frame::{ActiveKeating as _, browse, can_browse, files::choose_new_file, sentence, work};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Glyph, alarm, button, dress, hint, icon, loading_block, note, rem,
    still_prose, words,
};

use crate::{desk::Desk, workspace::Workspace};

/// So much of a text is shown.
const MOST_TEXT: usize = 400_000;

fn is_text(material: &Material) -> bool {
    let mime = material.mime_type.as_deref().unwrap_or_default();
    mime.starts_with("text/") && mime != "text/html" || mime == "application/json"
}

fn is_markdown(material: &Material) -> bool {
    let name = material.file_name.as_deref().unwrap_or_default().to_lowercase();
    material.mime_type.as_deref() == Some("text/markdown") || name.ends_with(".md") || name.ends_with(".markdown")
}

/// `12 KB`, `3.4 MB`
pub fn size(bytes: u64) -> String {
    match bytes {
        ..1_024 => format!("{bytes} bytes"),
        1_024..1_048_576 => format!("{} KB", bytes / 1_024),
        _ => format!("{:.1} MB", bytes as f64 / 1_048_576.0),
    }
}

/// What a source is, in a few words.
pub fn about(material: &Material) -> String {
    match (&material.file_name, &material.url) {
        (Some(name), _) => name.clone(),
        (None, Some(url)) => url.clone(),
        (None, None) => "Course document".to_owned(),
    }
}

pub fn glyph(material: &Material) -> Glyph {
    match material.kind.as_str() {
        "link" => Glyph::Link,
        "image" => Glyph::Image,
        _ => Glyph::Doc,
    }
}

/// A source in a lesson. A link opens in the browser, everything else beside the lesson.
pub fn row(material: &Material, is_open: bool, workspace: &WeakEntity<Workspace>, cx: &App) -> AnyElement {
    let of = cx.colours();
    let about = about(material);
    let is_link = material.url.is_some();
    let (go, id, url) = (workspace.clone(), material.id.clone(), material.url.clone());
    let opens = if is_link { "opens in your browser" } else { "opens beside the lesson" };
    base::Button::new(SharedString::from(format!("source {}", material.id)))
        .accessibility_label(match about == material.title {
            true => format!("{about}, {opens}"),
            false => format!("{}, {about}, {opens}", material.title),
        })
        .w_full()
        .flex()
        .items_center()
        .gap(rem(0.45))
        .px(rem(0.4))
        .py(rem(0.35))
        .rounded(rem(0.1923))
        .cursor_pointer()
        .hover(|style| style.bg(of.wash))
        .focus_visible(|style| style.inner_focus_line(of.green_deep))
        .when(is_open, |this| this.bg(of.wash))
        .on_click(move |_, window, cx| match &url {
            Some(url) => browse(url, cx),
            None => drop(go.update(cx, |workspace, cx| workspace.show_source(&id, window, cx))),
        })
        .child(icon(glyph(material)))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .child(
                    div()
                        .ui(0.625, cx)
                        .font_weight(dress::SEMIBOLD)
                        .line_height(relative(1.45))
                        .truncate()
                        .child(material.title.clone()),
                )
                .when(about != material.title, |this| {
                    this.child(
                        div().mono(0.5, cx).line_height(relative(1.45)).text_color(of.ink_soft).truncate().child(about),
                    )
                }),
        )
        .child(icon(if is_link { Glyph::Ext } else { Glyph::Panelr }))
        .into_any_element()
}

enum Inside {
    Reading,
    Picture(Arc<RenderImage>),
    Text(SharedString),
    /// Only another program can show it.
    Sealed,
    Trouble(SharedString),
}

/// A source that is open beside the lesson.
pub struct Source {
    course: String,
    pub material: Material,
    inside: Inside,
    /// It stands in the text of a lesson, and not beside it.
    is_figure: bool,
    said: Option<SharedString>,
    trouble: Option<SharedString>,
}

enum Read {
    Picture(Arc<RenderImage>),
    Text(String),
}

fn read(file: Option<PathBuf>, is_picture: bool) -> Result<Read> {
    let gone = "This file is not on this computer. The web app or another computer may have it.";
    let file = file.ok_or_else(|| keating_core::failure::told(gone))?;
    let bytes = std::fs::read(file).map_err(|error| Failure::file(&error))?;
    if is_picture {
        let unreadable =
            || keating_core::failure::told("This picture cannot be shown here. You can save a copy of it.");
        return keating_kit::picture::read(&bytes).map(Read::Picture).ok_or_else(unreadable);
    }
    Ok(Read::Text(String::from_utf8_lossy(&bytes).into_owned()))
}

impl Source {
    pub fn new(course: &str, material: Material, cx: &mut Context<Self>) -> Self {
        let is_picture = material.kind == "image";
        let inside = if is_picture || is_text(&material) { Inside::Reading } else { Inside::Sealed };
        if matches!(inside, Inside::Reading) {
            let file = cx.keating().store.courses().file(course, &material.id);
            let reading = cx.background_executor().spawn(async move { read(file, is_picture) });
            cx.spawn(async move |this, cx| {
                let read = reading.await;
                this.update(cx, |source, cx| {
                    source.inside = match read {
                        Ok(Read::Picture(picture)) => Inside::Picture(picture),
                        Ok(Read::Text(text)) => Inside::Text(cut(&text, MOST_TEXT).to_owned().into()),
                        Err(failure) => Inside::Trouble(sentence(failure, "This file could not be read.")),
                    };
                    cx.notify();
                })
                .ok();
            })
            .detach();
        }
        Self { course: course.to_owned(), material, inside, is_figure: false, said: None, trouble: None }
    }

    /// A picture in the text of a lesson.
    pub fn figure(course: &str, material: Material, cx: &mut Context<Self>) -> Self {
        Self { is_figure: true, ..Self::new(course, material, cx) }
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        (self.said, self.trouble) = (None, None);
        let name = self.material.file_name.clone().unwrap_or_else(|| self.material.title.clone());
        let choosing = choose_new_file(&name, cx);
        let (courses, course) = (cx.keating().store.courses().clone(), self.course.clone());
        let material = self.material.id.clone();
        cx.spawn(async move |this, cx| {
            let saved = async {
                let Some(place) = choosing.await? else { return Ok(None) };
                let to = place.clone();
                let saving = cx.update(|cx| work(async move { courses.save_file(&course, &material, &to).await }, cx));
                saving.await.map(|()| Some(place))
            };
            let saved = saved.await;
            this.update(cx, |source, cx| {
                match saved {
                    Ok(place) => source.said = place.map(|place| format!("Saved as {}", place.display()).into()),
                    Err(failure) => {
                        source.trouble =
                            Some(sentence(failure, "The file could not be saved there. Try another folder."));
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }
}

impl Render for Source {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let name = SharedString::from(format!("inside {}", self.material.id));
        let inside: AnyElement = match &self.inside {
            Inside::Reading => loading_block("Opening it…", cx).into_any_element(),
            Inside::Picture(picture) => {
                let size = picture.size(0);
                let ratio = size.width.0 as f32 / size.height.0.max(1) as f32;
                let about = self.material.description.clone().unwrap_or_else(|| self.material.title.clone());
                keating_kit::named(name, gpui::Role::Image, about)
                    .w_full()
                    .max_w(px(size.width.0 as f32))
                    .aspect_ratio(ratio)
                    .overflow_hidden()
                    .framed(of.line)
                    .child(img(ImageSource::Render(picture.clone())).size_full().object_fit(ObjectFit::Contain))
                    .into_any_element()
            }
            Inside::Text(text) if is_markdown(&self.material) => still_prose(name, text.clone(), cx).into_any_element(),
            Inside::Text(text) => words(text.clone()).mono(0.55, cx).line_height(relative(1.55)).into_any_element(),
            Inside::Sealed => {
                note("This app cannot show this kind of file. Save a copy, and open it with the program for it.", cx)
                    .into_any_element()
            }
            Inside::Trouble(trouble) => alarm(trouble.clone(), cx).into_any_element(),
        };
        if self.is_figure {
            let title = self.material.title.clone();
            return div().flex().flex_col().gap(rem(0.25)).child(inside).child(hint(title, cx));
        }
        let size = self.material.size_bytes.map(size);
        let facts = [Some(about(&self.material)), size].into_iter().flatten().collect::<Vec<_>>().join(" · ");
        div()
            .flex()
            .flex_col()
            .gap(rem(0.6))
            .child(hint(facts, cx))
            .children(self.material.description.clone().map(words))
            .child(inside)
            .child(
                div().flex().child(
                    button("save-copy", "Save a copy…")
                        .small()
                        .glyph(Glyph::Save)
                        .on_click(cx.listener(|source, _, _, cx| source.save(cx))),
                ),
            )
            .children(self.said.clone().map(|said| words(said).text_color(of.green_deep).aloud()))
            .children(self.trouble.clone().map(|trouble| alarm(trouble, cx)))
    }
}

/// What an address has to be to go into a course.
pub fn is_link(address: &str) -> bool {
    let address = address.trim();
    (address.starts_with("https://") || address.starts_with("http://")) && can_browse(address)
}

/// What is there of a material of this course now.
pub fn material(desk: &Entity<Desk>, course: &str, id: &str, cx: &App) -> Option<Material> {
    desk.read(cx).view(course)?.course.materials.iter().find(|material| material.id == id).cloned()
}
