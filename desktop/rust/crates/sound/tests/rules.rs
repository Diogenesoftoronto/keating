//! Holds the sounds to what was recorded from the web app.

use keating_cases::{gives, hold};
use keating_contracts::sound::{SoundCategory, SoundSettings};
use keating_sound::{
    catalogue::{CATALOGUE, resolve, transpose},
    recording,
};
use serde_json::{Value, json};

#[test]
fn names_notes_choices_and_beginnings() {
    hold("sound", |call, args, _| match call {
        "resolves" => gives(args.get::<Vec<String>>(0).iter().map(|id| Some(resolve(id)?.0)).collect::<Vec<_>>()),
        "transposes" => gives(
            args.get::<Vec<(f32, f32)>>(0)
                .iter()
                .map(|(note, semitones)| f64::from(transpose(*note, *semitones)))
                .collect::<Vec<_>>(),
        ),
        "gains" => {
            let settings = SoundSettings::read(&args.get::<Value>(0), &args.get::<Value>(1));
            let levels = SoundCategory::ALL.map(|category| settings.gain(category));
            gives(json!({ "settings": settings, "master": settings.master(), "levels": levels }))
        }
        "begins" => {
            let parts = args.get::<Vec<(usize, f32)>>(0);
            let samples: Vec<_> = parts.iter().flat_map(|(length, level)| vec![*level; *length]).collect();
            gives((f64::from(recording::onset(&samples, args.get(1))) * 1e6).round() / 1e6)
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn every_recording_travels_with_the_app() {
    for name in CATALOGUE.recordings.keys().flat_map(|recording| recording::takes(recording)) {
        let take = recording::read(&name);
        assert!(take.samples.len() > 1_000 && take.rate == 44_100.0, "{name} cannot be read");
    }
}
