//! A learner finds a setting and changes it.

use gpui::{Window, px, size};
use keating_frame::{
    Place, Screen, Shell,
    stage::{Script, Theatre},
};
use keating_kit::{ActiveLook as _, Choices, Scheme, TextScale, studio::Stage};
use keating_screen_settings::{
    SCREEN,
    groups::{resolve, search, sections},
};
use serde_json::Value;

static SCREENS: [Screen; 1] = [SCREEN];

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

use gpui::test::{TestEventExt as _, TestQueryExt as _};

fn open(address: &str, width: f32) -> (Theatre, Stage<Shell>) {
    let mut theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::new("settings", address.to_owned()), size(px(width), px(860.0)));
    (theatre, stage)
}

fn stored(theatre: &mut Theatre, stage: &Stage<Shell>, name: &'static str) -> Value {
    use keating_frame::ActiveKeating as _;
    theatre.studio.act(stage, move |_, cx| cx.keating().store.settings().get(name).unwrap_or_default())
}

#[test]
fn every_address_of_the_web_app_leads_somewhere() {
    for (address, section) in [
        ("", "display"),
        ("interface", "display"),
        ("interface.motion", "motion"),
        ("interface-motion", "motion"),
        ("appearance", "display"),
        ("getting-around", "getting-around"),
        ("start", "getting-around"),
        ("text-size", "display"),
        ("interface.nowhere", "display"),
        ("nowhere", "display"),
        ("models", "jobs"),
        ("cloud-providers", "providers"),
        ("models.my-models", "providers"),
        ("account", "account"),
        ("ui-reasoning", "jobs"),
        ("learning.profile-goals", "profile"),
        ("persona", "teaching"),
        ("local-recall", "recall"),
        ("models.web-search", "web-search"),
        ("offline-tutor", "offline"),
        ("data", "privacy"),
        ("ui-privacy", "privacy"),
        ("diagnostics", "health"),
        ("diagnostics-developer", "developer"),
    ] {
        assert_eq!(resolve(address).section.id, section, "{address:?}");
    }
    assert_eq!(resolve("text-size").part.as_deref(), Some("text-size"));
    for (group, section) in sections() {
        let address = format!("{}.{}", group.id, section.id);
        assert_eq!(resolve(&address).address(), address);
    }
}

#[test]
fn a_setting_is_found_by_other_words() {
    let first = |query: &str| search(query).first().map(|found| found.label);
    assert_eq!(first("dark"), Some("Theme"));
    assert_eq!(first("bigger text"), Some("Text size"));
    assert_eq!(first("Interface  reduce"), Some("Motion"));
    assert_eq!(first("xyzzy"), None);
    assert!(search(" ").is_empty());
}

#[test]
fn from_the_search_to_a_change_in_every_window() {
    let (mut theatre, stage) = open("", 1200.0);
    let other = theatre.open(Place::new("settings", "interface.motion"), size(px(900.0), px(600.0)));
    theatre.studio.photograph_both(&stage, "settings-display");

    theatre.studio.press(&stage, "/");
    theatre.studio.write(&stage, "colour");
    assert!(theatre.studio.has(&stage, "Theme, Interface › Display and reading"));
    theatre.studio.photograph_both(&stage, "settings-search");
    theatre.studio.press(&stage, "enter");
    assert!(theatre.studio.has(&stage, "Theme: System"));
    theatre.studio.photograph(&stage, "settings-found");

    theatre.studio.click(&stage, "Theme: System");
    theatre.studio.photograph(&stage, "settings-themes");
    theatre.studio.click(&stage, "Midnight");
    theatre.until(&stage, "the night", |_, cx| cx.look().choices.scheme == Scheme::Midnight);
    assert!(theatre.studio.has(&other, "Follow system"), "the other window is drawn as well");
    theatre.studio.click(&stage, "Large");
    theatre.studio.click(&stage, "Mono");
    theatre.studio.click(&stage, "Higher contrast");
    theatre.until(&stage, "the larger text", |_, cx| {
        let choices = cx.look().choices;
        choices.text_scale == TextScale::Large && choices.high_contrast
    });
    let profile = stored(&mut theatre, &stage, "keating:learner-profile:v2");
    assert_eq!((&profile["textScale"], &profile["highContrast"]), (&"large".into(), &true.into()));
    assert_eq!(stored(&mut theatre, &stage, "keating_ui_settings")["replyTypeface"], "mono");
    theatre.studio.photograph(&stage, "settings-changed");
    theatre.studio.press(&stage, "ctrl-=");
    theatre.until(&stage, "even larger text", |_, cx| cx.look().choices.text_scale == TextScale::Larger);
    theatre.studio.press(&stage, "ctrl--");
    theatre.until(&stage, "the text as before", |_, cx| cx.look().choices.text_scale == TextScale::Large);

    // The next day everything is as it was left.
    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::new("settings", "contrast"), size(px(1200.0), px(860.0)));
    assert!(theatre.studio.has(&stage, "Theme: Midnight"));
    let look = theatre.studio.act(&stage, |_, cx| cx.look().choices);
    assert_eq!((look.scheme, look.text_scale), (Scheme::Midnight, TextScale::Large));
}

#[test]
fn the_page_holds_in_a_narrow_window_and_with_larger_text() {
    let (mut theatre, stage) = open("", 760.0);
    theatre.studio.photograph_both(&stage, "settings-narrow");
    let needs = Choices {
        text_scale: TextScale::Larger,
        high_contrast: true,
        dyslexia_font: true,
        reduce_motion: true,
        ..Choices::default()
    };
    theatre.studio.choose(&stage, needs);
    theatre.studio.photograph(&stage, "settings-larger");
    // Where the outline has no room, a menu takes its place.
    theatre.studio.click(&stage, "Section: Display and reading");
    theatre.studio.click(&stage, "Getting around");
    assert!(theatre.studio.act(&stage, |window, _| has(window, "Section: Getting around")));
    theatre.studio.photograph(&stage, "settings-keys");
}

#[test]
fn the_learner_can_ask_again_for_pictures_from_one_site() {
    use keating_frame::ActiveKeating as _;
    use serde_json::json;

    const SITES: &str = "keating:picture-sites";
    let mut theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    let sites = ["images.example.com", "maps.example.com"];
    let saving = theatre.studio.cx.update(|cx| cx.keating().store.settings().set(SITES, &sites));
    theatre.run(saving).expect("picture permissions are saved");

    let privacy = || Place::new("settings", "data.privacy");
    let room = size(px(1200.0), px(1200.0));
    let found = search("image permissions");
    let setting = found.first().expect("picture permissions appear in the settings search");
    assert_eq!(setting.label, "Pictures from the web");
    let stage = theatre.open(Place::new("settings", setting.to.address()), room);
    assert!(theatre.studio.has(&stage, "Pictures from the web"));
    theatre.studio.photograph(&stage, "settings-picture-permissions");
    theatre.studio.click(&stage, "Ask again for images.example.com");
    theatre.until(&stage, "only the map site remains", |window, _| {
        !has(window, "Ask again for images.example.com") && has(window, "Ask again for maps.example.com")
    });

    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(privacy(), room);
    assert_eq!(stored(&mut theatre, &stage, SITES), json!(["maps.example.com"]));
    assert!(!theatre.studio.has(&stage, "Ask again for images.example.com"));
    theatre.studio.click(&stage, "Ask again for maps.example.com");
    theatre.until(&stage, "no site is allowed", |window, _| {
        has(window, "Keating asks before loading pictures from any site.")
    });
    assert_eq!(stored(&mut theatre, &stage, SITES), json!([]));
}

#[test]
fn a_learner_decides_what_they_hear() {
    let (mut theatre, stage) = open("interface.sound", 1200.0);
    let heard = keating_sound::fake::heard;
    heard();
    theatre.studio.photograph_both(&stage, "settings-sound");

    // A press on the slider and a step with the arrow key are heard once they are done, and saved.
    theatre.studio.click(&stage, "Answer sounds");
    assert_eq!(heard(), ["quiz.correct"]);
    theatre.studio.press(&stage, "right");
    assert_eq!(heard(), ["quiz.correct"]);
    let sound = |theatre: &mut Theatre| stored(theatre, &stage, "keating_ui_settings")["sound"].clone();
    assert_eq!(sound(&mut theatre)["levels"]["learning"], 55.0);
    theatre.studio.click(&stage, "Preview game sounds");
    assert_eq!(heard(), ["arcade.start"]);
    theatre.studio.click(&stage, "Essential only");
    assert_eq!(sound(&mut theatre)["essentialOnly"], true);

    let switch = |theatre: &mut Theatre| {
        theatre.studio.act(&stage, |window, cx| {
            let switches = window.find_all_by_role(gpui::Role::Switch);
            let place = switches.first().expect("the switch for all sounds").bounds().center();
            window.pointer_move(place, None, cx);
            window.pointer_down(place, gpui::MouseButton::Left, cx);
            window.pointer_up(place, gpui::MouseButton::Left, cx);
        });
    };
    switch(&mut theatre);
    assert_eq!(sound(&mut theatre)["muted"], true);
    theatre.studio.photograph(&stage, "settings-sound-off");
    theatre.studio.click(&stage, "Preview game sounds");
    assert!(heard().is_empty(), "nothing to preview while the sound is off");
    switch(&mut theatre);
    assert_eq!(heard(), ["chat.reply.complete"]);

    let (mut theatre, stage) = open("sound-music", 760.0);
    theatre.studio.photograph(&stage, "settings-sound-narrow");
}
