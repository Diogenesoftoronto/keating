//! The first page of the course, and the page of one of its units.

use gpui::{AnyElement, Context, IntoElement, Role, SharedString, div, prelude::*, px, relative};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, card, dress, empty, eyebrow, icon, named, rem,
};
use keating_screen_codebases::{
    blocks::LineOf,
    data::Line,
    dress::Reading as _,
    inline::plain,
};

use crate::{
    course::CourseView,
    data::{Left, LessonRow, Next, Overview, Unit, UnitRow, Up},
    parts::{Look, counter, doors, faint, leads, part, row, sheet_of_paper, soft, title, up},
};

/// The promise of a page, under its title.
pub(crate) fn lede(md: &str, cx: &gpui::App) -> gpui::Div {
    div().max_w(rem(27.0)).reading(0.7692, cx).line_height(relative(1.6)).child(LineOf(md.to_owned()))
}

impl CourseView {
    pub(crate) fn overview(&self, page: &Overview, cx: &mut Context<Self>) -> AnyElement {
        let (column, sheet) = sheet_of_paper("page", "The course".into(), 1.15);
        let sheet = sheet.track_focus(&self.keyboard);
        let left = page.left.as_ref().map(|left| self.also(left, cx).into_any_element());
        if page.units.is_empty() {
            let go = self.go.clone();
            let says = "There is not enough here to ask fair questions about. You can still read it, look at the map \
                        and ask Keating.";
            let browse = button("browse", "Browse the files")
                .primary()
                .glyph(Glyph::Folder)
                .on_click(move |_, window, cx| go("view:files", window, cx));
            let nothing = empty("Too little code for a course").glyph(Glyph::Book).sentence(says).child(browse);
            return column.child(sheet.child(nothing).children(left)).into_any_element();
        }
        let of = cx.colours();
        let head = div()
            .flex()
            .flex_col()
            .gap(rem(0.34))
            .child(eyebrow(page.eyebrow.clone(), cx))
            .child(title("course-title", 2, &page.title, 1.202, cx))
            .child(lede(&page.lede, cx));
        let count = page.units.len();
        let units = named("units", Role::List, "The units").flex().flex_col();
        let units = units.children(page.units.iter().map(|unit| self.unit_row(unit, unit.n == count, cx)));
        let rule = |(index, rule): (usize, &String)| {
            named(("rule", index), Role::ListItem, rule.clone())
                .flex()
                .gap(rem(0.38))
                .child(div().flex_none().mt(rem(0.48)).w(rem(0.34)).h(px(1.5)).bg(of.green_deep))
                .child(soft(rule, 0.673, cx).flex_1().min_w_0())
        };
        let how = div()
            .flex()
            .flex_col()
            .gap(rem(0.29))
            .max_w(rem(27.0))
            .children(page.how.iter().enumerate().map(rule));
        let section = || div().flex().flex_col().gap(rem(0.48));
        let sheet = sheet
            .child(head)
            .children(page.next.as_ref().map(|next| self.next(next, cx)))
            .child(section().child(part("The units", cx)).child(units))
            .child(section().child(part("How this course decides", cx)).child(how))
            .children(left);
        column.child(sheet).into_any_element()
    }

    /// The one thing to do now, so that nobody has to choose from a list.
    fn next(&self, next: &Next, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let go = self.go.clone();
        let ways = next.label.clone().zip(next.go.clone()).map(|(label, address)| {
            doors().pt(rem(0.24)).child(
                button("next", label)
                    .primary()
                    .glyph(Glyph::Right)
                    .on_click(move |_, window, cx| go(&address, window, cx)),
            )
        });
        named("next-card", Role::Section, "What to do next").child(
            card()
                .hard()
                .gap(rem(0.43))
                .px(rem(0.96))
                .pt(rem(0.82))
                .pb(rem(0.96))
                .child(eyebrow(next.eyebrow.clone(), cx))
                .child(title("next-title", 3, &next.title, 0.9615, cx))
                .child(soft(&next.text, 0.673, cx).max_w(rem(27.0)))
                .children(ways),
        )
    }

    fn unit_row(&self, unit: &UnitRow, is_last: bool, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (sign, look) = match unit.is_done {
            true => (icon(Glyph::Check).size(12.0).into_any_element(), Look::Done),
            false => (unit.n.to_string().into_any_element(), Look::Plain),
        };
        let tie = (!is_last).then(|| {
            let tie = div().absolute().left(rem(0.577)).top(rem(1.35)).bottom(rem(0.12)).border_l(px(1.5));
            if unit.is_done { tie.border_color(of.green_deep) } else { tie.border_dashed().border_color(of.line) }
        });
        let name = leads(format!("unit {}", unit.n), &unit.title, &unit.go, &self.go, cx)
            .reading(0.7692, cx)
            .font_weight(dress::SEMIBOLD)
            .line_height(relative(1.4))
            .text_color(of.ink)
            .text_decoration_color(of.ink_faint.opacity(0.6))
            .hover(|style| style.text_color(of.green_deep).text_decoration_color(of.green_deep));
        let check = unit.check.as_ref().map(|address| {
            let link = leads(format!("check {}", unit.n), "Take its checkpoint now", address, &self.go, cx);
            link.accessibility_label(format!("Take its checkpoint now: {}", unit.name)).text_color(of.ink_soft)
        });
        let note = if check.is_some() { format!("{} ·", unit.note) } else { unit.note.clone() };
        let state = if unit.is_done { ", shown" } else { "" };
        named(("unit-row", unit.n), Role::ListItem, format!("Unit {}{state}: {}", unit.n, unit.name))
            .relative()
            .flex()
            .gap(rem(0.62))
            .pb(rem(0.96))
            .children(tie)
            .child(counter(sign, 1.2019, look, cx))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .items_start()
                    .gap(rem(0.14))
                    .child(name)
                    .child(soft(&unit.outcome, 0.673, cx).max_w(rem(28.0)))
                    .child(faint(&note, cx).flex().flex_wrap().gap_x(rem(0.24)).children(check)),
            )
    }

    /// Places of the tour that no lesson had room for.
    fn also(&self, left: &Left, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let one = |(index, line): (usize, &Line)| {
            let note = line.note.clone().unwrap_or_default();
            let link = row(
                format!("left {index}"),
                format!("{}, {note}", plain(&line.md)),
                line.go.as_deref().unwrap_or_default(),
                &self.go,
                cx,
            );
            link.flex()
                .items_baseline()
                .justify_between()
                .gap(rem(0.62))
                .px(rem(0.24))
                .py(rem(0.24))
                .border_b_1()
                .border_color(of.line_soft)
                .child(div().min_w_0().ui(0.625, cx).line_height(relative(1.5)).child(LineOf(line.md.clone())))
                .child(div().flex_none().code(0.5529, cx).text_color(of.ink_faint).child(note))
        };
        div()
            .flex()
            .flex_col()
            .gap(rem(0.48))
            .child(keating_kit::heading(3, left.title.clone(), cx).ui(0.7692, cx).font_weight(dress::SEMIBOLD))
            .child(div().children(left.rows.iter().enumerate().map(one)))
    }

    pub(crate) fn unit(&self, page: &Unit, cx: &mut Context<Self>) -> AnyElement {
        let (column, sheet) = sheet_of_paper("page", page.name.clone(), 1.15);
        let whole = Up { md: "The whole course".to_owned(), go: "course:".to_owned() };
        let head = div()
            .flex()
            .flex_col()
            .gap(rem(0.34))
            .child(eyebrow(page.eyebrow.clone(), cx))
            .child(title("unit-title", 2, &page.title, 1.202, cx))
            .child(lede(&page.lede, cx));
        let lessons = page.lessons.iter().enumerate().map(|(index, lesson)| self.lesson_row(lesson, index, cx));
        let lessons: Vec<_> = lessons.collect();
        let lessons = named("lessons", Role::List, "Lessons")
            .border_t_1()
            .border_color(cx.colours().line_soft)
            .children(lessons);
        let sheet = sheet
            .track_focus(&self.keyboard)
            .child(div().flex().child(up(&whole, &self.go, cx)))
            .child(head)
            .child(div().flex().flex_col().gap(rem(0.48)).child(part("Lessons", cx)).child(lessons))
            .child(self.panel(&page.panel, cx));
        column.child(sheet).into_any_element()
    }

    fn lesson_row(&self, lesson: &LessonRow, index: usize, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let name = format!("{}. {}. {}", plain(&lesson.title), plain(&lesson.aim), lesson.note);
        let reason = lesson.reason.as_ref().map(|reason| {
            div()
                .pl(rem(0.43))
                .border_l_2()
                .border_color(of.green)
                .reading(0.625, cx)
                .line_height(relative(1.5))
                .text_color(of.ink_soft)
                .child(LineOf(reason.clone()))
        });
        let marks = div()
            .flex()
            .flex_none()
            .flex_wrap()
            .justify_end()
            .gap(rem(0.1923))
            .max_w(rem(4.6))
            .children(lesson.marks.iter().map(|mark| crate::parts::dot(mark, cx)));
        div().id(SharedString::from(format!("lesson-row {index}"))).border_b_1().border_color(of.line_soft).child(
            row(format!("lesson {index}"), name, &lesson.go, &self.go, cx)
                .flex()
                .items_center()
                .gap(rem(0.82))
                .px(rem(0.24))
                .py(rem(0.53))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(rem(0.1))
                        .child(
                            div()
                                .reading(0.7212, cx)
                                .font_weight(dress::SEMIBOLD)
                                .line_height(relative(1.4))
                                .child(LineOf(lesson.title.clone())),
                        )
                        .child(soft(&lesson.aim, 0.673, cx))
                        .children(reason)
                        .child(faint(&lesson.note, cx)),
                )
                .child(marks),
        )
    }
}
