//! The learner's choices are read as in the web app.

use keating_cases::{gives, hold};
use keating_contracts::{
    first_run::{self, Access, End, Intake, Stand, Step},
    json,
    profile::{Part, Profile},
    pursuit,
    ui_settings::UiSettings,
};
use serde_json::{Value, json};

#[test]
fn choices_about_the_interface() {
    hold("ui-settings", |call, args, _| match call {
        "chosen" => gives({
            let settings = UiSettings::read(&args.get::<Value>(0)).to_value();
            let names = [
                "replyTypeface",
                "reasoningLevel",
                "showToolUi",
                "showReasoning",
                "autoExpandReasoning",
                "webSearch",
                "visualEffects",
                "sound",
            ];
            names.map(|name| (name, settings[name].clone())).into_iter().collect::<std::collections::BTreeMap<_, _>>()
        }),
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn a_change_keeps_what_this_app_does_not_know() {
    let stored = json!({ "schemaVersion": 2, "alternativeResponseChance": 0.05, "showReasoning": false });
    let mut settings = UiSettings::read(&stored);
    settings.show_tool_ui = true;
    let value = settings.to_value();
    assert_eq!(value["schemaVersion"], 2);
    assert_eq!(value["alternativeResponseChance"], 0.05);
    assert_eq!((&value["showReasoning"], &value["showToolUi"]), (&json!(false), &json!(true)));
}

#[test]
fn what_learners_say_about_themselves() {
    hold("declared-profile", |call, args, _| match call {
        "parseDeclaredProfile" => gives(Profile::read(&args.get(0)).to_value()),
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn what_learners_are_working_on() {
    hold("pursuits", |call, args, _| {
        let pursuits = pursuit::normalized(&args.get::<Value>(0));
        let id = || args.get::<String>(1);
        let now = |options: Value| options["now"].as_i64().unwrap();
        gives(match call {
            "normalizePursuits" => pursuits,
            "startPursuit" => {
                let wanted = args.get::<Value>(1);
                let text = |field: &str| wanted[field].as_str().unwrap_or_default().to_owned();
                pursuit::start(&pursuits, &text("title"), &text("motivation"), now(wanted.clone()))
            }
            "setCurrentPursuit" => pursuit::take_up(&pursuits, &id(), now(args.get(2))),
            "setAsidePursuit" => pursuit::end(&pursuits, &id(), pursuit::Status::Dormant, now(args.get(2))),
            "retirePursuit" => pursuit::end(&pursuits, &id(), pursuit::Status::Achieved, now(args.get(3))),
            _ => panic!("{call} is not written in Rust"),
        })
    });
}

#[test]
fn the_parts_of_a_profile_count_their_answers() {
    let mut profile = Profile::default();
    assert_eq!(profile.answered().count(), 0);
    profile.set("examplesFirst", false);
    profile.set("tone", "warm");
    profile.set("tone", "loud");
    profile.set("notes", "I sail.");
    assert_eq!((profile.count(Part::Pedagogy), profile.count(Part::Notes)), (1, 1));
}

#[test]
fn the_first_run_goes_on_where_the_learner_left_it() {
    hold("first-run", |call, args, now| match call {
        "read" => gives({
            // Nothing stored, and nothing that can be read, are the same.
            let stored = args.get::<Option<String>>(0).and_then(|text| json::parse(&text).ok()).unwrap_or_default();
            let (stand, is_over) = (Stand::read(&stored), first_run::is_over(&stored));
            let written = stand.to_value();
            json!({ "isOver": is_over, "step": written["step"], "access": written["access"], "mode": written["mode"] })
        }),
        "written" => {
            let step = Step::ALL[args.get::<usize>(1)];
            match args.get::<String>(0).as_str() {
                "completed" => gives(End::Completed.to_value(now.unwrap())),
                "skipped" => gives(End::Skipped(step).to_value(now.unwrap())),
                _ => gives(Stand { step, access: Access::OwnKey, intake: Intake::Form }.to_value()),
            }
        }
        _ => panic!("{call} is not written in Rust"),
    });
}
