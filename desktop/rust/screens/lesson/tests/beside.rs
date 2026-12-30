//! A conversation beside something that a screen shows, here a page with three lines about a harbour: its own tool and
//! suggestions, references that open a line, a line that goes along with a question, and the way back from the list.

use std::{borrow::Cow, rc::Rc, sync::Arc};

use gpui::{
    AnyView, App, Context, Entity, IntoElement, Render, Task, WeakEntity, Window, div, point,
    prelude::*,
    px, size,
    test::{TestQueryExt as _, TestWindowExt as _},
};
use keating_chat::{Chat, ChatEvent, Starter, Way, Ways, Welcome};
use keating_contracts::passage_quote::{Quote, Source, SourceKind};
use keating_core::failure::Result;
use keating_frame::{
    Citations, Place, Screen, Subject, everywhere, place,
    stage::{Line, Play, Theatre, last_answer},
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, app_bar, button, named, rem, sub_bar, words};
use keating_tutor::{
    ask::ToolText,
    prompt::Beside,
    tool::{self, Call, Risk, Tool},
};
use serde_json::json;
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

const LINES: [&str; 3] = [
    "At noon the harbour is full.",
    "At midnight, on the far side of the Earth from the Moon, it is full again.",
    "In between, the boats lie on the mud.",
];

/// The tutor beside the page. It can point at a line.
struct Pilot(UnboundedSender<usize>);

impl Beside for Pilot {
    fn prompt(&self) -> String {
        "## The page\nYou stand beside three lines about a harbour.".to_owned()
    }

    fn tools(&self) -> Vec<Arc<dyn Tool>> {
        let text = ToolText {
            name: "show_line".to_owned(),
            description: "Shows the learner a line of the page.".to_owned(),
            parameters: json!({
                "type": "object", "properties": { "line": { "type": "integer" } }, "required": ["line"],
            }),
        };
        async fn show(screen: UnboundedSender<usize>, call: Call) -> Result<String> {
            let line = call.arguments["line"].as_u64().unwrap_or_default() as usize;
            screen.send(line).ok();
            Ok(format!("The learner sees line {line}."))
        }
        vec![tool::from_function(text, Risk::Informational, self.0.clone(), show)]
    }

    fn keeps(&self) -> Option<&'static [&'static str]> {
        Some(&[])
    }
}

/// `[line 2]` opens the second line.
struct Lines(WeakEntity<Harbour>);

impl Citations for Lines {
    fn link<'a>(&self, markdown: &'a str, _: Option<i64>) -> Cow<'a, str> {
        let link =
            |text: String, line| text.replace(&format!("[line {line}]"), &format!("[line {line}](#line-{line})"));
        (1..=LINES.len()).fold(markdown.to_owned(), link).into()
    }

    fn open(&self, link: &str, _: &mut Window, cx: &mut App) -> bool {
        let Some(line) = link.strip_prefix("#line-").and_then(|line| line.parse().ok()) else { return false };
        self.0.update(cx, |screen, cx| screen.show(line, cx)).is_ok()
    }
}

struct Harbour {
    chat: Entity<Chat>,
    shown: Option<usize>,
    _pointing: Task<()>,
}

const HARBOUR: Screen = Screen {
    path: "papers",
    name: "Harbour",
    glyph: Glyph::Book,
    keys: None,
    open: |detail, window, cx| {
        let detail = detail.to_owned();
        AnyView::from(cx.new(|cx| Harbour::new(&detail, window, cx)))
    },
};

fn ways(chosen: usize) -> Ways {
    let way = |name: &'static str, says: &'static str| Way { name: name.into(), says: says.into() };
    let ways = vec![way("Guide me", "Questions and hints first."), way("Just answer", "It explains at once.")];
    Ways { label: "How Keating answers".into(), ways, chosen }
}

impl Harbour {
    fn new(detail: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let (page, lesson) = place::split(detail);
        let (pointing, mut pointed) = unbounded_channel();
        let subject = Subject {
            about: format!("paper:test:{page}"),
            name: "The harbour at noon".to_owned(),
            place: Place::new("papers", page.to_owned()),
            tutor: Arc::new(Pilot(pointing)),
            citations: Some(Rc::new(Lines(cx.weak_entity()))),
        };
        let welcome = Welcome {
            title: "What puzzles you here?".into(),
            description: "Keating sees the page that you see.".into(),
            starters: vec![
                Starter::new("Follow", "Why is it full twice?", "It asks you first."),
                Starter::new("Test me", "Ask me about the mud", "One question at a time."),
            ],
        };
        let chat = cx.new(|cx| {
            let mut chat = Chat::beside(subject, welcome, lesson, window, cx);
            chat.set_ways(ways(0), cx);
            chat
        });
        cx.subscribe(&chat, |screen, chat, event, cx| match event {
            ChatEvent::Way(way) => chat.update(cx, |chat, cx| chat.set_ways(ways(*way), cx)),
            ChatEvent::Rested => chat.update(cx, |chat, cx| chat.suggest(vec!["Give me a hint".into()], cx)),
            ChatEvent::Reveal(quote) => screen.show(quote.source.id.parse().unwrap(), cx),
            ChatEvent::Opened(_) | ChatEvent::Sent(_) => {}
        })
        .detach();
        let pointing = cx.spawn(async move |this, cx| {
            while let Some(line) = pointed.recv().await {
                if this.update(cx, |screen: &mut Self, cx| screen.show(line, cx)).is_err() {
                    return;
                }
            }
        });
        Self { chat, shown: None, _pointing: pointing }
    }

    fn show(&mut self, line: usize, cx: &mut Context<Self>) {
        self.shown = Some(line);
        cx.notify();
    }
}

impl Render for Harbour {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let lines = LINES.iter().zip(1..).map(|(text, line)| {
            let is_shown = self.shown == Some(line);
            let quote = cx.listener(move |screen, _, window, cx| {
                let (id, label) = (line.to_string(), Some(format!("line {line}")));
                let source = Source { kind: SourceKind::Document, id, revision: None, label };
                screen.chat.update(cx, |chat, cx| chat.quote(Quote::new(source, *text), window, cx));
            });
            let name = format!("Line {line}{}", if is_shown { ", shown" } else { "" });
            named(("line", line), gpui::Role::Paragraph, name)
                .flex()
                .items_center()
                .gap(rem(0.5))
                .p(rem(0.4))
                .when(is_shown, |this| this.bg(of.wash))
                .child(words(*text).flex_1())
                .child(button(("quote line", line), format!("Quote line {line}")).small().on_click(quote))
        });
        let lines: Vec<_> = lines.collect();
        let others = self.chat.update(cx, |chat, cx| chat.others("this page", cx));
        div().size_full().flex().flex_col().child(app_bar("The harbour at noon").child(everywhere(cx))).child(
            div().flex_1().min_h_0().flex().child(div().flex_1().min_w_0().p(rem(0.8)).children(lines)).child(
                div()
                    .w(rem(17.0))
                    .h_full()
                    .flex()
                    .flex_col()
                    .border_l_1()
                    .border_color(of.line)
                    .child(sub_bar(cx).child(words("Ask Keating").flex_1().ui(0.625, cx)).children(others))
                    .child(div().flex_1().min_h_0().child(self.chat.clone())),
            ),
        )
    }
}

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

fn says(part: &'static str) -> impl FnMut(&mut Window, &mut App) -> bool {
    move |window, _| window.elements().iter().filter_map(|element| element.label()).any(|name| name.contains(part))
}

#[test]
fn a_chat_stands_beside_what_it_is_about_and_the_list_leads_back() {
    static SCREENS: [Screen; 2] = [keating_screen_lesson::SCREEN, HARBOUR];
    let mut theatre = Theatre::new(
        Play(vec![
            Line::Use("show_line", json!({ "line": 2 })),
            Line::Say("Read [line 2] once more. Where is the Moon at midnight?"),
            Line::Then(|step| {
                // The passage reaches the tutor as a quotation, with what the learner said about it.
                let told: String = step.messages.last().into_iter().flat_map(|message| message.texts()).collect();
                assert!(told.contains(LINES[2]) && told.contains("Why mud?"), "{told}");
                let tools: Vec<_> = step.tools.iter().map(|tool| tool.name.as_str()).collect();
                assert_eq!(tools, ["show_line"]);
                assert!(step.system.contains("You stand beside three lines"));
                Line::Say("Because the water is somewhere else. See [line 1] and https://example.org/tides.")
            }),
        ]),
        &SCREENS,
    );
    theatre.connect();
    let window = size(px(1200.0), px(860.0));
    let stage = theatre.open(Place::new("papers", "harbour"), window);
    theatre.until(&stage, "the model that answers", says("Claude"));
    theatre.studio.photograph_both(&stage, "beside-1-start");

    // A suggestion begins the chat, and the tutor's own tool points at a line.
    theatre.studio.click(&stage, "Follow: Why is it full twice?");
    theatre.until(&stage, "the tool that points at a line", |window, _| has(window, "Line 2, shown"));
    theatre.until(&stage, "the answer", |window, _| has(window, "Give me a hint"));
    theatre.studio.photograph_both(&stage, "beside-2-answer");

    // The learner chooses how it answers, and takes a line along with a question.
    theatre.studio.click(&stage, "Just answer");
    theatre.studio.click(&stage, "Quote line 3");
    theatre.studio.click(&stage, "Add a comment to quote 1");
    theatre.studio.write(&stage, "Why mud?");
    theatre.studio.photograph_both(&stage, "beside-3-quote");
    theatre.studio.press(&stage, "enter");
    theatre.studio.click(&stage, "Send");
    theatre.until(&stage, "the second answer", |_, cx| last_answer(cx).starts_with("Because the water"));
    // The passage in the message leads back to its line.
    theatre.studio.click(&stage, "Go to source");
    assert!(theatre.studio.has(&stage, "Line 3, shown"));
    theatre.studio.photograph_both(&stage, "beside-4-asked");

    // Something in the answer can be marked and quoted, too.
    theatre.studio.act(&stage, |window, cx| {
        let answer = window.find_all_by_label("Keating").last().unwrap().bounds();
        let at = |x: f32, y: f32| point(answer.left() + answer.size.width * x, answer.top() + px(y));
        window.drag(at(0.01, 44.0), at(0.6, 44.0), cx);
    });
    theatre.studio.photograph_both(&stage, "beside-5-marked");
    theatre.studio.click(&stage, "Quote");
    assert!(theatre.studio.has(&stage, "Remove quote 1 from Keating's reply"));

    // The list of lessons says what the chat is about, and leads back to it.
    let list = theatre.open(Place::at("lesson"), window);
    theatre.until(&list, "the chat in the list", says("about The harbour at noon"));
    theatre.studio.photograph_both(&list, "beside-6-list");
    let name = theatre.studio.names(&list).into_iter().find(|name| name.contains("about The harbour")).unwrap();
    theatre.studio.click(&list, name.split(['“', '”']).nth(1).unwrap());
    theatre.until(&list, "the page with its chat", |window, _| has(window, "Line 1") && has(window, "Go to source"));
}
