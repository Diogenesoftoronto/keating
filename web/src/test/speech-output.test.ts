import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	enableSpeechOutput,
	getSpeechOutputState,
	getSpeechPlaybackStats,
	playSpeechElement,
	primeSpeechAudio,
	releaseSpeechOutput,
	resetSpeechAudio,
	schedulePcmAudio,
	stopScheduledAudio,
	subscribeSpeechOutput,
} from "../keating/speech";

let originalWindow: PropertyDescriptor | undefined;
let contexts: TestAudioContext[] = [];

class TestSource extends EventTarget {
	buffer?: AudioBuffer;
	connect() {}
	disconnect() {}
	start() {}
	stop() { this.dispatchEvent(new Event("ended")); }
}

/** A context that starts suspended, as a browser's does before any click. */
class TestAudioContext extends EventTarget {
	currentTime = 0;
	destination = {};
	state: "running" | "suspended" | "closed" = "suspended";
	resumeCalls = 0;
	constructor() { super(); contexts.push(this); }
	createBuffer(_channels: number, length: number) {
		const data = new Float32Array(length);
		return { duration: length / 24_000, getChannelData: () => data } as unknown as AudioBuffer;
	}
	createBufferSource() { return new TestSource(); }
	resume() {
		this.resumeCalls += 1;
		return Promise.resolve();
	}
	/** What the browser does once a click has unlocked audio. */
	unlock() {
		this.state = "running";
		this.dispatchEvent(new Event("statechange"));
	}
}

// Four samples of audible PCM16 (non-zero), as base64.
const PCM = Buffer.from(new Int16Array([8000, -8000, 16000, -16000]).buffer).toString("base64");

function fakeElement(play: () => Promise<void>): HTMLMediaElement {
	return { muted: true, volume: 0, paused: true, play: async function (this: { paused: boolean }) { await play(); this.paused = false; } } as unknown as HTMLMediaElement;
}

beforeEach(() => {
	originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
	contexts = [];
	Object.defineProperty(globalThis, "window", { configurable: true, value: { AudioContext: TestAudioContext, atob } });
	resetSpeechAudio();
});

afterEach(() => {
	resetSpeechAudio();
	releaseSpeechOutput("test:element");
	if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
	else Reflect.deleteProperty(globalThis, "window");
});

describe("audible output is reported honestly", () => {
	it("does not claim playback while the Web Audio context is suspended", () => {
		// The case the live surface used to get wrong: scheduling "succeeded"
		// on a suspended context, so the UI showed speaking over silence.
		expect(schedulePcmAudio(PCM)).toBe(false);
		expect(getSpeechOutputState()).toEqual({ blocked: true, reason: "suspended" });
		expect(contexts[0].resumeCalls).toBeGreaterThan(0);
	});

	it("clears the block and reports playback once the context runs", () => {
		schedulePcmAudio(PCM);
		expect(getSpeechOutputState().blocked).toBe(true);
		contexts[0].unlock();
		expect(getSpeechOutputState().blocked).toBe(false);
		expect(schedulePcmAudio(PCM)).toBe(true);
		expect(getSpeechOutputState().blocked).toBe(false);
	});

	it("keeps audio queued while blocked so the reply plays once enabled", () => {
		expect(schedulePcmAudio(PCM)).toBe(false);
		expect(schedulePcmAudio(PCM)).toBe(false);
		expect(getSpeechPlaybackStats().chunks).toBeGreaterThanOrEqual(2);
	});

	it("measures the amplitude it was given, so silent audio is distinguishable from no audio", () => {
		const before = getSpeechPlaybackStats();
		schedulePcmAudio(PCM);
		const after = getSpeechPlaybackStats();
		expect(after.chunks).toBe(before.chunks + 1);
		expect(after.peak).toBeGreaterThan(0.4);
	});

	it("notifies subscribers when the block appears and clears", () => {
		let notifications = 0;
		const unsubscribe = subscribeSpeechOutput(() => { notifications += 1; });
		schedulePcmAudio(PCM);
		contexts[0].unlock();
		unsubscribe();
		expect(notifications).toBe(2);
	});

	it("enableSpeechOutput resumes the context from the gesture and reports success", async () => {
		schedulePcmAudio(PCM);
		const context = contexts[0];
		context.resume = () => { context.unlock(); return Promise.resolve(); };
		expect(await enableSpeechOutput()).toBe(true);
		expect(getSpeechOutputState().blocked).toBe(false);
	});

	it("primeSpeechAudio never hangs when the browser leaves resume() pending", async () => {
		const context = (await import("../keating/speech")).getAudioContext() as unknown as TestAudioContext;
		context.resume = () => new Promise<void>(() => {});
		const started = Date.now();
		expect(await primeSpeechAudio()).toBe(false);
		expect(Date.now() - started).toBeLessThan(1500);
	});
});

describe("remote media elements", () => {
	it("surfaces a refused play() instead of swallowing it, and recovers on retry", async () => {
		let refuse = true;
		const element = fakeElement(async () => {
			if (refuse) throw new DOMException("play() failed because the user didn't interact", "NotAllowedError");
		});
		expect(await playSpeechElement("test:element", element)).toBe(false);
		expect(getSpeechOutputState()).toEqual({ blocked: true, reason: "autoplay" });

		refuse = false;
		expect(await enableSpeechOutput()).toBe(true);
		expect(getSpeechOutputState().blocked).toBe(false);
	});

	it("makes sure an element is audible before playing it", async () => {
		const element = fakeElement(async () => {});
		expect(await playSpeechElement("test:element", element)).toBe(true);
		expect(element.muted).toBe(false);
		expect(element.volume).toBe(1);
		expect(getSpeechOutputState().blocked).toBe(false);
	});

	it("does not treat a play() interrupted by a new source as a block", async () => {
		const element = fakeElement(async () => { throw new DOMException("interrupted by a new load request", "AbortError"); });
		expect(await playSpeechElement("test:element", element)).toBe(false);
		expect(getSpeechOutputState().blocked).toBe(false);
	});

	it("ignores a refusal that lands after the output was released", async () => {
		let refuse!: () => void;
		const pending = new Promise<void>((_, reject) => { refuse = () => reject(new DOMException("refused", "NotAllowedError")); });
		const playing = playSpeechElement("test:element", fakeElement(() => pending));
		releaseSpeechOutput("test:element"); // the session ended while play() was pending
		refuse();
		expect(await playing).toBe(false);
		expect(getSpeechOutputState().blocked).toBe(false);
	});

	it("does not let an older attempt clear the block a newer one raised", async () => {
		let allow!: () => void;
		const older = playSpeechElement("test:element", fakeElement(() => new Promise<void>((resolve) => { allow = resolve; })));
		await playSpeechElement("test:element", fakeElement(async () => { throw new DOMException("refused", "NotAllowedError"); }));
		allow();
		expect(await older).toBe(false);
		expect(getSpeechOutputState().blocked).toBe(true);
	});
});
