//! What the learner has shown on each topic, sorted by how it came about.

use gpui::{
    AnyElement, App, Context, Entity, IntoElement, Render, Role, Window, base,
    component::input::{InputEvent, InputState},
    div,
    prelude::*,
    relative,
};
use keating_contracts::learning::shown::{How, Shown, Tally, Topic};
use keating_frame::{Place, go};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, amount, button, choice, dress::SEMIBOLD, empty, facts, icon, meter, named, rem,
    search_field, segmented, stack_bar, words,
};

use crate::{
    RESULTS,
    desk::Desk,
    parts::{self, caption, count, percent, section, sentences},
    screen::show,
    time,
};

/// From so many topics on, a field to search them pays off.
const MANY: usize = 8;

/// The ways an answer can come about, in the order of the page, with their names.
pub const WAYS: [(How, &str); 3] =
    [(How::Alone, "Alone"), (How::NotNoted, "Help not noted"), (How::WithHelp, "With help")];

/// Which topics the learner wants to see.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum Filter {
    #[default]
    All,
    Answered,
    OnlySeen,
}

pub struct Results {
    desk: Entity<Desk>,
    search: Entity<InputState>,
}

impl Results {
    pub fn new(desk: Entity<Desk>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        let sought = desk.read(cx).looking.sought.clone();
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Find a topic").default_value(sought));
        cx.subscribe(&search, |this, search, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                let sought = search.read(cx).value().to_string();
                this.desk.update(cx, |desk, cx| desk.look(cx, |looking| looking.sought = sought));
            }
        })
        .detach();
        Self { desk, search }
    }

    /// All marked answers in one chart, and what its words mean.
    fn whole(&self, is_narrow: bool, cx: &App) -> AnyElement {
        let topics = &self.desk.read(cx).topics;
        let marked = |how: How| topics.iter().map(|topic| topic.tally(how).marked).sum::<usize>();
        let parts = WAYS.map(|(how, name)| amount(name, marked(how) as f64, marked(how).to_string()));
        let cards = marked(How::Card);
        let waiting: usize =
            topics.iter().flat_map(|topic| &topic.shown).filter(|shown| shown.credit.is_none()).count();
        let all = marked(How::Alone) + marked(How::NotNoted) + marked(How::WithHelp);
        let reading = format!(
            "{}: {}",
            count(all, "marked result"),
            parts.iter().map(|part| format!("{} {}", part.label, part.shown)).collect::<Vec<_>>().join(", ")
        );
        let beside = [
            (cards > 0).then(|| format!("{} that you rated yourself", count(cards, "flashcard review"))),
            (waiting > 0).then(|| {
                format!(
                    "{} for a mark",
                    if waiting == 1 { "1 result waits".to_owned() } else { format!("{waiting} results wait") }
                )
            }),
        ];
        let beside: Vec<_> = beside.into_iter().flatten().collect();
        let meanings = [
            (
                "Alone",
                "No hint, no material and no tutor was in view. Pages about papers, repositories and courses watch for this.",
            ),
            ("Help not noted", "Lessons, quizzes and games do not write down what was in view."),
            ("With help", "A hint, the material or the tutor was in view, or you had seen the answer shortly before."),
        ];
        let meanings = meanings.map(|(name, meaning)| (name, words(meaning).text_color(cx.colours().ink_soft)));
        let chart = div()
            .flex_1()
            .min_w_0()
            .flex()
            .flex_col()
            .gap(rem(0.3))
            .child(stack_bar("ways", reading, ["How", "Marked results"], parts.to_vec()))
            .children((!beside.is_empty()).then(|| caption(format!("Beside these: {}.", beside.join(", ")), cx)));
        section("How your results came about", false, cx)
            .flex_none()
            .child(
                div()
                    .flex()
                    .when(is_narrow, |this| this.flex_col())
                    .gap(rem(0.9))
                    .child(chart)
                    .child(facts(meanings, cx).flex_1().min_w_0()),
            )
            .into_any_element()
    }

    fn list(&self, cx: &App) -> AnyElement {
        let read = self.desk.read(cx);
        let topics = &read.topics;
        let seen = topics.iter().filter(|topic| topic.is_only_seen()).count();
        let (filter, sought) = (read.looking.filter, read.looking.sought.trim().to_lowercase());
        let is_wanted = |topic: &&Topic| match filter {
            Filter::All => true,
            Filter::Answered => !topic.is_only_seen(),
            Filter::OnlySeen => topic.is_only_seen(),
        };
        let found: Vec<_> =
            topics.iter().filter(is_wanted).filter(|topic| topic.name.to_lowercase().contains(&sought)).collect();
        let filters = [
            choice(Filter::All, format!("All {}", topics.len())),
            choice(Filter::Answered, format!("Answered {}", topics.len() - seen)),
            choice(Filter::OnlySeen, format!("Only seen {seen}")),
        ];
        let desk = self.desk.clone();
        let filters = segmented("topics wanted", "Which topics", filters, filter, move |filter, _, cx| {
            desk.update(cx, |desk, cx| desk.look(cx, |looking| looking.filter = filter));
        });
        let search =
            (topics.len() > MANY).then(|| div().w(rem(12.0)).child(search_field("Find a topic", &self.search)));
        let none = found.is_empty().then(|| caption("No topic fits.", cx));
        section("By topic", false, cx)
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .justify_between()
                    .gap(rem(0.4))
                    .child(filters.small())
                    .children(search),
            )
            .child(named("topics", Role::List, "Topics").children(found.into_iter().map(|topic| row(topic, cx))))
            .children(none)
            .into_any_element()
    }
}

/// `75% right on average, 2 quizzes and 1 answer`
fn went(topic: &Topic, how: How, tally: Tally) -> String {
    let is_quiz = |shown: &&Shown| shown.how == how && shown.credit.is_some() && shown.questions.is_some();
    let quizzes = topic.shown.iter().filter(is_quiz).count();
    let answers = tally.marked - quizzes;
    let quizzes = (quizzes > 0).then(|| if quizzes == 1 { "1 quiz".to_owned() } else { format!("{quizzes} quizzes") });
    let answers = (answers > 0).then(|| count(answers, "answer"));
    let of: Vec<_> = quizzes.into_iter().chain(answers).collect();
    let average = if tally.marked == 1 { "" } else { " on average" };
    format!("{} right{average}, {}", percent(tally.right), of.join(" and "))
}

/// How the answers of one way went: a bar, and the same in words.
fn line(name: &str, tally: Tally, told: String, colour: gpui::Hsla, cx: &App) -> AnyElement {
    div()
        .flex()
        .items_center()
        .gap(rem(0.4))
        .ui(0.54, cx)
        .child(div().flex_none().w(rem(4.6)).text_left().text_color(cx.colours().ink_soft).child(name.to_owned()))
        .child(div().flex_none().w(rem(5.0)).child(meter(
            format!("{name}: {told}"),
            tally.right as f32,
            1.0,
            colour,
            cx,
        )))
        .child(div().flex_1().min_w_0().text_left().child(told))
        .into_any_element()
}

/// Everything that a topic has, as sentences. The first is what a list shows of a topic without answers.
pub fn remarks(topic: &Topic) -> Vec<String> {
    if topic.is_only_seen() {
        return vec!["Only seen: it came up, and you answered nothing about it. What stayed is not known.".to_owned()];
    }
    let cards = topic.tally(How::Card);
    let recalled = (cards.right * cards.marked as f64).round() as usize;
    let gap = topic.longest_gap().map(|gap| {
        let days = gap.round().max(1.0) as usize;
        format!(", once after {}", count(days, "day"))
    });
    let cards = (cards.marked > 0).then(|| {
        format!("Flashcards: recalled {recalled} of {}, as you rated it{}.", cards.marked, gap.unwrap_or_default())
    });
    let waiting = topic.shown.iter().filter(|shown| shown.credit.is_none()).count();
    let waiting = (waiting > 0).then(|| match waiting {
        1 => "1 result waits for a mark.".to_owned(),
        waiting => format!("{waiting} results wait for a mark."),
    });
    cards.into_iter().chain(waiting).collect()
}

/// The lines of a topic, one for each way in which something was shown.
pub fn lines(topic: &Topic, cx: &App) -> Vec<AnyElement> {
    let series = cx.colours().series;
    let ways = WAYS.iter().zip(series).map(|((how, name), colour)| {
        let tally = topic.tally(*how);
        (*name, tally, went(topic, *how, tally), colour)
    });
    let ways = ways
        .filter(|(_, tally, ..)| tally.marked > 0)
        .map(|(name, tally, told, colour)| line(name, tally, told, colour, cx));
    let remarks = remarks(topic).into_iter().map(|remark| {
        div().ui(0.54, cx).text_left().text_color(cx.colours().ink_soft).child(remark).into_any_element()
    });
    ways.chain(remarks).collect()
}

fn row(topic: &Topic, cx: &App) -> impl IntoElement + use<> {
    let of = cx.colours();
    let (key, day) = (topic.key.clone(), topic.last_at.map(|at| time::short(at as i64)).unwrap_or_default());
    let ways = WAYS.iter().map(|(how, name)| (*how, *name, topic.tally(*how))).filter(|(.., tally)| tally.marked > 0);
    let ways = ways.map(|(how, name, tally)| format!("{name}: {}", went(topic, how, tally)));
    let told: Vec<_> = [topic.name.clone(), day.clone()].into_iter().chain(ways).chain(remarks(topic)).collect();
    base::Button::new(gpui::ElementId::Name(format!("topic {key}").into()))
        .accessibility_label(sentences(told.iter().map(String::as_str)))
        .w_full()
        .items_start()
        .justify_start()
        .gap(rem(0.6))
        .py(rem(0.42))
        .border_t_1()
        .border_color(of.line_soft)
        .line_height(relative(1.4))
        .cursor_pointer()
        .hover(|style| style.bg(of.wash))
        .focus_visible(|style| style.focus_line(cx))
        .on_click(move |_, window, cx| show(format!("{RESULTS}/{key}"), window, cx))
        .child(
            div()
                .flex_grow(1.0)
                .flex_basis(gpui::px(0.0))
                .min_w_0()
                .child(div().text_left().ui(0.625, cx).font_weight(SEMIBOLD).child(topic.name.clone()))
                .child(div().text_left().mono(0.5, cx).text_color(of.ink_soft).child(day)),
        )
        .child(
            div()
                .flex_grow(2.0)
                .flex_basis(gpui::px(0.0))
                .min_w_0()
                .flex()
                .flex_col()
                .gap(rem(0.1))
                .children(lines(topic, cx)),
        )
        .child(div().flex_none().child(icon(Glyph::Chevr)))
}

impl Render for Results {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let is_narrow = parts::is_narrow(window, cx);
        let page = parts::page(RESULTS, &self.desk, cx);
        let page = match parts::not_read(&self.desk, cx) {
            Some(waiting) => page.child(waiting),
            None if self.desk.read(cx).topics.is_empty() => page.child(
                empty("Nothing shown yet")
                    .sentence("Answer a question, take a quiz or go through flashcards. Each result appears here with how it came about."),
            ),
            None => {
                let remember = button("remembered", "What Keating remembers of it")
                    .ghost()
                    .small()
                    .after(Glyph::Chevr)
                    .on_click(|_, window, cx| go(Place::new("settings", "learning.recall"), window, cx));
                page.child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .justify_between()
                        .gap(rem(0.4))
                        .child(
                            caption(
                                "Results, and how they came about. They do not say that you know a topic: a right \
                                 answer today is no promise for next month.",
                                cx,
                            )
                            .flex_1()
                            .min_w(rem(14.0)),
                        )
                        .child(remember),
                )
                .child(self.whole(is_narrow, cx))
                .child(self.list(cx))
            }
        };
        div().size_full().flex().flex_col().child(parts::head(RESULTS, cx)).child(page)
    }
}
