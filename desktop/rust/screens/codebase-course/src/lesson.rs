//! A lesson: its steps, one after the other, the note beside code that is read, and how it went in the end.

use gpui::{AnyElement, Context, IntoElement, Role, Window, base, div, prelude::*, relative};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, alarm, button, dress, eyebrow, icon, named, rem};
use keating_screen_codebases::{
    blocks::{self, LineOf, Page},
    dress::Reading as _,
    inline::plain,
};

use crate::{
    course::{CourseView, Doing},
    data::{Account, End, EndRow, Intro, Read, Reason, Step, Task},
    parts::{WIDEST, brief, dot, doors, faint, head, room, row, scroller, sheet_of_paper, soft, title, up},
};

impl CourseView {
    /// A step with something to do.
    pub(crate) fn step(&self, step: &Step, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let (column, sheet) = sheet_of_paper("page", step.kind.clone(), 0.82);
        let body = match (&self.doing, &step.task) {
            (Doing::Step { work: Some(work), .. }, _) => work.element(),
            (_, Task::Account(account)) => self.account(account, step, window, cx),
            (_, Task::Try(_) | Task::Change { .. }) => self.not_here(step, cx),
            _ => div().into_any_element(),
        };
        let sheet = sheet
            .track_focus(&self.keyboard)
            .child(self.lesson_head(step, cx))
            .children(step.intro.as_ref().map(|intro| self.intro(intro, window, cx)))
            .children(step.brief.as_ref().map(|says| brief("brief", says, Role::Label, cx)))
            .child(body)
            .children(self.work_trouble.clone().map(|trouble| alarm(trouble, cx)));
        column.child(sheet).into_any_element()
    }

    fn lesson_head(&self, step: &Step, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        head(Some(up(&step.up, &self.go, cx).into_any_element()), &step.place, &step.marks, cx)
    }

    /// What the lesson is about, and why the code is the way it is, before its first step.
    fn intro(&self, intro: &Intro, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        div()
            .flex()
            .flex_col()
            .gap(rem(0.34))
            .pb(rem(0.72))
            .border_b_1()
            .border_color(cx.colours().line_soft)
            .child(title("lesson-title", 2, &intro.title, 1.0096, cx))
            .child(soft(&intro.aim, 0.673, cx).max_w(rem(27.0)))
            .children(intro.reason.as_ref().map(|reason| self.reason(reason, window, cx)))
    }

    fn reason(&self, reason: &Reason, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_open = self.folds.contains("reason");
        let page = Page::new("reason", self.go.clone(), room(window, 0.0, WIDEST)).note();
        let why = blocks::text(&reason.md, &page, cx).reading(0.673, cx).line_height(relative(1.55));
        let fold = (!reason.blocks.is_empty()).then(|| {
            base::Button::new("reason-fold")
                .accessibility_label(reason.label.clone())
                .aria_expanded(is_open)
                .flex()
                .items_center()
                .gap(rem(0.24))
                .ui(0.5769, cx)
                .line_height(relative(1.5))
                .text_color(of.green_deep)
                .cursor_pointer()
                .hover(|style| style.underline())
                .focus_visible(|style| style.focus_line(cx))
                .on_click(cx.listener(|view, _, _, cx| {
                    if !view.folds.remove("reason") {
                        view.folds.insert("reason".to_owned());
                    }
                    cx.notify();
                }))
                .child(icon(if is_open { Glyph::Down } else { Glyph::Right }).size(12.0))
                .child(reason.label.clone())
        });
        let go = reason.go.clone().map(|address| {
            let go = self.go.clone();
            button("reason-go", "How it came about")
                .small()
                .ghost()
                .glyph(Glyph::Right)
                .on_click(move |_, window, cx| go(&address, window, cx))
        });
        let inside = is_open.then(|| blocks::blocks(&reason.blocks, &page, window, cx));
        named("reason", Role::Section, "From its history")
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.24))
            .pt(rem(0.24))
            .child(
                div()
                    .mono(0.5048, cx)
                    .font_weight(dress::SEMIBOLD)
                    .text_color(of.ink_soft)
                    .child("From its history"),
            )
            .child(why)
            .child(doors().children(fold).children(go))
            .children(inside)
    }

    /// What to look at in the code beside it, and why.
    pub(crate) fn note(&self, step: &Step, read: &Read, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let page = Page::new(format!("read {}", read.id), self.go.clone(), 15.0).note();
        let id = read.id.clone();
        let changed = read.changed.then(|| {
            let says = "This code changed since you read it.";
            div()
                .flex()
                .items_center()
                .gap(rem(0.29))
                .text_color(of.ink_faint)
                .child(icon(Glyph::Refresh).size(12.0))
                .child(faint(says, cx))
        });
        let (go, ask) = (self.go.clone(), read.ask.clone());
        let back = step.back.clone().map(|address| {
            let go = self.go.clone();
            button("step-back", "Back")
                .ghost()
                .glyph(Glyph::Left)
                .on_click(move |_, window, cx| go(&address, window, cx))
        });
        let ways = doors()
            .child(
                button("next", step.next.label.clone())
                    .primary()
                    .glyph(Glyph::Right)
                    .disabled(self.is_working)
                    .on_click(cx.listener(move |view, _, window, cx| view.read_it(&id, window, cx))),
            )
            .children(back)
            .child(
                button("ask-about", "Ask about this")
                    .ghost()
                    .glyph(Glyph::Message)
                    .on_click(move |_, window, cx| go(&ask, window, cx)),
            );
        let note = named("page", Role::Article, "What to read here")
            .track_focus(&self.keyboard)
            .flex()
            .flex_col()
            .gap(rem(0.62))
            .px(rem(0.82))
            .pt(rem(0.77))
            .pb(rem(2.0))
            .child(self.lesson_head(step, cx))
            .children(step.intro.as_ref().map(|intro| self.intro(intro, window, cx)))
            .child(title("read-title", 3, &read.md, 0.9135, cx))
            .children(changed)
            .child(blocks::text(&read.why, &page, cx).reading(0.7212, cx).line_height(relative(1.6)))
            .child(ways)
            .children(self.work_trouble.clone().map(|trouble| alarm(trouble, cx)));
        scroller("note", &self.note_scroll).bg(of.paper).child(note).into_any_element()
    }

    /// What its makers wrote about it, to be read before the code is.
    fn account(&self, account: &Account, step: &Step, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let page = Page::new(format!("account {}", account.id), self.go.clone(), room(window, 0.0, WIDEST));
        let id = account.id.clone();
        let go = self.go.clone();
        let back = step.back.clone().map(|address| {
            button("step-back", "Back")
                .ghost()
                .glyph(Glyph::Left)
                .on_click(move |_, window, cx| go(&address, window, cx))
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.72))
            .child(blocks::blocks(&account.blocks, &page, window, cx))
            .child(
                doors()
                    .child(
                        button("next", step.next.label.clone())
                            .primary()
                            .glyph(Glyph::Right)
                            .disabled(self.is_working)
                            .on_click(cx.listener(move |view, _, window, cx| view.read_it(&id, window, cx))),
                    )
                    .children(back)
                    .child(blocks::actions(&account.actions, &page, false)),
            )
            .into_any_element()
    }

    /// Changing the code and running it needs what this app does not have yet.
    fn not_here(&self, step: &Step, cx: &mut Context<Self>) -> AnyElement {
        let go = self.go.clone();
        let address = step.next.go.clone();
        let says = "Here you would change the code and run it. That works in Keating on the web and not in this app \
                    yet. The step stays open, and nothing after it needs it.";
        div()
            .flex()
            .flex_col()
            .gap(rem(0.72))
            .child(brief("not-here", says, Role::Label, cx))
            .child(
                doors().child(
                    button("next", step.next.label.clone())
                        .primary()
                        .glyph(Glyph::Right)
                        .on_click(move |_, window, cx| go(&address, window, cx)),
                ),
            )
            .into_any_element()
    }

    /// A lesson summed up: what each step came to, and where to go from here.
    pub(crate) fn end(&self, page: &End, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let (column, sheet) = sheet_of_paper("page", "How the lesson went".into(), 1.15);
        let one = |(index, line): (usize, &EndRow)| {
            let subject = line.md.as_deref().map(plain);
            let name = [Some(line.kind.clone()), subject, Some(line.outcome.clone())];
            let name = name.into_iter().flatten().collect::<Vec<_>>().join(", ");
            row(format!("ended {index}"), name, &line.go, &self.go, cx)
                .flex()
                .items_center()
                .gap(rem(0.53))
                .px(rem(0.24))
                .py(rem(0.38))
                .border_b_1()
                .border_color(of.line_soft)
                .child(dot(&line.mark, cx))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .ui(0.625, cx)
                        .line_height(relative(1.45))
                        .child(div().font_weight(dress::SEMIBOLD).child(line.kind.clone()))
                        .children(line.md.as_ref().map(|md| faint(md, cx).truncate())),
                )
                .child(div().flex_none().ui(0.5769, cx).text_color(of.ink_soft).child(line.outcome.clone()))
        };
        let go = self.go.clone();
        let address = page.after.go.clone();
        let after = div()
            .flex()
            .flex_col()
            .gap(rem(0.48))
            .child(eyebrow("Next", cx).text_color(of.ink_soft))
            .child(soft(&page.after.md, 0.673, cx).text_color(of.ink))
            .child(
                doors().child(
                    button("next", page.after.label.clone())
                        .primary()
                        .glyph(Glyph::Right)
                        .on_click(move |_, window, cx| go(&address, window, cx)),
                ),
            );
        let sheet = sheet
            .track_focus(&self.keyboard)
            .child(head(Some(up(&page.up, &self.go, cx).into_any_element()), &page.place, &page.marks, cx))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.34))
                    .child(title("end-title", 2, &page.title, 1.202, cx))
                    .child(soft(&page.text, 0.673, cx)),
            )
            .child(
                named("ended", Role::List, "What each step came to")
                    .border_t_1()
                    .border_color(of.line_soft)
                    .children(page.rows.iter().enumerate().map(one)),
            )
            .child(after);
        column.child(sheet).into_any_element()
    }
}
