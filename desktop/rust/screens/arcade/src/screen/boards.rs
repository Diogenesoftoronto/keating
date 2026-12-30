//! Each choice is a single focusable control, including its question and the whole answer.

use gpui::{AnyElement, Context, Div, ElementId, base, div, prelude::*};
use keating_kit::{ActiveLook as _, Dress as _, button, eyebrow, heading, hint, meter, rem, words};

use super::{
    Arcade, panel,
    round::{Board, Move, Round, target},
    row, stack,
};
use crate::rules::{
    bookmoth::{Bookmoth, Tool},
    content::{Format, text_key},
    misprint::{self, Mark, Misprint},
    trace::{self, Follows, Trace},
};

fn choice(
    id: impl Into<ElementId>,
    label: impl Into<String>,
    text: &str,
    action: Move,
    enabled: bool,
    cx: &Context<Arcade>,
) -> AnyElement {
    let label = label.into();
    let of = cx.colours();
    base::Button::new(id)
        .accessibility_label(format!("{label} {text}"))
        .disabled(!enabled)
        .flex()
        .w_full()
        .min_h(rem(1.55))
        .items_center()
        .px(rem(0.5))
        .py(rem(0.25))
        .gap(rem(0.52))
        .bg(if enabled { of.card } else { of.paper_deep })
        .framed(if enabled { of.line_strong } else { of.line })
        .when(enabled, |this| this.cursor_pointer().hover(|style| style.bg(of.wash)))
        .focus_visible(|style| style.focus_line(cx))
        .child(div().flex_none().mono(0.52, cx).text_color(of.green_deep).child(label))
        .child(div().flex_1().min_w_0().child(text.to_owned()))
        .on_click(cx.listener(move |this, _, _, cx| this.act(action, cx)))
        .into_any_element()
}

fn advance(label: &'static str, cx: &Context<Arcade>) -> Div {
    row().child(button("next", label).accent().on_click(cx.listener(|this, _, _, cx| this.act(Move::Next, cx))))
}

impl Arcade {
    pub(super) fn board(&self, round: &Round, cx: &Context<Self>) -> Div {
        let (id, hud, resource) = round.hud();
        let scoreboard = format!(
            "{} / {} {resource}  ·  {} points  ·  Streak {}  ·  Level {}",
            hud.lives, hud.max_lives, hud.score, hud.combo, hud.level
        );
        let end = button("end", "End round").small().line().on_click(cx.listener(|this, _, _, cx| this.finish(cx)));
        let title = format!("{}  ·  {} / {}", id.info().name, hud.round, hud.rounds);
        let controls = match &round.board {
            Board::Wire(game) => circuit(game, cx),
            Board::Press(game) => press(game, cx),
            Board::Book(game, selected) => book(game, *selected, cx),
        };
        stack()
            .child(row().justify_between().child(heading(1, title, cx)).child(end))
            .child(eyebrow(scoreboard, cx))
            .child(controls)
    }
}

fn circuit(game: &Trace, cx: &Context<Arcade>) -> Div {
    let path = &game.circuit;
    let mut board = panel(cx)
        .child(heading(2, path.prompt().to_owned(), cx))
        .child(hint(if path.back { "Work backwards through the steps." } else { "Connect the steps in order." }, cx))
        .child(div().flex().child(meter(
            "Steps wired",
            game.wired.len() as f32,
            path.steps.len() as f32,
            cx.colours().green,
            cx,
        )));
    for (i, &id) in game.wired.iter().enumerate() {
        let line = format!("{}   {}", path.place(i), path.text_of(id));
        board = board.child(words(line).text_color(cx.colours().green_deep));
    }
    if game.phase != trace::Phase::Play {
        return board.child(advance(
            match game.follows() {
                Follows::Next => "Next circuit",
                Follows::Again => "Retry missed circuit",
                Follows::End => "See results",
            },
            cx,
        ));
    }
    board = board.child(eyebrow(format!("Choose step {} · Leave out decoys", path.place(game.wired.len())), cx));
    for node in &path.nodes {
        if !game.wired.contains(&node.id) {
            let available = !game.tried.contains(&node.id);
            let label = if !available {
                "Tried"
            } else if game.hint == Some(node.id) {
                "Hint"
            } else {
                "Wire"
            };
            board = board.child(choice(("node", node.id), label, &node.text, Move::Wire(node.id), available, cx));
        }
    }
    board
}

fn statement(lead: Option<&str>, text: &str) -> String {
    match lead {
        Some(lead) => format!("{lead}  {text}"),
        None => text.to_owned(),
    }
}

fn press(game: &Misprint, cx: &Context<Arcade>) -> Div {
    let mut board = panel(cx);
    if game.phase == misprint::Phase::Edition {
        let feed =
            button("roll", "Roll paper").accent().on_click(cx.listener(|this, _, _, cx| this.act(Move::Feed, cx)));
        board = board
            .child(heading(2, "Strike the false lines", cx))
            .child(words("Leave the true ones alone. Roll to print another line or send the oldest one to press."))
            .child(row().child(feed).child(hint(format!("{} left to print", game.left), cx)));
        for line in &game.paper {
            let print = &game.prints[line.print];
            let (label, text) = match line.mark {
                Mark::Open => ("Strike", &line.text),
                Mark::Struck => ("Corrected", &print.right),
                Mark::Stet => ("True", &line.text),
            };
            let line_text = statement(print.lead.as_deref(), text);
            board = board.child(choice(
                ("line", line.key),
                label,
                &line_text,
                Move::Strike(line.key),
                line.mark == Mark::Open,
                cx,
            ));
        }
        return board;
    }
    if let Some(proof) = &game.proof {
        let done = game.phase == misprint::Phase::Proved;
        board = board
            .child(heading(2, proof.prompt.clone(), cx))
            .child(eyebrow(if done { "Corrected proof" } else { "Find the one faulty line" }, cx))
            .when(proof.format == Format::Code, |this| this.mono(0.57, cx));
        for (i, line) in proof.lines.iter().enumerate() {
            let corrected = done && proof.wrong == i;
            let text = statement(line.lead.as_deref(), if corrected { &proof.fix } else { &line.text });
            let number = proof.first_line.unwrap_or(1) as usize + i;
            let label = if corrected { format!("Fix {number}") } else { format!("Line {number}") };
            let enabled = !done && !game.tried.contains(&i) && !line.text.trim().is_empty();
            board = board.child(choice(("proof", i), label, &text, Move::Mark(i), enabled, cx));
        }
        if !done {
            return board;
        }
    } else {
        board = board
            .child(heading(2, "Edition printed", cx))
            .child(words(format!("{} caught and {} missed so far.", game.caught, game.missed)));
    }
    board.child(advance(if game.index + 1 == game.sheets.len() { "See results" } else { "Next sheet" }, cx))
}

fn book(game: &Bookmoth, selected: Option<usize>, cx: &Context<Arcade>) -> Div {
    let Some(target) = target(game, selected) else { return stack() };
    let stats = format!("{} dust left  ·  {} sparks", game.dust, game.sparks);
    let mut board = panel(cx)
        .child(row().justify_between().child(heading(2, "Mend the book", cx)).child(eyebrow(stats, cx)))
        .child(div().flex().child(meter("Dust left", game.dust as f32, game.max_dust as f32, cx.colours().green, cx)))
        .child(hint("Choose a bite, then its matching slip. Clear the dust before the moth eats every page.", cx));
    for bite in &game.bites {
        let selected = bite.key == target.key;
        let turns = if bite.lands == 1 { "1 turn".to_owned() } else { format!("{} turns", bite.lands) };
        let label = format!("{} · {turns}", if selected { "Selected" } else { "Choose" });
        board =
            board.child(choice(("bite", bite.key), label, &game.card(bite).cue, Move::Select(bite.key), !selected, cx));
    }
    let sure = button("sure", if game.sure { "Cancel double" } else { "I’m sure" })
        .small()
        .on_click(cx.listener(|this, _, _, cx| this.act(Move::Sure, cx)));
    board = board.child(row().child(sure).child(hint("Double dust for a match, lose a page for a miss.", cx)));
    for slip in &game.hand {
        let available = !target.tried.contains(&text_key(&slip.text));
        let label = if available { "Mend" } else { "Tried" };
        board =
            board.child(choice(("slip", slip.key), label, &slip.text, Move::Mend(slip.key, target.key), available, cx));
    }
    let mut tools = row();
    for tool in Tool::ALL {
        let (name, use_for) = match tool {
            Tool::Lamp => ("Lamp", "remove decoys"),
            Tool::Smoke => ("Smoke", "add a turn"),
            Tool::Tape => ("Tape", "mend two pages"),
        };
        tools = tools.child(
            button(name, format!("{name} · {} · {use_for}", tool.cost()))
                .small()
                .line()
                .disabled(!game.can_use(tool))
                .on_click(cx.listener(move |this, _, _, cx| this.act(Move::Use(tool), cx))),
        );
    }
    board.child(eyebrow("Spend sparks", cx)).child(tools)
}
