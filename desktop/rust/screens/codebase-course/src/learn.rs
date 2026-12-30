//! What a learner did in the course or in practice goes into two records: the one of this codebase, by the web app's
//! rules, and the history that the rest of Keating reads.

use std::{collections::HashMap, sync::Arc};

use gpui::{App, Entity, Global, Task};
use keating_contracts::learning::cards::{Card as Kept, Deck, Sides};
use keating_core::failure::{Failure, Result, told};
use keating_frame::{ActiveKeating as _, work_to_the_end};
use keating_screen_codebases::Study;
use keating_store::learning::{DECKS, Desk, Quiz};
use serde::Deserialize as _;
use serde_json::Value;

use crate::data::{Card, DeckOf, Learnt, Records};

/// Does the deed, and gives back what came of it. What is written is written whether or not anybody still waits.
pub(crate) fn learn(study: &Entity<Study>, deed: Value, cx: &mut App) -> Task<Result<Learnt>> {
    let learning = study.read(cx).learn::<Learnt>(deed, cx);
    let (done, doing) = tokio::sync::oneshot::channel();
    cx.spawn(async move |cx| {
        let mut learnt = learning.await;
        if let Ok(learnt) = &mut learnt {
            let records = std::mem::take(&mut learnt.records);
            cx.update(|cx| remember(records, cx));
        }
        done.send(learnt).ok();
    })
    .detach();
    cx.background_executor().spawn(async move { doing.await.unwrap_or_else(|_| Err(told("Keating is closing."))) })
}

/// Adds an answer or a result to the learner's history. The course keeps its own record, so nothing is lost here when
/// that fails.
fn remember(records: Records, cx: &mut App) {
    let Records { check, quiz } = records;
    if check.is_none() && quiz.is_none() {
        return;
    }
    let store = cx.keating().store.clone();
    work_to_the_end(
        async move {
            if let Some(check) = check
                && let Err(failure) = store.learning().save_check(check, None).await
            {
                eprintln!("keating: an answer about code was not added to the history: {failure}");
            }
            if let Some(quiz) = quiz {
                let quiz = Quiz {
                    id: None,
                    topic: Some(quiz.topic),
                    score: quiz.score,
                    partial_credit: Some(quiz.partial_credit_points),
                    questions: quiz.total_questions,
                    details: quiz.details,
                };
                if let Err(failure) = store.learning().save_quiz(quiz, None).await {
                    eprintln!("keating: a checkpoint was not added to the history: {failure}");
                }
            }
        },
        cx,
    )
    .detach();
}

/* Cards to keep */

/// Which cards of this repository are kept already.
pub(crate) fn kept(deck: &DeckOf, cx: &App) -> Task<Result<Vec<String>>> {
    let (store, slug) = (cx.keating().store.clone(), deck.slug.clone());
    keating_frame::work(
        async move {
            let decks = store.learning().decks().await?;
            let deck = decks.into_iter().find(|deck| deck.slug == slug);
            Ok(deck.into_iter().flat_map(|deck| deck.cards).map(|card| card.id).collect())
        },
        cx,
    )
}

/// Adds cards to that deck. One that is there already keeps its place in the schedule.
pub(crate) fn keep(deck: &DeckOf, cards: Arc<Vec<Card>>, cx: &App) -> Task<Result<()>> {
    let (store, name) = (cx.keating().store.clone(), deck.clone());
    work_to_the_end(
        async move {
            let add = |desk: &mut Desk| {
                let now = desk.now;
                let decks = desk.all(DECKS).into_iter().filter_map(|deck| Deck::deserialize(deck).ok());
                let mut deck = decks.into_iter().find(|deck| deck.slug == name.slug).unwrap_or_else(|| {
                    Deck::new(&desk.new_id(), &name.topic, &name.slug, &name.title, Vec::new(), now)
                });
                for card in cards.iter() {
                    let (front, back) = (card.front.clone(), card.back.clone());
                    match deck.cards.iter_mut().find(|kept| kept.id == card.id) {
                        Some(kept) => (kept.front, kept.back, kept.updated_at) = (front, back, now),
                        None => {
                            let tags = Some(vec!["codebase".to_owned()]);
                            deck.cards.push(Kept::new(&card.id, Sides { front, back, tags }, now));
                        }
                    }
                }
                deck.updated_at = now;
                desk.put(DECKS, serde_json::to_value(deck).map_err(Failure::hidden)?);
                Ok(())
            };
            store.learning().change(&[DECKS], add).await
        },
        cx,
    )
}

/* Words that are still being written */

/// An explanation that is half written is there again when the learner comes back to it, until the app closes.
#[derive(Default)]
struct Drafts(HashMap<String, String>);

impl Global for Drafts {}

pub(crate) fn draft(key: &str, cx: &App) -> String {
    cx.try_global::<Drafts>().and_then(|drafts| drafts.0.get(key)).cloned().unwrap_or_default()
}

pub(crate) fn set_draft(key: &str, words: &str, cx: &mut App) {
    let drafts = cx.default_global::<Drafts>();
    if words.is_empty() {
        drafts.0.remove(key);
    } else {
        drafts.0.insert(key.to_owned(), words.to_owned());
    }
}
