//! What is due today, how long that takes, and one button that starts.

use gpui::{Context, Entity, IntoElement, Render, Role, SharedString, Window, div, prelude::*, relative};
use keating_contracts::learning::cards::Deck;
use keating_frame::everywhere;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, app_bar, button, dress, heading, icon, named, rem, words};

use crate::{ROUND, assignments::Assignments, board::Board, desk::Desk, parts, screen::show};

pub struct Today {
    desk: Entity<Desk>,
    board: Entity<Board>,
    assignments: Entity<Assignments>,
}

impl Today {
    pub fn new(desk: Entity<Desk>, _: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        let board = cx.new(|cx| Board::new(desk.clone(), cx));
        let assignments = cx.new(|cx| Assignments::new(desk.clone(), cx));
        Self { desk, board, assignments }
    }

    fn numbers(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let desk = self.desk.read(cx);
        let queue = &desk.queue;
        let overdue = match queue.overdue_card_count {
            0 => "Nothing overdue by more than a day".to_owned(),
            count => format!("{count} overdue by more than a day"),
        };
        let (decks, checks) = (desk.decks.len(), desk.checks.len());
        let given = desk.homework.iter().filter(|entry| entry.status.is_open()).count();
        let given = (given > 0).then(|| format!(" · {}", parts::count(given, "assignment")));
        div()
            .flex()
            .gap(rem(0.5))
            .child(number("Cards due now", queue.due_card_count.to_string(), &overdue, cx))
            .child(number(
                "Review time",
                format!("~{} min", queue.estimated_minutes),
                "Estimated from the due cards, not the whole board",
                cx,
            ))
            .child(number(
                "Learning items",
                queue.items.len().to_string(),
                &format!(
                    "{} · {}{}",
                    parts::count(decks, "deck"),
                    parts::count(checks, "open check"),
                    given.unwrap_or_default()
                ),
                cx,
            ))
    }

    /// The strip with the button. It says as well when there is nothing to do.
    fn strip(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let desk = self.desk.read(cx);
        let due = desk.queue.due_card_count;
        let next = desk.decks.iter().filter_map(Deck::next_due).min();
        let (title, copy) = match (due, next) {
            (0, None) => (
                "Review runway is clear".to_owned(),
                "Ask for flashcards in a lesson, and they come back here on the day they should.".to_owned(),
            ),
            (0, Some(next)) => (
                "Review runway is clear".to_owned(),
                format!("The next card comes back {}.", parts::until(next, desk.now)),
            ),
            (1, _) => ("1 card is ready".to_owned(), ORDER.to_owned()),
            (due, _) => (format!("{due} cards are ready"), ORDER.to_owned()),
        };
        parts::panel(cx)
            .flex_row()
            .flex_wrap()
            .items_center()
            .justify_between()
            .gap(rem(0.45))
            .p(rem(0.8))
            .child(
                div()
                    .flex_1()
                    .min_w(rem(14.0))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(rem(0.45))
                            .child(icon(Glyph::Check).size(18.0).lit(due > 0))
                            .child(heading(2, title, cx).ui(0.8, cx)),
                    )
                    .child(words(copy).ui(0.625, cx).text_color(cx.colours().ink_soft)),
            )
            .child(
                button("start", "Start due review")
                    .primary()
                    .glyph(Glyph::Play)
                    .disabled(due == 0)
                    .on_click(|_, window, cx| show(ROUND, window, cx)),
            )
    }
}

const ORDER: &str = "Priority chooses the order; recall evidence chooses what is due.";

fn number(name: &'static str, value: String, support: &str, cx: &Context<Today>) -> impl IntoElement + use<> {
    let (of, support) = (cx.colours(), SharedString::from(support.to_owned()));
    named(name, Role::Group, format!("{name}: {value}. {support}"))
        .flex()
        .flex_col()
        .flex_1()
        .min_w_0()
        .gap(rem(0.05))
        .p(rem(0.65))
        .framed(of.line)
        .bg(of.card)
        .child(div().mono(0.4808, cx).text_color(of.ink_faint).child(name))
        .child(div().mono(1.1538, cx).font_weight(dress::BOLD).line_height(relative(1.15)).child(value))
        .child(div().ui(0.5288, cx).text_color(of.ink_soft).child(support))
}

impl Render for Today {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let bar = app_bar("Coming up").child(everywhere(cx));
        let page = parts::page("", &self.desk, cx);
        let page = match parts::not_read(&self.desk, cx) {
            Some(waiting) => page.child(waiting),
            None => page
                .child(self.numbers(cx))
                .child(self.strip(cx))
                .child(self.board.clone())
                .child(self.assignments.clone()),
        };
        let whole = div().size_full().flex().flex_col().child(bar).child(parts::tabs("", &self.desk, cx)).child(page);
        parts::takes_files(whole, &self.desk, cx).children(parts::notice(&self.desk, cx))
    }
}
