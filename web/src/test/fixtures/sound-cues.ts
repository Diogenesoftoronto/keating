/** Runs in the browser for sound-cues.browser.test.ts: plays cues through the real player and reports what came out. */
import { type Cue, type CueId, CUES, RECORDINGS, type RecordingName, takesOf } from "../../keating/sound/catalogue";
import { playCue } from "../../keating/sound/cue";
import { holdSound, installSound, previewCue } from "../../keating/sound/install";
import { createSoundPlayer, MIX } from "../../keating/sound/player";
import { DEFAULT_SOUND_SETTINGS, type SoundCategory, type SoundSettings } from "../../keating/sound/settings";
import { loadKeatingUiSettings, saveKeatingUiSettings } from "../../keating/ui-settings";

export interface Heard {
	/** Loudness of the loudest eighth of a second, K-weighted, in LUFS: about how long the ear takes to judge a short sound. */
	loudness: number;
	/** Highest sample, in dBFS. */
	peak: number;
	/** From being asked for until it comes within 20 dB of its loudest moment, which is when it can be heard. In ms. */
	begins: number;
}
export interface MeasuredCue extends Heard { id: string; take: number; category: SoundCategory; mix: number }

const RATE = 48_000;
const db = (value: number) => 20 * Math.log10(Math.max(value, 1e-9));

function biquad(input: Float32Array | Float64Array, [b0, b1, b2, a1, a2]: number[]): Float64Array {
	const out = new Float64Array(input.length);
	let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
	for (let i = 0; i < input.length; i++) {
		const y = b0 * input[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
		x2 = x1; x1 = input[i]; y2 = y1; y1 = y; out[i] = y;
	}
	return out;
}

/** When a cue is asked for: Chrome's compressor takes a tenth of a second to settle after a context starts. */
const ASKED = 0.25;
/** The first millisecond after `ASKED` that is within 20 dB of the loudest one. */
function beginning(samples: Float32Array): number {
	const moment = RATE / 1000;
	const levels = Array.from({ length: Math.floor(samples.length / moment) }, (_, at) => samples.subarray(at * moment, (at + 1) * moment).reduce((sum, sample) => sum + sample ** 2, 0));
	const loudest = Math.max(...levels);
	return levels.findIndex((level) => level > 0 && level >= loudest / 100) - ASKED * 1000;
}

function hear(samples: Float32Array): Heard {
	// ITU-R BS.1770 K-weighting at 48 kHz.
	const weighted = biquad(biquad(samples, [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585]), [1, -2, 1, -1.99004745483398, 0.99007225036621]);
	const window = RATE / 8;
	let sum = 0, most = 0, peak = 0;
	for (let i = 0; i < samples.length; i++) {
		sum += weighted[i] ** 2 - (i >= window ? weighted[i - window] ** 2 : 0);
		most = Math.max(most, sum);
		peak = Math.max(peak, Math.abs(samples[i]));
	}
	return { loudness: -0.691 + 10 * Math.log10(Math.max(most / window, 1e-12)), peak: db(peak), begins: beginning(samples) };
}

const MOST_TAKES = Math.max(...Object.values(RECORDINGS));
/** One take of every recording, the last one where there are fewer. The player starts with whichever take arrives first, so a test has to choose. */
const only = (take: number) => new Set(Object.keys(RECORDINGS).map((name) => takesOf(name as RecordingName)).map((takes) => takes[Math.min(take, takes.length - 1)]));

/** Plays cues through the player into an offline context, all at once, and measures the result. */
async function render(ids: readonly string[], settings: SoundSettings, take = 0, seconds = 4): Promise<Heard> {
	const there = only(take);
	const context = new OfflineAudioContext(1, seconds * RATE, RATE);
	Object.defineProperty(context, "state", { value: "running" });
	const loads: Promise<unknown>[] = [];
	const noted = <T>(load: Promise<T>) => { loads.push(load); return load; };
	const decode = context.decodeAudioData.bind(context);
	context.decodeAudioData = (data) => noted(decode(data));
	const player = createSoundPlayer({
		createContext: () => context as unknown as AudioContext,
		load: (file) => noted(there.has(file) ? fetch(`/sounds/${file}`).then((response) => response.arrayBuffer()) : Promise.reject(new Error("Not this take"))),
		now: () => 0, random: () => 0.5, later: () => () => {},
	}, settings);
	player.unlock();
	const played = context.suspend(ASKED).then(async () => {
		for (const id of ids) player.play(id);
		// Every file is fetched and then decoded, and a cue starts when all of its own are there.
		for (let settled = -1; settled < loads.length;) {
			settled = loads.length;
			await Promise.allSettled(loads);
			await new Promise((resolve) => setTimeout(resolve));
		}
		void context.resume();
	});
	const [buffer] = await Promise.all([context.startRendering(), played]);
	return hear(buffer.getChannelData(0));
}

async function measureCues(): Promise<MeasuredCue[]> {
	const queue = Object.entries(CUES as Record<string, Cue>).flatMap(([id, { category }]) => Array.from({ length: MOST_TAKES }, (_, take) => ({ id, category, take }))), measured: MeasuredCue[] = [];
	const worker = async () => {
		for (let next = queue.shift(); next; next = queue.shift()) {
			const { id, category, take } = next;
			measured.push({ id, category, take, mix: MIX[category], ...(await render([id], DEFAULT_SOUND_SETTINGS, take)) });
		}
	};
	await Promise.all(Array.from({ length: 6 }, worker));
	return measured;
}

/** Everything a busy moment could throw at the limiter, with every slider at the top. */
const measurePileUp = () => {
	const levels = Object.fromEntries(Object.keys(DEFAULT_SOUND_SETTINGS.levels).map((category) => [category, 100])) as SoundSettings["levels"];
	return render(["quiz.correct", "quiz.wrong", "quiz.complete", "course.complete", "arcade.win", "arcade.streak", "kit.crate.open.masterwork", "chat.error"] satisfies CueId[], { ...DEFAULT_SOUND_SETTINGS, volume: 100, levels });
};

/** Every AudioContext the page makes, with an analyser on whatever reaches its speakers. */
const taps: AnalyserNode[] = [];
const connect = AudioNode.prototype.connect as (this: AudioNode, ...to: unknown[]) => AudioNode;
AudioNode.prototype.connect = function (this: AudioNode, ...to: unknown[]) {
	if (to[0] instanceof AudioDestinationNode && this.context instanceof AudioContext) {
		const tap = this.context.createAnalyser();
		tap.fftSize = 32_768;
		taps.push(tap);
		connect.call(this, tap);
	}
	return connect.apply(this, to);
} as typeof AudioNode.prototype.connect;

/** Runs something and returns the highest sample that reached the speakers in the half second after it, in dBFS. */
async function listen(run: () => void): Promise<number> {
	// By each context's own clock, which stands still while it sleeps: the analyser goes on remembering what came before.
	const from = new Map(taps.map((tap) => [tap, tap.context.currentTime]));
	let peak = 0;
	run();
	for (let part = 0; part < 5; part++) {
		await new Promise((resolve) => setTimeout(resolve, 100));
		for (const tap of taps) {
			const samples = new Float32Array(tap.fftSize);
			tap.getFloatTimeDomainData(samples);
			const since = Math.round((tap.context.currentTime - (from.get(tap) ?? 0)) * tap.context.sampleRate);
			for (const sample of samples.subarray(Math.max(0, samples.length - since))) peak = Math.max(peak, Math.abs(sample));
		}
	}
	return db(peak);
}

/** How long the player takes to fade out whatever was still sounding. */
const faded = () => new Promise<void>((resolve) => setTimeout(resolve, 250));
let hangUp = () => {};

const fixture = {
	measureCues, measurePileUp,
	install: installSound,
	contexts: () => taps.length,
	play: (id: string) => listen(() => playCue(id)),
	preview: (id: string) => listen(() => previewCue(id)),
	set: (sound: Partial<SoundSettings>) => {
		const settings = loadKeatingUiSettings();
		saveKeatingUiSettings({ ...settings, sound: { ...settings.sound, ...sound } });
		return faded();
	},
	hide: (hidden: boolean) => {
		Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
		document.dispatchEvent(new Event("visibilitychange"));
		return faded();
	},
	/** Starts a voice call, or ends it. */
	call: (on: boolean) => {
		if (on) hangUp = holdSound();
		else hangUp();
		return faded();
	},
};
export type SoundFixture = typeof fixture;
Object.assign(window, { sound: fixture });

/**
 * A page that installs its sound, asks for a cue once the player has had time to arrive, and says on the console what came
 * out. It does so by itself, because whatever a test runs in a page counts as the learner's touch.
 */
async function alone(): Promise<void> {
	installSound();
	await new Promise((resolve) => setTimeout(resolve, 1800));
	const peak = await listen(() => playCue("flashcard.grade.easy"));
	console.log(JSON.stringify({ touched: navigator.userActivation.hasBeenActive, contexts: taps.length, peak }));
}
if (location.search === "?alone") void alone();
