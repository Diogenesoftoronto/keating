import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { machines, openFoley, recordings } from "../components/recess/engine/foley";
import { RecessAudio } from "../components/recess/engine/audio.js";
import type { SoundSettings } from "../keating/sound/settings";
import { loadKeatingUiSettings, saveKeatingUiSettings } from "../keating/ui-settings";

/** A context that remembers its gains in the order Recess makes them, and whether it is running. */
class Param {
	constructor(public value = 0) {}
	setValueAtTime(value: number) { this.value = value; }
	linearRampToValueAtTime(value: number) { this.value = value; }
	exponentialRampToValueAtTime(value: number) { this.value = value; }
	setTargetAtTime(value: number) { this.value = value; }
	cancelScheduledValues() {}
}
class Context {
	static made: Context[] = [];
	state = "running"; currentTime = 0; sampleRate = 1000; destination = {}; gains: Param[] = []; started = 0;
	constructor() { Context.made.push(this); }
	private node = () => {
		const node = {
			gain: new Param(), frequency: new Param(), Q: new Param(), pan: new Param(), delayTime: new Param(),
			threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param(),
			connect: () => {}, disconnect: () => {}, stop: () => {}, start: () => { this.started++; },
		};
		return node;
	};
	createGain = () => { const node = this.node(); this.gains.push(node.gain); return node; };
	createBiquadFilter = this.node; createDynamicsCompressor = this.node; createDelay = this.node; createStereoPanner = this.node;
	notes: Param[] = [];
	createOscillator = () => {
		const node = this.node();
		this.notes.push(node.frequency);
		return node;
	};
	createBufferSource = this.node;
	createBuffer = (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
	resume = async () => { this.state = "running"; };
	suspend = async () => { this.state = "suspended"; };
	close = async () => { this.state = "closed"; };
	/** The three gains the mix rests on: everything, the effects, the music under them. */
	get mix() { return { master: this.gains[0].value, effects: this.gains[4].value, music: this.gains[5].value }; }
}

const replaced = ["window", "document", "localStorage", "AudioContext"] as const;
const originals = replaced.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
let page: EventTarget & { hidden: boolean; documentElement: { dataset: Record<string, string> } };
beforeEach(() => {
	const stored = new Map<string, string>();
	page = Object.assign(new EventTarget(), { hidden: false, documentElement: { dataset: {} } });
	Context.made = [];
	const values = {
		window: Object.assign(new EventTarget(), { AudioContext: Context }), document: page, AudioContext: Context,
		localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } },
	};
	for (const name of replaced) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: values[name] });
});
afterEach(() => {
	for (const [name, descriptor] of originals) {
		if (descriptor) Object.defineProperty(globalThis, name, descriptor);
		else delete (globalThis as Record<string, unknown>)[name];
	}
});

type Synth = ReturnType<typeof RecessAudio.create> & { play(name: string, arg?: unknown): void };
const choose = (sound: Partial<SoundSettings>) => {
	const settings = loadKeatingUiSettings();
	saveKeatingUiSettings({ ...settings, sound: { ...settings.sound, ...sound } });
};
/** Recess with its own switch on, and how many sources a right answer starts. */
function fly() {
	const synth = RecessAudio.create() as Synth;
	synth.set(true);
	synth.unlock();
	return { synth, answer: () => { const before = Context.made[0]?.started ?? 0; synth.play("right", 0); return (Context.made[0]?.started ?? 0) - before; } };
}

test("the default volumes leave Recess at its own level", () => {
	const { synth, answer } = fly();
	expect(Context.made[0].mix).toEqual({ master: 0.24, effects: 1, music: 0.5 });
	expect(answer()).toBeGreaterThan(0);
	synth.dispose();
	expect(Context.made[0].state).toBe("closed");
});
test("game sounds, music and the overall volume each reach their own part of it", () => {
	const { synth } = fly();
	choose({ volume: 35, levels: { interface: 0, learning: 0, companion: 0, games: 40, music: 0 } });
	expect(Context.made[0].mix).toEqual({ master: 0.06, effects: 0.25, music: 0 });
	synth.dispose();
});
test("muting Keating silences a flight at once, and unmuting brings it back", () => {
	const { synth, answer } = fly();
	choose({ muted: true });
	expect(Context.made[0]).toMatchObject({ state: "suspended", mix: { master: 0 } });
	expect(answer()).toBe(0);
	choose({ muted: false });
	expect(Context.made[0]).toMatchObject({ state: "running", mix: { master: 0.24 } });
	expect(answer()).toBeGreaterThan(0);
	synth.dispose();
});
test("while Keating is muted, turning on Recess's own switch makes no context", () => {
	choose({ muted: true });
	const { synth, answer } = fly();
	expect(answer()).toBe(0);
	expect(Context.made).toHaveLength(0);
	synth.dispose();
});
test("a hidden tab is silent, and choosing essential sounds only does not stop the game", () => {
	const { synth, answer } = fly();
	page.hidden = true;
	page.dispatchEvent(new Event("visibilitychange"));
	expect(Context.made[0].state).toBe("suspended");
	expect(answer()).toBe(0);
	page.hidden = false;
	page.dispatchEvent(new Event("visibilitychange"));
	choose({ essentialOnly: true });
	expect(answer()).toBeGreaterThan(0);
	synth.dispose();
});
test("a finished flight no longer follows the settings", () => {
	const { synth } = fly();
	synth.dispose();
	choose({ volume: 10 });
	page.dispatchEvent(new Event("visibilitychange"));
	expect(Context.made[0]).toMatchObject({ state: "closed", mix: { master: 0.24 } });
});

test("the strike rises through the house notes and a miss falls from E to D", () => {
	const { synth } = fly();
	const { notes } = Context.made[0];
	for (const [index, semitones] of [0, 2, 4, 7, 9, 9].entries()) {
		notes.length = 0;
		synth.play("right", index + 1);
		expect(notes[0].value).toBeCloseTo(440 * 2 ** (semitones / 12));
	}
	notes.length = 0;
	synth.play("wrong");
	expect(notes.map(note => note.value)).toEqual([329.63, 293.66]);
	synth.dispose();
});

test("the bank rotates takes, spaces repeated impacts and only fetches a machine it meets", async () => {
	const original = globalThis.fetch;
	const loaded: string[] = [];
	let signal: AbortSignal | undefined;
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		signal = init.signal ?? undefined;
		loaded.push(url);
		if (url.endsWith("/launch.mp3")) throw new Error("offline");
		return new Response(url);
	}) as unknown as typeof fetch;
	const context = {
		currentTime: 0,
		decodeAudioData: async (data: ArrayBuffer) => ({ path: new TextDecoder().decode(data), sampleRate: 1000, getChannelData: () => new Float32Array(200).fill(0.001).fill(0.5, 120) }),
	};
	try {
		const bank = openFoley(context as unknown as AudioContext);
		expect(bank.next("tap", 75)).toBeUndefined();
		await Bun.sleep(0);
		expect(bank.next("launch", 0)).toBeUndefined();
		expect(loaded.some(path => path.includes("magnet"))).toBe(false);
		bank.prepare("magnet");
		bank.prepare("magnet");
		await Bun.sleep(0);
		expect(loaded.filter(path => path.includes("magnet"))).toHaveLength(3);
		// The quiet run-up in front of a click is left out, or the gate would answer a tenth of a second late.
		expect(bank.next("magnet", 0)?.onset).toBeCloseTo(0.116, 2);
		const sequence = Array.from({ length: 4 }, (_, index) => {
			context.currentTime = index / 10;
			const tap = bank.next("tap", 75);
			expect(bank.next("tap", 75)).toBeUndefined();
			return tap;
		});
		expect(new Set(sequence).size).toBe(3);
		expect(sequence[0]).toBe(sequence[3]);
		bank.dispose();
		expect(signal?.aborted).toBe(true);
		expect(bank.next("tap", 0)).toBeUndefined();
	} finally {
		globalThis.fetch = original;
	}
});

test("every flight recording is named, measured and inside the download budget", () => {
	const dir = resolve(import.meta.dir, "../../public/sounds/recess");
	const manifest = JSON.parse(readFileSync(resolve(dir, "manifest.json"), "utf8"));
	expect(readdirSync(dir).sort()).toEqual([...recordings, "manifest.json"].sort());
	expect(Object.keys(manifest.files).sort()).toEqual([...recordings].sort());
	for (const id of machines) expect(recordings.filter(file => file.startsWith(id + "-"))).toHaveLength(3);
	let bytes = 0;
	for (const name of recordings) {
		const entry = manifest.files[name];
		const data = readFileSync(resolve(dir, name));
		bytes += data.length;
		expect(entry.bytes).toBe(data.length);
		expect(entry.sha256).toBe(createHash("sha256").update(data).digest("hex"));
		expect(entry.measured.clipped).toBe(0);
		expect(entry.measured.leadMs).toBeLessThanOrEqual(10);
		for (const field of ["model", "prompt", "licence", "request", "heardAs"]) expect(entry[field].length).toBeGreaterThan(5);
	}
	expect(bytes).toBe(manifest.totalBytes);
	expect(bytes).toBeLessThanOrEqual(250_000);
});
