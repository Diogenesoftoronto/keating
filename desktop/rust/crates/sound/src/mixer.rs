//! Mixes the voices that sound at one moment. It runs where the computer asks for the next few milliseconds, so it never
//! waits and never asks for memory. Everything leaves through one limiter.

use keating_contracts::sound::SoundCategory;

/// A cue, ready to be heard.
#[derive(Debug)]
pub struct Voice {
    pub key: u64,
    pub category: SoundCategory,
    pub samples: Vec<f32>,
    pub left: f32,
    pub right: f32,
}

#[derive(Debug, Clone, Copy)]
pub struct Gains {
    pub master: f32,
    /// In the order of [`SoundCategory::ALL`].
    pub buses: [f32; 5],
}

#[derive(Debug)]
pub enum Order {
    Start(Voice),
    /// Fades a voice out, fast but without a click.
    Release(u64),
    Gains(Gains),
}

/// What steps back while a category speaks: how an answer went matters more than a click.
fn gives_way(category: SoundCategory) -> &'static [SoundCategory] {
    match category {
        SoundCategory::Learning => &[SoundCategory::Interface, SoundCategory::Companion],
        SoundCategory::Music => &[SoundCategory::Interface, SoundCategory::Companion, SoundCategory::Games],
        _ => &[],
    }
}

/// So far it steps back: 10 dB.
const DUCK: f32 = 0.316_228;
/// Seconds for most of the way: down, up again, to another volume, and out.
const DOWN: f32 = 0.015;
const UP: f32 = 0.12;
const TURN: f32 = 0.015;
const OUT: f32 = 0.008;
/// The player never has more than sixteen at once; the others are fading out.
const ROOM: usize = 64;

struct Playing {
    voice: Voice,
    at: usize,
    fade: f32,
    is_leaving: bool,
}

#[derive(Clone, Copy)]
struct Bus {
    gain: f32,
    wanted: f32,
    duck: f32,
    /// Samples for which it still steps back.
    ducked: usize,
}

pub struct Mixer {
    voices: Vec<Playing>,
    /// Voices that are over. Their memory is given back elsewhere.
    pub over: Vec<Voice>,
    buses: [Bus; 5],
    master: f32,
    wanted: f32,
    limiter: Limiter,
    down: f32,
    up: f32,
    turn: f32,
    out: f32,
}

impl Mixer {
    pub fn new(rate: f32) -> Self {
        let share = |seconds: f32| 1.0 - (-1.0 / (seconds * rate)).exp();
        Self {
            voices: Vec::with_capacity(ROOM),
            over: Vec::with_capacity(ROOM),
            buses: [Bus { gain: 0.0, wanted: 0.0, duck: 1.0, ducked: 0 }; 5],
            master: 0.0,
            wanted: 0.0,
            limiter: Limiter::new(rate),
            down: share(DOWN),
            up: share(UP),
            turn: share(TURN),
            out: share(OUT),
        }
    }

    pub fn follow(&mut self, order: Order) {
        match order {
            Order::Start(voice) => {
                if self.voices.len() == ROOM {
                    let first = self.voices.remove(0);
                    self.put_away(first.voice);
                }
                for category in gives_way(voice.category) {
                    let bus = &mut self.buses[*category as usize];
                    bus.ducked = bus.ducked.max(voice.samples.len());
                }
                self.voices.push(Playing { voice, at: 0, fade: 1.0, is_leaving: false });
            }
            Order::Release(key) => {
                for playing in self.voices.iter_mut().filter(|playing| playing.voice.key == key) {
                    playing.is_leaving = true;
                }
            }
            Order::Gains(gains) => {
                self.wanted = gains.master;
                // Nothing is heard yet, so there is nothing to turn slowly.
                let is_idle = self.voices.is_empty();
                for (bus, wanted) in self.buses.iter_mut().zip(gains.buses) {
                    bus.wanted = wanted;
                    if is_idle {
                        bus.gain = wanted;
                    }
                }
                if is_idle {
                    self.master = gains.master;
                }
            }
        }
    }

    pub fn is_idle(&self) -> bool {
        self.voices.is_empty()
    }

    fn put_away(&mut self, voice: Voice) {
        if self.over.len() < ROOM {
            self.over.push(voice);
        }
    }

    /// The next sample for the left and the right speaker.
    pub fn frame(&mut self) -> [f32; 2] {
        let mut buses = [[0.0_f32; 2]; 5];
        let mut index = 0;
        while let Some(playing) = self.voices.get_mut(index) {
            if playing.is_leaving {
                playing.fade -= playing.fade * self.out;
            }
            let Some(sample) = playing.voice.samples.get(playing.at).filter(|_| playing.fade > 0.001) else {
                let playing = self.voices.remove(index);
                self.put_away(playing.voice);
                continue;
            };
            let bus = &mut buses[playing.voice.category as usize];
            bus[0] += sample * playing.fade * playing.voice.left;
            bus[1] += sample * playing.fade * playing.voice.right;
            playing.at += 1;
            index += 1;
        }
        let (mut left, mut right) = (0.0, 0.0);
        for (bus, sound) in self.buses.iter_mut().zip(buses) {
            bus.gain += (bus.wanted - bus.gain) * self.turn;
            if bus.ducked > 0 {
                bus.ducked -= 1;
                bus.duck += (DUCK - bus.duck) * self.down;
            } else {
                bus.duck += (1.0 - bus.duck) * self.up;
            }
            left += sound[0] * bus.gain * bus.duck;
            right += sound[1] * bus.gain * bus.duck;
        }
        self.master += (self.wanted - self.master) * self.turn;
        self.limiter.next([left * self.master, right * self.master])
    }
}

/// Holds back what would be too loud. It hears everything a moment before it is let through.
struct Limiter {
    ahead: Vec<[f32; 2]>,
    at: usize,
    gain: f32,
    attack: f32,
    release: f32,
}

impl Limiter {
    /// Of the highest sample: 6 dB below it.
    const THRESHOLD: f32 = 0.501_187;
    const RATIO: f32 = 20.0;
    /// In seconds.
    const AHEAD: f32 = 0.003;

    fn new(rate: f32) -> Self {
        let share = |seconds: f32| 1.0 - (-1.0 / (seconds * rate)).exp();
        let ahead = vec![[0.0; 2]; ((Self::AHEAD * rate) as usize).max(1)];
        Self { ahead, at: 0, gain: 1.0, attack: share(Self::AHEAD / 6.0), release: share(0.12) }
    }

    fn next(&mut self, sound: [f32; 2]) -> [f32; 2] {
        let loudest = sound[0].abs().max(sound[1].abs());
        let wanted =
            if loudest > Self::THRESHOLD { (loudest / Self::THRESHOLD).powf(1.0 / Self::RATIO - 1.0) } else { 1.0 };
        self.gain += (wanted - self.gain) * if wanted < self.gain { self.attack } else { self.release };
        let now = std::mem::replace(&mut self.ahead[self.at], sound);
        self.at = (self.at + 1) % self.ahead.len();
        now.map(|sample| (sample * self.gain).clamp(-1.0, 1.0))
    }
}
