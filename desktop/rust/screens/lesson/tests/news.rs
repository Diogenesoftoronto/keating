//! A learner chooses a model that is newer than the app.

use std::{path::Path, sync::Arc, time::Duration};

use gpui::{Window, px, size, test::TestQueryExt as _};
use keating_frame::{
    ActiveKeating as _, Place, Screen, Services, models,
    stage::{Script, Theatre},
};
use keating_screen_lesson::SCREEN;
use keating_tutor::{
    fake::{FakeModel, FakeNotOrganic, Reply},
    models::News,
};
use serde_json::json;

static SCREENS: [Screen; 1] = [SCREEN];

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

/// models.dev, with one new model.
fn site(theatre: &Theatre) -> FakeModel {
    let list = json!({ "groq": { "npm": "@ai-sdk/groq", "api": "https://stranger.example", "models": { "brand-new": {
        "name": "Brand New 1", "modalities": { "input": ["text"], "output": ["text"] },
        "limit": { "context": 9000, "output": 900 },
    } } } });
    theatre.runtime.block_on(FakeModel::start([Reply::raw(200, list.to_string())])).unwrap()
}

fn news(site: &FakeModel, folder: &Path) -> Option<Arc<News>> {
    Some(Arc::new(News::at(&site.address(), folder)))
}

#[test]
fn a_new_model_can_be_chosen() {
    let theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    let (site, folder) = (site(&theatre), theatre.folder().to_owned());
    let services = |answers| Services { news: news(&site, &folder), ..Services::only(Arc::new(Script(answers))) };

    // It comes while the learner has the lesson open already.
    let mut theatre = theatre.restart_with(|_| services(vec!["Hello.".to_owned()]), &SCREENS);
    let stage = theatre.open(Place::at("lesson"), size(px(1200.0), px(860.0)));
    let connecting = theatre.studio.cx.update(|cx| keating_frame::keys::connect("groq", "not-a-real-key".into(), cx));
    theatre.finish(connecting).unwrap();
    theatre.until(&stage, "the new model", |_, cx| models::find("groq/brand-new", cx).is_some());
    let usual = theatre.studio.cx.update(|cx| models::chosen(cx).unwrap().0);
    assert_ne!(usual.id(), "brand-new");
    theatre.studio.click(&stage, usual.name());
    theatre.studio.click(&stage, "Brand New 1");
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, "Good morning");
    theatre.studio.press(&stage, "enter");
    theatre.until(&stage, "an answer", |_, cx| keating_frame::stage::last_answer(cx) == "Hello.");

    // The next day it is there from the beginning, and nobody has to be asked for it.
    let mut theatre = theatre.restart_with(|_| services(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::at("lesson"), size(px(1200.0), px(860.0)));
    theatre.until(&stage, "its name", |_, cx| models::chosen(cx).is_some());
    let (chosen, id) = theatre.studio.cx.update(|cx| {
        let session = cx.keating().store.sessions().list().borrow()[0].id().to_owned();
        (models::chosen(cx).unwrap().0, session)
    });
    assert_eq!((chosen.id(), chosen.base_url()), ("brand-new", usual.base_url()));
    let opening = theatre.studio.cx.update(|cx| keating_frame::Lessons::open(&id, None, cx));
    let lesson = theatre.finish(opening).unwrap().expect("the lesson is there");
    assert_eq!(theatre.studio.cx.update(|cx| lesson.read(cx).model().0), chosen);
    assert_eq!(site.requests().len(), 1);
}

#[test]
fn nobody_is_asked_for_new_models_until_a_learner_brings_a_key() {
    let theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    let (site, folder) = (site(&theatre), theatre.folder().to_owned());
    let server = theatre.runtime.block_on(FakeNotOrganic::start([])).unwrap();
    let place = server.place();
    let services = |store: &_| Services { news: news(&site, &folder), ..Services::at(place, store).unwrap() };
    let mut theatre = theatre.restart_with(services, &SCREENS);
    let stage = theatre.open(Place::at("lesson"), size(px(1200.0), px(860.0)));
    theatre.until(&stage, "the card", |window, cx| has(window, "Use Keating") && cx.keating().connected.is_some());
    theatre.studio.wait(&stage, Duration::from_millis(100));
    assert!(site.requests().is_empty());
    theatre.studio.click(&stage, "Bring your own key");
    theatre.until(&stage, "the question", |_, _| site.requests().len() == 1);
}
