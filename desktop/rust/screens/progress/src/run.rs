//! One attempt to teach better: what was tried, from what, what came of it, and the report as it was written.

use gpui::{AnyElement, App, Context, Entity, IntoElement, Render, SharedString, Window, div, prelude::*, relative};
use keating_contracts::{
    learning::{
        evolution::{Check, Kind, Rule, Run},
        policy::{self, Changed, Unclear},
    },
    number::fixed,
};
use keating_frame::{Place, leave};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, dress::SEMIBOLD, empty, facts, heading, icon_button, loading_block,
    meter, note, plots::table, rem, words,
};
use serde_json::Value;

use crate::{
    SCREEN, TEACHING,
    desk::Desk,
    parts::{self, caption, percent, section},
    teaching::{EVOLUTIONS, NO_PROOF, choose, shares, trouble},
    time,
};

pub struct RunPage {
    desk: Entity<Desk>,
    id: String,
    is_report_open: bool,
}

impl RunPage {
    pub fn new(desk: Entity<Desk>, id: String, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        desk.update(cx, |desk, cx| desk.read_tried(cx));
        Self { desk, id, is_report_open: false }
    }

    fn report(&self, report: &str, cx: &mut Context<Self>) -> AnyElement {
        let toggle =
            button("report", "The report as it was written").ghost().small().expanded(self.is_report_open).on_click(
                cx.listener(|page, _, _, cx| {
                    page.is_report_open = !page.is_report_open;
                    cx.notify();
                }),
            );
        let text = self
            .is_report_open
            .then(|| div().min_w_0().mono(0.5, cx).line_height(relative(1.5)).child(words(report.to_owned())));
        section("Report", false, cx)
            .flex_none()
            .child(div().flex().ml(rem(-0.3846)).child(toggle))
            .children(text)
            .into_any_element()
    }

    fn run(&self, run: &Run, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let is_experiment = run.kind == Kind::Experiment;
        let warned = if is_experiment {
            NO_PROOF
        } else {
            "The score is about how the prompt is worded. Nothing here shows that people learn more."
        };
        let is_last = run.is_in_use
            && self.desk.read(cx).tried.iter().flat_map(|runs| runs.iter()).all(|other| {
                !other.is_in_use
                    || other.id == run.id
                    || !other.before.iter().any(|rule| run.tried.as_ref() == Some(rule))
            });
        let can_choose = run.is_in_use || run.is_proven && run.fits;
        let is_for_others = !run.is_in_use && run.is_proven && !run.fits;
        let choice = can_choose.then(|| {
            let about = if !run.is_in_use {
                "New lessons then have it again, with the rules that it was tested on top of."
            } else if is_last {
                "New lessons then begin without it. You can use it again later."
            } else {
                "Later rules were tested on top of this one, so they go with it. You can use them again later."
            };
            let choose = choose("choose", run, &self.desk);
            div().flex().flex_wrap().items_center().gap(rem(0.5)).child(choose).child(caption(about, cx))
        });
        let what = section("What came of it", false, cx)
            .flex_none()
            .child(words(run.outcome.clone()).ui(0.625, cx))
            .child(caption(format!("{} · {}.", time::exact(run.at), run.basis), cx))
            .child(note(warned, cx))
            .children(choice)
            .children(is_for_others.then(|| {
                caption(
                    "It was tested with other instructions than the tutor has now, such as those of an older version \
                     or of a tutor that you described. So it cannot be used here.",
                    cx,
                )
            }));
        let mut parts = vec![what.into_any_element()];
        if let Some(tried) = &run.tried {
            let text = |text: &str| words(text.to_owned()).text_color(cx.colours().ink);
            let before = section("What it was before", false, cx);
            let before = match &run.before[..] {
                [] => before.child(caption("The instructions that Keating came with, without another rule.", cx)),
                rules => before
                    .child(caption("The instructions that Keating came with, and these rules:", cx))
                    .child(facts(rules.iter().map(|rule: &Rule| (rule.title.clone(), text(&rule.instructions))), cx)),
            };
            let rows = [("Rule", text(&tried.instructions)), ("Why", text(&tried.why))];
            let tried = section("What was tried", false, cx).child(facts(rows, cx));
            parts.push(div().flex().gap(rem(0.577)).child(before).child(tried).into_any_element());
        }
        parts.extend(run.checks.iter().map(|check| self.check(check, cx)));
        parts.push(self.report(&run.report, cx));
        parts
    }

    /// The same conversations before and after the change.
    fn check(&self, check: &Check, cx: &App) -> AnyElement {
        let of = cx.colours();
        let line = |name: &'static str, share: Option<f64>, colour| {
            let told = share.map_or_else(|| "Unknown: a conversation broke off".to_owned(), percent);
            let bar = share.map(|share| {
                div().w(rem(8.0)).child(meter(format!("{name}: {}", percent(share)), share as f32, 1.0, colour, cx))
            });
            let name = div().flex_none().w(rem(3.6)).text_color(of.ink_soft).child(name);
            div().flex().items_center().gap(rem(0.4)).ui(0.58, cx).child(name).children(bar).child(told)
        };
        let counts = [
            ("Went better", check.better.to_string()),
            ("Went worse", check.worse.to_string()),
            ("Stayed the same", check.same.to_string()),
        ];
        let counts = counts.map(|(name, count)| (name, words(count)));
        let state = if check.has_passed { "Passed" } else { "Not passed" };
        let bars = div().flex_1().min_w(rem(14.0)).flex().flex_col().gap(rem(0.25));
        section(check.label, false, cx)
            .flex_none()
            .child(words(format!("{state}: {}", shares(check.before, check.after))).ui(0.6, cx).font_weight(SEMIBOLD))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap(rem(0.9))
                    .child(bars.child(line("Before", check.before, of.series[1])).child(line(
                        "After",
                        check.after,
                        of.series[0],
                    )))
                    .child(facts(counts, cx).flex_1().min_w(rem(12.0))),
            )
            .child(caption(
                "The average is the share of the judge's points that a reply met. The counts are kinds of made-up \
                 conversation.",
                cx,
            ))
            .into_any_element()
    }

    /// A run of an earlier version, which changed numbers.
    fn older(&self, run: &Value, before: Option<&Value>, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let policy = |run: &Value| run["policy"].as_str().unwrap_or_default().to_owned();
        let changed = policy::compare(&policy(run), before.map(policy).as_deref());
        let compared = match before.and_then(|before| before["createdAt"].as_f64()) {
            Some(at) => format!("Compared with the run of {}.", time::exact(at as i64)),
            None => "This is the first run that was saved, so all numbers are listed.".to_owned(),
        };
        let card = section("What it changed", false, cx).flex_none();
        let card = match changed {
            Ok(changed) => {
                let rows = changed.iter().map(|changed| {
                    let sign = if changed.delta.as_f64().is_some_and(|delta| delta >= 0.0) { "+" } else { "" };
                    let delta = if changed.delta.is_null() { String::new() } else { policy::shown(&changed.delta) };
                    [
                        field(changed).into(),
                        policy::shown(&changed.before).into(),
                        policy::shown(&changed.after).into(),
                        format!("{sign}{delta}").into(),
                    ]
                    .to_vec()
                });
                let columns = ["Number", "Before", "After", "Change"].map(SharedString::from).to_vec();
                card.child(caption(compared, cx)).child(table(
                    "changed".into(),
                    "What it changed",
                    columns,
                    rows.collect(),
                    cx,
                ))
            }
            Err(unclear) => card.child(caption(
                match unclear {
                    Unclear::InvalidPolicy => "What this run made is missing or damaged, so it cannot be compared.",
                    Unclear::InvalidBaseline => {
                        "What the run before made is missing or damaged, so this one cannot be compared with it."
                    }
                    Unclear::NoChanges => "It is the same as the run before. Nothing was changed.",
                },
                cx,
            )),
        };
        let score = run["bestScore"].as_f64().map_or_else(|| "unknown".to_owned(), |score| fixed(score, 2));
        let at = run["createdAt"].as_f64().unwrap_or_default() as i64;
        let what = section("What came of it", false, cx)
            .flex_none()
            .child(words(format!("Best score {score} out of 100.")).ui(0.625, cx))
            .child(caption(time::exact(at), cx))
            .child(note("A formula gave this score. It does not show that people learn more, and lessons in this app do not use these numbers.", cx));
        vec![
            what.into_any_element(),
            card.into_any_element(),
            self.report(run["report"].as_str().unwrap_or_default(), cx),
        ]
    }
}

fn field(changed: &Changed) -> &str {
    match &*changed.field {
        "name" => "Name",
        "analogyDensity" => "Comparisons",
        "socraticRatio" => "Questions before answers",
        "formalism" => "Formal language",
        "retrievalPractice" => "Recall practice",
        "exerciseCount" => "Exercises",
        "diagramBias" => "Diagrams",
        "reflectionBias" => "Looking back",
        "interdisciplinaryBias" => "Links to other subjects",
        "challengeRate" => "Hard tasks",
        other => other,
    }
}

impl Render for RunPage {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let run = self.desk.read(cx).tried.as_ref().and_then(|runs| runs.iter().find(|run| run.id == self.id)).cloned();
        let mut evolutions = self.desk.read(cx).records(EVOLUTIONS).to_vec();
        evolutions.sort_by(|left, right| {
            let at = |run: &Value| run["createdAt"].as_f64().unwrap_or_default();
            at(left).total_cmp(&at(right))
        });
        let older = evolutions.iter().position(|run| run["id"] == *self.id);
        let title = match (&run, older) {
            (Some(run), _) => run.title.clone(),
            (None, Some(at)) => {
                let topic = evolutions[at]["topic"].as_str().filter(|topic| !topic.is_empty());
                topic.unwrap_or("General teaching policy").to_owned()
            }
            _ => "An attempt to teach better".to_owned(),
        };
        let back = icon_button("back", Glyph::Left, "Back to how Keating teaches").on_click(|_, window, cx| {
            leave(Place::new(SCREEN.path, TEACHING), window, cx);
        });
        let page = parts::page(&format!("{TEACHING}/{}", self.id), &self.desk, cx).child(
            div().flex().items_center().gap(rem(0.3)).child(back).child(heading(2, title, cx).flex_1().min_w_0()),
        );
        let is_read = self.desk.read(cx).tried.is_some();
        let page = page.children(trouble(self.desk.read(cx), cx));
        let page = match (parts::not_read(&self.desk, cx), run, older) {
            (Some(waiting), ..) => page.child(waiting),
            (None, Some(run), _) => page.children(self.run(&run, cx)),
            (None, None, Some(at)) => {
                let before = at.checked_sub(1).map(|before| evolutions[before].clone());
                page.children(self.older(&evolutions[at].clone(), before.as_ref(), cx))
            }
            (None, None, None) if !is_read => page.child(loading_block("Loading what was tried", cx)),
            _ => page.child(empty("This run is not here").sentence("It may have been made on another computer.")),
        };
        div().size_full().flex().flex_col().child(parts::head(TEACHING, cx)).child(page)
    }
}
