//! Controls shared by the keyboard, pointer and tests. The press and pulse wait for a move.

#[cfg(test)]
mod tests;

use std::{rc::Rc, time::Instant};

use crate::rules::{
    bookmoth::{self, Bite, Bookmoth, Tool},
    content::Content,
    misprint::{self, Misprint},
    session::{GameId, Hud, Summary},
    trace::{self, Trace},
};

pub(super) enum Board {
    Wire(Trace),
    Press(Misprint),
    Book(Bookmoth, Option<usize>),
}

#[derive(Clone, Copy)]
pub(super) enum Move {
    Wire(usize),
    Strike(usize),
    Feed,
    Mark(usize),
    Next,
    Select(usize),
    Mend(usize, usize),
    Sure,
    Use(Tool),
}

pub(super) struct Round {
    pub board: Board,
    started: Instant,
    moved: Instant,
}

pub(super) fn target(game: &Bookmoth, selected: Option<usize>) -> Option<&Bite> {
    game.bites
        .iter()
        .find(|bite| Some(bite.key) == selected)
        .or_else(|| game.bites.iter().min_by_key(|bite| bite.lands))
}

impl Round {
    pub fn new(game: GameId, content: Rc<Content>, seed: u32) -> Option<Self> {
        let board = match game {
            GameId::Trace => Board::Wire(Trace::new(content, seed, 2, false)?),
            GameId::Misprint => Board::Press(Misprint::new(content, seed, 2, false)?),
            GameId::Bookmoth => Board::Book(Bookmoth::new(content, seed, 2)?, None),
        };
        let started = Instant::now();
        Some(Self { board, started, moved: started })
    }

    pub fn hud(&self) -> (GameId, Hud, &'static str) {
        match &self.board {
            Board::Wire(game) => (GameId::Trace, game.hud(), "fuses"),
            Board::Press(game) => (GameId::Misprint, game.hud(), "ink"),
            Board::Book(game, _) => (GameId::Bookmoth, game.hud(), "pages"),
        }
    }

    pub fn done(&self) -> bool {
        match &self.board {
            Board::Wire(game) => game.phase == trace::Phase::Done,
            Board::Press(game) => game.phase == misprint::Phase::Done,
            Board::Book(game, _) => game.is_done,
        }
    }

    pub fn summary(&self) -> Summary {
        let quit = !self.done();
        match &self.board {
            Board::Wire(game) => game.summary(quit),
            Board::Press(game) => game.summary(quit),
            Board::Book(game, _) => game.summary(self.started.elapsed().as_secs_f64() * 1000.0, quit),
        }
    }

    /// What to play and announce. Ignore a second click that no longer belongs to the board.
    pub fn act(&mut self, action: Move) -> Option<(&'static str, String)> {
        let now = Instant::now();
        let ms = (now - self.moved).as_secs_f64() * 1000.0;
        self.moved = now;
        match &mut self.board {
            Board::Wire(game) => game.advance(ms),
            Board::Press(game) => game.advance(ms),
            Board::Book(..) => {}
        }
        let result = match (&mut self.board, action) {
            (Board::Wire(game), Move::Wire(id)) => {
                if !game.pick(id) {
                    return None;
                }
                match game.phase {
                    trace::Phase::Lit => ("arcade.trace.lamp", "Lamp lit! Read the connected steps below.".into()),
                    trace::Phase::Dark => ("arcade.trace.fuse", "Out of fuses. Here is the complete circuit.".into()),
                    _ if game.tried.contains(&id) => {
                        ("arcade.trace.fuse", "That step doesn’t fit here. Try another.".into())
                    }
                    _ => ("arcade.trace.wire", format!("Connected step {}.", game.circuit.place(game.wired.len() - 1))),
                }
            }
            (Board::Wire(game), Move::Next) => {
                game.go_on();
                ("arcade.move", String::new())
            }
            (Board::Press(game), Move::Strike(key)) => {
                if !game.strike(key) {
                    return None;
                }
                if game.events.iter().any(|e| matches!(e, misprint::Event::Strike { .. })) {
                    ("arcade.misprint.correct", "Misprint caught. The corrected line is marked below.".into())
                } else {
                    ("arcade.misprint.wrong", "That line was right. One drop of ink lost.".into())
                }
            }
            (Board::Press(game), Move::Feed) => {
                if !game.feed() {
                    return None;
                }
                let slip = game.events.iter().find_map(|event| match event {
                    misprint::Event::Slip { line, .. } => Some(&game.prints[line.print]),
                    _ => None,
                });
                if let Some(print) = slip {
                    let lead = print.lead.as_deref().unwrap_or_default();
                    ("arcade.misprint.wrong", format!("Missed one. The correct line reads “{lead} {}”.", print.right))
                } else {
                    ("arcade.misprint.move", String::new())
                }
            }
            (Board::Press(game), Move::Mark(line)) => {
                if !game.mark(line) {
                    return None;
                }
                if game.events.iter().any(|e| matches!(e, misprint::Event::Found { .. })) {
                    ("arcade.misprint.correct", "You found the faulty line.".into())
                } else {
                    ("arcade.misprint.wrong", "That line was right.".into())
                }
            }
            (Board::Press(game), Move::Next) => {
                game.go_on();
                ("arcade.misprint.stamp", String::new())
            }
            (Board::Book(game, selected), Move::Select(key)) => {
                let bite = game.bites.iter().find(|bite| bite.key == key)?;
                *selected = Some(key);
                ("arcade.bookmoth.select", format!("Choose a slip for “{}”.", game.card(bite).cue))
            }
            (Board::Book(game, selected), Move::Mend(slip, bite)) => {
                if !game.play(slip, bite) {
                    return None;
                }
                let mut feedback = if let Some(bookmoth::Event::Mend { dust, .. }) = game.events.first() {
                    *selected = None;
                    ("arcade.bookmoth.correct", format!("Mended! {dust} dust removed."))
                } else {
                    ("arcade.bookmoth.wrong", "That slip didn’t fit. The moth moved closer.".to_owned())
                };
                for event in &game.events {
                    if let bookmoth::Event::Land { bite, .. } = event {
                        let card = game.card(bite);
                        feedback.1.push_str(&format!(" The moth ate “{}” — {}.", card.cue, card.answer));
                    }
                }
                feedback
            }
            (Board::Book(game, _), Move::Sure) => {
                game.call();
                (
                    "arcade.bookmoth.select",
                    if game.sure { "Double dust or lose a page." } else { "Normal stakes." }.into(),
                )
            }
            (Board::Book(game, _), Move::Use(tool)) => {
                if !game.use_tool(tool) {
                    return None;
                }
                match tool {
                    Tool::Lamp => ("arcade.bookmoth.lamp", "The lamp removed decoys.".into()),
                    Tool::Smoke => ("arcade.bookmoth.smoke", "Every bite waits an extra turn.".into()),
                    Tool::Tape => ("arcade.bookmoth.tape", "Tape repaired your book.".into()),
                }
            }
            _ => return None,
        };
        Some(result)
    }
}
