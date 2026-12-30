//! The tutors that run on this computer.

use gpui::{AnyView, App, Context, Entity, IntoElement, Render, Window, prelude::*};
use keating_contracts::model::Model;
use keating_frame::{
    models,
    offline::{OfflineTutors, UseTutor},
};
use keating_kit::{Status, rem};

use crate::{parts::landing, rows::status};

struct OfflinePage(Entity<OfflineTutors>);

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    cx.new(|cx| {
        let tutors = cx.new(|cx| OfflineTutors::new(None, use_it, cx));
        cx.subscribe(&tutors, |_, _, UseTutor(model), cx| models::set_standard(Some(model), cx)).detach();
        OfflinePage(tutors)
    })
    .into()
}

/// The tutor for this computer that new lessons begin with.
fn teaches(cx: &App) -> Option<Model> {
    models::chosen(cx).map(|(model, _)| model).filter(|model| model.provider() == keating_tutor::offline::ID)
}

fn use_it(model: &Model, cx: &App) -> Option<&'static str> {
    (teaches(cx).as_ref() != Some(model)).then_some("Use it in new lessons")
}

impl Render for OfflinePage {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let teaches = teaches(cx).map(|model| format!("New lessons begin with {}.", model.name()));
        landing("offline-tutor", cx)
            .flex()
            .flex_col()
            .gap(rem(0.6))
            .child(self.0.clone())
            .children(teaches.map(|teaches| status(Status::Good, teaches, cx)))
    }
}
