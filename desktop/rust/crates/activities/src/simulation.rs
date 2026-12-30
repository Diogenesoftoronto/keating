//! A model that answers at once. The learner changes its settings, sees what that does, and shows the tutor what they
//! found. Their settings are there again on another day.

use std::{rc::Rc, sync::Arc};

use gpui::{Context, EventEmitter, IntoElement, Render, Window, div, prelude::*, relative};
use keating_contracts::{
    activity::{
        Deed,
        simulation::{self, SimulationRun, compact, exact},
    },
    document::{
        Simulation,
        simulation::{Parameter, Readout},
    },
    json,
};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Glyph, alarm, button, choice, dress, hint, icon_button, named, rem,
    select, still_prose,
};

use crate::{
    Act, Known, Working, frame,
    memory::{Memory, Remembers},
    parts::{fact, part_title},
    plot::{Axis, Plot},
    ruler::ruler,
    table::table,
};

pub(crate) struct SimulationView {
    node: String,
    run: SimulationRun,
    is_open: bool,
    /// What the tutor has, maybe since another day.
    shared: Option<Deed>,
    sending: Sending,
    memory: Memory,
}

/// What became of the last share from here.
#[derive(PartialEq)]
enum Sending {
    /// Nothing was shared since the last change.
    Not,
    /// Nobody has kept it yet.
    Waiting(Box<Deed>),
    Refused,
    Sent,
}

impl EventEmitter<Act> for SimulationView {}

fn shared(node: &str, known: &Known) -> Option<Deed> {
    let receipt = known.work.done(node, |deed| matches!(deed, Deed::ShareSimulation(_)))?;
    Some(receipt.action.deed.clone())
}

impl Working for SimulationView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        self.is_open = known.is_open();
        self.shared = shared(&self.node, known);
        if let Sending::Waiting(deed) = &self.sending {
            self.sending = if self.shared.as_ref() == Some(&**deed) { Sending::Sent } else { Sending::Refused };
        }
        cx.notify();
    }
}

impl Remembers for SimulationView {
    fn memory(&mut self) -> &mut Memory {
        &mut self.memory
    }

    fn written(&self) -> String {
        json::text(&self.run.json())
    }

    fn resume(&mut self, saved: &str) {
        self.run = SimulationRun::resume(self.run.simulation().clone(), saved);
    }
}

/// A name with its unit: `Speed (m/s)`.
fn with_unit(label: &str, unit: Option<&str>) -> String {
    match unit {
        Some(unit) if !unit.is_empty() => format!("{label} ({unit})"),
        _ => label.to_owned(),
    }
}

fn parameter_name(parameter: &Parameter) -> String {
    with_unit(&parameter.label, parameter.unit.as_deref())
}

fn readout_name(readout: &Readout) -> String {
    with_unit(&readout.label, readout.unit.as_deref())
}

/// Writes a setting with its unit.
fn setting(parameter: &Parameter) -> impl Fn(f64) -> String + 'static {
    let (digits, unit) = (parameter.digits(), parameter.unit.clone());
    move |value| compact(Some(value), digits, unit.as_deref())
}

impl SimulationView {
    pub(crate) fn new(simulation: Simulation, known: &Known, cx: &mut Context<Self>) -> Self {
        let mut view = Self {
            is_open: known.is_open(),
            shared: shared(&simulation.id, known),
            sending: Sending::Not,
            memory: Memory::new(simulation::key(&known.work.document.id, &simulation.id)),
            node: simulation.id.clone(),
            run: SimulationRun::new(Arc::new(simulation)),
        };
        view.recall(cx);
        view
    }

    fn change(&mut self, change: impl FnOnce(&mut SimulationRun), cx: &mut Context<Self>) {
        let before = self.run.clone();
        change(&mut self.run);
        if self.run != before {
            self.sending = Sending::Not;
            self.remember(cx);
            cx.notify();
        }
    }

    fn share(&mut self, cx: &mut Context<Self>) {
        let deed = Deed::ShareSimulation(self.run.share());
        self.sending = Sending::Waiting(Box::new(deed.clone()));
        cx.emit(Act { node: self.node.clone(), deed, sentence: self.run.sentence() });
        cx.notify();
    }

    fn is_shared(&self) -> bool {
        self.shared.as_ref().is_some_and(|deed| self.run.is_shared(deed))
    }

    /// What is with the tutor, for the foot.
    fn standing(&self) -> &'static str {
        match self.sending {
            Sending::Refused => "Not shared yet. Your settings are kept here; try again.",
            Sending::Sent => "Sent. Your tutor will respond to these settings.",
            _ if self.is_shared() => "These settings are with your tutor.",
            _ if self.shared.is_some() => "Changed since you last shared.",
            _ => "Sends your settings and readouts to your tutor.",
        }
    }

    /// Which setting to vary, and which readout to watch.
    fn pickers(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let simulation = self.run.simulation();
        let (across, up) = self.run.shown();
        let picker =
            |title: &'static str, id, name, labels: Vec<String>, value, show: fn(&mut SimulationRun, usize)| {
                let view = cx.entity();
                let choices = labels.into_iter().enumerate().map(|(place, label)| choice(place, label));
                let select = select(id, name, choices, value, move |place, _, cx| {
                    view.update(cx, |view, cx| view.change(|run| show(run, place), cx));
                });
                div().flex_1().min_w(rem(9.0)).flex().flex_col().gap(rem(0.08)).child(fact(title, cx)).child(select)
            };
        let parameters = simulation.parameters.iter().map(parameter_name).collect();
        let readouts = simulation.readouts.iter().map(readout_name).collect();
        div()
            .flex()
            .flex_wrap()
            .gap_x(rem(0.48))
            .gap_y(rem(0.3))
            .child(picker("Vary", "vary", "Graph horizontal axis", parameters, across, |run, place| {
                run.show(place, run.shown().1);
            }))
            .child(picker("Watch", "watch", "Graph output", readouts, up, |run, place| {
                run.show(run.shown().0, place);
            }))
    }

    fn plot(&self, curve: &[(f64, Option<f64>)]) -> Plot {
        let (parameter, readout, (place, watched)) = (self.run.parameter(), self.run.readout(), self.run.shown());
        let (digits, unit) = (readout.precision.unwrap_or(2) as usize, readout.unit.clone());
        let end = |value| compact(Some(value), parameter.digits(), None).into();
        Plot {
            id: "plot".into(),
            label: readout.label.clone().into(),
            across: Axis { name: parameter_name(parameter).into(), format: Rc::new(setting(parameter)) },
            up: Axis {
                name: readout_name(readout).into(),
                format: Rc::new(move |value| compact(Some(value), digits, unit.as_deref())),
            },
            range: [parameter.min, parameter.max],
            ends: [end(parameter.min), end(parameter.max)],
            points: curve.iter().filter_map(|(x, y)| Some([*x, (*y)?])).collect(),
            now: self.run.value(watched).map(|value| [self.run.values()[place], value]),
        }
    }

    fn controls(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let simulation = self.run.simulation();
        let rulers = simulation.parameters.iter().zip(self.run.values()).enumerate().map(|(place, (one, value))| {
            let view = cx.entity();
            let ruler = ruler(("setting", place), parameter_name(one), one.scale(), *value, move |value, _, cx| {
                view.update(cx, |view, cx| view.change(|run| run.set(place, value), cx));
            });
            let ruler = ruler.start(one.value).format(setting(one)).disabled(!self.is_open);
            div().flex_1().min_w(rem(7.5)).child(ruler)
        });
        div().flex().flex_wrap().gap_x(rem(0.87)).gap_y(rem(0.5)).children(rulers.collect::<Vec<_>>())
    }

    fn readouts(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let readouts = self.run.simulation().readouts.iter().enumerate().map(|(place, readout)| {
            let value = self.run.value(place);
            let unit = match readout.unit.as_deref().filter(|unit| value.is_some() && !unit.is_empty()) {
                Some("%") => "%".to_owned(),
                Some(unit) => format!(" {unit}"),
                None => String::new(),
            };
            let words = exact(value, readout.precision) + &unit;
            named(("readout", place), gpui::Role::Label, format!("{} {words}", readout.label))
                .min_w_0()
                .child(fact(readout.label.clone(), cx).line_height(relative(1.4)))
                .child(div().mono(0.9, cx).font_weight(dress::BOLD).line_height(relative(1.15)).child(words))
        });
        div().flex().flex_wrap().gap_x(rem(1.15)).gap_y(rem(0.4)).children(readouts.collect::<Vec<_>>())
    }
}

/// A part of the frame below another one.
fn section(cx: &Context<SimulationView>) -> gpui::Div {
    div().flex().flex_col().gap(rem(0.34)).pt(rem(0.42)).border_t_1().border_color(cx.colours().line_soft)
}

impl Render for SimulationView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let simulation = self.run.simulation().clone();
        let curve = self.run.curve();
        let small = |words: &'static str, cx: &Context<Self>| hint(words, cx).text_color(cx.colours().ink_soft);
        let brief = simulation
            .brief
            .clone()
            .filter(|brief| !brief.trim().is_empty())
            .map(|brief| still_prose("brief", brief, cx).max_w(rem(22.3)).ui(0.6, cx).line_height(relative(1.5)));
        let has_several = simulation.parameters.len() > 1;
        let caption = if has_several {
            "Other controls stay at their current settings."
        } else {
            "Each dot is a sampled setting."
        };
        let has_gaps = curve.iter().any(|(_, value)| value.is_none());
        let gaps = has_gaps.then(|| small("Undefined values are omitted.", cx));

        let (parameter, readout) = (self.run.parameter().clone(), self.run.readout().clone());
        let current = self.run.values()[self.run.shown().0];
        let names = [parameter_name(&parameter), readout_name(&readout)];
        let rows = || {
            let row = |(x, y): &(f64, Option<f64>)| {
                let now = if *x == current { " (now)" } else { "" };
                let digits = parameter.digits() as u64;
                let value = y.map_or_else(|| "No value".to_owned(), |y| exact(Some(y), readout.precision));
                [exact(Some(*x), Some(digits)) + now, value]
            };
            curve.iter().map(row).collect()
        };
        let about = format!("{} as {} changes. {caption}", names[1], names[0]);
        let table = table("table", about, names, rows, window, cx);

        let is_shared = self.is_shared();
        let is_ready = self.is_open && !is_shared && !matches!(self.sending, Sending::Waiting(_));
        let share = button("share", if is_shared { "Shared with your tutor" } else { "Share what I found" })
            .small()
            .primary()
            .glyph(if is_shared { Glyph::Check } else { Glyph::Send })
            .disabled(!is_ready)
            .on_click(cx.listener(|view, _, _, cx| view.share(cx)));
        let reset = icon_button("reset", Glyph::Undo, "Reset simulation")
            .small()
            .disabled(!self.is_open || !self.run.is_changed())
            .on_click(cx.listener(|view, _, _, cx| {
                view.change(|run| *run = SimulationRun::new(run.simulation().clone()), cx);
            }));
        let standing = self.standing();
        let standing = named(standing, gpui::Role::Status, standing)
            .flex_1()
            .min_w(rem(8.0))
            .mono(0.5, cx)
            .text_color(cx.colours().ink_soft)
            .child(standing);
        let is_news = matches!(self.sending, Sending::Refused | Sending::Sent);
        let standing = if is_news { standing.aloud().into_any_element() } else { standing.into_any_element() };
        frame(Glyph::Signal, "Simulation")
            .title(simulation.title.clone())
            .tool(reset)
            .children(brief)
            .child(self.pickers(cx))
            .child(self.plot(&curve))
            .children(gaps)
            .child(
                section(cx)
                    .border_t_0()
                    .pt_0()
                    .child(part_title(Glyph::Compass, "Controls", Some("drag or type a value".to_owned()), cx))
                    .children(has_several.then(|| small(caption, cx)))
                    .child(self.controls(cx)),
            )
            .child(section(cx).child(part_title(Glyph::Trend, "Readouts", None, cx)).child(self.readouts(cx)))
            .children(self.memory.trouble.clone().map(|trouble| alarm(trouble, cx)))
            .child(table)
            .footer(standing)
            .footer(share)
    }
}
