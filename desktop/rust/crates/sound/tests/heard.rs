//! What reaches the speakers, without speakers: cues go through the player and the mixer, and are measured.

use keating_contracts::sound::{SoundCategory, SoundSettings};
use keating_sound::{
    Options,
    catalogue::{CATALOGUE, cues},
    mixer::{Mixer, Order},
    player::Player,
};
use serde_json::Value;

const RATE: usize = 48_000;

/// A player that never varies: always the middle take, always the level of the catalogue.
fn player(settings: SoundSettings) -> Player {
    Player::new(settings, RATE as f32, Box::new(|| 0.5))
}

struct Room {
    player: Player,
    mixer: Mixer,
    now: u64,
}

impl Room {
    fn new(settings: SoundSettings) -> Self {
        let mut room = Self { player: player(settings), mixer: Mixer::new(RATE as f32), now: 0 };
        let orders = room.player.settle();
        room.follow(orders);
        room
    }

    fn follow(&mut self, orders: Vec<Order>) {
        orders.into_iter().for_each(|order| self.mixer.follow(order));
    }

    /// Calls for a cue, and says how many voices it began.
    fn play(&mut self, id: &str) -> usize {
        self.play_with(id, Options::default())
    }

    fn play_with(&mut self, id: &str, options: Options) -> usize {
        let orders = self.player.play(id, options, self.now);
        let begun = orders.iter().filter(|order| matches!(order, Order::Start(_))).count();
        self.follow(orders);
        begun
    }

    /// What comes out of both speakers in so many milliseconds.
    fn listen(&mut self, ms: u64) -> Vec<[f32; 2]> {
        self.now += ms;
        (0..ms as usize * RATE / 1000).map(|_| self.mixer.frame()).collect()
    }

    fn left(&mut self, ms: u64) -> Vec<f32> {
        self.listen(ms).into_iter().map(|[left, _]| left).collect()
    }
}

fn biquad(input: &[f64], [b0, b1, b2, a1, a2]: [f64; 5]) -> Vec<f64> {
    let (mut x1, mut x2, mut y1, mut y2) = (0.0, 0.0, 0.0, 0.0);
    let next = |x: &f64| {
        let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        (x2, x1, y2, y1) = (x1, *x, y1, y);
        y
    };
    input.iter().map(next).collect()
}

/// Loudness of the loudest eighth of a second, K-weighted, in LUFS, measured as the web app's test does it.
fn loudness(samples: &[f32]) -> f64 {
    let samples: Vec<_> = samples.iter().map(|sample| f64::from(*sample)).collect();
    let first = [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585];
    let weighted = biquad(&biquad(&samples, first), [1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621]);
    let window = RATE / 8;
    let (mut sum, mut most) = (0.0, 0.0_f64);
    for index in 0..weighted.len() {
        sum += weighted[index].powi(2) - if index >= window { weighted[index - window].powi(2) } else { 0.0 };
        most = most.max(sum);
    }
    -0.691 + 10.0 * (most / window as f64).max(1e-12).log10()
}

fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0, |most, sample| sample.abs().max(most))
}

/// The first millisecond that is within 20 dB of the loudest one.
fn begins(samples: &[f32]) -> usize {
    let levels: Vec<f32> = samples
        .as_chunks::<{ RATE / 1000 }>()
        .0
        .iter()
        .map(|part| part.iter().map(|sample| sample * sample).sum())
        .collect();
    let loudest = levels.iter().copied().fold(0.0, f32::max);
    levels.iter().position(|level| *level > 0.0 && *level >= loudest / 100.0).unwrap_or_default()
}

/// Every cue is as loud as in the web app, whose own player was measured in Chromium, and can be heard as soon.
#[test]
fn every_cue_sounds_as_it_does_on_the_web() {
    let web: Value = serde_json::from_str(include_str!("../../../../contract/sounds-heard.json")).unwrap();
    let mut wrong = Vec::new();
    for (id, _) in cues() {
        let of = |item: &&Value| item["id"] == id && item["take"] == 1;
        let web = web.as_array().unwrap().iter().find(of).unwrap_or_else(|| panic!("{id} was not measured"));
        let mut room = Room::new(SoundSettings::default());
        room.play(id);
        let samples = room.left(4_000);
        let (found, begun) = (loudness(&samples), begins(&samples) as f64);
        let (loud, begins) = (web["loudness"].as_f64().unwrap(), web["begins"].as_f64().unwrap());
        if (found - loud).abs() > 0.8 || begun > begins + 3.0 || begun < begins - 12.0 {
            wrong.push(format!("{id}: {found:.1} LUFS after {begun} ms, not {loud:.1} after {begins}"));
        }
    }
    assert!(wrong.is_empty(), "{} cues are off:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn no_cue_begins_or_ends_with_a_click() {
    for (id, _) in cues() {
        let mut room = Room::new(SoundSettings::default());
        room.play(id);
        let samples = room.left(4_000);
        assert!(samples[0].abs() < 0.001, "{id} begins with a jump");
        let end = samples.iter().rposition(|sample| *sample != 0.0).unwrap();
        assert!(end < samples.len() - 1, "{id} is longer than this test");
        assert!(samples[end].abs() < 0.002, "{id} ends with a jump of {}", samples[end]);
    }
}

/// A run-up at full volume is held back, and what is stopped in the middle fades.
#[test]
fn a_pile_up_does_not_clip_and_mute_does_not_click() {
    let mut settings = SoundSettings { volume: 100.0, ..Default::default() };
    SoundCategory::ALL.into_iter().for_each(|category| settings.levels.set(category, 100.0));
    let mut room = Room::new(settings.clone());
    let pile = [
        "quiz.correct",
        "quiz.wrong",
        "quiz.complete",
        "course.complete",
        "arcade.win",
        "arcade.streak",
        "kit.crate.open.masterwork",
        "chat.error",
    ];
    assert_eq!(pile.iter().map(|id| room.play(id)).sum::<usize>(), pile.len());
    assert!(peak(&room.left(600)) < 1.0);

    let loud = room.left(100);
    let jump = |samples: &[f32]| samples.windows(2).fold(0.0_f32, |most, pair| most.max((pair[1] - pair[0]).abs()));
    let orders = room.player.configure(SoundSettings { muted: true, ..settings });
    room.follow(orders);
    let after = room.left(200);
    assert!(jump(&after) <= jump(&loud) * 1.2, "it stops with a click");
    assert!((after[0] - loud[loud.len() - 1]).abs() <= jump(&loud) * 1.2, "it stops with a click");
    assert!(peak(&after[RATE / 10..]) < 0.001, "it goes on");
    assert_eq!(room.play("quiz.correct"), 0);
}

#[test]
fn a_learner_decides_what_plays() {
    let mut room = Room::new(SoundSettings { essential_only: true, ..Default::default() });
    for id in ["quiz.correct", "quiz.wrong", "chat.reply.complete", "chat.error"] {
        assert_eq!(room.play(id), 1, "{id}");
    }
    for id in ["chat.send", "flashcard.flip", "companion.happy", "arcade.move", "weather.rain"] {
        assert_eq!(room.play(id), 0, "{id}");
    }
    // Somebody who presses a button to hear it does hear it.
    assert_eq!(room.player.preview("chat.send", 0).len(), 1);
    assert_eq!(room.player.preview("chat.send", 0).len(), 1);
    room.player.hold(true);
    assert_eq!(room.play("quiz.correct") + room.player.preview("chat.send", 0).len(), 0);
    room.player.hold(false);
    room.listen(1_000);
    assert_eq!(room.play("quiz.correct"), 1);
}

#[test]
fn a_volume_changes_its_own_kind_only() {
    let heard = |change: fn(&mut SoundSettings), id: &str| {
        let mut settings = SoundSettings::default();
        change(&mut settings);
        let mut room = Room::new(settings);
        room.play(id);
        peak(&room.left(300))
    };
    let usual = heard(|_| (), "arcade.combo");
    let is = |found: f32, wanted: f32| assert!((found - wanted).abs() < wanted * 0.02 + 1e-4, "{found}, not {wanted}");
    is(heard(|settings| settings.levels.games = 40.0, "arcade.combo"), usual / 4.0);
    is(heard(|settings| settings.volume = 35.0, "arcade.combo"), usual / 4.0);
    is(heard(|settings| settings.levels.learning = 0.0, "arcade.combo"), usual);
    is(heard(|settings| settings.levels.games = 0.0, "arcade.combo"), 0.0);
}

#[test]
fn a_cue_waits_for_its_turn_and_gives_way() {
    let mut room = Room::new(SoundSettings::default());
    assert_eq!(room.play("arcade.sort.move"), 1);
    room.listen(40);
    assert_eq!(room.play("arcade.other.move"), 0);
    room.listen(10);
    assert_eq!(room.play("arcade.other.move"), 1);

    // The fifth of four voices takes the place of the oldest.
    let released = |orders: Vec<Order>| orders.iter().filter(|order| matches!(order, Order::Release(_))).count();
    let mut given = Vec::new();
    for pitch in 0..5 {
        room.now += 60;
        given.push(released(room.player.play("arcade.combo", Options::pitch(pitch as f32), room.now)));
    }
    assert_eq!(given, [0, 0, 0, 0, 1]);
}

#[test]
fn an_answer_makes_the_clicks_step_back() {
    let clicks = |answer: Option<&str>| {
        let mut room = Room::new(SoundSettings::default());
        answer.map(|answer| room.play(answer));
        room.listen(100);
        // The long part of the answer is quiet enough at both ends to hear the click beside it in the right speaker.
        room.play_with("companion.sleepy", Options::default().pan(1.0));
        let samples = room.listen(150);
        samples.into_iter().map(|[left, right]| (right - left).abs()).fold(0.0, f32::max)
    };
    let (alone, beside) = (clicks(None), clicks(Some("quiz.complete")));
    assert!(beside < alone * 0.45, "{beside} beside an answer, {alone} alone");
}

#[test]
fn a_run_rises_and_stays_in_the_middle_of_the_speakers() {
    // How often the sound crosses the middle says how high it is.
    let height = |pitch: f32| {
        let mut room = Room::new(SoundSettings::default());
        room.play_with("companion", Options::pitch(pitch));
        let samples = room.left(70);
        samples.windows(2).filter(|pair| pair[0] <= 0.0 && pair[1] > 0.0).count() as f32
    };
    assert!(height(-12.0) < height(0.0) * 0.6);
    let mut room = Room::new(SoundSettings::default());
    room.play_with("arcade.combo", Options::default().pan(3.0));
    let heard = room.listen(200);
    assert!(heard.iter().all(|[left, _]| left.abs() < 1e-6) && heard.iter().any(|[_, right]| right.abs() > 0.01));
    assert!(CATALOGUE.mix.values().all(|level| *level < 0.0));
}
