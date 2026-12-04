import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { Live } from "@google/genai";
import * as pcm from "../keating/pcm-capture-worklet";
import { createGeminiLiveProvider } from "../keating/speech-providers/gemini-live";
import { DEFAULT_WEB_SPEECH_SETTINGS, resetSpeechAudio, type LiveSpeechState } from "../keating/speech";

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); resetSpeechAudio(); });

/** A Gemini session whose socket and microphone arrive only when the test says so. */
function harness() {
	const log = { connecting: 0, socketClosed: 0, captureStopped: 0, captureStarted: 0, audioSent: 0 };
	let connected!: () => void;
	let captured!: () => void;
	let callbacks!: { onmessage(message: unknown): void };
	const connecting = new Promise<void>((resolve) => { connected = resolve; });
	const granting = new Promise<void>((resolve) => { captured = resolve; });
	spies.push(spyOn(Live.prototype, "connect").mockImplementation((async (params: { callbacks: typeof callbacks }) => {
		callbacks = params.callbacks;
		log.connecting += 1;
		await connecting;
		return { close: () => { log.socketClosed += 1; }, sendRealtimeInput: () => { log.audioSent += 1; }, sendClientContent() {}, sendToolResponse() {} };
	}) as never));
	spies.push(spyOn(pcm, "startPcmCapture").mockImplementation(async () => {
		log.captureStarted += 1;
		await granting;
		return { context: {} as AudioContext, stream: { getAudioTracks: () => [] } as unknown as MediaStream, stop: () => { log.captureStopped += 1; } };
	}));
	const abort = new AbortController();
	const states: LiveSpeechState[] = [];
	const outcome = createGeminiLiveProvider().startLiveSession!({
		settings: { ...DEFAULT_WEB_SPEECH_SETTINGS, providerId: "gemini-live", model: "gemini-3.1-flash-live-preview" },
		getApiKey: async () => "test-key",
		signal: abort.signal,
		onState: (state) => states.push(state),
	}).then(() => "started", (error: Error) => error.name);
	const until = async (ready: () => boolean) => { while (!ready()) await Bun.sleep(5); };
	return { log, abort, states, outcome, connected: () => connected(), captured: () => captured(), message: (value: unknown) => callbacks.onmessage(value), until };
}

describe("Gemini Live closed while still starting", () => {
	it("stops a microphone that is granted after the learner left", async () => {
		const h = harness();
		h.connected();
		await h.until(() => h.log.captureStarted === 1);
		h.abort.abort();
		h.captured();
		expect(await h.outcome).toBe("AbortError");
		expect(h.log.captureStopped).toBe(1);
		expect(h.states.at(-1)).toBe("closed");
	});

	it("closes a socket that connects after the learner left, and never opens the microphone", async () => {
		const h = harness();
		await h.until(() => h.log.connecting === 1);
		h.abort.abort();
		h.connected();
		expect(await h.outcome).toBe("AbortError");
		expect(h.log.socketClosed).toBe(1);
		expect(h.log.captureStarted).toBe(0);
	});

	it("does not say listening while the microphone is still pending", async () => {
		const h = harness();
		h.connected();
		await h.until(() => h.log.captureStarted === 1);
		h.message({ serverContent: { interrupted: true } });
		h.message({ serverContent: { turnComplete: true } });
		expect(h.states).not.toContain("listening");
		h.captured();
		expect(await h.outcome).toBe("started");
		expect(h.states.at(-1)).toBe("listening");
	});
});
