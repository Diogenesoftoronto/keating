//! One activity on a table, without a lesson around it. Whatever the learner does is kept at once, or refused.
#![allow(dead_code, reason = "each file of tests uses a part of the bench")]

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use gpui::{
    App, AppContext as _, Context, Entity, IntoElement, Pixels, Render, SharedString, Window, div, prelude::*, px,
    size, test::TestQueryExt as _,
};
use keating_activities::{Act, Activity, Ask, Known};
use keating_contracts::{activity::Work, document::Document, time};
use keating_frame::stage::{Script, Theatre};
use keating_kit::{ActiveLook as _, rem, studio::Stage};
use serde_json::{Value, json};

/// Nobody hears of anything here.
pub struct Table {
    activity: Entity<Activity>,
    pub work: Work,
    /// The next deed cannot be saved.
    pub is_full: bool,
    pub asks: Vec<String>,
    /// What the tutor would be told with each deed.
    pub said: Vec<String>,
}

pub struct Bench {
    pub theatre: Theatre,
    pub stage: Stage<Table>,
}

fn known(work: &Work) -> Known {
    Known { work: work.clone(), grades: Vec::new(), session: "lesson".to_owned() }
}

/// A document of these nodes.
pub fn document(nodes: Value) -> Arc<Document> {
    let document = json!({
        "schemaVersion": 1,
        "id": "tides",
        "revision": 1,
        "lifecycle": "ready",
        "retention": "resumable",
        "supportedSurfaces": ["web", "desktop"],
        "nodes": nodes,
        "createdAt": "2026-12-01T09:00:00.000Z",
        "updatedAt": "2026-12-01T09:00:00.000Z",
    });
    Document::read(document).expect("the document keeps the rules").into()
}

impl Table {
    fn new(document: Arc<Document>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let work = Work::new(document);
        let activity = cx.new(|cx| Activity::new(known(&work), window, cx));
        cx.subscribe(&activity, |table, _, act: &Act, cx| table.keep(act, cx)).detach();
        cx.subscribe(&activity, |table, _, ask: &Ask, _| table.asks.push(ask.0.clone())).detach();
        Self { activity, work, is_full: false, asks: Vec::new(), said: Vec::new() }
    }

    fn keep(&mut self, act: &Act, cx: &mut Context<Self>) {
        let now = time::format(keating_frame::now()).expect("today is a day");
        let after = self.work.after(&act.node, &act.deed, &now, None).map_err(|refusal| refusal.to_string());
        let after = if std::mem::take(&mut self.is_full) { Err("The disk is full.".to_owned()) } else { after };
        self.activity.update(cx, |activity, cx| match after {
            Ok(work) => {
                activity.take(known(&work), cx);
                self.work = work;
                self.said.push(act.sentence.clone());
            }
            Err(reason) => activity.refuse(SharedString::from(reason), cx),
        });
    }
}

impl Render for Table {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div().size_full().p(rem(0.6)).bg(cx.colours().paper).text_color(cx.colours().ink).child(self.activity.clone())
    }
}

impl Bench {
    pub fn new(nodes: Value, height: Pixels) -> Self {
        Self::after(|_| {}, nodes, height)
    }

    /// The same, after something has happened in the app.
    pub fn after(before: impl FnOnce(&mut Theatre), nodes: Value, height: Pixels) -> Self {
        let mut theatre = Theatre::new(Script(Vec::new()), &[]);
        before(&mut theatre);
        let document = document(nodes);
        let open = |window: &mut Window, cx: &mut App| cx.new(|cx| Table::new(document, window, cx));
        let stage = theatre.studio.open(size(px(760.0), height), open);
        Self { theatre, stage }
    }

    #[track_caller]
    pub fn click(&mut self, name: &str) {
        self.theatre.studio.click(&self.stage, name);
    }

    pub fn press(&mut self, key: &str) {
        self.theatre.studio.press(&self.stage, key);
    }

    pub fn write(&mut self, text: &str) {
        self.theatre.studio.write(&self.stage, text);
    }

    pub fn has(&mut self, name: &str) -> bool {
        self.theatre.studio.has(&self.stage, name)
    }

    #[track_caller]
    pub fn expect(&mut self, name: &str) {
        if !self.has(name) {
            let names = self.theatre.studio.names(&self.stage).join("\n  ");
            panic!("“{name}” is not on the page. There is:\n  {names}");
        }
    }

    /// Waits for something that the store has to answer first.
    #[track_caller]
    pub fn until(&mut self, name: &str) {
        self.wait_for(|bench| bench.has(name));
        self.expect(name);
    }

    /// Waits until this button can be pressed. A card is locked until the store has said what the learner did in it
    /// before.
    #[track_caller]
    pub fn until_open(&mut self, name: &str) {
        let is_open = |bench: &mut Self| {
            let found = bench.theatre.studio.act(&bench.stage, |window, _| window.find_all_by_label(name));
            found.iter().any(|element| element.disabled() != Some(true))
        };
        assert!(self.wait_for(is_open), "“{name}” stays locked");
    }

    /// Writes into the empty field of a card that may still be locked. A locked field takes no words, and nothing in
    /// the window tells that it is locked.
    #[track_caller]
    pub fn fill(&mut self, name: &str, words: &str) {
        let is_written = |bench: &mut Self| {
            bench.click(name);
            bench.write(words);
            let found = bench.theatre.studio.act(&bench.stage, |window, _| window.find_by_label(name));
            found.value() == Some(words)
        };
        assert!(self.wait_for(is_written), "“{name}” takes no words");
    }

    fn wait_for(&mut self, is_so: impl Fn(&mut Self) -> bool) -> bool {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(10) {
            if is_so(self) {
                return true;
            }
            self.theatre.studio.wait(&self.stage, Duration::from_millis(20));
            std::thread::sleep(Duration::from_millis(5));
        }
        false
    }

    /// The learner closes the window, whatever they were doing.
    pub fn leave(self) -> Theatre {
        let Self { mut theatre, stage } = self;
        theatre.studio.close(stage);
        theatre
    }

    pub fn table<R>(&mut self, act: impl FnOnce(&mut Table) -> R) -> R {
        let table = self.stage.view.clone();
        self.theatre.studio.act(&self.stage, |_, cx| table.update(cx, |table, _| act(table)))
    }

    pub fn photograph(&mut self, name: &str) {
        self.theatre.studio.photograph_both(&self.stage, name);
    }
}
