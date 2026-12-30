/**
 * The player behind `playCue`. It owns one AudioContext, which it only ever makes inside a user gesture, fetches a
 * category's recordings when the first of its cues plays, and decides what a cue may do to the others: a cooldown, a limit
 * on voices, and a short duck for the sounds that matter less. Everything leaves through one limiter.
 */
import { type Cue, type CueId, type RecordingName, recordingsOf, resolveCue, type SoundLayer, takesOf, transpose } from "./catalogue";
import type { SoundCueOptions } from "./cue";
import { makeNoise, RECIPES } from "./recipes";
import { categoryGain, masterGain, SOUND_CATEGORIES, type SoundCategory, type SoundSettings } from "./settings";

/** What the player needs from its host, so its rules can be tested without a browser. */
export interface SoundHost {
	createContext(): AudioContext;
	/** Fetches one file from `public/sounds`. */
	load(file: string): Promise<ArrayBuffer>;
	/** Milliseconds, from any fixed start. */
	now(): number;
	/** 0 up to 1. */
	random(): number;
	/** Runs something after some milliseconds and returns how to call it off. */
	later(run: () => void, ms: number): () => void;
}

export interface SoundPlayer {
	play(id: string, options?: SoundCueOptions): void;
	/** Plays a cue the learner pressed a button to hear, so it ignores "essential only" and the cooldown. It still obeys mute. */
	preview(id: string): void;
	/** Follows the learner's settings from now on. */
	configure(settings: SoundSettings): void;
	/** Lets audio start. Call it from inside a user gesture; until then every cue is dropped. */
	unlock(): void;
	/** Holds everything back while the page is hidden or a voice call is on. Cues that arrive meanwhile are dropped. */
	hold(held: boolean): void;
	dispose(): void;
}

/** How loud each category sits at the default volumes, in dB. Every cue is levelled to the same loudness before this (`Cue.level`). */
export const MIX: Record<SoundCategory, number> = { interface: -9, learning: -2, companion: -6, games: -4, music: -3 };
/** What steps back while a category speaks: how an answer went matters more than a click. */
const GIVES_WAY: Partial<Record<SoundCategory, readonly SoundCategory[]>> = {
	learning: ["interface", "companion"],
	music: ["interface", "companion", "games"],
};
const DUCK_DB = -10;
const COOLDOWN_MS = 30, VOICES = 3, MOST_VOICES = 16;
/** A cue that cannot start this soon stays silent: a sound that misses its moment is worse than none. */
const LATE_MS = 400, LATE_PREVIEW_MS = 4000;
/** After this much silence the context goes to sleep, so an idle page spends nothing on audio. */
const SLEEP_MS = 20_000;
/** A failed download is tried again after this long. */
const RETRY_MS = 60_000;
/** Notes stay between A3 and E6 however far a cue is moved, and a noise within a fifth of itself. In semitones from A4. */
const LOWEST = -12, HIGHEST = 19, NOISE_REACH = 7;

const decibels = (db: number): number => 10 ** (db / 20);
const ratioOf = (semitones: number): number => 2 ** (semitones / 12);

interface Rig {
	context: AudioContext;
	master: GainNode;
	/** Each category has the learner's level and, after it, the gain that ducks it. */
	buses: Record<SoundCategory, { level: GainNode; duck: GainNode }>;
	noise: AudioBuffer;
}
interface Voice { id: CueId; out: GainNode; last: AudioNode; until: number }

function build(context: AudioContext): Rig {
	const master = context.createGain();
	const limiter = context.createDynamicsCompressor();
	limiter.threshold.value = -6;
	limiter.knee.value = 0;
	limiter.ratio.value = 20;
	limiter.attack.value = 0.002;
	limiter.release.value = 0.12;
	// The Web Audio specification makes a compressor raise its output by (1 / its gain at full scale) ^ 0.6. Take that back
	// off, so a sound the limiter leaves alone comes out as loud as it went in.
	const trim = context.createGain();
	trim.gain.value = decibels(-0.6 * (6 - 6 / 20));
	master.connect(limiter).connect(trim).connect(context.destination);
	const buses = Object.fromEntries(SOUND_CATEGORIES.map((category) => {
		const level = context.createGain(), duck = context.createGain();
		level.connect(duck).connect(master);
		return [category, { level, duck }];
	})) as Rig["buses"];
	return { context, master, buses, noise: makeNoise(context) };
}

/** Where the sound starts in a decoded file: Safari keeps the few silent milliseconds an MP3 encoder puts in front. */
function onsetOf(buffer: AudioBuffer): number {
	const samples = buffer.getChannelData(0);
	let peak = 0;
	for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
	const first = samples.findIndex((sample) => Math.abs(sample) > peak * 0.003);
	return Math.max(0, first / buffer.sampleRate - 0.001);
}

const recordingsIn = (cue: Cue): RecordingName[] => [...new Set(cue.layers.flatMap(({ source }) => ("file" in source ? [source.file] : [])))];

/** How many of the semitones asked for a cue can move without leaving its range. */
function reach(cue: Cue, pitch: number): number {
	const notes = cue.layers.flatMap(({ note, to }) => (note === undefined ? [] : [note, to ?? note]));
	const down = notes.length ? LOWEST - Math.min(...notes) : -NOISE_REACH, up = notes.length ? HIGHEST - Math.max(...notes) : NOISE_REACH;
	return Math.max(Math.min(down, 0), Math.min(Math.max(up, 0), pitch));
}

export function createSoundPlayer(host: SoundHost, initial: SoundSettings): SoundPlayer {
	let settings = initial, held = false, asleep = false;
	let rig: Rig | null = null;
	let voices: Voice[] = [];
	let cancelSleep = () => {}, warmed = false;
	const lastPlayed = new Map<CueId, number>(), lastTake = new Map<RecordingName, string>(), duckedUntil = new Map<SoundCategory, number>();
	const buffers = new Map<string, { buffer: AudioBuffer; onset: number }>(), downloads = new Map<string, Promise<void>>();

	const quiet = () => settings.muted || held;
	const spread = (range: number) => (host.random() * 2 - 1) * range;

	function load(file: string): Promise<void> {
		const known = downloads.get(file);
		if (known) return known;
		const context = rig!.context;
		const download = host.load(file)
			.then((data) => context.decodeAudioData(data))
			.then((buffer) => { buffers.set(file, { buffer, onset: onsetOf(buffer) }); });
		downloads.set(file, download);
		download.catch(() => host.later(() => downloads.delete(file), RETRY_MS));
		return download;
	}
	const warm = (category: SoundCategory, game?: string) => Promise.allSettled(recordingsOf(category, game).flatMap(takesOf).map(load));
	const isReady = (name: RecordingName) => takesOf(name).some((take) => buffers.has(take));

	/** A loaded take of a recording, and not the one it played last if there is another. */
	function pick(name: RecordingName) {
		const ready = takesOf(name).filter((take) => buffers.has(take));
		const fresh = ready.length > 1 ? ready.filter((take) => take !== lastTake.get(name)) : ready;
		const take = fresh[Math.floor(host.random() * fresh.length)];
		lastTake.set(name, take);
		return buffers.get(take)!;
	}

	function forget(voice: Voice): void {
		voice.out.disconnect();
		voice.last.disconnect();
	}
	function release(voice: Voice): void {
		const at = rig!.context.currentTime;
		voice.out.gain.setTargetAtTime(0, at, 0.008);
		voices = voices.filter((other) => other !== voice);
		host.later(() => forget(voice), 80);
	}
	function prune(): void {
		const at = rig!.context.currentTime;
		voices.filter((voice) => voice.until <= at).forEach(forget);
		voices = voices.filter((voice) => voice.until > at);
	}

	function sleep(): void {
		// A context the browser has not let start yet is not asleep: the next gesture still has to start it.
		asleep ||= rig?.context.state === "running";
		void rig?.context.suspend().catch(() => {});
	}
	function sleepAfterSilence(): void {
		cancelSleep();
		cancelSleep = host.later(() => {
			prune();
			if (voices.length) sleepAfterSilence();
			else sleep();
		}, SLEEP_MS);
	}

	/** Brings every gain in line with the settings, and stops what is playing when there should be nothing to hear. */
	function settle(smoothing = 0.015): void {
		if (!rig) return;
		const { context, master, buses } = rig, at = context.currentTime;
		master.gain.setTargetAtTime(quiet() ? 0 : masterGain(settings), at, smoothing);
		for (const category of SOUND_CATEGORIES) buses[category].level.gain.setTargetAtTime(categoryGain(settings, category) * decibels(MIX[category]), at, smoothing);
		if (!quiet()) return;
		voices.forEach(release);
		cancelSleep();
		cancelSleep = host.later(sleep, 150);
	}

	function makeWay(category: SoundCategory, at: number, until: number): void {
		for (const other of GIVES_WAY[category] ?? []) {
			const duck = rig!.buses[other].duck.gain, end = Math.max(until, duckedUntil.get(other) ?? 0);
			duckedUntil.set(other, end);
			duck.cancelScheduledValues(at);
			duck.setTargetAtTime(decibels(DUCK_DB), at, 0.015);
			duck.setTargetAtTime(1, end, 0.12);
		}
	}

	/** Connects one layer and returns when it ends. */
	function sound(layer: SoundLayer, start: number, shift: number, into: AudioNode): number {
		const { context, noise } = rig!, at = start + (layer.at ?? 0), semitones = layer.note === undefined ? shift : transpose(layer.note, shift);
		const out = context.createGain();
		out.gain.value = decibels(layer.gain ?? 0);
		out.connect(into);
		if ("recipe" in layer.source) {
			return RECIPES[layer.source.recipe]({ context, out, at, ratio: ratioOf(semitones), toRatio: ratioOf(layer.to === undefined ? semitones : transpose(layer.to, shift)), noise });
		}
		const { buffer, onset } = pick(layer.source.file), source = context.createBufferSource();
		source.buffer = buffer;
		source.playbackRate.value = ratioOf(semitones);
		source.connect(out);
		source.start(at, onset);
		return at + (buffer.duration - onset) / ratioOf(semitones);
	}

	function start(id: CueId, cue: Cue, { intensity = 1, pan = 0, pitch = 0 }: SoundCueOptions): void {
		const { context, buses } = rig!;
		prune();
		const same = voices.filter((voice) => voice.id === id);
		if (same.length >= (cue.voices ?? VOICES)) release(same[0]);
		if (voices.length >= MOST_VOICES) release(voices[0]);

		const out = context.createGain();
		out.gain.value = decibels((cue.level ?? 0) + spread(1)) * Math.min(1, intensity);
		let last: AudioNode = out;
		if (pan && context.createStereoPanner) {
			const panner = context.createStereoPanner();
			panner.pan.value = Math.max(-1, Math.min(1, pan));
			last = out.connect(panner);
		}
		last.connect(buses[cue.category].level);

		const at = context.currentTime + 0.005, shift = reach(cue, pitch), hasNotes = cue.layers.some((layer) => layer.note !== undefined);
		// A note is played in tune. A noise drifts, and only follows the pitch asked for when there is no note to carry it.
		const until = Math.max(...cue.layers.map((layer) => sound(layer, at, layer.note !== undefined ? shift : (hasNotes ? 0 : shift) + spread(0.5), out)));
		voices.push({ id, out, last, until });
		makeWay(cue.category, at, until);
	}

	function perform(id: CueId, cue: Cue, options: SoundCueOptions, patience: number): void {
		const context = rig!.context, names = recordingsIn(cue), asked = host.now();
		void warm(cue.category, cue.category === "games" ? id.split(".")[1] ?? "" : undefined);
		if (!warmed) {
			// Whatever played first, the next thing that has to be on time is the answer to a question.
			warmed = true;
			host.later(() => { if (rig) void warm("learning"); }, 1500);
		}
		asleep = false;
		sleepAfterSilence();
		if (context.state === "running" && names.every(isReady)) { start(id, cue, options); return; }
		void Promise.all([
			context.state === "running" ? undefined : context.resume(),
			...names.map((name) => Promise.any(takesOf(name).map(load))),
		]).then(() => { if (rig && !quiet() && host.now() - asked <= patience) start(id, cue, options); }).catch(() => { /* Nothing to hear is a fine answer to no network. */ });
	}

	const player: SoundPlayer = {
		play(id, options = {}) {
			if (!rig || quiet() || (options.intensity ?? 1) <= 0) return;
			const found = resolveCue(id);
			if (!found || (settings.essentialOnly && !found.cue.essential)) return;
			const now = host.now(), last = lastPlayed.get(found.id);
			if (last !== undefined && now - last < (found.cue.cooldown ?? COOLDOWN_MS)) return;
			lastPlayed.set(found.id, now);
			perform(found.id, found.cue, options, LATE_MS);
		},
		preview(id) {
			player.unlock();
			const found = resolveCue(id);
			if (rig && !quiet() && found) perform(found.id, found.cue, {}, LATE_PREVIEW_MS);
		},
		configure(next) {
			settings = next;
			settle();
		},
		unlock() {
			if (quiet()) return;
			if (!rig) {
				rig = build(host.createContext());
				settle(0);
			}
			if (rig.context.state === "running" || asleep) return;
			void rig.context.resume().catch(() => {});
			sleepAfterSilence();
		},
		hold(next) {
			held = next;
			settle();
		},
		dispose() {
			cancelSleep();
			voices = [];
			void rig?.context.close().catch(() => {});
			rig = null;
		},
	};
	return player;
}
