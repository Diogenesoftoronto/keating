import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Cue, CUES, RECORDINGS, type RecordingName, recordingsOf, resolveCue, takesOf, transpose } from "../keating/sound/catalogue";
import { answerCue, gradeCue } from "../keating/sound/cue-ids";
import { SOUND_CATEGORIES } from "../keating/sound/settings";
import manifest from "../../public/sounds/manifest.json";

const folder = resolve(import.meta.dir, "../../public/sounds");
const cues = Object.entries(CUES as Record<string, Cue>);
const shipped = Object.keys(RECORDINGS).flatMap((name) => takesOf(name as RecordingName));
const file = (name: string) => manifest.files[name as keyof typeof manifest.files];
const to = (id: string) => resolveCue(id)?.id;

describe("recordings", () => {
	test("the folder, the manifest and the catalogue name the same files", () => {
		// Recess verifies its separate, on-demand bank in recess-sound.test.ts.
		expect(readdirSync(folder).sort()).toEqual([...shipped, "manifest.json", "recess"].sort());
		expect(Object.keys(manifest.files).sort()).toEqual([...shipped].sort());
	});
	test.each(shipped)("%s is the file the manifest describes, and says where it came from", (name) => {
		const bytes = readFileSync(resolve(folder, name)), entry = file(name);
		expect(createHash("sha256").update(bytes).digest("hex")).toBe(entry.sha256);
		expect(bytes.length).toBe(entry.bytes);
		for (const field of ["model", "prompt", "licence", "request"] as const) expect(entry[field].length).toBeGreaterThan(10);
	});
	test("each is short, starts at once and does not clip", () => {
		for (const name of shipped) {
			const { ms, leadMs, clipped } = file(name).measured;
			expect(ms).toBeLessThanOrEqual(file(name).category === "music" ? 5200 : 1500);
			expect(leadMs).toBeLessThanOrEqual(10);
			expect(clipped).toBe(0);
		}
	});
	test("the whole palette costs less than a photograph", () => {
		const total = Object.values(manifest.files).reduce((sum, entry) => sum + entry.bytes, 0);
		expect(total).toBe(manifest.totalBytes);
		expect(total).toBeLessThan(400_000);
	});
	test.each(["trace", "misprint", "bookmoth"])("%s stays under its sound budget including shared cues", game => {
		const names = new Set([...recordingsOf("games", game), ...recordingsOf("music")]);
		const bytes = [...names].flatMap(takesOf).reduce((sum, name) => sum + file(name).bytes, 0);
		expect(bytes).toBeLessThanOrEqual(250_000);
	});
	test("every recording is used, and every category that uses any names them", () => {
		expect(new Set(SOUND_CATEGORIES.flatMap(category => recordingsOf(category)))).toEqual(new Set(Object.keys(RECORDINGS) as RecordingName[]));
	});
});

describe("cues", () => {
	test("each category has cues", () => {
		expect(new Set(cues.map(([, cue]) => cue.category))).toEqual(new Set(SOUND_CATEGORIES));
	});
	test("every note is on the A major pentatonic, apart from the falling step that says not quite", () => {
		const house = new Set([0, 2, 4, 7, 9]), offKey: string[] = [];
		for (const [id, { layers }] of cues) for (const { note, source } of layers) {
			// The servo is a motor: it has a pitch but no place in the key.
			if (note === undefined || ("recipe" in source && source.recipe === "servo")) continue;
			if (!house.has(((note % 12) + 12) % 12)) offKey.push(`${id} ${note}`);
		}
		expect(offKey).toEqual(["chat.error -7", "quiz.wrong -7", "arcade.wrong -7", "arcade.trace.fuse -7", "arcade.misprint.wrong -7", "arcade.bookmoth.wrong -7", "arcade.bookmoth.land -7"]);
	});
	test("a run raised by one semitone at a time climbs the key and never leaves it", () => {
		expect(Array.from({ length: 13 }, (_, pitch) => transpose(0, pitch))).toEqual([0, 2, 2, 4, 4, 4, 7, 7, 9, 9, 9, 12, 12]);
		expect([0, 2, 4, 7, 9, 12].map((pitch) => transpose(-12, pitch))).toEqual([-12, -10, -8, -5, -3, 0]);
	});
	test("the falling step keeps its shape until it is moved, and D is never pulled into the key", () => {
		expect([-5, -7].map((note) => transpose(note, 0))).toEqual([-5, -7]);
		expect(transpose(-7, 1)).toBe(-6);
	});
	test("nothing but music lasts longer than a moment", () => {
		for (const [id, { category, layers }] of cues) {
			if (category === "music") continue;
			const ends = layers.map(({ source, at = 0, note = 0 }) => at * 1000 + ("file" in source ? file(takesOf(source.file)[0]).measured.ms / 2 ** (note / 12) : 200));
			expect({ id, ms: Math.max(...ends) <= 2600 }).toEqual({ id, ms: true });
		}
	});
});

describe("finding the cue for an id", () => {
	test("every listed id is itself", () => {
		for (const [id] of cues) expect(to(id)).toBe(id as ReturnType<typeof to>);
	});
	test("any study game may emit any of its events", () => {
		for (const event of ["start", "move", "select", "correct", "wrong", "combo", "streak", "warning", "tick", "win", "lose", "complete"]) {
			for (const game of ["a-game-from-next-year", "sort"]) expect(to(`arcade.${game}.${event}`)).toBe(`arcade.${event}` as ReturnType<typeof to>);
		}
	});
	test("the companion's and the workshop's events have their own sounds", () => {
		for (const event of ["pickup", "drop", "land", "happy", "curious", "sleepy"]) expect(to(`companion.${event}`)).toBe(`companion.${event}` as ReturnType<typeof to>);
		for (const event of ["equip", "unequip", "unlock", "paint"]) expect(to(`kit.${event}`)).toBe(`kit.${event}` as ReturnType<typeof to>);
		for (const rarity of ["uncommon", "rare", "masterwork"]) expect(to(`kit.crate.open.${rarity}`)).toBe(`kit.crate.open.${rarity}` as ReturnType<typeof to>);
		expect(to("kit.crate.open.common")).toBe("kit.crate.open");
	});
	test.each([
		["question.correct", "quiz.correct"],
		["question.incorrect", "quiz.wrong"],
		["puzzle.partly", "quiz.partial"],
		["lesson.quiz.finished", "quiz.complete"],
		["export.failed", "chat.error"],
		["arcade.trace.bonus.combo", "arcade.combo"],
		["arcade.trace.fanfare", "arcade"],
		["companion.sneeze", "companion"],
		["kit.crate.open.legendary", "kit.crate.open"],
		["kit.polish", "kit"],
		[" Quiz.Correct ", "quiz.correct"],
	])("%s sounds like %s", (id, cue) => {
		expect(to(id)).toBe(cue as ReturnType<typeof to>);
	});
	test("an id nobody planned for is silent", () => {
		for (const id of ["", ".", "quiz", "weather.rain", "constructor", "toString.valueOf", "__proto__"]) expect(resolveCue(id)).toBeNull();
	});
	test("credit and grades have a cue for each step", () => {
		expect([1, 0.5, 0.01, 0].map(answerCue)).toEqual(["quiz.correct", "quiz.partial", "quiz.partial", "quiz.wrong"]);
		for (const rating of [0, 1, 2, 3] as const) expect(to(gradeCue(rating))).toBe(gradeCue(rating));
	});
	test("every cue the app asks for by name makes a sound", async () => {
		const asked = new Map<string, string>();
		for await (const path of new Bun.Glob("src/**/*.{ts,tsx}").scan({ cwd: resolve(import.meta.dir, "../..") })) {
			if (/\/test\/|\.test\.|nodepod/.test(path)) continue;
			for (const [, id] of readFileSync(resolve(import.meta.dir, "../..", path), "utf8").matchAll(/(?:playCue|previewCue)\("([^"]+)"/g)) asked.set(id, path);
		}
		expect(asked.size).toBeGreaterThan(8);
		expect([...asked].filter(([id]) => !resolveCue(id))).toEqual([]);
	});
});
