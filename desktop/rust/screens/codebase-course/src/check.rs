//! The questions that decide whether a unit has been shown: one at a time, forward only, and nothing said about an
//! answer until the last one.

use gpui::{AnyElement, Context, IntoElement, Role, SharedString, base, div, prelude::*, relative};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, alarm, button, card, eyebrow, icon, named, rem};
use keating_screen_codebases::{
    blocks::{self, LineOf, Page},
    data::Line,
    inline::plain,
};

use crate::{
    course::{CourseView, Doing},
    data::{Asked, Check, Panel, ResultRow, Results, Verdict},
    pages::lede,
    parts::{WIDEST, brief, doors, faint, head, leads, sheet_of_paper, soft, title, up},
    verdict::settles,
};

impl CourseView {
    /// What the checkpoint of a unit asks, what it would show, and when it may be taken.
    pub(crate) fn panel(&self, panel: &Panel, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let revisit = (!panel.revisit.is_empty()).then(|| {
            let mut words = vec![div().child("Worth another look first:").into_any_element()];
            for (index, Line { md, go, .. }) in panel.revisit.iter().enumerate() {
                if index > 0 {
                    words.push(div().child("and").into_any_element());
                }
                let address = go.as_deref().unwrap_or_default();
                let link = leads(format!("revisit {index}"), md, address, &self.go, cx);
                words.push(link.into_any_element());
            }
            div()
                .flex()
                .flex_wrap()
                .items_baseline()
                .gap_x(rem(0.24))
                .ui(0.673, cx)
                .line_height(relative(1.5))
                .text_color(of.ink_soft)
                .children(words)
        });
        let way = panel.label.clone().map(|label| {
            let (go, begin) = (panel.go.clone(), panel.begin.clone());
            let act = cx.listener(move |view: &mut Self, _: &gpui::ClickEvent, window, cx| match (&begin, &go) {
                (Some(unit), _) => view.begin(unit, window, cx),
                (None, Some(address)) => view.go_to(address, cx),
                (None, None) => {}
            });
            doors()
                .pt(rem(0.24))
                .child(button("check", label).primary().glyph(Glyph::Right).disabled(self.is_working).on_click(act))
                .children(panel.aside.as_ref().map(|aside| faint(aside, cx)))
        });
        named("check-panel", Role::Section, "Checkpoint")
            .child(
                card()
                    .hard()
                    .gap(rem(0.43))
                    .px(rem(0.96))
                    .pt(rem(0.82))
                    .pb(rem(0.96))
                    .child(
                        keating_kit::heading(3, panel.title.clone(), cx)
                            .ui(0.7692, cx)
                            .font_weight(keating_kit::dress::SEMIBOLD)
                            .line_height(relative(1.35)),
                    )
                    .child(soft(&panel.text, 0.673, cx).max_w(rem(27.0)))
                    .children(revisit)
                    .children(way)
                    .children(self.work_trouble.clone().map(|trouble| alarm(trouble, cx))),
            )
            .into_any_element()
    }

    pub(crate) fn check(&self, page: &Check, cx: &mut Context<Self>) -> AnyElement {
        let (column, sheet) = sheet_of_paper("page", "Checkpoint".into(), 1.15);
        let last = page.last.as_ref().map(|address| {
            let says = "See how the last one went, with the right answers";
            div().flex().ui(0.673, cx).child(leads("last-one", says, address, &self.go, cx))
        });
        let sheet = sheet
            .track_focus(&self.keyboard)
            .child(div().flex().child(up(&page.up, &self.go, cx)))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.34))
                    .child(title("check-title", 2, "Can you do it without the lessons?", 1.202, cx))
                    .child(lede(&page.lede, cx)),
            )
            .child(self.panel(&page.panel, cx))
            .children(last);
        column.child(sheet).into_any_element()
    }

    pub(crate) fn question(&self, page: &Asked, cx: &mut Context<Self>) -> AnyElement {
        let board = match &self.doing {
            Doing::Check { id, board: Some(board), .. } if *id == page.id => Some(board.clone()),
            _ => None,
        };
        let is_ready = board.as_ref().is_some_and(|board| board.answer(cx).is_some());
        let (column, sheet) = sheet_of_paper("page", plain(&page.place), 0.82);
        let unit = eyebrow(plain(&page.eyebrow), cx).text_color(cx.colours().ink_soft).into_any_element();
        let ways = doors()
            .child(
                button("answer", page.label.clone())
                    .primary()
                    .glyph(Glyph::Right)
                    .disabled(!is_ready || self.is_working)
                    .on_click(cx.listener(|view, _, window, cx| view.answer_check(true, window, cx))),
            )
            .child(
                button("not-known", "I don't know")
                    .ghost()
                    .disabled(self.is_working)
                    .on_click(cx.listener(|view, _, window, cx| view.answer_check(false, window, cx))),
            );
        let sheet = sheet
            .track_focus(&self.keyboard)
            .child(head(Some(unit), &page.place, &page.marks, cx))
            .children(page.warning.as_ref().map(|warning| brief("looked-up", warning, Role::Status, cx)))
            .children(page.brief.as_ref().map(|says| brief("brief", says, Role::Label, cx)))
            .children(board.as_ref().map(crate::board::Board::element))
            .child(ways)
            .children(self.work_trouble.clone().map(|trouble| alarm(trouble, cx)));
        column.child(sheet).into_any_element()
    }

    /// How a sitting went, and every answer with the lines that settle it.
    pub(crate) fn results(&self, page: &Results, window: &mut gpui::Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let (column, sheet) = sheet_of_paper("page", "How the checkpoint went".into(), 1.15);
        let rows: Vec<_> = page.rows.iter().map(|row| self.result(row, window, cx)).collect();
        let inside = Page::new("after check", self.go.clone(), WIDEST);
        let after = div()
            .flex()
            .flex_col()
            .gap(rem(0.48))
            .child(eyebrow("Next", cx).text_color(of.ink_soft))
            .child(soft(&page.after.md, 0.673, cx).text_color(of.ink))
            .child(blocks::actions(&page.after.actions, &inside, false));
        let sheet = sheet
            .track_focus(&self.keyboard)
            .child(div().flex().child(up(&page.up, &self.go, cx)))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.34))
                    .child(title("result-title", 2, &page.title, 1.202, cx))
                    .child(named("result-text", Role::Status, plain(&page.text)).child(soft(&page.text, 0.673, cx)).max_w(rem(27.0))),
            )
            .children((!rows.is_empty()).then(|| {
                named("results", Role::List, "The questions, with their answers")
                    .border_t_1()
                    .border_color(of.line_soft)
                    .children(rows)
            }))
            .children(page.gone.as_ref().map(|gone| faint(gone, cx)))
            .child(after);
        column.child(sheet).into_any_element()
    }

    fn result(&self, row: &ResultRow, window: &mut gpui::Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        // The first one that was missed is open. What the learner folded stays as they left it.
        let is_open = row.is_open != self.folds.contains(&row.id);
        let (glyph, colour) = match row.result {
            Verdict::Right => (Glyph::Check, of.green_deep),
            _ => (Glyph::X, of.red),
        };
        let id = row.id.clone();
        let fold = base::Button::new(SharedString::from(format!("result {}", row.id)))
            .accessibility_label(format!("{}: {}", row.word, plain(&row.md)))
            .aria_expanded(is_open)
            .flex()
            .items_start()
            .justify_start()
            .text_left()
            .gap(rem(0.43))
            .w_full()
            .px(rem(0.24))
            .py(rem(0.43))
            .cursor_pointer()
            .hover(|style| style.bg(of.wash))
            .focus_visible(|style| style.inner_focus_line(of.green_deep))
            .on_click(cx.listener(move |view, _, _, cx| {
                if !view.folds.remove(&id) {
                    view.folds.insert(id.clone());
                }
                cx.notify();
            }))
            .child(
                div()
                    .flex_none()
                    .pt(rem(0.17))
                    .text_color(of.ink_faint)
                    .child(icon(if is_open { Glyph::Down } else { Glyph::Right }).size(12.0)),
            )
            .child(div().flex_none().pt(rem(0.14)).text_color(colour).child(icon(glyph).size(14.0)))
            .child(
                div().flex_1().min_w_0().ui(0.673, cx).line_height(relative(1.5)).child(LineOf(row.md.clone())),
            );
        let inside = is_open.then(|| {
            let said = self.words.get(&row.id).filter(|_| row.result != Verdict::Right);
            let said = said.map(|said| faint(&format!("You said: {said}"), cx));
            let page = Page::new(format!("result {}", row.id), self.go.clone(), WIDEST - 4.0).note();
            let why = (!row.told.md.is_empty())
                .then(|| blocks::text(&row.told.md, &page, cx).text_size(rem(0.673)).line_height(relative(1.5)));
            div()
                .flex()
                .flex_col()
                .gap(rem(0.43))
                .pl(rem(2.1))
                .pb(rem(0.72))
                .children(said)
                .children(why)
                .children(settles(&row.told, &page, window, cx))
        });
        div().border_b_1().border_color(of.line_soft).child(fold).children(inside).into_any_element()
    }
}
