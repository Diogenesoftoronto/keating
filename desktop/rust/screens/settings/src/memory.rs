//! What Keating remembers about a learner, where each thing came from, and how it is forgotten.

use std::collections::BTreeMap;

use gpui::{
    AnyElement, AnyView, App, Context, IntoElement, Render, Role, SharedString, Task, WeakEntity, Window, div,
    prelude::*, relative,
};
use keating_contracts::{
    learning::{
        CARD_REVIEWS, FEEDBACK, GOALS, QUESTION_CHECKS, QUIZ_RESULTS,
        forget::Thing,
        goals::progress,
        profile::{self, Evidence, Kind},
        state,
    },
    pursuit::{self, Pursuit},
    time, topic,
};
use keating_core::failure::Result;
use keating_frame::{ActiveKeating as _, change_profile, day_or_time, profile as declared, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, Status, button, confirm, dress, empty, hint, loading_block, named, rem, words,
};
use keating_store::Store;
use serde_json::Value;

use crate::{
    parts::{actions, part},
    rows::{outcome, rows},
};

/// So many things that say something about a topic are listed.
const MOST_SOURCES: usize = 20;

/// What the learner's record holds, as it is shown.
#[derive(Default)]
struct Known {
    notes: Vec<Value>,
    /// Goals that the learner made with the tutor.
    goals: Vec<Value>,
    topics: Vec<Topic>,
}

struct Topic {
    name: String,
    /// Trouble in the learner's own words, or as the tutor found it.
    challenges: Vec<String>,
    /// What says something about it, the newest first.
    evidence: Vec<Evidence>,
}

/// What a learner wants forgotten, once they are asked.
#[derive(Clone)]
enum Asked {
    Topic(String),
    Everything,
}

struct Memory {
    known: Option<Known>,
    failure: Option<SharedString>,
    /// The topic whose evidence is open.
    open: Option<String>,
    asked: Option<Asked>,
    notice: Option<(Status, SharedString)>,
    _reading: Task<()>,
    _forgetting: Option<Task<()>>,
}

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    cx.new(Memory::new).into()
}

async fn read(store: &Store) -> Result<Known> {
    let learning = store.learning();
    let record = learning.learner_state().await?;
    let feedback = state::standing(&learning.all(FEEDBACK).await?);
    let (quizzes, checks) = (learning.all(QUIZ_RESULTS).await?, learning.all(QUESTION_CHECKS).await?);
    let reviews = learning.all(CARD_REVIEWS).await?;
    let mut of_topic = BTreeMap::<String, Vec<Evidence>>::new();
    for evidence in profile::evidence(&feedback, &quizzes, &checks, &reviews) {
        of_topic.entry(topic::key(&evidence.topic)).or_default().push(evidence);
    }
    let challenges = |name: &str| {
        let known = record["topicProfiles"].as_array().into_iter().flatten();
        let mut known = known.filter(|known| known["topic"].as_str().map(topic::key).as_deref() == Some(name));
        let found = known.next().map(|known| known["reportedChallenges"].as_array().cloned().unwrap_or_default());
        found.into_iter().flatten().filter_map(|text| text.as_str().map(str::to_owned)).collect()
    };
    let topics = record["topicsExplored"].as_array().into_iter().flatten().filter_map(Value::as_str);
    let mut topics: Vec<_> = topics
        .map(|name| {
            let key = topic::key(name);
            let mut evidence = of_topic.remove(&key).unwrap_or_default();
            evidence.sort_by(|left, right| right.created_at.total_cmp(&left.created_at));
            Topic { name: name.to_owned(), challenges: challenges(&key), evidence }
        })
        .collect();
    let last = |topic: &Topic| topic.evidence.first().map_or(0.0, |evidence| evidence.created_at);
    topics.sort_by(|left, right| last(right).total_cmp(&last(left)));
    let mut notes = record["profileBeliefs"].as_array().cloned().unwrap_or_default();
    notes.reverse();
    Ok(Known { notes, goals: learning.goals().await?, topics })
}

fn day(moment: f64) -> String {
    time::format(moment as i64).map(|moment| day_or_time(&moment)).unwrap_or_default()
}

fn count(number: usize, one: &str, many: &str) -> Option<String> {
    (number > 0).then(|| if number == 1 { format!("1 {one}") } else { format!("{number} {many}") })
}

/// Where what is known about a topic came from, in a line.
fn sources(evidence: &[Evidence]) -> String {
    let of = |kind: Kind| evidence.iter().filter(|evidence| evidence.kind == kind).count();
    let sources: Vec<_> = [
        count(of(Kind::Quiz), "quiz", "quizzes"),
        count(of(Kind::Diagnostic), "question", "questions"),
        count(of(Kind::Review), "flashcard review", "flashcard reviews"),
        count(of(Kind::Feedback), "remark", "remarks"),
    ]
    .into_iter()
    .flatten()
    .collect();
    match evidence.first() {
        Some(last) => format!("{} · last {}", sources.join(", "), day(last.created_at)),
        None => "You talked about it in a lesson".to_owned(),
    }
}

/// One of them, in a line.
fn source(evidence: &Evidence) -> String {
    let result = format!("{}%", (evidence.score * 100.0).round());
    let what = match (evidence.kind, evidence.confused) {
        (Kind::Quiz, _) => format!("Quiz, {result} right"),
        (Kind::Diagnostic, _) => format!("Question in a lesson, {result} right"),
        (Kind::Review, _) => "Flashcard review".to_owned(),
        (Kind::Feedback, Some(true)) => "You said that something was unclear".to_owned(),
        (Kind::Feedback, Some(false)) => "You rated an explanation".to_owned(),
        (Kind::Feedback, None) => "Noticed in what you wrote".to_owned(),
    };
    let said = evidence.note.as_deref().filter(|note| !note.trim().is_empty());
    let said = said.map(|note| format!(": “{}”", note.trim())).unwrap_or_default();
    format!("{} · {what}{said}", day(evidence.created_at))
}

impl Memory {
    fn new(cx: &mut Context<Self>) -> Self {
        // A lesson in another window goes on while this page is open.
        let mut changes = cx.keating().store.learning().changes();
        let reading = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            loop {
                changes.borrow_and_update();
                let Ok(reading) = this.update(cx, |_, cx| {
                    let store = cx.keating().store.clone();
                    work(async move { read(&store).await }, cx)
                }) else {
                    return;
                };
                let result = reading.await;
                let shown = this.update(cx, |page, cx| {
                    match result {
                        Ok(known) => (page.known, page.failure) = (Some(known), None),
                        Err(failure) => {
                            page.failure = Some(sentence(failure, "Keating’s notes could not be read. Try again."));
                        }
                    }
                    cx.notify();
                });
                if shown.is_err() || changes.changed().await.is_err() {
                    return;
                }
            }
        });
        Self { known: None, failure: None, open: None, asked: None, notice: None, _reading: reading, _forgetting: None }
    }

    /// Forgets something, and says so.
    fn forget(&mut self, thing: Forgotten, notice: &'static str, cx: &mut Context<Self>) {
        let store = cx.keating().store.clone();
        let is_everything = matches!(thing, Forgotten::Everything);
        self.notice = None;
        let forgetting = work(async move { thing.go(&store).await }, cx);
        self._forgetting = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = forgetting.await;
            this.update(cx, |page, cx| {
                match result {
                    Ok(()) => {
                        if is_everything {
                            forget_pursuits(|_| true, cx);
                        }
                        page.notice = Some((Status::Good, notice.into()));
                    }
                    Err(failure) => {
                        page.notice = Some((Status::Bad, sentence(failure, "This could not be forgotten. Try again.")));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn notes(&self, known: &Known, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let pursuits = observed(cx);
        let pursuits = pursuits.iter().map(|pursuit| {
            let id = pursuit.id.clone();
            let forget = button(SharedString::from(format!("forget {id}")), "Forget")
                .named(format!("Forget: {}", pursuit.title))
                .ghost()
                .small()
                .on_click(cx.listener(move |page, _, _, cx| {
                    forget_pursuits(|pursuit| pursuit.id == id, cx);
                    page.notice = Some((Status::Good, "Forgotten".into()));
                    cx.notify();
                }));
            let source = Source::Noticed(pursuit.evidence.as_deref().unwrap_or_default());
            remembered("What you work on", &pursuit.title, source, pursuit.updated_at as f64, forget, cx)
        });
        let pursuits: Vec<_> = pursuits.collect();
        let notes = known.notes.iter().enumerate().map(|(index, note)| {
            let text = |field: &str| note[field].as_str().unwrap_or_default();
            let kind = match text("category") {
                "motivation" => "Why you learn",
                "communication-preference" => "How you like to talk",
                "learning-preference" => "How you like to learn",
                _ => "What interests you",
            };
            let this = note.clone();
            let forget = button(("forget-note", index), "Forget")
                .named(format!("Forget: {}", text("value")))
                .ghost()
                .small()
                .on_click(cx.listener(move |page, _, _, cx| {
                    page.forget(Forgotten::Note(this.clone()), "Forgotten", cx);
                }));
            let source = match text("source") {
                _ if !state::is_quoted(note) => Source::Unchecked,
                "explicit" => Source::Said(text("evidence")),
                _ => Source::Noticed(text("evidence")),
            };
            let at = note["updatedAt"].as_f64().unwrap_or_default();
            remembered(kind, text("value"), source, at, forget, cx)
        });
        let entries: Vec<_> = notes.chain(pursuits).collect();
        if entries.is_empty() {
            let sentence = "Nothing yet. When you tell Keating how you like to learn, it can note it here.";
            return div().p(rem(0.55)).framed(of.line_soft).child(hint(sentence, cx)).into_any_element();
        }
        named("notes", Role::List, "What Keating noted about you").child(rows(entries, cx)).into_any_element()
    }

    /// The goals from lessons, with how far each is. Nothing when there are none.
    fn goals(&self, known: &Known, cx: &mut Context<Self>) -> Option<AnyElement> {
        let goals = known.goals.iter().enumerate().map(|(index, goal)| {
            let title = goal["title"].as_str().unwrap_or_default();
            let way = progress(goal);
            let steps = if way.total == 1 { "step" } else { "steps" };
            let last = day(goal["updatedAt"].as_f64().unwrap_or_default());
            let about = format!("{} of {} {steps} done · {last}", way.done, way.total);
            let id = goal["id"].as_str().unwrap_or_default().to_owned();
            let remove = button(("remove-goal", index), "Remove")
                .named(format!("Remove the goal: {title}"))
                .ghost()
                .small()
                .on_click(cx.listener(move |page, _, _, cx| {
                    page.forget(Forgotten::Goal(id.clone()), "Goal removed", cx);
                }));
            let title = words(title.to_owned()).ui(0.6, cx).font_weight(dress::SEMIBOLD).line_height(relative(1.4));
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(rem(0.4))
                .p(rem(0.5))
                .child(div().flex_1().min_w(rem(9.0)).child(title).child(hint(about, cx)))
                .child(remove)
                .into_any_element()
        });
        let goals: Vec<_> = goals.collect();
        (!goals.is_empty()).then(|| {
            let list = named("goals", Role::List, "Goals from your lessons").child(rows(goals, cx));
            let about = "The tutor is told of them when a lesson begins, and helps you with the next step.";
            part("remembered-goals", "Goals from your lessons", about, None, cx).child(list).into_any_element()
        })
    }

    fn topics(&self, known: &Known, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        if known.topics.is_empty() {
            let sentence = "Nothing yet. Topics appear here once you have worked on something in a lesson.";
            return div().p(rem(0.55)).framed(of.line_soft).child(hint(sentence, cx)).into_any_element();
        }
        let topics = known.topics.iter().enumerate().map(|(index, topic)| {
            let is_open = self.open.as_deref() == Some(&topic.name);
            let (name, asked) = (topic.name.clone(), topic.name.clone());
            let show = button(("sources", index), "Where from")
                .named(format!("Where from: {name}"))
                .ghost()
                .small()
                .expanded(is_open)
                .on_click(cx.listener(move |page, _, _, cx| {
                    page.open = (page.open.as_ref() != Some(&name)).then(|| name.clone());
                    cx.notify();
                }));
            let forget = button(("forget-topic", index), "Forget")
                .named(format!("Forget: {}", topic.name))
                .ghost()
                .small()
                .on_click(cx.listener(move |page, _, _, cx| {
                    page.asked = Some(Asked::Topic(asked.clone()));
                    cx.notify();
                }));
            let has_sources = !topic.evidence.is_empty();
            div()
                .flex()
                .flex_col()
                .gap(rem(0.3))
                .p(rem(0.5))
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap(rem(0.4))
                        .child(
                            div()
                                .flex_1()
                                .min_w(rem(9.0))
                                .child(words(topic.name.clone()).ui(0.6, cx).font_weight(dress::SEMIBOLD))
                                .child(hint(sources(&topic.evidence), cx)),
                        )
                        .child(actions(
                            has_sources.then(|| show.into_any_element()).into_iter().chain([forget.into_any_element()]),
                        )),
                )
                .children(topic.challenges.iter().map(|challenge| {
                    let sentence = format!("Was difficult: “{challenge}”");
                    words(sentence).ui(0.56, cx).line_height(relative(1.45)).text_color(of.ink_soft)
                }))
                .when(is_open, |this| {
                    let sources = topic.evidence.iter().take(MOST_SOURCES).map(source);
                    let more = topic.evidence.len().saturating_sub(MOST_SOURCES);
                    let more = (more > 0).then(|| format!("and {more} older"));
                    let lines = sources
                        .chain(more)
                        .map(|line| words(line).ui(0.55, cx).line_height(relative(1.5)).text_color(of.ink_soft));
                    this.child(
                        named(("evidence", index), Role::List, format!("Where {} comes from", topic.name))
                            .flex()
                            .flex_col()
                            .gap(rem(0.15))
                            .pl(rem(0.45))
                            .border_l_1()
                            .border_color(of.line)
                            .children(lines),
                    )
                })
                .into_any_element()
        });
        let topics: Vec<_> = topics.collect();
        named("topics", Role::List, "What you have worked on").child(rows(topics, cx)).into_any_element()
    }

    fn question(&self, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let asked = self.asked.clone()?;
        let (title, about, verb) = match &asked {
            Asked::Topic(name) => (
                format!("Forget {name}?"),
                "Your answers, quiz results, flashcard reviews and remarks about it are removed. Lessons, goals and \
                 flashcards stay. This can’t be undone.",
                "Forget this topic",
            ),
            Asked::Everything => (
                "Forget everything?".to_owned(),
                "Everything on this page is removed, with your answers, quiz results, flashcard reviews and remarks. \
                 Lessons, goals, flashcards and what you wrote in your profile stay. A file that you exported earlier \
                 still has it. This can’t be undone.",
                "Forget all of it",
            ),
        };
        let view = cx.weak_entity();
        Some(confirm("forget", title, about, verb, move |is_sure, _, cx| {
            view.update(cx, |page, cx| {
                page.asked = None;
                if is_sure {
                    match asked.clone() {
                        Asked::Topic(name) => page.forget(Forgotten::Topic(name), "Topic forgotten", cx),
                        Asked::Everything => page.forget(Forgotten::Everything, "Everything is forgotten", cx),
                    }
                }
                cx.notify();
            })
            .ok();
        }))
    }
}

/// Something to forget, for work that outlives the page.
enum Forgotten {
    Note(Value),
    Goal(String),
    Topic(String),
    Everything,
}

impl Forgotten {
    async fn go(&self, store: &Store) -> Result<()> {
        let thing = match self {
            Self::Goal(id) => return store.learning().remove(GOALS, id).await,
            Self::Note(note) => Thing::Note(note),
            Self::Topic(name) => Thing::Topic(name),
            Self::Everything => Thing::Everything,
        };
        store.learning().forget(thing).await
    }
}

/// What Keating noticed that the learner works on. What they named themselves stands in their profile.
fn observed(cx: &App) -> Vec<Pursuit> {
    let mut pursuits = declared(cx).pursuits();
    pursuits.retain(|pursuit| pursuit.source == pursuit::Source::Observed);
    pursuits
}

fn forget_pursuits(is_it: impl Fn(&Pursuit) -> bool, cx: &mut App) {
    let mut pursuits = declared(cx).pursuits();
    pursuits.retain(|pursuit| pursuit.source != pursuit::Source::Observed || !is_it(pursuit));
    change_profile(|profile| profile.set("pursuits", serde_json::to_value(pursuits).unwrap_or_default()), cx);
}

/// Where a note came from, with the learner's own words.
enum Source<'a> {
    Said(&'a str),
    Noticed(&'a str),
    /// Older versions kept what the tutor wrote without comparing it with the learner's messages.
    Unchecked,
}

/// One thing that Keating noted, with the words it came from.
fn remembered(
    kind: &'static str,
    value: &str,
    source: Source,
    at: f64,
    forget: impl IntoElement,
    cx: &App,
) -> AnyElement {
    let of = cx.colours();
    let (from, quote) = match source {
        Source::Said(quote) => ("You said so", quote.trim()),
        Source::Noticed(quote) => ("Keating noticed it", quote.trim()),
        Source::Unchecked => ("", ""),
    };
    let about = match source {
        Source::Unchecked => "Keating noted this before notes had to quote you. It may be wrong.".to_owned(),
        _ if quote.is_empty() => String::new(),
        _ => format!("“{quote}”"),
    };
    let from = [from.to_owned(), day(at)].into_iter().filter(|text| !text.is_empty()).collect::<Vec<_>>().join(" · ");
    div()
        .flex()
        .flex_wrap()
        .items_start()
        .gap(rem(0.4))
        .p(rem(0.5))
        .child(
            div()
                .flex_1()
                .min_w(rem(9.0))
                .flex()
                .flex_col()
                .gap(rem(0.12))
                .child(div().mono(0.49, cx).text_color(of.ink_soft).child(kind))
                .child(words(value.to_owned()).ui(0.6, cx).font_weight(dress::SEMIBOLD).line_height(relative(1.4)))
                .when(!about.is_empty(), |this| {
                    this.child(words(about).ui(0.56, cx).line_height(relative(1.45)).text_color(of.ink_soft))
                })
                .child(hint(from, cx)),
        )
        .child(forget)
        .into_any_element()
}

impl Render for Memory {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let page = div().flex().flex_col().gap(rem(0.8));
        let Some(known) = self.known.take() else {
            let failure = self.failure.clone();
            return page.child(match failure {
                Some(failure) => empty("Your record is not readable now").sentence(failure).into_any_element(),
                None => loading_block("Reading what Keating remembers", cx).into_any_element(),
            });
        };
        let is_empty = known.notes.is_empty() && known.topics.is_empty() && observed(cx).is_empty();
        let forget =
            button("forget-everything", "Forget everything").line().glyph(Glyph::Trash).disabled(is_empty).on_click(
                cx.listener(|page, _, _, cx| {
                    page.asked = Some(Asked::Everything);
                    cx.notify();
                }),
            );
        let about = "Notes that Keating made in your lessons. The tutor reads them before a lesson begins.";
        let of_topics = "What your answers, reviews and remarks say, and where each of them came from. Forgetting a \
                         topic removes them.";
        let page = page
            .children(self.goals(&known, cx))
            .child(part("remembered-notes", "Notes about you", about, None, cx).child(self.notes(&known, cx)))
            .child(
                part("remembered-topics", "Topics you worked on", of_topics, None, cx).child(self.topics(&known, cx)),
            )
            .children(self.failure.clone().map(|failure| outcome(Status::Bad, failure, cx)))
            .children(self.notice.clone().map(|(state, sentence)| outcome(state, sentence, cx)))
            .child(div().flex().child(forget))
            .children(self.question(cx));
        self.known = Some(known);
        page
    }
}
