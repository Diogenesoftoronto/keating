//! Activities that a learner takes in hand: they put things in order, build a machine, or solve an equation.
//!
//! What can be done and what the tutor hears is decided in [`keating_contracts::interactive`]. Here a [`Desk`] holds
//! what all kinds have in common, and each kind draws its own stage in a module of its own.

mod art;
mod desk;
mod fitted;
mod hold;
pub mod outline;
pub mod pen;
mod sort_board;
mod state_machine;

use gpui::{AppContext as _, Context};
use keating_contracts::{
    document::interactive::{Interactive, InteractiveKind},
    interactive::{sort_board::SortBoard, state_machine::StateMachine},
};

use crate::{Activity, Known, Part};
use desk::{Desk, Kind, Misfit};

/// The view of an activity. One with settings that cannot be read says so.
pub(crate) fn part(activity: &Interactive, known: &Known, cx: &mut Context<Activity>) -> Part {
    match activity.kind {
        InteractiveKind::SortBoard => {
            let board = SortBoard::read(&activity.config).map(sort_board::Board::new);
            desk(activity, board, known, cx)
        }
        InteractiveKind::StateMachine => {
            let machine = StateMachine::read(&activity.config);
            let machine = machine.map(|machine| state_machine::Machine::new(machine, cx));
            desk(activity, machine, known, cx)
        }
        _ => Part::Still,
    }
}

fn desk<K: Kind>(activity: &Interactive, kind: Option<K>, known: &Known, cx: &mut Context<Activity>) -> Part {
    match kind {
        Some(kind) => Part::live(cx.new(|cx| Desk::new(activity, kind, known, cx)), cx),
        None => Part::looked_at(cx.new(|_| Misfit(activity.kind.not_shown()))),
    }
}
