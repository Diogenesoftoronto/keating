//! A lesson as the learner reads it: what it is about, the text, its sources, something to work with, a question,
//! and the notes. Everything stands on one page, in this order.

use gpui::{
    AnyElement, App, AppContext as _, Context, IntoElement, SharedString, Window, base, div, prelude::*, relative,
};
use keating_contracts::{
    course::{Artifact, Card, Lesson, Material, View, change::Change},
    learning::{anki::Import, cards::Deck},
};
use keating_frame::{ActiveKeating as _, Place, go, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, card, dress, empty, eyebrow, heading, icon, named, rem, still_prose,
    words,
};
use serde_json::json;

use crate::{
    exhibit::Exhibit,
    paper::{Answer, HandIn, Margin},
    parts::count,
    source::{self, Source},
    workspace::{Page, Talk, Workspace},
};

/// The shelves with what belongs to the whole course.
pub const ASSIGNMENTS: &str = "course-assignments";
pub const ARTIFACTS: &str = "course-artifacts";

impl Workspace {
    pub fn reading(&mut self, view: &View, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let lesson = self.lesson.as_deref().and_then(|id| view.course.lesson(id)).cloned();
        let Some(lesson) = lesson else { return self.empty_desk(view, window, cx) };
        let is_here = |of: &Option<String>| of.as_ref() == Some(&lesson.id);
        let materials: Vec<_> = view.course.materials.iter().filter(|one| is_here(&one.lesson_id)).cloned().collect();
        let artifacts: Vec<_> = view.course.artifacts.iter().filter(|one| is_here(&one.lesson_id)).collect();
        let assignments: Vec<_> = view.course.assignments.iter().filter(|one| is_here(&one.lesson_id)).collect();
        let cards: Vec<_> = view.course.cards.iter().filter(|one| is_here(&one.lesson_id)).cloned().collect();
        let sources = self.sources("Lesson sources", &materials, cx);
        let artifacts: Vec<_> = artifacts.into_iter().map(|one| self.exhibit(one, window, cx)).collect();
        let answer = lesson.exercise.as_ref().map(|exercise| {
            let answer = self.answers.entry(exercise.id.clone()).or_insert_with(|| {
                let (desk, course) = (self.desk.clone(), self.course.clone());
                cx.new(|cx| Answer::new(&desk, &course, &lesson.id, &exercise.id, window, cx))
            });
            answer.clone()
        });
        let works: Vec<_> = assignments.into_iter().map(|one| self.work(&one.id, window, cx)).collect();
        let cards = self.cards(view, &cards, cx);
        let shelves = self.shelves(view, window, cx);
        let margin = self.margins.entry(lesson.id.clone()).or_insert_with(|| {
            let (desk, course) = (self.desk.clone(), self.course.clone());
            cx.new(|cx| Margin::new(&desk, &course, &lesson.id, window, cx))
        });
        let margin = margin.clone();
        div()
            .flex()
            .flex_col()
            .gap(rem(0.9))
            .ui(0.625, cx)
            .line_height(relative(1.5))
            .child(head(view, &lesson, cx))
            .child(match lesson.reading.trim() {
                "" => empty("Nothing to read yet.").into_any_element(),
                reading => still_prose(SharedString::from(format!("reading {}", lesson.id)), reading.to_owned(), cx)
                    .text_size(rem(0.72))
                    .into_any_element(),
            })
            .children(sources)
            .children(artifacts)
            .children(answer)
            .children(works)
            .children(cards)
            .children(shelves)
            .child(margin)
            .child(self.foot(view, &lesson, cx))
            .into_any_element()
    }

    /// A course without a lesson can still have something on its shelf.
    fn empty_desk(&mut self, view: &View, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let shelves = self.shelves(view, window, cx);
        div()
            .flex()
            .flex_col()
            .gap(rem(0.9))
            .child(eyebrow("Reading desk", cx))
            .child(empty("Nothing to read yet.").glyph(Glyph::Book).sentence("This course has no lessons."))
            .children(shelves)
            .into_any_element()
    }

    fn sources(&mut self, title: &'static str, materials: &[Material], cx: &mut Context<Self>) -> Option<AnyElement> {
        if materials.is_empty() {
            return None;
        }
        let (this, open) = (cx.weak_entity(), self.open_source(cx));
        let rows = materials.iter().map(|material| {
            let row = source::row(material, open.as_ref() == Some(&material.id), &this, cx);
            if material.kind != "image" || material.url.is_some() {
                return row;
            }
            let figure = self.figures.entry(material.id.clone()).or_insert_with(|| {
                let (course, material) = (self.course.clone(), material.clone());
                cx.new(|cx| Source::figure(&course, material, cx))
            });
            div().flex().flex_col().gap(rem(0.2)).child(figure.clone()).child(row).into_any_element()
        });
        let rows: Vec<_> = rows.collect();
        Some(card().child(eyebrow(title, cx)).children(rows).into_any_element())
    }

    fn exhibit(&mut self, artifact: &Artifact, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let name = (artifact.id.clone(), artifact.updated_at.clone());
        let talk = Talk(cx.weak_entity());
        let exhibit =
            self.exhibits.entry(name).or_insert_with(|| cx.new(|cx| Exhibit::new(artifact.clone(), talk, window, cx)));
        exhibit.clone().into_any_element()
    }

    fn work(&mut self, assignment: &str, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let work = self.works.entry(assignment.to_owned()).or_insert_with(|| {
            let (desk, course) = (self.desk.clone(), self.course.clone());
            cx.new(|cx| HandIn::new(&desk, &course, assignment, window, cx))
        });
        work.clone().into_any_element()
    }

    /// What belongs to the whole course and not to one lesson.
    fn shelves(&mut self, view: &View, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let course = &view.course;
        let is_wide = |of: &Option<String>| of.as_ref().is_none_or(|lesson| course.lesson(lesson).is_none());
        let materials: Vec<_> = course.materials.iter().filter(|one| is_wide(&one.lesson_id)).cloned().collect();
        let assignments: Vec<_> = course.assignments.iter().filter(|one| is_wide(&one.lesson_id)).collect();
        let artifacts: Vec<_> = course.artifacts.iter().filter(|one| is_wide(&one.lesson_id)).collect();
        let mut shelves = Vec::new();
        shelves.extend(self.sources("Course sources", &materials, cx));
        // With nothing else to read they stand open.
        let is_bare = course.lessons().next().is_none();
        let is_open = |id: &'static str| self.open.get(id).copied().unwrap_or(is_bare);
        let (shows_assignments, shows_artifacts) = (is_open(ASSIGNMENTS), is_open(ARTIFACTS));
        if !assignments.is_empty() {
            let title = format!("Course-wide assignments · {}", assignments.len());
            shelves.push(shelf(ASSIGNMENTS, title, shows_assignments, cx));
            if shows_assignments {
                shelves.extend(assignments.into_iter().map(|one| self.work(&one.id, window, cx)));
            }
        }
        if !artifacts.is_empty() {
            let title = format!("Course artifact shelf · {}", artifacts.len());
            shelves.push(shelf(ARTIFACTS, title, shows_artifacts, cx));
            if shows_artifacts {
                shelves.extend(artifacts.into_iter().map(|one| self.exhibit(one, window, cx)));
            }
        }
        shelves
    }

    /// The cards of a lesson: a look at them here, and the way into the learner's own rounds.
    fn cards(&mut self, view: &View, cards: &[Card], cx: &mut Context<Self>) -> Option<AnyElement> {
        if cards.is_empty() {
            return None;
        }
        let of = cx.colours();
        let rows = cards.iter().map(|one| {
            let name = SharedString::from(format!("card {}", one.id));
            let is_open = self.open.get(&name).copied().unwrap_or(false);
            let act = {
                let name = name.clone();
                cx.listener(move |workspace, _, _, cx| {
                    workspace.open.insert(name.clone(), !is_open);
                    cx.notify();
                })
            };
            let label = if is_open { format!("{}. {}", one.front, one.back) } else { one.front.clone() };
            base::Button::new(name)
                .accessibility_label(label)
                .aria_expanded(is_open)
                .w_full()
                .flex()
                .items_start()
                .gap(rem(0.4))
                .py(rem(0.3))
                .px(rem(0.3))
                .border_t_1()
                .border_color(of.line_soft)
                .cursor_pointer()
                .hover(|style| style.bg(of.wash))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .on_click(act)
                .child(div().pt(rem(0.12)).child(icon(if is_open { Glyph::Chevu } else { Glyph::Chev }).size(12.0)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(div().font_weight(dress::SEMIBOLD).child(one.front.clone()))
                        .when(is_open, |this| this.child(div().text_color(of.ink_soft).child(one.back.clone()))),
                )
        });
        let rows: Vec<_> = rows.collect();
        let practise = practise(view, cards, cx);
        Some(
            card()
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap(rem(0.4))
                        .pb(rem(0.2))
                        .child(eyebrow(format!("Recall · {}", count(cards.len(), "card")), cx).flex_1())
                        .child(practise),
                )
                .children(rows)
                .into_any_element(),
        )
    }

    fn foot(&mut self, view: &View, lesson: &Lesson, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_done = view.is_done(&lesson.id);
        let id = lesson.id.clone();
        let complete = cx.listener(move |workspace, _, _, cx| {
            let id = id.clone();
            let make = move |_: &View| Some(Change::Complete { lesson_id: id.clone(), completed: !is_done });
            workspace.change(make, cx).detach();
        });
        let mut lessons = view.course.lessons().enumerate().skip_while(|(_, one)| one.id != lesson.id);
        let next = lessons.nth(1).map(|(index, next)| {
            let id = next.id.clone();
            button("go-on", format!("Lesson {} · {}", index + 1, next.title)).primary().after(Glyph::Right).on_click(
                cx.listener(move |workspace, _, window, cx| {
                    workspace.page = Page::Read;
                    workspace.show_lesson(&id, window, cx);
                }),
            )
        });
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .justify_between()
            .gap(rem(0.5))
            .pt(rem(0.7))
            .border_t_1()
            .border_color(of.line)
            .child(
                button("complete", if is_done { "Lesson complete" } else { "Mark complete" })
                    .line()
                    .glyph(if is_done { Glyph::Check } else { Glyph::Ring })
                    .on_click(complete),
            )
            .children(next)
    }
}

fn shelf(id: &'static str, title: String, is_open: bool, cx: &mut Context<Workspace>) -> AnyElement {
    button(id, title)
        .ghost()
        .glyph(if is_open { Glyph::Chevu } else { Glyph::Chev })
        .expanded(is_open)
        .on_click(cx.listener(move |workspace, _, _, cx| {
            workspace.open.insert(id.into(), !is_open);
            cx.notify();
        }))
        .into_any_element()
}

fn head(view: &View, lesson: &Lesson, cx: &App) -> impl IntoElement + use<> {
    let of = cx.colours();
    let module = view.course.modules.iter().find(|module| module.lessons.iter().any(|one| one.id == lesson.id));
    let module = module.map_or("Course", |module| module.title.as_str());
    let pace = lesson.estimated_minutes.map_or("self paced".to_owned(), |minutes| format!("{minutes} min"));
    let goals = lesson.objectives.iter().enumerate().map(|(index, goal)| {
        named(("goal", index), gpui::Role::Label, goal.clone())
            .framed(of.line)
            .bg(of.card)
            .px(rem(0.4))
            .py(rem(0.1))
            .mono(0.53, cx)
            .line_height(relative(1.5))
            .child(goal.clone())
    });
    let goals: Vec<_> = goals.collect();
    div()
        .flex()
        .flex_col()
        .gap(rem(0.4))
        .child(eyebrow(format!("{module} · {pace}"), cx))
        .child(
            heading(1, lesson.title.clone(), cx)
                .font_family(cx.look().fonts.display.clone())
                .text_size(rem(1.45))
                .line_height(relative(1.1)),
        )
        .when(!lesson.summary.trim().is_empty(), |this| {
            this.child(words(lesson.summary.clone()).ui(0.69, cx).line_height(relative(1.5)).text_color(of.ink_soft))
        })
        .when(!goals.is_empty(), |this| {
            this.child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.3))
                    .pt(rem(0.2))
                    .child(eyebrow("By the end", cx).text_color(of.ink_soft).pr(rem(0.2)))
                    .children(goals),
            )
        })
}

/// Puts cards of the course among the learner's own, and begins a round with them. Cards that are there already keep
/// what the learner did with them.
fn practise(view: &View, cards: &[Card], cx: &mut Context<Workspace>) -> impl IntoElement + use<> {
    let (course, title, cards) = (view.course.id.clone(), view.course.title.clone(), cards.to_vec());
    button("practise", "Practise these cards").small().glyph(Glyph::Card).on_click(cx.listener(
        move |workspace, _, window, cx| {
            let learning = cx.keating().store.learning();
            let (now, id) = (learning.now(), format!("course-{course}"));
            let cards = cards.iter().map(|card| {
                json!({
                    "id": card.id, "front": card.front, "back": card.back, "tags": card.tags, "createdAt": now,
                    "updatedAt": now,
                    "srs": { "ease": 2.5, "intervalDays": 0, "reps": 0, "lapses": 0, "dueAt": now,
                        "lastReviewedAt": 0, "lastRating": null },
                })
            });
            let deck = json!({
                "id": id, "topic": title, "slug": id, "title": title, "createdAt": now, "updatedAt": now,
                "description": format!("Cards of the course “{title}”."), "cards": cards.collect::<Vec<_>>(),
            });
            let Ok(deck) = serde_json::from_value::<Deck>(deck) else { return };
            let import = Import {
                card_count: deck.cards.len(),
                decks: vec![deck],
                media_count: 0,
                warnings: Vec::new(),
                collection_format: String::new(),
            };
            let desk = workspace.desk.clone();
            let learning = cx.keating().store.clone();
            let keeping = work(
                async move { keating_screen_review::keep_decks(&learning.learning().at_once(), import).await },
                cx,
            );
            cx.spawn_in(window, async move |_, cx| {
                let kept = keeping.await;
                cx.update(|window, cx| match kept {
                    Ok(_) => go(Place::new("review", format!("{}/{id}", keating_screen_review::ROUND)), window, cx),
                    Err(failure) => desk.update(cx, |desk, cx| {
                        desk.say(sentence(failure, "The cards could not be put among yours. Try again."), true, cx);
                    }),
                })
                .ok();
            })
            .detach();
        },
    ))
}
