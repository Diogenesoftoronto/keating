//! The synthesized half of the palette: the terminal (`relay`, `blip`) and the robot (`beep`, `servo`, `latch`). These
//! are sounds of machines switching, so they are built from what switches: short bursts, steady tones with square
//! corners, and glides that run at one speed and stop. The Rust version of `web/src/keating/sound/recipes.ts`; each part
//! here does what the node of the same name does in a browser.

use std::f32::consts::{PI, TAU};

use serde::Deserialize;

/// The A that all notes are counted from, in Hz.
const A4: f32 = 440.0;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Recipe {
    /// A small relay closing: the armature lands, and the contact bounces once.
    Relay,
    /// The terminal's own voice: a square wave with its edge taken off by the tube.
    Blip,
    /// The robot's voice, from a speaker the size of a coin: one steady pitch, on or off.
    Beep,
    /// A small servo travelling from one position to another at a constant speed, then stopping dead.
    Servo,
    /// A spring latch in a metal case: the catch rides up, then seats.
    Latch,
}

/// A second of white noise from a fixed seed, so that a recipe sounds the same each time.
pub fn noise(rate: f32) -> Vec<f32> {
    let mut seed = 0x6b65_6174_i32;
    (0..rate as usize)
        .map(|_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            seed as f32 / 2_147_483_648.0
        })
        .collect()
}

/// How a recipe is played this time.
pub struct Sung {
    pub level: f32,
    /// The pitch, against the A, or against the recipe's own when it is a noise.
    pub ratio: f32,
    /// The pitch that a glide ends on.
    pub to: f32,
}

/// Adds a recipe to `out`, from this sample on.
pub fn cook(recipe: Recipe, sung: Sung, out: &mut Vec<f32>, from: usize, noise: &[f32], rate: f32) {
    let Sung { level, ratio, to } = sung;
    let mut voice = Voice { out, from, level, noise, rate };
    match recipe {
        Recipe::Relay => {
            voice.burst(0.0, 2300.0 * ratio, 2300.0, 1.1, 1.0, 0.014);
            voice.ping(0.0, 430.0 * ratio, 0.55, 0.03);
            voice.burst(0.011, 3000.0 * ratio, 3000.0, 1.4, 0.45, 0.01);
        }
        Recipe::Blip => {
            let (tone, mut tube) = (A4 * ratio, Biquad::low_pass(1500.0, 0.5, rate));
            voice.tone(
                0.0,
                0.11,
                |at, phase, step| {
                    let gain = match at {
                        at if at < 0.003 => 0.14 * at / 0.003,
                        at if at < 0.035 => 0.14,
                        at => 0.14 * 0.001_f32.powf((at - 0.035) / 0.075),
                    };
                    tube.next(square(phase, step)) * gain
                },
                |_| tone,
            );
        }
        Recipe::Beep => {
            let (tone, mut speaker) = (A4 * ratio, Biquad::band_pass(1200.0, 0.7, rate));
            voice.tone(
                0.0,
                0.075,
                |at, phase, step| {
                    speaker.next(triangle(phase) + 0.12 * square(phase, step)) * switched(at, 0.14, 0.075, 0.004)
                },
                |_| tone,
            );
        }
        Recipe::Servo => {
            const LENGTH: f32 = 0.19;
            let glide = move |at: f32| A4 * (ratio + (to - ratio) * (at / LENGTH).min(1.0));
            let mut band = Biquad::band_pass(glide(0.0) * 3.0, 1.3, rate);
            let mut count = 0_usize;
            voice.tone(
                0.0,
                LENGTH,
                |at, phase, step| {
                    // Gear teeth: the level flutters at a fixed rate while the motor runs.
                    let teeth = 0.7 + 0.3 * if (at * 52.0).fract() < 0.5 { 1.0 } else { -1.0 };
                    count += 1;
                    if count.is_multiple_of(8) {
                        band.tune(glide(at) * 3.0, 1.3, rate);
                    }
                    band.next(saw(phase, step) * teeth) * switched(at, 0.34, LENGTH, 0.006)
                },
                glide,
            );
        }
        Recipe::Latch => {
            voice.burst(0.0, 2700.0 * ratio, 2700.0, 1.6, 0.6, 0.01);
            voice.ping(0.0, 1720.0 * ratio, 0.2, 0.018);
            voice.burst(0.027, 1500.0 * ratio, 1500.0, 1.2, 1.25, 0.018);
            voice.ping(0.027, 940.0 * ratio, 0.45, 0.035);
            voice.ping(0.027, 1430.0 * ratio, 0.25, 0.026);
        }
    }
}

/// Opens at once and dies away exponentially: something struck.
fn struck(at: f32, level: f32, length: f32) -> f32 {
    const ATTACK: f32 = 0.0008;
    if at < ATTACK { level * at / ATTACK } else { level * 0.001_f32.powf(((at - ATTACK) / (length - ATTACK)).min(1.0)) }
}

/// Switches on, holds and switches off, with just enough of a ramp not to click.
fn switched(at: f32, level: f32, length: f32, ramp: f32) -> f32 {
    level * (at / ramp).min((length - at) / ramp).clamp(0.0, 1.0)
}

struct Voice<'a> {
    out: &'a mut Vec<f32>,
    from: usize,
    level: f32,
    noise: &'a [f32],
    rate: f32,
}

impl Voice<'_> {
    fn add(&mut self, at: f32, length: f32, mut sample: impl FnMut(f32) -> f32) {
        let from = self.from + (at * self.rate).round() as usize;
        let count = (length * self.rate).ceil() as usize;
        if self.out.len() < from + count {
            self.out.resize(from + count, 0.0);
        }
        for (index, place) in self.out[from..from + count].iter_mut().enumerate() {
            *place += self.level * sample(index as f32 / self.rate);
        }
    }

    /// A tone whose pitch may change. The sample is made from the time, the phase from 0 to 1 and its step.
    fn tone(&mut self, at: f32, length: f32, mut sample: impl FnMut(f32, f32, f32) -> f32, pitch: impl Fn(f32) -> f32) {
        let (rate, mut phase) = (self.rate, 0.0_f32);
        self.add(at, length, |at| {
            let step = pitch(at) / rate;
            let now = sample(at, phase, step);
            phase = (phase + step).fract();
            now
        });
    }

    /// A burst of noise through one band. Each burst reads a different stretch of it, by the pitch it has in the recipe.
    fn burst(&mut self, at: f32, frequency: f32, own: f32, q: f32, level: f32, length: f32) {
        let (mut band, noise) = (Biquad::band_pass(frequency, q, self.rate), self.noise);
        let mut place = (own % 700.0 / 1000.0 * self.rate) as usize;
        self.add(at, length + 0.01, |at| {
            place = (place + 1) % noise.len();
            band.next(noise[place]) * struck(at, level, length)
        });
    }

    /// A struck piece of metal or wood: a tone that is gone almost as it starts.
    fn ping(&mut self, at: f32, frequency: f32, level: f32, length: f32) {
        self.tone(at, length + 0.01, |at, phase, _| (phase * TAU).sin() * struck(at, level, length), |_| frequency);
    }
}

/// Takes the corner off a jump, so that a wave with corners brings no tones that it should not have.
fn corner(phase: f32, step: f32) -> f32 {
    if phase < step {
        let at = phase / step;
        at + at - at * at - 1.0
    } else if phase > 1.0 - step {
        let at = (phase - 1.0) / step;
        at * at + at + at + 1.0
    } else {
        0.0
    }
}

/// A browser makes its square wave this much lower, so that the ripple beside a corner fits as well.
const RIPPLE: f32 = 0.85;

fn square(phase: f32, step: f32) -> f32 {
    let wave = if phase < 0.5 { 1.0 } else { -1.0 };
    RIPPLE * (wave + corner(phase, step) - corner((phase + 0.5).fract(), step))
}

/// Rises from the middle, like the one in a browser.
fn saw(phase: f32, step: f32) -> f32 {
    let phase = (phase + 0.5).fract();
    2.0 * phase - 1.0 - corner(phase, step)
}

fn triangle(phase: f32) -> f32 {
    1.0 - 4.0 * ((phase + 0.25).fract() - 0.5).abs()
}

/// A filter with two poles and two zeros, tuned as the Web Audio specification says.
struct Biquad {
    by: [f32; 5],
    x: [f32; 2],
    y: [f32; 2],
}

impl Biquad {
    fn new(by: [f32; 5]) -> Self {
        Self { by, x: [0.0; 2], y: [0.0; 2] }
    }

    fn band_pass(frequency: f32, q: f32, rate: f32) -> Self {
        let mut filter = Self::new([0.0; 5]);
        filter.tune(frequency, q, rate);
        filter
    }

    fn tune(&mut self, frequency: f32, q: f32, rate: f32) {
        let angle = TAU * (frequency / rate).min(0.499);
        let (sin, cos) = angle.sin_cos();
        let alpha = sin / (2.0 * q);
        let whole = 1.0 + alpha;
        self.by = [alpha / whole, 0.0, -alpha / whole, -2.0 * cos / whole, (1.0 - alpha) / whole];
    }

    /// `q` is in dB here, as in a browser.
    fn low_pass(frequency: f32, q: f32, rate: f32) -> Self {
        let (sin, cos) = (2.0 * PI * frequency / rate).sin_cos();
        let alpha = sin / (2.0 * 10.0_f32.powf(q / 20.0));
        let whole = 1.0 + alpha;
        let side = (1.0 - cos) / 2.0 / whole;
        Self::new([side, 2.0 * side, side, -2.0 * cos / whole, (1.0 - alpha) / whole])
    }

    fn next(&mut self, x: f32) -> f32 {
        let [b0, b1, b2, a1, a2] = self.by;
        let y = b0 * x + b1 * self.x[0] + b2 * self.x[1] - a1 * self.y[0] - a2 * self.y[1];
        self.x = [x, self.x[0]];
        self.y = [y, self.y[0]];
        y
    }
}
