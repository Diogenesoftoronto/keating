import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createOpenAIRealtimeProvider } from "../keating/speech-providers/openai-realtime";
import { DEFAULT_WEB_SPEECH_SETTINGS, enableSpeechOutput, getSpeechOutputState, releaseSpeechOutput, resetSpeechAudio, type LiveSpeechRequest, type LiveSpeechState } from "../keating/speech";
import { installFakeRealtime, type RealtimeFixture } from "./fake-realtime-peer";

let fixture: RealtimeFixture;

beforeEach(() => {
	fixture = installFakeRealtime();
	resetSpeechAudio();
});
afterEach(() => {
	resetSpeechAudio();
	releaseSpeechOutput("openai-realtime:live");
	fixture.restore();
});

function recorder() {
	const states: LiveSpeechState[] = [];
	const assistant: Array<[string, boolean]> = [];
	return { states, assistant };
}

async function start(extra: Partial<LiveSpeechRequest> = {}) {
	const seen = recorder();
	const provider = createOpenAIRealtimeProvider();
	const session = await provider.startLiveSession!({
		settings: { ...DEFAULT_WEB_SPEECH_SETTINGS, providerId: "openai-realtime", model: "gpt-realtime-2" },
		getApiKey: async () => "sk-test",
		onState: (state) => seen.states.push(state),
		onAssistantTranscript: (text, final) => seen.assistant.push([text, final]),
		...extra,
	});
	fixture.channel.open();
	return { session, seen };
}

describe("OpenAI Realtime playback", () => {
	it("starts the remote audio element and reports speaking only while it is playing", async () => {
		const { seen } = await start();
		fixture.deliverTrack();
		await Promise.resolve();
		expect(fixture.audio.playCalls).toBe(1);
		expect(fixture.audio.paused).toBe(false);

		fixture.channel.receive({ type: "output_audio_buffer.started" });
		expect(seen.states.at(-1)).toBe("speaking");
		// Generation ends before playback does: the tutor is still talking.
		fixture.channel.receive({ type: "response.done", response: { id: "resp_1" } });
		expect(seen.states.at(-1)).toBe("speaking");
		fixture.channel.receive({ type: "output_audio_buffer.stopped" });
		expect(seen.states.at(-1)).toBe("listening");
	});

	it("surfaces a refused play() and does not show speaking until sound is enabled", async () => {
		fixture.audio.refuse = new DOMException("blocked", "NotAllowedError");
		const { seen } = await start();
		fixture.deliverTrack();
		await Promise.resolve();
		await Promise.resolve();
		expect(getSpeechOutputState()).toEqual({ blocked: true, reason: "autoplay" });

		fixture.channel.receive({ type: "output_audio_buffer.started" });
		expect(seen.states).not.toContain("speaking");

		fixture.audio.refuse = null;
		expect(await enableSpeechOutput()).toBe(true);
		expect(getSpeechOutputState().blocked).toBe(false);
		fixture.channel.receive({ type: "output_audio_buffer.started" });
		expect(seen.states.at(-1)).toBe("speaking");
	});

	it("releases the block when the session stops", async () => {
		fixture.audio.refuse = new DOMException("blocked", "NotAllowedError");
		const { session } = await start();
		fixture.deliverTrack();
		await Promise.resolve();
		await Promise.resolve();
		expect(getSpeechOutputState().blocked).toBe(true);
		await session.stop();
		expect(getSpeechOutputState().blocked).toBe(false);
	});

	it("delivers every caption delta once and the final transcript once", async () => {
		const { seen } = await start();
		fixture.channel.receive({ type: "response.output_audio_transcript.delta", item_id: "a", delta: "Let's " });
		fixture.channel.receive({ type: "response.output_audio_transcript.delta", item_id: "a", delta: "begin." });
		fixture.channel.receive({ type: "response.output_audio_transcript.done", item_id: "a", transcript: "Let's begin." });
		expect(seen.assistant).toEqual([["Let's ", false], ["begin.", false], ["Let's begin.", true]]);
	});
});

describe("OpenAI Realtime barge-in", () => {
	it("clears audio still buffered after the response finished generating", async () => {
		await start();
		fixture.channel.receive({ type: "response.created", response: { id: "resp_1" } });
		fixture.channel.receive({ type: "output_audio_buffer.started" });
		fixture.channel.receive({ type: "response.done", response: { id: "resp_1", status: "completed" } });
		fixture.channel.receive({ type: "input_audio_buffer.speech_started" });
		expect(fixture.channel.ofType("output_audio_buffer.clear").length).toBe(1);
		expect(fixture.channel.ofType("response.cancel")).toEqual([]);
	});

	it("sends nothing when Keating is not generating or playing", async () => {
		await start();
		fixture.channel.receive({ type: "response.created", response: { id: "resp_1" } });
		fixture.channel.receive({ type: "output_audio_buffer.started" });
		fixture.channel.receive({ type: "response.done", response: { id: "resp_1", status: "completed" } });
		fixture.channel.receive({ type: "output_audio_buffer.stopped" });
		fixture.channel.receive({ type: "input_audio_buffer.speech_started" });
		expect(fixture.channel.ofType("output_audio_buffer.clear")).toEqual([]);
		expect(fixture.channel.ofType("response.cancel")).toEqual([]);
	});
});

describe("OpenAI Realtime microphone ownership", () => {
	function heldMicrophone() {
		let grant!: () => void;
		let live = true;
		const track = { enabled: true, stop: () => { live = false; } };
		const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
		Object.defineProperty(globalThis, "navigator", {
			configurable: true,
			value: { mediaDevices: { getUserMedia: () => new Promise((resolve) => { grant = () => resolve(stream); }) } },
		});
		return {
			grant: () => grant(),
			live: () => live,
			// The key request is paced, so wait for the prompt itself.
			async prompted() { while (!grant) await new Promise((resolve) => setTimeout(resolve, 5)); },
		};
	}

	it("stops the microphone when a one-shot line is aborted as the microphone arrives", async () => {
		const microphone = heldMicrophone();
		const abort = new AbortController();
		fixture.peer.addTrack = () => { abort.abort(); };
		const speaking = createOpenAIRealtimeProvider().synthesize({
			utterance: { text: "Hello.", affect: "neutral", pace: "normal", voice: "marin" } as any,
			settings: { ...DEFAULT_WEB_SPEECH_SETTINGS, providerId: "openai-realtime", model: "gpt-realtime-2", microphoneEnabled: true },
			getApiKey: async () => "sk-test",
			signal: abort.signal,
		});
		// Settle by hand: bun's `.rejects` blocks, so it cannot be armed before the grant.
		const outcome = speaking.then(() => "resolved", (error: Error) => error.message);
		await microphone.prompted();
		microphone.grant();
		expect(await outcome).toContain("cancelled");
		expect(microphone.live()).toBe(false);
	});

	for (const closedConnectionRefusesTracks of [false, true]) {
		it(`stops a microphone granted after the learner left${closedConnectionRefusesTracks ? ", when the closed connection refuses the track" : ""}`, async () => {
			const microphone = heldMicrophone();
			if (closedConnectionRefusesTracks) fixture.peer.addTrack = () => { throw new Error("InvalidStateError"); };
			const abort = new AbortController();
			const starting = start({ signal: abort.signal });
			await microphone.prompted();
			abort.abort();
			microphone.grant();
			await expect(starting).rejects.toThrow("cancelled");
			expect(microphone.live()).toBe(false);
		});
	}
});
