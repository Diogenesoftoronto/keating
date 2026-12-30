//! Files to judge by what they are for: which of them would a change reach?

use std::rc::Rc;

use gpui::{
    App, Context, EventEmitter, IntoElement, Render, Role, SharedString, Window, base, div, prelude::*, px, relative,
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, dress, icon, named, rem};
use keating_screen_codebases::{Go, dress::Reading as _, inline::plain};
use serde_json::{Value, json};

use crate::{
    board::BoardEvent,
    data::{FileChoice, FileMark, Impact, Told, Verdict},
    parts::{leads, prompt, soft},
};

pub(crate) struct ImpactBoard {
    task: Impact,
    chosen: Vec<String>,
    told: Option<Rc<Told>>,
    is_locked: bool,
    go: Go,
}

impl EventEmitter<BoardEvent> for ImpactBoard {}

impl ImpactBoard {
    pub(crate) fn new(task: Impact, go: Go) -> Self {
        Self { task, chosen: Vec::new(), told: None, is_locked: false, go }
    }

    pub(crate) fn answer(&self, _: &App) -> Option<Value> {
        (!self.chosen.is_empty()).then(|| json!({ "kind": "impact", "paths": self.chosen }))
    }

    pub(crate) fn lock(&mut self, is_locked: bool, cx: &mut Context<Self>) {
        self.is_locked = is_locked;
        cx.notify();
    }

    pub(crate) fn mark(&mut self, told: Rc<Told>, cx: &mut Context<Self>) {
        self.told = Some(told);
        self.lock(true, cx);
    }

    fn choose(&mut self, path: &str, is_chosen: bool, cx: &mut Context<Self>) {
        self.chosen.retain(|one| one != path);
        if is_chosen {
            self.chosen.push(path.to_owned());
        }
        cx.emit(BoardEvent::Changed);
        cx.notify();
    }

    fn file(&self, file: &FileChoice, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let mark: Option<&FileMark> =
            self.told.as_ref().and_then(|told| told.files.as_ref()?.iter().find(|mark| mark.path == file.path));
        let is_chosen = self.chosen.contains(&file.path);
        let (within, name) = match file.path.rfind('/') {
            Some(at) => file.path.split_at(at + 1),
            None => ("", file.path.as_str()),
        };
        let sign = match mark.map(|mark| mark.result) {
            Some(Verdict::Right) => Some((Glyph::Check, of.green_deep)),
            Some(Verdict::Wrong | Verdict::Missed) => Some((Glyph::X, of.red)),
            _ => None,
        };
        let says = mark.and_then(|mark| mark.says.clone());
        let words = div()
            .flex_1()
            .min_w_0()
            .flex()
            .flex_col()
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .code(0.625, cx)
                    .line_height(relative(1.45))
                    .child(div().text_color(of.ink_faint).child(within.to_owned()))
                    .child(div().font_weight(dress::SEMIBOLD).child(name.to_owned())),
            )
            .children((!file.md.is_empty()).then(|| soft(&file.md, 0.5769, cx)))
            .children(says.clone().map(|says| {
                div()
                    .ui(0.5769, cx)
                    .line_height(relative(1.5))
                    .font_weight(dress::SEMIBOLD)
                    .text_color(of.red)
                    .child(says)
            }));
        let row = div()
            .flex()
            .items_start()
            .gap(rem(0.43))
            .px(rem(0.24))
            .py(rem(0.38))
            .border_b_1()
            .border_color(of.line_soft)
            .when(mark.is_some_and(|mark| mark.result == Verdict::Left), |this| this.text_color(of.ink_soft));
        let name = [Some(file.path.clone()), Some(plain(&file.md)), says].into_iter().flatten();
        let name = name.filter(|part| !part.is_empty()).collect::<Vec<_>>().join(". ");
        let id = SharedString::from(format!("file {}", file.path));
        let Some(mark) = mark else {
            let path = file.path.clone();
            let ticked = div()
                .flex()
                .flex_none()
                .items_center()
                .justify_center()
                .mt(rem(0.08))
                .size(rem(0.7692))
                .border(px(1.5))
                .rounded(px(2.0))
                .map(|this| match is_chosen {
                    true => this.border_color(of.green_deep).bg(of.green_deep).text_color(of.paper),
                    false => this.border_color(of.ink_soft).bg(of.card),
                })
                .children(is_chosen.then(|| icon(Glyph::Check).size(11.0).inverse(true)));
            return base::Checkbox::new(id)
                .accessibility_label(name)
                .checked(is_chosen)
                .disabled(self.is_locked)
                .w_full()
                .cursor_pointer()
                .when(is_chosen, |this| this.bg(of.wash))
                .hover(|style| style.bg(of.wash))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .on_change({
                    let board = cx.weak_entity();
                    move |_, _, _, cx| {
                        board.update(cx, |board, cx| board.choose(&path, !is_chosen, cx)).ok();
                    }
                })
                .child(row.w_full().child(ticked).child(words))
                .into_any_element();
        };
        let line = mark.line.as_ref().zip(mark.go.as_ref()).map(|(line, address)| {
            leads(format!("use {}", file.path), line, address, &self.go, cx)
                .flex_none()
                .code(0.5529, cx)
                .line_height(relative(1.5))
        });
        let sign = div()
            .flex_none()
            .w(rem(0.7692))
            .pt(rem(0.1))
            .children(sign.map(|(glyph, colour)| div().text_color(colour).child(icon(glyph).size(13.0))));
        named(id, Role::ListItem, name).child(row.child(sign).child(words).children(line)).into_any_element()
    }
}

impl Render for ImpactBoard {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let files: Vec<_> = self.task.files.iter().map(|file| self.file(file, cx)).collect();
        div()
            .flex()
            .flex_col()
            .gap(rem(0.53))
            .w_full()
            .child(prompt(&self.task.md, cx))
            .child(
                named("files", Role::Group, "Files to choose from")
                    .flex()
                    .flex_col()
                    .border_t_1()
                    .border_color(cx.colours().line_soft)
                    .children(files),
            )
    }
}
