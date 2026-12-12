import { describe, expect, test } from "bun:test";

import {
	LIVE_CHARACTER_STATES,
	LIVE_MOMENT_MS,
	LIVE_ONE_SHOT_STATES,
	liveFace,
	liveSpriteFor,
	parseRigManifest,
	resolveLiveCharacter,
	rigManifestIsPlaceholder,
	rigClipFor,
	type KeatingBotRigManifest,
	type LiveCharacterInputs,
} from "../keating/live-character";

const quiet: LiveCharacterInputs = {
	phase: "live", speaking: false, muted: false, working: false, arriving: false,
	presenting: false, celebrating: false, watching: false, sharing: false, boardUp: false,
};
const during = (inputs: Partial<LiveCharacterInputs>) => resolveLiveCharacter({ ...quiet, ...inputs });

describe("what Keating Bot is doing", () => {
	test("a quiet call is the bot listening to the learner", () => {
		expect(during({})).toEqual({ state: "listening", attention: "learner", label: "listening" });
	});

	test("the end and a failure outrank everything else that is true", () => {
		const busy = { speaking: true, presenting: true, celebrating: true, working: true };
		expect(during({ ...busy, phase: "ended" })).toEqual({ state: "leaving", attention: "learner", label: "ended" });
		expect(during({ ...busy, phase: "failed" })).toEqual({ state: "troubled", attention: "learner", label: "not connected" });
	});

	test("connecting starts with the bot coming in, then waits", () => {
		expect(during({ phase: "connecting", arriving: true }).state).toBe("arriving");
		expect(during({ phase: "connecting" })).toEqual({ state: "connecting", attention: "learner", label: "connecting" });
	});

	test("a card going up is the news even while Keating is talking", () => {
		expect(during({ speaking: true, presenting: true, boardUp: true })).toEqual({ state: "presenting", attention: "board", label: "showing you something" });
	});

	test("a right answer is celebrated before anything else in a live call", () => {
		expect(during({ celebrating: true, presenting: true, speaking: true }).state).toBe("celebrating");
	});

	test("while speaking the bot looks at the board only when something is on it", () => {
		expect(during({ speaking: true }).attention).toBe("learner");
		expect(during({ speaking: true, boardUp: true }).attention).toBe("board");
	});

	test("a running tool reads as thinking, and speech outranks it", () => {
		expect(during({ working: true })).toEqual({ state: "thinking", attention: "learner", label: "thinking" });
		expect(during({ working: true, speaking: true }).state).toBe("speaking");
	});

	test("the bot looks at what the learner shares, and keeps glancing at it while listening", () => {
		expect(during({ watching: true, sharing: true })).toEqual({ state: "watching", attention: "shared", label: "looking" });
		expect(during({ sharing: true })).toEqual({ state: "listening", attention: "shared", label: "listening" });
	});

	test("a muted microphone is said in words, not left to the pose", () => {
		expect(during({ muted: true })).toEqual({ state: "idle", attention: "learner", label: "microphone muted" });
		expect(during({ muted: true, arriving: true }).label).toBe("microphone muted");
	});

	test("the goodbye is shorter than a greeting, so ending a call feels immediate", () => {
		expect(LIVE_MOMENT_MS.leaving).toBeLessThan(LIVE_MOMENT_MS.arriving);
		expect(LIVE_MOMENT_MS.leaving).toBeLessThanOrEqual(1000);
	});
});

describe("the stop-motion stand-in", () => {
	test("every state has a pose", () => {
		for (const state of LIVE_CHARACTER_STATES) expect(liveSpriteFor(state)).toBeTruthy();
	});

	test("a card arrives on the prop made for its kind", () => {
		expect(liveSpriteFor("presenting", "question")).toBe("quiz");
		expect(liveSpriteFor("presenting", "flashcards")).toBe("flashcards");
		expect(liveSpriteFor("presenting", "diagram")).toBe("chalkboard");
		expect(liveSpriteFor("presenting", "steps")).toBe("chalkboard");
		expect(liveSpriteFor("presenting", "note")).toBe("pointing-right");
		expect(liveSpriteFor("presenting")).toBe("pointing-right");
	});
});

const valid = {
	version: 1,
	name: "Keating Bot",
	model: "keating-bot.glb",
	clips: { idle: "Idle", listening: "Listen", speaking: "Talk", thinking: "Think" },
	nodes: { head: "Head", faceScreen: "FaceScreen", antenna: "Antenna" },
};

function manifest(overrides: Record<string, unknown> = {}): KeatingBotRigManifest {
	const parsed = parseRigManifest({ ...valid, ...overrides });
	if ("error" in parsed) throw new Error(parsed.error);
	return parsed.manifest;
}

describe("a rig's manifest", () => {
	test("a valid one is read, with optional joints left out when absent", () => {
		expect(manifest()).toEqual({
			version: 1,
			name: "Keating Bot",
			model: "keating-bot.glb",
			clips: { idle: "Idle", listening: "Listen", speaking: "Talk", thinking: "Think" },
			nodes: { head: "Head", faceScreen: "FaceScreen", antenna: "Antenna", earLeft: undefined, earRight: undefined },
		});
	});

	test.each([
		["not an object", [valid], /JSON object/],
		["another version", { ...valid, version: 2 }, /version: 1/],
		["a model elsewhere on the web", { ...valid, model: "https://example.com/bot.glb" }, /beside the manifest/],
		["a model outside the folder", { ...valid, model: "../bot.glb" }, /beside the manifest/],
		["a model that is not glTF", { ...valid, model: "bot.fbx" }, /\.glb or \.gltf/],
		["no idle clip", { ...valid, clips: { speaking: "Talk" } }, /clips\.idle/],
		["a state that does not exist", { ...valid, clips: { idle: "Idle", dancing: "Dance" } }, /Unknown state.*dancing/],
		["no head", { ...valid, nodes: { faceScreen: "FaceScreen" } }, /nodes\.head/],
		["no face screen", { ...valid, nodes: { head: "Head" } }, /nodes\.faceScreen/],
	])("%s is refused in words the modeller can act on", (_name, value, message) => {
		const parsed = parseRigManifest(value);
		expect("error" in parsed && parsed.error).toMatch(message as RegExp);
	});

	test("the file that holds the model's place is told apart from a manifest", () => {
		expect(rigManifestIsPlaceholder({ version: 1, installed: false, note: "nothing yet" })).toBe(true);
		expect(rigManifestIsPlaceholder(valid)).toBe(false);
		expect(rigManifestIsPlaceholder({ ...valid, installed: true })).toBe(false);
		expect(rigManifestIsPlaceholder(null)).toBe(false);
		expect(rigManifestIsPlaceholder("installed: false")).toBe(false);
	});

	test("a state without a clip plays the nearest one that exists", () => {
		const rig = manifest();
		expect(rigClipFor(rig, "speaking")).toEqual({ clip: "Talk", from: "speaking" });
		// Presenting falls back to speaking; watching to listening; connecting to thinking.
		expect(rigClipFor(rig, "presenting")).toEqual({ clip: "Talk", from: "speaking" });
		expect(rigClipFor(rig, "watching")).toEqual({ clip: "Listen", from: "listening" });
		expect(rigClipFor(rig, "connecting")).toEqual({ clip: "Think", from: "thinking" });
		expect(rigClipFor(rig, "celebrating")).toEqual({ clip: "Idle", from: "idle" });
	});

	test("a rig with only an idle clip still covers every state", () => {
		const rig = manifest({ clips: { idle: "Idle" } });
		for (const state of LIVE_CHARACTER_STATES) expect(rigClipFor(rig, state).clip).toBe("Idle");
	});

	test("gestures play once and the conversation states loop", () => {
		expect([...LIVE_ONE_SHOT_STATES].sort()).toEqual(["arriving", "celebrating", "leaving", "presenting", "troubled"]);
		for (const state of ["idle", "listening", "thinking", "speaking", "connecting", "watching"] as const) expect(LIVE_ONE_SHOT_STATES.has(state)).toBe(false);
	});
});

describe("the face on the screen", () => {
	const silent = { input: 0, output: 0 };

	test("the mouth follows Keating's voice while speaking and is shut while listening", () => {
		const closed = liveFace("speaking", "learner", 1, silent, true).mouthOpen;
		const half = liveFace("speaking", "learner", 1, { input: 0, output: 0.5 }, true).mouthOpen;
		const full = liveFace("speaking", "learner", 1, { input: 0, output: 1 }, true).mouthOpen;
		expect(closed).toBeLessThan(half);
		expect(half).toBeLessThan(full);
		expect(full).toBe(1);
		// The learner's voice never moves the bot's mouth.
		expect(liveFace("listening", "learner", 1, { input: 1, output: 1 }, true).mouthOpen).toBe(0);
	});

	test("levels outside 0..1 cannot push the mouth past open or shut", () => {
		expect(liveFace("speaking", "learner", 1, { input: 0, output: 7 }, true).mouthOpen).toBe(1);
		expect(liveFace("speaking", "learner", 1, { input: 0, output: -3 }, true).mouthOpen).toBeCloseTo(0.12);
	});

	test("being heard shows on the face", () => {
		expect(liveFace("listening", "learner", 1, silent, true).eyes).toBe("open");
		expect(liveFace("listening", "learner", 1, { input: 0.9, output: 0 }, true).eyes).toBe("wide");
	});

	test("the eyes go where the attention is", () => {
		expect(liveFace("speaking", "board", 1, silent, true).gazeX).toBeGreaterThan(0);
		const shared = liveFace("listening", "shared", 1, silent, true);
		expect(shared.gazeX).toBeLessThan(0);
		expect(shared.gazeY).toBeGreaterThan(0);
		expect(liveFace("idle", "learner", 1, silent, true)).toMatchObject({ gazeX: 0, gazeY: 0 });
	});

	test("the eyes blink now and then when moving, and never in a still", () => {
		const moving = Array.from({ length: 800 }, (_, index) => liveFace("idle", "learner", index * 0.02, silent).eyeOpen);
		expect(Math.min(...moving)).toBeLessThan(0.3);
		expect(moving.filter((open) => open === 1).length).toBeGreaterThan(700);
		const still = Array.from({ length: 800 }, (_, index) => liveFace("idle", "learner", index * 0.02, silent, true).eyeOpen);
		expect(new Set(still)).toEqual(new Set([1]));
	});

	test("trouble looks worried and a right answer looks delighted", () => {
		expect(liveFace("troubled", "learner", 1, silent, true).smile).toBeLessThan(0);
		expect(liveFace("celebrating", "learner", 1, silent, true)).toMatchObject({ eyes: "happy", smile: 1 });
	});
});
