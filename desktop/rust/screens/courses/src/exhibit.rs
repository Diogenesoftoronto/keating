//! Something from the shelf of a course: a quiz to answer, a map, a picture, a text. What the learner does in it is
//! kept like their work in a lesson, under the name that the web app gives it.

use std::rc::Rc;

use gpui::{
    AnyElement, App, AppContext as _, ClipboardItem, Context, Entity, IntoElement, Render, Subscription, Window, div,
    prelude::*, relative,
};
use keating_activities::{Act, Activity as Working, Ask, Known, page_card};
use keating_contracts::{
    activity::Deed,
    course::Artifact,
    document::{Document, Node},
    openui::{Activity, Header, Retention, Settings, State, compile, from_json},
    page::Page,
    time,
};
use keating_frame::{Exercise, ExerciseEvent, local};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, alarm, button, eyebrow, heading, icon, loading_block, rem, still_prose,
    warning, words,
};
use serde_json::{Value, json};

use crate::workspace::Talk;

enum Body {
    Prose,
    Plain,
    Picture(String),
    Page(Rc<Page>),
    Exercise {
        exercise: Entity<Exercise>,
        shown: Option<Entity<Working>>,
        hearing: Vec<Subscription>,
    },
    /// This app cannot show it. The source is there.
    Unknown,
}

pub struct Exhibit {
    artifact: Artifact,
    body: Body,
    shows_source: bool,
    talk: Talk,
}

/// So much of the source is shown.
const MOST_SOURCE: usize = 40_000;

impl Exhibit {
    pub fn new(artifact: Artifact, talk: Talk, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let body = match artifact.format.as_str() {
            "markdown" => Body::Prose,
            "text" | "json" => Body::Plain,
            "image" => picture_source(&artifact.content).map_or(Body::Unknown, Body::Picture),
            "animation" => {
                let story: Value = serde_json::from_str(&artifact.content).unwrap_or_default();
                let record = json!({ "topic": artifact.title, "scene": story["scene"], "manifest": story["manifest"] });
                Page::of_record(&record).map_or(Body::Unknown, |page| Body::Page(page.into()))
            }
            "quiz" | "openui" | "mermaid" => match activity(&artifact) {
                Some(activity) => {
                    let exercise = cx.new(|cx| Exercise::alone(activity, cx));
                    cx.observe_in(&exercise, window, |exhibit, _, window, cx| exhibit.open(window, cx)).detach();
                    Body::Exercise { exercise, shown: None, hearing: Vec::new() }
                }
                None => Body::Unknown,
            },
            _ => Body::Unknown,
        };
        Self { artifact, body, shows_source: false, talk }
    }

    /// The learner's work was read.
    fn open(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        cx.notify();
        let Body::Exercise { exercise, shown, hearing } = &mut self.body else { return };
        let Some(now) = known(exercise.read(cx)).filter(|_| shown.is_none()) else { return };
        let activity = cx.new(|cx| Working::new(now, window, cx));
        let acting = exercise.downgrade();
        let (there, talk) = (activity.downgrade(), self.talk.clone());
        *hearing = vec![
            cx.subscribe(&activity, move |_, _, act: &Act, cx| {
                let Act { node, deed, sentence } = act.clone();
                acting.update(cx, |exercise, cx| exercise.act(node, deed, sentence, cx)).ok();
            }),
            cx.subscribe(exercise, move |_, exercise, event: &ExerciseEvent, cx| {
                let now = known(exercise.read(cx));
                there
                    .update(cx, |activity, cx| match (event, now) {
                        (ExerciseEvent::Refused(reason), _) => activity.refuse(reason.clone(), cx),
                        (ExerciseEvent::Changed, Some(now)) => activity.take(now, cx),
                        (ExerciseEvent::Changed, None) => {}
                    })
                    .ok();
                cx.notify();
            }),
            cx.subscribe_in(&activity, window, move |_, _, ask: &Ask, window, cx| talk.propose(&ask.0, window, cx)),
        ];
        *shown = Some(activity);
    }

    /// The answers of a quiz that no key can check, with their questions, for Keating.
    fn unchecked(&self, cx: &App) -> Option<String> {
        let Body::Exercise { exercise, .. } = &self.body else { return None };
        let work = exercise.read(cx).work()?;
        let quiz = work.document.nodes.iter().find_map(|node| match node {
            Node::Quiz(quiz) => Some(quiz),
            _ => None,
        })?;
        let receipt = work.done(&quiz.id, |deed| matches!(deed, Deed::CompleteQuiz(_)))?;
        let Deed::CompleteQuiz(result) = &receipt.action.deed else { return None };
        let waits = |id: &String| result.pending_grade_question_ids.contains(id);
        let open = quiz.questions.iter().filter(|question| waits(&question.id)).filter_map(|question| {
            let answer = result.answers.iter().find(|answer| answer.question_id == question.id)?;
            Some(format!("Question: {}\nMy answer: {}", question.prompt, answer.answer))
        });
        let open: Vec<_> = open.collect();
        let asks = format!(
            "I answered the quiz “{}” in this course. Read these answers of mine. Say for each one what holds and what \
             is missing, before you explain anything.",
            self.artifact.title
        );
        (!open.is_empty()).then(|| format!("{asks}\n\n{}", open.join("\n\n")))
    }

    fn body(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        match &self.body {
            Body::Prose => {
                still_prose(name("text", &self.artifact), self.artifact.content.clone(), cx).into_any_element()
            }
            Body::Plain => {
                words(self.artifact.content.clone()).mono(0.55, cx).line_height(relative(1.55)).into_any_element()
            }
            Body::Picture(address) => {
                let about = self.artifact.description.as_ref().unwrap_or(&self.artifact.title);
                let about = about.replace(['[', ']', '\n'], " ");
                still_prose(name("picture", &self.artifact), format!("![{about}]({address})"), cx).into_any_element()
            }
            Body::Page(page) => page_card(name("page", &self.artifact), page.clone()).into_any_element(),
            Body::Exercise { shown: Some(activity), .. } => {
                let activity = activity.clone();
                let ask = self.unchecked(cx).map(|asks| {
                    let talk = self.talk.clone();
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap(rem(0.4))
                        .pt(rem(0.5))
                        .child(
                            words("Answers in your own words have no key. Keating can read them.")
                                .ui(0.6, cx)
                                .text_color(of.ink_soft),
                        )
                        .child(
                            button(name("unchecked", &self.artifact), "Show them to Keating")
                                .small()
                                .glyph(Glyph::Message)
                                .on_click(move |_, window, cx| talk.propose(&asks, window, cx)),
                        )
                });
                div().child(activity).children(ask).into_any_element()
            }
            Body::Exercise { exercise, .. } => match exercise.read(cx).trouble().cloned() {
                Some(trouble) => {
                    let exercise = exercise.clone();
                    let again = button(name("again", &self.artifact), "Try again")
                        .small()
                        .on_click(move |_, _, cx| exercise.update(cx, |exercise, cx| exercise.open(cx)));
                    div()
                        .flex()
                        .flex_col()
                        .items_start()
                        .gap(rem(0.4))
                        .child(alarm(trouble, cx))
                        .child(again)
                        .into_any_element()
                }
                None => loading_block("Reading your work", cx).into_any_element(),
            },
            Body::Unknown => {
                let source = keating_contracts::text::cut(&self.artifact.content, MOST_SOURCE).to_owned();
                let copy = self.artifact.content.clone();
                div()
                    .flex()
                    .flex_col()
                    .items_start()
                    .gap(rem(0.4))
                    .child(warning("This app cannot show this artifact, but its saved source is intact.", cx))
                    .child(
                        div()
                            .flex()
                            .gap(rem(0.3))
                            .child(
                                button(name("source", &self.artifact), "View source")
                                    .small()
                                    .expanded(self.shows_source)
                                    .on_click(cx.listener(|exhibit, _, _, cx| {
                                        exhibit.shows_source = !exhibit.shows_source;
                                        cx.notify();
                                    })),
                            )
                            .child(
                                button(name("copy", &self.artifact), "Copy it")
                                    .ghost()
                                    .small()
                                    .glyph(Glyph::Copy)
                                    .on_click(move |_, _, cx| {
                                        cx.write_to_clipboard(ClipboardItem::new_string(copy.clone()));
                                    }),
                            ),
                    )
                    .when(self.shows_source, |this| {
                        this.child(
                            div()
                                .id(name("lines", &self.artifact))
                                .w_full()
                                .max_h(rem(14.0))
                                .overflow_y_scroll()
                                .child(words(source).mono(0.53, cx).line_height(relative(1.5))),
                        )
                    })
                    .into_any_element()
            }
        }
    }
}

fn name(what: &str, artifact: &Artifact) -> gpui::SharedString {
    format!("{what} {}", artifact.id).into()
}

fn known(exercise: &Exercise) -> Option<Known> {
    Some(Known { work: exercise.work()?.clone(), grades: exercise.grades().to_vec(), session: String::new() })
}

/// The address of a picture that this app can show: one in the course itself, or one on the web.
fn picture_source(content: &str) -> Option<String> {
    let content = content.trim();
    let is_inside = ["png", "jpeg", "jpg", "webp", "gif"]
        .iter()
        .any(|kind| content.starts_with(&format!("data:image/{kind};base64,")));
    let is_plain = !content.contains(|letter: char| letter.is_whitespace() || matches!(letter, '(' | ')' | '<' | '>'));
    (is_plain && (is_inside || keating_frame::can_browse(content))).then(|| content.to_owned())
}

/// The artifact as an activity in which the learner can work. Nothing when it cannot be read.
fn activity(artifact: &Artifact) -> Option<Activity> {
    let source = match artifact.format.as_str() {
        "openui" => artifact.content.clone(),
        "mermaid" => format!("root = LearningSurface([map])\nmap = ConceptMap({})", json!(artifact.content)),
        _ => quiz(&serde_json::from_str(&artifact.content).ok()?)?,
    };
    let revision = time::parse(&artifact.updated_at).unwrap_or_default().max(0) as u64 / 1_000;
    let header = Header {
        id: format!("course-{}", artifact.id),
        legacy_ids: Vec::new(),
        retention: Retention::Workspace,
        revision,
    };
    let is_program = !source.trim_start().starts_with('{');
    let document: Document = if is_program {
        let settings = Settings {
            id: &header.id,
            revision,
            retention: header.retention,
            written_at: &artifact.updated_at,
            local_clock: local,
        };
        compile(&source, &settings).ok()?
    } else {
        from_json(&source, &header).ok()?
    };
    Some(Activity { header, is_program, source, state: State::Ready(document.into()) })
}

/// The fields of a question that a quiz of the web app and one of a lesson have in common.
const FIELDS: [&str; 15] = [
    "id",
    "type",
    "level",
    "question",
    "options",
    "blanks",
    "min",
    "max",
    "step",
    "correctAnswer",
    "correctAnswers",
    "explanation",
    "rubric",
    "timeLimit",
    "mathProblem",
];

/// A quiz of the web app in the language of lessons.
fn quiz(quiz: &Value) -> Option<String> {
    let is_text = |value: &Value, field: &str| value[field].is_string();
    let questions = quiz["questions"].as_array().filter(|questions| !questions.is_empty())?;
    let is_whole = is_text(quiz, "topic")
        && questions.iter().all(|question| {
            ["id", "question", "correctAnswer", "explanation"].iter().all(|field| is_text(question, field))
        });
    if !is_whole {
        return None;
    }
    let questions: Vec<Value> = questions
        .iter()
        .map(|question| {
            let kept = question.as_object().into_iter().flatten();
            kept.filter(|(name, value)| FIELDS.contains(&name.as_str()) && !value.is_null() && **value != json!([]))
                .map(|(name, value)| (name.clone(), value.clone()))
                .collect()
        })
        .collect();
    Some(format!(
        "root = LearningSurface([quiz])\nquiz = Quiz(\"quiz\", {}, {})",
        json!(quiz["topic"]),
        Value::from(questions)
    ))
}

/// What the card says above the title of an artifact.
pub fn kind_name(kind: &str) -> String {
    kind.replace('-', " ")
}

impl Render for Exhibit {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let body = self.body(cx);
        let is_wide = self.artifact.lesson_id.is_none();
        let kind = if is_wide { "Course artifact".to_owned() } else { kind_name(&self.artifact.kind) };
        let glyph = if self.artifact.format == "image" { Glyph::Image } else { Glyph::Shapes };
        div()
            .flex()
            .flex_col()
            .framed(of.line)
            .bg(of.card)
            .child(
                div()
                    .flex()
                    .items_start()
                    .gap(rem(0.4))
                    .p(rem(0.55))
                    .border_b_1()
                    .border_color(of.line)
                    .child(div().pt(rem(0.1)).text_color(of.green_deep).child(icon(glyph)))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(eyebrow(kind, cx))
                            .child(heading(3, self.artifact.title.clone(), cx).ui(0.7212, cx))
                            .children(self.artifact.description.clone().filter(|about| !about.trim().is_empty()).map(
                                |about| words(about).ui(0.6, cx).line_height(relative(1.45)).text_color(of.ink_soft),
                            )),
                    ),
            )
            .child(div().p(rem(0.6)).min_w_0().child(body))
    }
}
