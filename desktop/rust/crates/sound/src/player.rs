//! What a cue may do to the others: a cooldown, a limit on voices, and nothing at all when the learner wants quiet. It
//! makes the samples of a cue and leaves the mixing to [`crate::mixer`]. The Rust version of
//! `web/src/keating/sound/player.ts`, without the parts that only a browser needs.

use std::{collections::HashMap, sync::Arc};

use keating_contracts::sound::{SoundCategory, SoundSettings};

use crate::{
    Options,
    catalogue::{CATALOGUE, Cue, Layer, Source, resolve, transpose},
    mixer::{Gains, Order, Voice},
    recipes::{self, Sung, cook},
    recording::{self, FADE_IN, Take},
};

const MOST_VOICES: usize = 16;
/// Notes stay between these however far a cue is moved, and a noise within a fifth of itself. In semitones.
const LOWEST: f32 = -12.0;
const HIGHEST: f32 = 19.0;
const NOISE_REACH: f32 = 7.0;

pub(crate) fn decibels(db: f32) -> f32 {
    10.0_f32.powf(db / 20.0)
}

fn ratio(semitones: f32) -> f32 {
    2.0_f32.powf(semitones / 12.0)
}

/// Gives numbers from 0 up to 1.
pub type Random = Box<dyn FnMut() -> f32 + Send>;

pub struct Player {
    settings: SoundSettings,
    is_held: bool,
    /// Of the speakers.
    rate: f32,
    noise: Vec<f32>,
    takes: HashMap<String, Arc<Take>>,
    last_take: HashMap<String, String>,
    last_played: HashMap<&'static str, u64>,
    sounding: Vec<Sounding>,
    next: u64,
    random: Random,
}

struct Sounding {
    key: u64,
    id: &'static str,
    /// In milliseconds.
    until: u64,
}

impl Player {
    pub fn new(settings: SoundSettings, rate: f32, random: Random) -> Self {
        Self {
            settings,
            is_held: false,
            rate,
            noise: recipes::noise(rate),
            takes: HashMap::new(),
            last_take: HashMap::new(),
            last_played: HashMap::new(),
            sounding: Vec::new(),
            next: 0,
            random,
        }
    }

    /// The speakers want another number of samples in a second.
    pub fn set_rate(&mut self, rate: f32) {
        if rate != self.rate {
            (self.rate, self.noise) = (rate, recipes::noise(rate));
        }
        self.sounding.clear();
    }

    pub fn is_quiet(&self) -> bool {
        self.settings.muted || self.is_held
    }

    /// A cue that something calls for. Often nothing comes of it. `now` is in milliseconds.
    pub fn play(&mut self, id: &str, options: Options, now: u64) -> Vec<Order> {
        if self.is_quiet() || options.intensity <= 0.0 {
            return Vec::new();
        }
        let Some((id, cue)) = resolve(id).filter(|(_, cue)| cue.essential || !self.settings.essential_only) else {
            return Vec::new();
        };
        if self.last_played.get(id).is_some_and(|last| now.saturating_sub(*last) < cue.cooldown) {
            return Vec::new();
        }
        self.last_played.insert(id, now);
        self.perform(id, cue, options, now)
    }

    /// A cue that the learner pressed a button to hear, so it ignores "essential only" and the cooldown. It still obeys
    /// mute.
    pub fn preview(&mut self, id: &str, now: u64) -> Vec<Order> {
        match resolve(id) {
            Some((id, cue)) if !self.is_quiet() => self.perform(id, cue, Options::default(), now),
            _ => Vec::new(),
        }
    }

    pub fn configure(&mut self, settings: SoundSettings) -> Vec<Order> {
        self.settings = settings;
        self.settle()
    }

    /// Holds everything back while something else needs the room. Cues that arrive meanwhile are dropped.
    pub fn hold(&mut self, is_held: bool) -> Vec<Order> {
        self.is_held = is_held;
        self.settle()
    }

    /// Brings every gain in line with the settings, and stops what is playing when there should be nothing to hear.
    pub fn settle(&mut self) -> Vec<Order> {
        let mix = |category| decibels(CATALOGUE.mix.get(&category).copied().unwrap_or_default());
        let gains = Gains {
            master: if self.is_quiet() { 0.0 } else { self.settings.master() as f32 },
            buses: SoundCategory::ALL.map(|category| self.settings.gain(category) as f32 * mix(category)),
        };
        let mut orders = vec![Order::Gains(gains)];
        if self.is_quiet() {
            orders.extend(self.sounding.drain(..).map(|voice| Order::Release(voice.key)));
        }
        orders
    }

    /// Reads the next recording that nobody needed yet, so that it is there at once. False when there is none left.
    pub fn warm(&mut self) -> bool {
        let names = CATALOGUE.recordings.keys().flat_map(|recording| recording::takes(recording));
        let Some(name) = names.into_iter().find(|name| !self.takes.contains_key(name)) else { return false };
        self.take(&name);
        true
    }

    fn take(&mut self, name: &str) -> Arc<Take> {
        self.takes.entry(name.to_owned()).or_insert_with(|| Arc::new(recording::read(name))).clone()
    }

    /// A take of a recording, and not the one it played last if there is another.
    fn pick(&mut self, recording: &str) -> Arc<Take> {
        let mut takes = recording::takes(recording);
        if takes.len() > 1 {
            takes.retain(|take| self.last_take.get(recording) != Some(take));
        }
        let place = ((self.random)() * takes.len() as f32) as usize;
        let name = takes.swap_remove(place.min(takes.len().saturating_sub(1)));
        self.last_take.insert(recording.to_owned(), name.clone());
        self.take(&name)
    }

    fn spread(&mut self, range: f32) -> f32 {
        ((self.random)() * 2.0 - 1.0) * range
    }

    fn perform(&mut self, id: &'static str, cue: &'static Cue, options: Options, now: u64) -> Vec<Order> {
        self.sounding.retain(|voice| voice.until > now);
        let mut orders = Vec::new();
        if self.sounding.iter().filter(|voice| voice.id == id).count() >= cue.voices {
            let oldest = self.sounding.iter().position(|voice| voice.id == id).unwrap_or_default();
            orders.push(Order::Release(self.sounding.remove(oldest).key));
        }
        if self.sounding.len() >= MOST_VOICES {
            orders.push(Order::Release(self.sounding.remove(0).key));
        }

        let gain = decibels(cue.level + self.spread(1.0)) * options.intensity.min(1.0);
        let shift = reach(cue, options.pitch);
        let has_notes = cue.layers.iter().any(|layer| layer.note.is_some());
        let mut samples = Vec::new();
        for layer in &cue.layers {
            // A note is played in tune. A noise drifts, and only follows the pitch when there is no note to carry it.
            let shift = match layer.note {
                Some(_) => shift,
                None => (if has_notes { 0.0 } else { shift }) + self.spread(0.5),
            };
            self.sound(layer, shift, &mut samples);
        }
        let (left, right) = match options.pan.clamp(-1.0, 1.0) {
            0.0 => (gain, gain),
            pan => {
                let angle = (pan + 1.0) / 4.0 * std::f32::consts::PI;
                (gain * angle.cos(), gain * angle.sin())
            }
        };
        let key = self.next;
        self.next += 1;
        self.sounding.push(Sounding { key, id, until: now + (samples.len() as f32 / self.rate * 1000.0) as u64 });
        orders.push(Order::Start(Voice { key, category: cue.category, samples, left, right }));
        orders
    }

    /// Adds one layer to the cue.
    fn sound(&mut self, layer: &Layer, shift: f32, out: &mut Vec<f32>) {
        let from = (layer.at * self.rate).round() as usize;
        let level = decibels(layer.gain);
        let moved = |note: Option<f32>| note.map_or(shift, |note| transpose(note, shift));
        let pitch = moved(layer.note);
        match &layer.source {
            Source::Recipe(recipe) => {
                let to = if layer.to.is_some() { moved(layer.to) } else { pitch };
                let sung = Sung { level, ratio: ratio(pitch), to: ratio(to) };
                cook(*recipe, sung, out, from, &self.noise, self.rate);
            }
            Source::File(recording) => {
                let take = self.pick(recording);
                add(&take, out, from, level, ratio(pitch) * take.rate / self.rate, self.rate);
            }
        }
    }
}

/// How many of the semitones asked for a cue can move without leaving its range.
fn reach(cue: &Cue, pitch: f32) -> f32 {
    let notes = || cue.layers.iter().filter_map(|layer| Some([layer.note?, layer.to.or(layer.note)?])).flatten();
    let (down, up) = match notes().next() {
        Some(_) => (LOWEST - notes().fold(f32::MAX, f32::min), HIGHEST - notes().fold(f32::MIN, f32::max)),
        None => (-NOISE_REACH, NOISE_REACH),
    };
    pitch.clamp(down.min(0.0), up.max(0.0))
}

/// Adds a take, read at another speed. Between two samples it follows the curve through the four around them.
fn add(take: &Take, out: &mut Vec<f32>, from: usize, level: f32, step: f32, rate: f32) {
    let there = take.samples.get(take.onset..).unwrap_or_default();
    let count = (there.len() as f32 / step) as usize;
    if out.len() < from + count {
        out.resize(from + count, 0.0);
    }
    let at = |index: isize| usize::try_from(index).ok().and_then(|index| there.get(index)).copied().unwrap_or(0.0);
    // The end of a file is a cut as well.
    let fade = FADE_IN * rate;
    for (index, place) in out[from..from + count].iter_mut().enumerate() {
        let position = f64::from(step) * index as f64;
        let (whole, part) = (position as isize, position.fract() as f32);
        let [before, a, b, after] = [at(whole - 1), at(whole), at(whole + 1), at(whole + 2)];
        let curve = a + 0.5
            * part
            * (b - before
                + part * (2.0 * before - 5.0 * a + 4.0 * b - after + part * (3.0 * (a - b) + after - before)));
        let opened = if take.onset > 0 { (index as f32 / fade).min(1.0) } else { 1.0 };
        let closing = ((count - index) as f32 / fade).min(1.0);
        *place += curve * level * opened * closing;
    }
}
