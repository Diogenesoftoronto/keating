import { afterEach, describe, expect, test } from "bun:test";
import { startPcmCapture } from "../keating/pcm-capture-worklet";

const originals = new Map<string, PropertyDescriptor | undefined>();
function define(name: string, value: unknown) {
	if (!originals.has(name)) originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
	Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
afterEach(() => {
	for (const [name, descriptor] of originals) {
		if (descriptor) Object.defineProperty(globalThis, name, descriptor);
		else delete (globalThis as Record<string, unknown>)[name];
	}
	originals.clear();
});

function install(addModule: () => Promise<void>, options: { noScriptProcessor?: boolean } = {}) {
	const log = { stopped: 0, closed: 0, scriptProcessors: 0 };
	const stream = { getTracks: () => [{ stop: () => { log.stopped += 1; } }], getAudioTracks: () => [] };
	const node = () => ({ connect() {}, disconnect() {} });
	define("navigator", { mediaDevices: { getUserMedia: async () => stream } });
	define("AudioContext", class {
		audioWorklet = { addModule };
		destination = {};
		createMediaStreamSource = node;
		createScriptProcessor() {
			if (options.noScriptProcessor) throw new Error("no capture node");
			log.scriptProcessors += 1;
			return { ...node(), onaudioprocess: null };
		}
		async close() { log.closed += 1; }
	});
	return log;
}

const capture = () => startPcmCapture({ sampleRate: 24_000, onChunk() {}, workletTimeoutMs: 10 });

describe("microphone capture", () => {
	test("falls back when the worklet module never finishes loading", async () => {
		const log = install(() => new Promise<void>(() => {}));
		const handle = await capture();
		expect(log.scriptProcessors).toBe(1);
		handle.stop();
		expect(log.stopped).toBe(1);
	});

	test("falls back when the worklet module is refused", async () => {
		const log = install(async () => { throw new Error("blocked by policy"); });
		(await capture()).stop();
		expect(log.scriptProcessors).toBe(1);
	});

	test("releases the microphone when capture cannot be built", async () => {
		const log = install(async () => { throw new Error("blocked"); }, { noScriptProcessor: true });
		await expect(capture()).rejects.toThrow("no capture node");
		expect(log.stopped).toBe(1);
		expect(log.closed).toBe(1);
	});
});
