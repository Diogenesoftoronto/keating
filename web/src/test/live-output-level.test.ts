import { describe, expect, test } from "bun:test";

import { meterOutputStream, readSpeechOutputLevel, speechOutputNode } from "../keating/live-output-level";

/** An analyser that reports a steady tone of a given size, the way the browser would: bytes around 128. */
class FakeAnalyser {
	fftSize = 2048;
	amplitude = 0;
	connected = true;
	getByteTimeDomainData(target: Uint8Array) {
		for (let index = 0; index < target.length; index += 1) target[index] = 128 + Math.round(Math.sin(index / 3) * this.amplitude * 127);
	}
	disconnect() { this.connected = false; }
}

class FakeNode {
	to: unknown[] = [];
	connect(target: unknown) { this.to.push(target); }
	disconnect() { this.to = []; }
}

function fakeContext(options: { analyser?: boolean } = {}) {
	const analysers: FakeAnalyser[] = [];
	const context = {
		destination: { name: "speakers" },
		gains: [] as FakeNode[],
		sources: [] as FakeNode[],
		createGain() { const node = new FakeNode(); this.gains.push(node); return node; },
		createAnalyser() {
			if (options.analyser === false) throw new Error("no analyser here");
			const analyser = new FakeAnalyser();
			analysers.push(analyser);
			return analyser;
		},
		createMediaStreamSource() { const node = new FakeNode(); this.sources.push(node); return node; },
	};
	return { context, analysers, asContext: context as unknown as AudioContext };
}

const stream = (tracks: number) => ({ getAudioTracks: () => new Array(tracks).fill({}) }) as unknown as MediaStream;

/** Read enough frames for the easing to settle. */
function settled(): number {
	let level = 0;
	for (let frame = 0; frame < 80; frame += 1) level = readSpeechOutputLevel();
	return level;
}

describe("metering Keating's own voice", () => {
	test("playback never depends on the meter", () => {
		const { context, asContext } = fakeContext({ analyser: false });
		expect(speechOutputNode(asContext)).toBe(context.destination as unknown as AudioNode);
	});

	test("scheduled speech passes through one tap per context, which still reaches the speakers", () => {
		const { context, analysers, asContext } = fakeContext();
		const node = speechOutputNode(asContext);
		expect(speechOutputNode(asContext)).toBe(node);
		expect(context.gains).toHaveLength(1);
		expect(context.gains[0].to).toEqual([analysers[0], context.destination]);
	});

	test("the level rises with the voice and falls back to nothing in silence", () => {
		const { analysers, asContext } = fakeContext();
		speechOutputNode(asContext);
		analysers[0].amplitude = 0;
		expect(settled()).toBe(0);
		analysers[0].amplitude = 0.25;
		const speaking = settled();
		expect(speaking).toBeGreaterThan(0.3);
		expect(speaking).toBeLessThanOrEqual(1);
		analysers[0].amplitude = 0.8;
		expect(settled()).toBeGreaterThan(speaking);
		analysers[0].amplitude = 0;
		expect(settled()).toBeLessThan(0.02);
	});

	test("the level eases instead of jumping, so the mouth does not flicker", () => {
		const { analysers, asContext } = fakeContext();
		speechOutputNode(asContext);
		analysers[0].amplitude = 0;
		settled();
		analysers[0].amplitude = 0.8;
		const first = readSpeechOutputLevel();
		const later = settled();
		expect(first).toBeGreaterThan(0);
		expect(first).toBeLessThan(later);
	});

	test("a stream played elsewhere is listened to without being played twice", () => {
		const tap = fakeContext();
		speechOutputNode(tap.asContext);
		tap.analysers[0].amplitude = 0;
		const { context, analysers, asContext } = fakeContext();
		const stop = meterOutputStream(asContext, stream(1));
		expect(context.sources).toHaveLength(1);
		// Connected to the analyser only: the <audio> element is what plays it.
		expect(context.sources[0].to).toEqual([analysers[0]]);
		analysers[0].amplitude = 0.5;
		expect(settled()).toBeGreaterThan(0.3);
		stop();
		expect(analysers[0].connected).toBe(false);
		expect(settled()).toBeLessThan(0.02);
	});

	test("nothing to listen to is not an error", () => {
		const { context, asContext } = fakeContext();
		expect(() => meterOutputStream(null, stream(1))()).not.toThrow();
		expect(() => meterOutputStream(asContext, null)()).not.toThrow();
		expect(() => meterOutputStream(asContext, stream(0))()).not.toThrow();
		expect(context.sources).toHaveLength(0);
		expect(() => meterOutputStream(fakeContext({ analyser: false }).asContext, stream(1))()).not.toThrow();
	});
});
