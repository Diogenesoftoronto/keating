import { describe, expect, test } from "bun:test";
import { startGptLiveSession } from "../keating/speech-providers/gpt-live";
import { classifyLiveFailure } from "../keating/live-errors";
import { appendLiveTranscript, flushLiveTranscript, type LiveTranscriptState } from "../keating/live-transcript";
import { DEFAULT_WEB_SPEECH_SETTINGS, type LiveSpeechState } from "../keating/speech";
import type { PcmCaptureHandle } from "../keating/pcm-capture-worklet";

/** What a GPT Live reply must produce, against a scripted gateway. No network. */

class Socket {
	readyState = 0;
	bufferedAmount = 0;
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: (() => void) | null = null;
	send() {}
	close() { this.readyState = 3; }
	open() { this.readyState = 1; this.onopen?.(); }
	event(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
}

const wait = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function session({ audible = true, graceMs = 15, capturing = Promise.resolve(), whileStarting = undefined as undefined | ((h: { audio: () => void; states: LiveSpeechState[] }) => Promise<void>) } = {}) {
	const socket = new Socket();
	const chunks: string[] = [];
	const states: LiveSpeechState[] = [];
	const errors: Error[] = [];
	let stops = 0;
	let transcript: LiveTranscriptState = { turns: [], draft: { user: "", assistant: "" } };
	const started = startGptLiveSession({
		settings: { ...DEFAULT_WEB_SPEECH_SETTINGS, providerId: "gpt-live", model: "gpt-live-1" },
		getApiKey: async () => undefined,
		onState: (state) => states.push(state),
		onError: (error) => errors.push(error),
		onUserTranscript: (text, final) => { transcript = appendLiveTranscript(transcript, "user", text, final); },
		onAssistantTranscript: (text, final) => { transcript = appendLiveTranscript(transcript, "assistant", text, final); },
	}, {
		credentials: async () => ({ type: "keating.live.connect", authorization: "DPoP fixture", dpop: "proof", idempotencyKey: "attempt", maxCostMicrousd: 1 }),
		socket: () => socket as unknown as WebSocket,
		capture: async () => { await capturing; return { context: { sampleRate: 24_000 }, stream: { getAudioTracks: () => [{ enabled: true }] }, stop: () => {} } as unknown as PcmCaptureHandle; },
		play: (chunk) => { chunks.push(chunk); return audible; },
		stopPlayback: () => { stops += 1; },
		waitPlayback: () => wait(5),
		closeTimeoutMs: 5,
		captionAudioGraceMs: graceMs,
	});
	await wait();
	socket.open();
	socket.event({ type: "keating.live.ready" });
	socket.event({ type: "session.started", session: { id: "live_fixture" } });
	const audio = (delta = "AAAA") => socket.event({ type: "session.output_audio.delta", delta });
	await whileStarting?.({ audio, states });
	const session = await started;
	const stop = async () => {
		const closing = session.stop();
		socket.event({ type: "session.closed", usage: { seconds: 1 } });
		await closing;
	};
	const say = (delta: string) => socket.event({ type: "session.output_transcript.delta", delta });
	return { stop, chunks, states, errors, say, audio, transcript: () => transcript, session, socket, stops: () => stops };
}

describe("GPT Live reply", () => {
	test("the first audio chunk is played and reported as speaking until playback ends", async () => {
		const h = await session();
		h.audio();
		expect(h.chunks).toEqual(["AAAA"]);
		expect(h.states.at(-1)).toBe("speaking");
		await wait(20);
		expect(h.states.at(-1)).toBe("listening");
		await h.stop();
	});

	test("audio that cannot be heard is never reported as speaking", async () => {
		const h = await session({ audible: false });
		h.audio();
		expect(h.chunks).toEqual(["AAAA"]);
		expect(h.states).not.toContain("speaking");
		await h.stop();
	});

	test("caption deltas end up as exactly one caption", async () => {
		const h = await session();
		h.audio();
		h.say("A derivative is ");
		h.say("a rate of change.");
		expect(flushLiveTranscript(h.transcript()).turns).toEqual([{ user: "", assistant: "A derivative is a rate of change." }]);
		await wait(30);
		expect(h.errors).toEqual([]);
		await h.stop();
	});

	test("captions with no audio are reported once, as a voice failure that can be retried", async () => {
		const h = await session();
		h.say("A derivative is ");
		await wait(30);
		h.say("a rate of change.");
		await wait(30);
		expect(h.errors).toHaveLength(1);
		const failure = classifyLiveFailure(h.errors[0], { providerId: "gpt-live", model: "gpt-live-1" });
		expect(failure.kind).toBe("audio-missing");
		expect(failure.retry).toBe(true);
		await h.stop();
	});

	test("ending the session before the grace period raises no missing-audio notice", async () => {
		const h = await session({ graceMs: 40 });
		h.say("A derivative is ");
		await h.stop();
		await wait(60);
		expect(h.errors).toEqual([]);
	});

	test("a close receipt that arrives late does not cut whatever is playing by then", async () => {
		const h = await session();
		const closing = h.session.stop();
		expect(h.stops()).toBe(1);
		// A newer session may be speaking now.
		h.socket.event({ type: "session.closed", usage: { seconds: 1 } });
		await closing;
		expect(h.stops()).toBe(1);
	});

	test("a reply before the microphone is capturing never reports listening", async () => {
		let captured!: () => void;
		const h = await session({
			capturing: new Promise<void>((resolve) => { captured = resolve; }),
			whileStarting: async ({ audio, states }) => {
				audio();
				await wait(20);
				expect(states).toContain("speaking");
				expect(states).not.toContain("listening");
				captured();
			},
		});
		expect(h.states.at(-1)).toBe("listening");
		await h.stop();
	});

	test("a session that fails on its own still silences its audio", async () => {
		const h = await session();
		h.audio();
		h.socket.event({ type: "keating.live.error", message: "gateway lost" });
		expect(h.stops()).toBe(1);
	});
});
