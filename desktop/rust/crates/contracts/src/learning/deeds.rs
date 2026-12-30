//! What a deed in a lesson leaves in the learner's records: answers, goals,
//! plans and notes, cards. The Rust version of `materializeCanonicalOpenUiAction`
//! in `web/src/keating/storage.ts`.

use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    CARD_REVIEWS, DECKS, GOALS, LESSON_PLANS, QUESTION_CHECKS,
    cards::{self, Card, Sides},
    goals,
};
use crate::{
    activity::{Deed, Receipt, Submitted},
    document::{Document, Node, Resource, plan},
    json::number,
    question::{Answer, Question, Row, Verdict},
    srs::Rating,
    text::trim,
    time,
};

/// The records that a deed changes, each with its kind. `saved` looks up what
/// is there under a kind and a name. Many deeds leave no record: the receipt
/// says everything about them. Nothing when the deed does not fit the document.
///
/// An answer is evidence and gets its grade here. A credit that the screen
/// claims for it is not looked at.
pub fn records(
    source: &Document,
    receipt: &Receipt,
    session: Option<&str>,
    saved: impl Fn(&str, &str) -> Option<Value>,
) -> Option<Vec<(&'static str, Value)>> {
    let action = &receipt.action;
    if !action.fits(source) {
        return None;
    }
    let deed = Taking { source, session, now: time::parse(&receipt.created_at)? };
    let node = source.nodes.iter().find(|node| {
        node.id() == action.node_id
            || matches!(node, Node::Quiz(quiz) if quiz.questions.iter().any(|question| question.id == action.node_id))
    });
    Some(match (&action.deed, node) {
        (Deed::SubmitAnswer { .. } | Deed::ChooseOption { .. }, Some(node)) => {
            let question = match node {
                Node::Question(question) => question,
                node => node.questions().iter().find(|question| question.id == action.node_id)?,
            };
            let answer = action.deed.answer(question)?;
            let words = match &action.deed {
                Deed::SubmitAnswer { answer: Submitted::Texts(texts) } => texts.join("\n"),
                _ => words(&answer, question),
            };
            let topics = [source.title.as_ref(), question.header.as_ref()];
            let credit = question.first_credit(&answer);
            vec![(QUESTION_CHECKS, deed.check(&action.key, node, question, &topics, words, credit))]
        }
        (Deed::SubmitQuestionGroup { responses }, Some(node @ Node::QuestionGroup(group))) => {
            let check = |(response, question): (&crate::question::Response, &Question)| {
                let name = format!("{}:{}", action.key, question.id);
                let topics = [group.topic.as_ref(), question.header.as_ref(), source.title.as_ref()];
                let (words, credit) = (words(&response.answer, question), question.first_credit(&response.answer));
                (QUESTION_CHECKS, deed.check(&name, node, question, &topics, words, credit))
            };
            responses.iter().zip(&group.questions).map(check).collect()
        }
        (Deed::CompleteQuiz(result), Some(node @ Node::Quiz(quiz))) => {
            let check = |question: &Question| {
                let name = format!("{}:{}", action.key, question.id);
                let topics = [Some(&quiz.title), question.header.as_ref(), source.title.as_ref()];
                let answer = result.answers.iter().find(|answer| answer.question_id == question.id);
                let answer = answer.map(|answer| answer.answer.clone()).unwrap_or_default();
                let credit = if result.skipped_question_ids.contains(&question.id) {
                    Some(Verdict::Incorrect.credit())
                } else {
                    question.first_credit(&question.read_answer(&answer))
                };
                let mut check = deed.check(&name, node, question, &topics, answer, credit);
                check["quiz"] = json!({ "resultId": result.result_id, "questionId": question.id });
                (QUESTION_CHECKS, check)
            };
            quiz.questions.iter().map(check).collect()
        }
        (Deed::CompleteGoalStep { step_id }, Some(Node::Goal(goal))) => {
            let id = deed.name("goal", &goal.id);
            let mut goal = saved(GOALS, &id).unwrap_or_else(|| deed.goal(&id, goal));
            goals::advance(&mut goal, step_id, "done", deed.now);
            vec![(GOALS, goal)]
        }
        (Deed::CompletePlanItem { .. } | Deed::UpdateNotes { .. } | Deed::SaveArtifact, Some(_)) => {
            let after = Document::read(receipt.json()["result"]["resultingDocument"].clone())?;
            let id = deed.name("lesson-plan", "projection");
            let known = saved(LESSON_PLANS, &id).unwrap_or_default();
            let mut plan = json!({
                "id": id,
                "topic": deed.topic(&[after.title.as_ref()]),
                "createdAt": known.get("createdAt").cloned().unwrap_or_else(|| deed.now.into()),
                "updatedAt": deed.now,
                "content": lesson_plan(&after),
                "metadata": { "source": "openui", "documentId": after.id, "documentRevision": after.revision },
            });
            if let Some(session) = known["sessionId"].as_str().or(session) {
                plan["sessionId"] = session.into();
            }
            vec![(LESSON_PLANS, plan)]
        }
        (Deed::RateCard { card_id, rating }, Some(Node::Deck(node))) => {
            let rated = Rated { card: card_id, name: action.key.clone(), rating: *rating, shown: None };
            deed.reviews(node, saved, vec![rated])?
        }
        (Deed::CompleteDeck { ratings, .. }, Some(Node::Deck(node))) => {
            let rated = ratings.iter().map(|given| Rated {
                card: &given.card_id,
                name: format!("{}:{}", action.key, given.card_id),
                rating: given.rating,
                shown: Some((given.applied_interval_days, given.ease_after)),
            });
            deed.reviews(node, saved, rated.collect())?
        }
        _ => vec![],
    })
}

/// What the records of one deed have in common.
#[derive(Clone, Copy)]
struct Taking<'a> {
    source: &'a Document,
    session: Option<&'a str>,
    now: i64,
}

/// A card that the learner rated.
struct Rated<'a> {
    card: &'a str,
    /// The name of the review.
    name: String,
    rating: u8,
    /// The days and the ease that the screen gave the card, when it went through the whole deck by itself.
    shown: Option<(f64, f64)>,
}

impl Taking<'_> {
    /// The name of a record. It is the same however often the deed arrives.
    fn name(&self, kind: &str, name: &str) -> String {
        format!("openui:{kind}:{}:{name}", self.source.id)
    }

    /// The first of these that says something.
    fn topic(&self, topics: &[Option<&String>]) -> String {
        let topic = topics.iter().flatten().map(|topic| trim(topic)).find(|topic| !topic.is_empty());
        topic.map_or_else(|| format!("OpenUI {}", self.source.id), str::to_owned)
    }

    /// The answer to one question. Without a credit it waits for somebody who reads it.
    fn check(
        &self,
        name: &str,
        node: &Node,
        question: &Question,
        topics: &[Option<&String>],
        answer: String,
        credit: Option<f64>,
    ) -> Value {
        let mut check = json!({
            "id": self.name("question-check", name),
            "topic": self.topic(topics),
            "question": question.prompt,
            "answer": answer,
            "grading": if credit.is_some() { "auto" } else { "pending" },
        });
        if let Some(credit) = credit {
            check["score"] = number(credit);
        }
        check["createdAt"] = self.now.into();
        if let Some(session) = self.session {
            check["sessionId"] = session.into();
        }
        check["source"] =
            json!({ "documentId": self.source.id, "revision": self.source.revision, "nodeId": node.id() });
        check
    }

    /// The goal of a lesson as a record of its own.
    fn goal(&self, id: &str, goal: &plan::Goal) -> Value {
        let nodes = self.source.json()["nodes"].as_array().into_iter().flatten();
        let status = nodes.filter(|node| node["id"] == goal.id).map(|node| node["status"].clone()).next();
        let steps = goal.steps.iter().enumerate().map(|(order, step)| {
            json!({
                "id": step.id,
                "order": order,
                "title": step.title,
                "description": "",
                "kind": "milestone",
                "successCriteria": step.success_criteria,
                "status": step.status,
            })
        });
        let mut record = json!({
            "id": id,
            "title": goal.title,
            "description": goal.description.as_deref().unwrap_or_default(),
            "status": status,
            "steps": steps.collect::<Vec<_>>(),
            "createdAt": self.now,
            "updatedAt": self.now,
        });
        if let Some(session) = self.session {
            record["sessionId"] = session.into();
        }
        record
    }

    /// The deck of a lesson with these reviews. A card keeps the schedule that is saved for it.
    fn reviews(
        &self,
        node: &plan::Deck,
        saved: impl Fn(&str, &str) -> Option<Value>,
        rated: Vec<Rated>,
    ) -> Option<Vec<(&'static str, Value)>> {
        let id = self.name("deck", &node.id);
        let known = saved(DECKS, &id).and_then(|deck| cards::Deck::deserialize(deck).ok());
        let card = |card: &plan::Card| {
            let tags = Some(card.tags.clone()).filter(|tags| !tags.is_empty());
            let mut made =
                Card::new(&card.id, Sides { front: card.front.clone(), back: card.back.clone(), tags }, self.now);
            if let Some(known) = known.iter().flat_map(|deck| &deck.cards).find(|known| known.id == card.id) {
                (made.srs, made.created_at, made.updated_at) = (known.srs.clone(), known.created_at, known.updated_at);
            }
            made
        };
        let cards = node.cards.iter().map(card).collect();
        let slug = format!("openui-{}-{}", self.source.id, node.id);
        let mut deck = cards::Deck::new(&id, &node.topic, &slug, &node.title, cards, self.now);
        deck.session_id = self.session.map(str::to_owned);
        if let Some(known) = known {
            deck.created_at = known.created_at;
            deck.session_id = known.session_id.or(deck.session_id);
        }
        let mut records = Vec::new();
        for Rated { card, name, rating, shown } in rated {
            let rating = Rating::try_from(rating).ok()?;
            let schedule = &deck.cards.iter().find(|known| known.id == card)?.srs;
            let outcome = match shown {
                Some((days, ease)) => schedule.reported(rating, days, ease, self.now),
                None => schedule.review(rating, self.now),
            };
            let id = self.name("card-review", &name);
            records.push((CARD_REVIEWS, deck.take_review(card, &id, rating, &outcome, self.now, self.session)));
        }
        records.insert(0, (DECKS, json!(deck)));
        Some(records)
    }
}

/// An answer as somebody would write it down.
fn words(answer: &Answer, question: &Question) -> String {
    let label = |id: &String| {
        let choice = question.choices.iter().flatten().find(|choice| choice.id == *id);
        choice.map_or_else(|| id.clone(), |choice| choice.label.clone())
    };
    match answer {
        Answer::Text { answer } => answer.clone(),
        Answer::Choice { option_ids, text } => {
            let chosen = option_ids.iter().map(label).collect::<Vec<_>>().join(", ");
            let parts = [chosen.as_str(), trim(text.as_deref().unwrap_or_default())];
            parts.into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join("\n")
        }
        Answer::Blanks { answers } => answers.join("\n"),
        Answer::Rows { rows } => {
            let row = |Row { item, option_id, reason }: &Row| {
                let reason = reason.as_ref().filter(|reason| !reason.is_empty());
                let reason = reason.map(|reason| format!(" — {reason}")).unwrap_or_default();
                format!("{item}: {}{reason}", label(option_id))
            };
            rows.iter().map(row).collect::<Vec<_>>().join("\n")
        }
        Answer::Order { items } => {
            let line = |(place, item): (usize, &String)| format!("{}. {item}", place + 1);
            items.iter().enumerate().map(line).collect::<Vec<_>>().join("\n")
        }
    }
}

/// The plans, notes and materials of a lesson as one text.
fn lesson_plan(document: &Document) -> String {
    let title = document.title.as_deref().map(trim).filter(|title| !title.is_empty());
    let mut parts = vec![format!("# {}", title.unwrap_or("OpenUI learning record"))];
    for node in &document.nodes {
        match node {
            Node::StudyPlan(plan) => {
                let mut lines = vec![format!("## {}", plan.title.as_deref().unwrap_or("Study plan"))];
                if let Some(overview) = plan.overview.as_ref().filter(|overview| !overview.is_empty()) {
                    lines.extend([String::new(), overview.clone()]);
                }
                list_items(&plan.items, 0, &mut lines);
                parts.push(lines.join("\n"));
            }
            Node::Notes(notes) => parts.push(format!("## {}\n\n{}", notes.title, notes.value)),
            Node::Artifact(_) | Node::Image(_) | Node::Media(_) => {
                let Some(Resource { title, content, uri, .. }) = node.resource() else { continue };
                let text = content.as_ref().or(uri.as_ref()).map(String::as_str).unwrap_or_default();
                parts.push(format!("## {title}\n\n{text}"));
            }
            _ => {}
        }
    }
    parts.join("\n\n")
}

fn list_items(items: &[plan::PlanItem], depth: usize, lines: &mut Vec<String>) {
    for item in items {
        let mark = if item.is_done() { "x" } else { " " };
        let detail = item.detail.as_ref().filter(|detail| !detail.is_empty());
        let detail = detail.map(|detail| format!(" — {detail}")).unwrap_or_default();
        lines.push(format!("{}- [{mark}] {}{detail}", "  ".repeat(depth), item.title));
        list_items(&item.children, depth + 1, lines);
    }
}
