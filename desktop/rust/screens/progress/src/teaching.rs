//! How Keating tried to teach better: which rules are in use, what was tried, and what came of it.

use gpui::{AnyElement, App, Context, Entity, IntoElement, Render, Role, Window, base, div, prelude::*, relative};
use keating_contracts::{learning::evolution::Run, number::fixed};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, button::Button, dress::SEMIBOLD, empty, icon, named, rem, warning,
    words,
};
use serde_json::Value;

use crate::{
    TEACHING,
    desk::Desk,
    parts::{self, caption, percent, section, sentences},
    screen::show,
    time,
};

/// So many runs stand on the page at first, as in the web app.
const FIRST: usize = 5;

/// What none of this says. It stands wherever a score does.
pub const NO_PROOF: &str = "The learners in these conversations were made up, and a model judged the replies. Nothing \
                            here shows that people learn more.";

pub struct Teaching {
    desk: Entity<Desk>,
    is_whole: bool,
}

impl Teaching {
    pub fn new(desk: Entity<Desk>, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        desk.update(cx, |desk, cx| desk.read_tried(cx));
        Self { desk, is_whole: false }
    }

    fn in_use(&self, runs: &[Run], cx: &App) -> AnyElement {
        let used: Vec<_> = runs.iter().filter(|run| run.is_in_use).collect();
        let card = section("Rules in use", false, cx).flex_none();
        if used.is_empty() {
            let usual = "Keating teaches by the instructions that it came with. No rule of its own is in use.";
            return card.child(caption(usual, cx)).into_any_element();
        }
        let about = "These passed two checks and are told to the tutor in each new lesson. The small tutor that runs \
                     on this computer does not get them.";
        let rules = used.into_iter().enumerate().map(|(index, run)| {
            let rule = run.tried.as_ref().map(|tried| tried.instructions.clone()).unwrap_or_default();
            div()
                .flex()
                .items_start()
                .gap(rem(0.6))
                .py(rem(0.42))
                .border_t_1()
                .border_color(cx.colours().line_soft)
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(div().ui(0.625, cx).font_weight(SEMIBOLD).child(words(run.title.clone())))
                        .child(caption(rule, cx)),
                )
                .child(choose(("take back", index), run, &self.desk))
        });
        card.child(caption(about, cx)).children(rules).into_any_element()
    }

    fn runs(&self, runs: &[Run], cx: &mut Context<Self>) -> AnyElement {
        let shown = if self.is_whole { runs.len() } else { FIRST };
        let more = (runs.len() > FIRST).then(|| {
            let words = if self.is_whole { "Show the latest".to_owned() } else { format!("Show all {}", runs.len()) };
            let more = button("all runs", words).ghost().small().on_click(cx.listener(|page, _, _, cx| {
                page.is_whole = !page.is_whole;
                cx.notify();
            }));
            div().flex().child(more)
        });
        let rows = runs
            .iter()
            .take(shown)
            .map(|run| row(&run.id, &run.title, &run.outcome, format!("{} · {}", time::exact(run.at), run.basis), cx));
        let rows: Vec<_> = rows.collect();
        section("What was tried", false, cx)
            .flex_none()
            .child(caption(NO_PROOF, cx))
            .child(named("runs", Role::List, "What was tried").children(rows))
            .children(more)
            .into_any_element()
    }
}

/// Takes a rule back, or uses it again.
pub fn choose(id: impl Into<gpui::ElementId>, run: &Run, desk: &Entity<Desk>) -> Button {
    let (words, glyph) = if run.is_in_use { ("Take it back", Glyph::Undo) } else { ("Use it again", Glyph::Check) };
    let (desk, run_now) = (desk.clone(), run.clone());
    button(id, words)
        .named(format!("{words}: {}", run.title))
        .small()
        .glyph(glyph)
        .on_click(move |_, _, cx| desk.update(cx, |desk, cx| desk.change(&run_now, cx)))
}

/// When an older run was, and its score. `score` is the name of the field that has it.
fn older(record: &Value, score: &str) -> Option<(i64, String)> {
    let score = record[score].as_f64().map_or_else(|| "unknown".to_owned(), |score| fixed(score, 1));
    Some((record["createdAt"].as_f64()? as i64, score))
}

fn topic(record: &Value) -> &str {
    record["topic"].as_str().filter(|topic| !topic.is_empty()).unwrap_or("General teaching policy")
}

/// Runs of earlier versions. They changed numbers that the tutor of this app is not told.
fn older_runs(desk: &Desk, cx: &App) -> Option<AnyElement> {
    let mut rows: Vec<(i64, AnyElement)> = Vec::new();
    for record in desk.records(EVOLUTIONS) {
        let (Some(id), Some((at, score))) = (record["id"].as_str(), older(record, "bestScore")) else { continue };
        let row = row(
            id,
            topic(record),
            &format!("Best score {score} out of 100, counted by a formula."),
            time::exact(at),
            cx,
        );
        rows.push((at, row));
    }
    for record in desk.records(BENCHMARKS) {
        let Some((at, score)) = older(record, "score") else { continue };
        let name = format!("Summary of your saved answers: {score} out of 100");
        let row = named(("benchmark", rows.len()), Role::ListItem, sentences([&*name, &time::exact(at)]));
        let row =
            row.py(rem(0.42)).border_t_1().border_color(cx.colours().line_soft).child(div().ui(0.6, cx).child(name));
        rows.push((at, row.child(caption(time::exact(at), cx)).into_any_element()));
    }
    rows.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    let improvements = desk.records(IMPROVEMENTS);
    let attempts = (!improvements.is_empty()).then(|| {
        let kept = improvements.iter().filter(|attempt| attempt["accepted"] == true).count();
        format!("{} older attempts: {kept} kept, {} rejected.", improvements.len(), improvements.len() - kept)
    });
    if rows.is_empty() && attempts.is_none() {
        return None;
    }
    let about = "Earlier versions of Keating tried out sets of numbers. The scores come from formulas, not from what \
                 anybody learned, and lessons in this app do not use them.";
    let card = section("Older runs", false, cx).flex_none().child(caption(about, cx));
    let card = card.children(attempts.map(|attempts| caption(attempts, cx)));
    let list = named("older runs", Role::List, "Older runs").children(rows.into_iter().map(|(_, row)| row));
    Some(card.child(list).into_any_element())
}

pub const EVOLUTIONS: &str = "evolutions";
pub const BENCHMARKS: &str = "benchmarks";
pub const IMPROVEMENTS: &str = "improvements";

fn row(id: &str, title: &str, outcome: &str, support: String, cx: &App) -> AnyElement {
    let of = cx.colours();
    let detail = format!("{TEACHING}/{id}");
    base::Button::new(gpui::ElementId::Name(format!("run {id}").into()))
        .accessibility_label(sentences(["Open", title, outcome, &support]).replacen("Open. ", "Open ", 1))
        .w_full()
        .justify_start()
        .gap(rem(0.6))
        .py(rem(0.42))
        .border_t_1()
        .border_color(of.line_soft)
        .line_height(relative(1.4))
        .cursor_pointer()
        .hover(|style| style.bg(of.wash))
        .focus_visible(|style| style.focus_line(cx))
        .on_click(move |_, window, cx| show(detail.clone(), window, cx))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .text_left()
                .child(div().ui(0.625, cx).font_weight(SEMIBOLD).child(title.to_owned()))
                .child(div().ui(0.56, cx).child(outcome.to_owned()))
                .child(div().ui(0.54, cx).text_color(of.ink_soft).child(support)),
        )
        .child(div().flex_none().child(icon(Glyph::Chevr)))
        .into_any_element()
}

/// Why a choice was not kept, or why the runs could not be read.
pub fn trouble(desk: &Desk, cx: &App) -> Option<AnyElement> {
    desk.trouble.clone().map(|trouble| warning(trouble, cx).into_any_element())
}

/// `50% before, 100% after`
pub fn shares(before: Option<f64>, after: Option<f64>) -> String {
    let share = |share: Option<f64>| share.map_or_else(|| "unknown".to_owned(), percent);
    format!("{} before, {} after", share(before), share(after))
}

impl Render for Teaching {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let page = parts::page(TEACHING, &self.desk, cx);
        let runs = self.desk.read(cx).tried.clone();
        let page = match (parts::not_read(&self.desk, cx), runs) {
            (Some(waiting), _) => page.child(waiting),
            (None, None) => page.child(keating_kit::loading_block("Loading what was tried", cx)),
            (None, Some(runs)) => {
                let older = older_runs(self.desk.read(cx), cx);
                let page = page.children(trouble(self.desk.read(cx), cx));
                if runs.is_empty() && older.is_none() {
                    let none = empty("Nothing was changed").sentence(
                        "Keating teaches by the instructions that it came with. What the Keating of before tried on \
                         this computer in order to teach better is listed here.",
                    );
                    page.child(none)
                } else {
                    let tried = (!runs.is_empty()).then(|| self.runs(&runs, cx));
                    page.child(self.in_use(&runs, cx)).children(tried).children(older)
                }
            }
        };
        div().size_full().flex().flex_col().child(parts::head(TEACHING, cx)).child(page)
    }
}
