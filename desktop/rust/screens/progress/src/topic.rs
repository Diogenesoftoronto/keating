//! One topic: every answer, quiz and review, each with how it came about and the way to its lesson.

use gpui::{App, Context, Entity, IntoElement, Render, Role, Window, div, prelude::*, relative};
use keating_contracts::learning::shown::{How, Shown, Topic};
use keating_frame::leave;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, empty, heading, icon_button, named, rem, words};

use crate::{
    RESULTS, SCREEN,
    desk::Desk,
    parts::{self, caption, count, is_there, open_lesson, percent, section},
    results::lines,
    time,
};

/// So many entries stand on the page at first.
const FIRST: usize = 20;

pub struct TopicPage {
    desk: Entity<Desk>,
    key: String,
    is_whole: bool,
}

impl TopicPage {
    pub fn new(desk: Entity<Desk>, key: String, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        Self { desk, key, is_whole: false }
    }

    fn entry(&self, index: usize, shown: &Shown, cx: &App) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (way, result) = told(shown);
        let day = time::exact(shown.at as i64);
        let lesson = shown.lesson.clone().filter(|id| is_there(id, &self.desk, cx));
        let open = lesson.map(|id| {
            let desk = self.desk.clone();
            button(("open", index), "Open the lesson")
                .named(format!("Open the lesson of entry {}, {day}", index + 1))
                .ghost()
                .small()
                .after(Glyph::Chevr)
                .on_click(move |_, window, cx| open_lesson(&id, &desk, window, cx))
        });
        let asked =
            (!shown.asked.is_empty()).then(|| words(shown.asked.clone()).ui(0.6, cx).line_height(relative(1.45)));
        let answered = (!shown.answered.is_empty()).then(|| {
            words(format!("You answered: {}", shown.answered))
                .ui(0.56, cx)
                .line_height(relative(1.45))
                .text_color(of.ink_soft)
        });
        named(("entry", index), Role::ListItem, format!("{result}. {way}. {day}"))
            .flex()
            .flex_col()
            .gap(rem(0.15))
            .py(rem(0.42))
            .border_t_1()
            .border_color(of.line_soft)
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.4))
                    .child(div().ui(0.6, cx).font_weight(keating_kit::dress::SEMIBOLD).child(result))
                    .child(div().ui(0.56, cx).text_color(of.ink_soft).child(way))
                    .child(div().flex_1().mono(0.5, cx).text_color(of.ink_soft).child(day))
                    .children(open),
            )
            .children(asked)
            .children(answered)
    }

    fn page(&self, topic: &Topic, cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        let whole = section("What you showed", false, cx).flex_none().children(lines(topic, cx));
        let mut parts = vec![whole.into_any_element()];
        if topic.is_only_seen() {
            return parts;
        }
        let limit = if self.is_whole { usize::MAX } else { FIRST };
        let entries = topic.shown.iter().take(limit).enumerate().map(|(index, shown)| self.entry(index, shown, cx));
        let entries: Vec<_> = entries.collect();
        let more = (topic.shown.len() > entries.len()).then(|| {
            button("more", format!("Show all {}", topic.shown.len())).ghost().small().on_click(cx.listener(
                |page, _, _, cx| {
                    page.is_whole = true;
                    cx.notify();
                },
            ))
        });
        let list = section("One by one", false, cx)
            .flex_none()
            .child(
                named("entries", Role::List, count(topic.shown.len(), "entry").replace("entrys", "entries"))
                    .children(entries),
            )
            .children(more.map(|more| div().flex().child(more)));
        parts.push(list.into_any_element());
        parts
    }
}

/// How something came about, and what came of it.
fn told(shown: &Shown) -> (&'static str, String) {
    let way = match shown.how {
        How::Alone => "Alone",
        How::WithHelp => "With help",
        How::NotNoted => "Help not noted",
        How::Card => "Rated by you",
    };
    let after =
        shown.gap.filter(|gap| *gap > 0.0).map(|gap| format!(" after {}", count(gap.round().max(1.0) as usize, "day")));
    let result = match (shown.how, shown.questions, shown.credit) {
        (How::Card, _, Some(credit)) => {
            let after = after.unwrap_or_default();
            format!("Flashcard {}{after}", if credit > 0.0 { "recalled" } else { "not recalled" })
        }
        (_, Some(questions), Some(credit)) => {
            format!("Quiz with {}: {} right", count(questions, "question"), percent(credit))
        }
        (_, Some(questions), None) => format!("Quiz with {}: waits for a mark", count(questions, "question")),
        (_, None, None) => "Waits for a mark".to_owned(),
        (_, None, Some(credit)) => match credit {
            1.0 => "Right".to_owned(),
            0.0 => "Not right".to_owned(),
            credit => format!("Partly right, {}", percent(credit)),
        },
    };
    let result = if shown.by_model && shown.credit.is_some() { format!("{result}, marked by a model") } else { result };
    (way, result)
}

impl Render for TopicPage {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let topic = self.desk.read(cx).topics.iter().find(|topic| topic.key == self.key).cloned();
        let title = topic.as_ref().map_or_else(|| "A topic".to_owned(), |topic| topic.name.clone());
        let back = icon_button("back", Glyph::Left, "Back to all topics").on_click(|_, window, cx| {
            leave(keating_frame::Place::new(SCREEN.path, RESULTS), window, cx);
        });
        let page = parts::page(&format!("{RESULTS}/{}", self.key), &self.desk, cx).child(
            div().flex().items_center().gap(rem(0.3)).child(back).child(heading(2, title, cx).flex_1().min_w_0()),
        );
        let page = match (parts::not_read(&self.desk, cx), topic) {
            (Some(waiting), _) => page.child(waiting),
            (None, None) => page
                .child(empty("Nothing is kept about this topic").sentence("It may have been forgotten at your wish.")),
            (None, Some(topic)) => page
                .children(topic.last_at.map(|at| caption(format!("Last came up on {}.", time::short(at as i64)), cx)))
                .children(self.page(&topic, cx)),
        };
        div().size_full().flex().flex_col().child(parts::head(RESULTS, cx)).child(page)
    }
}
