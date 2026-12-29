/**
 * The synthesized half of the palette: the terminal (relay, blip) and the robot (beep, servo, latch). These are sounds of
 * machines switching, so they are built from what switches: short bursts, steady tones with square corners, and glides that
 * run at one speed and stop. Everything else is a recording (`catalogue.ts`).
 *
 * A recipe connects its nodes to `out`, starts at `at` on the context's clock and returns when it ends. The levels in here make
 * every recipe about as loud as a recording, so a layer's gain in the catalogue means the same for both.
 */
export interface RecipeVoice {
	context: BaseAudioContext;
	out: AudioNode;
	at: number;
	/** The pitch to play, as a ratio to A4, or to the recipe's own pitch when it is a noise. */
	ratio: number;
	/** The pitch a glide ends on. */
	toRatio: number;
	/** A second of white noise the recipes share. */
	noise: AudioBuffer;
}

const A4 = 440;

/** White noise from a fixed seed, so a recipe measures the same on every run. */
export function makeNoise(context: BaseAudioContext): AudioBuffer {
	const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
	const data = buffer.getChannelData(0);
	let seed = 0x6b656174;
	for (let i = 0; i < data.length; i++) {
		seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
		data[i] = seed / 0x80000000;
	}
	return buffer;
}

/** A gain that opens in `attack` seconds and dies away exponentially by `length`: something struck. */
function struck({ context, out }: RecipeVoice, at: number, level: number, length: number, attack = 0.0008): GainNode {
	const gain = context.createGain();
	gain.gain.setValueAtTime(0, at);
	gain.gain.linearRampToValueAtTime(level, at + attack);
	gain.gain.exponentialRampToValueAtTime(level * 0.001, at + length);
	gain.connect(out);
	return gain;
}

/** A gain that switches on, holds and switches off, with just enough ramp not to click. */
function switched({ context, out }: RecipeVoice, at: number, level: number, length: number, ramp = 0.004): GainNode {
	const gain = context.createGain();
	gain.gain.setValueAtTime(0, at);
	gain.gain.linearRampToValueAtTime(level, at + ramp);
	gain.gain.setValueAtTime(level, at + length - ramp);
	gain.gain.linearRampToValueAtTime(0, at + length);
	gain.connect(out);
	return gain;
}

function filter(context: BaseAudioContext, type: BiquadFilterType, frequency: number, q: number, into: AudioNode): BiquadFilterNode {
	const node = context.createBiquadFilter();
	node.type = type;
	node.frequency.value = frequency;
	node.Q.value = q;
	node.connect(into);
	return node;
}

function tone(context: BaseAudioContext, type: OscillatorType, frequency: number, at: number, until: number, into: AudioNode): OscillatorNode {
	const oscillator = context.createOscillator();
	oscillator.type = type;
	oscillator.frequency.setValueAtTime(frequency, at);
	oscillator.connect(into);
	oscillator.start(at);
	oscillator.stop(until + 0.01);
	return oscillator;
}

/** A burst of the shared noise through one band. Each burst reads a different stretch of it. */
function burst(voice: RecipeVoice, at: number, frequency: number, q: number, level: number, length: number): void {
	const source = voice.context.createBufferSource();
	source.buffer = voice.noise;
	source.connect(filter(voice.context, "bandpass", frequency * voice.ratio, q, struck(voice, at, level, length)));
	source.start(at, (frequency % 700) / 1000);
	source.stop(at + length + 0.01);
}

/** A struck piece of metal or wood: a tone that is gone almost as it starts. */
const ping = (voice: RecipeVoice, at: number, frequency: number, level: number, length: number): void => {
	tone(voice.context, "sine", frequency * voice.ratio, at, at + length, struck(voice, at, level, length));
};

export const RECIPES = {
	/** A small relay closing: the armature lands, and the contact bounces once. */
	relay(voice) {
		const { at } = voice;
		burst(voice, at, 2300, 1.1, 1, 0.014);
		ping(voice, at, 430, 0.55, 0.03);
		burst(voice, at + 0.011, 3000, 1.4, 0.45, 0.01);
		return at + 0.04;
	},
	/** The terminal's own voice: a square wave with its edge taken off by the tube. */
	blip(voice) {
		const { context, at, ratio } = voice, until = at + 0.11;
		const gain = context.createGain();
		gain.gain.setValueAtTime(0, at);
		gain.gain.linearRampToValueAtTime(0.14, at + 0.003);
		gain.gain.setValueAtTime(0.14, at + 0.035);
		gain.gain.exponentialRampToValueAtTime(0.00014, until);
		gain.connect(voice.out);
		tone(context, "square", A4 * ratio, at, until, filter(context, "lowpass", 1500, 0.5, gain));
		return until;
	},
	/** The robot's voice, from a speaker the size of a coin: one steady pitch, on or off. */
	beep(voice) {
		const { context, at, ratio } = voice, until = at + 0.075;
		const speaker = filter(context, "bandpass", 1200, 0.7, switched(voice, at, 0.14, 0.075));
		tone(context, "triangle", A4 * ratio, at, until, speaker);
		const edge = context.createGain();
		edge.gain.value = 0.12;
		edge.connect(speaker);
		tone(context, "square", A4 * ratio, at, until, edge);
		return until;
	},
	/** A small servo travelling from one position to another at a constant speed, then stopping dead. */
	servo(voice) {
		const { context, at, ratio, toRatio } = voice, length = 0.19, until = at + length;
		const body = switched(voice, at, 0.34, length, 0.006);
		const band = filter(context, "bandpass", A4 * ratio * 3, 1.3, body);
		band.frequency.setValueAtTime(A4 * ratio * 3, at);
		band.frequency.linearRampToValueAtTime(A4 * toRatio * 3, until);
		// Gear teeth: the level flutters at a fixed rate while the motor runs.
		const teeth = context.createGain();
		teeth.gain.value = 0.7;
		teeth.connect(band);
		const flutter = context.createGain();
		flutter.gain.value = 0.3;
		flutter.connect(teeth.gain);
		tone(context, "square", 52, at, until, flutter);
		tone(context, "sawtooth", A4 * ratio, at, until, teeth).frequency.linearRampToValueAtTime(A4 * toRatio, until);
		return until;
	},
	/** A spring latch in a metal case: the catch rides up, then seats. */
	latch(voice) {
		const { at } = voice;
		burst(voice, at, 2700, 1.6, 0.6, 0.01);
		ping(voice, at, 1720, 0.2, 0.018);
		burst(voice, at + 0.027, 1500, 1.2, 1.25, 0.018);
		ping(voice, at + 0.027, 940, 0.45, 0.035);
		ping(voice, at + 0.027, 1430, 0.25, 0.026);
		return at + 0.07;
	},
} satisfies Record<string, (voice: RecipeVoice) => number>;
export type RecipeName = keyof typeof RECIPES;
