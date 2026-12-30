import { describe, expect, test } from "bun:test";
import { findInside, type Found } from "../keating/codebase/find";
import { atOnce, inTurns } from "../keating/codebase/steps";
import { findByName } from "../keating/codebase/tree";
import { INDEX, TEXTS } from "./fixtures/codebase";

/** What a few words typed into the finder lead to inside the files. */

const texts = new Map(Object.entries(TEXTS));
const find = (query: string, held: ReadonlyMap<string, string> = texts) => atOnce(findInside(INDEX, held, query, findByName(INDEX, query, 12)));
const keys = ({ places, lines }: Found) => [...places.map(({ path, startLine }) => `${path}:${startLine}`), ...lines.map(({ path, line }) => `${path}:${line}`)];

describe("the finder", () => {
	test("answers a question with the places that settle it, where no name holds all of its words", () => {
		const question = "where are the settings read from a file";
		expect(findByName(INDEX, question, 12)).toEqual([]);
		expect(find(question).places[0]).toMatchObject({ path: "src/config/load.ts" });
	});

	test("offers nothing twice, neither a name that is listed already nor a line that is a place too", () => {
		for (const query of ["loadConfig", "server", "port", "config"]) {
			const names = findByName(INDEX, query, 12).map(({ path, startLine }) => `${path}:${startLine ?? 1}`);
			const found = keys(find(query));
			expect(new Set(found).size).toBe(found.length);
			expect(found.filter((key) => names.includes(key))).toEqual([]);
		}
	});

	test("finds exact text, and only in files that have been read", () => {
		const [line] = find("JSON.parse(").lines;
		expect(TEXTS[line!.path]!.split("\n")[line!.line - 1]).toContain("JSON.parse(");
		expect(find("JSON.parse(", new Map()).lines).toEqual([]);
		// Names, comments and paths are in the index, so a question can still be answered.
		expect(find("load settings", new Map()).places.length).toBeGreaterThan(0);
	});

	test("says nothing about words that are nowhere in the code", () => {
		expect(find("zymurgy")).toEqual({ places: [], lines: [] });
	});

	test("lets the page go on while it looks through many files, and stops when the question changes", async () => {
		const files = Array.from({ length: 1_500 }, (_, position) => ({ ...INDEX.files[position % 3]!, path: `part-${position}/${INDEX.files[position % 3]!.path}` }));
		const index = { ...INDEX, files };
		const held = new Map(files.map(({ path }, position) => [path, INDEX.files[position % 3]!.path && `${TEXTS[INDEX.files[position % 3]!.path]}\n`.repeat(20)]));
		const words = "where are the settings read from a file";
		const signal = new AbortController().signal;
		let longest = 0;
		let last = performance.now();
		const beat = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now(); });
		const before = performance.now();
		const found = await inTurns(findInside(index, held, words, []), signal);
		const took = performance.now() - before;
		clearInterval(beat);
		expect(found).toEqual(atOnce(findInside(index, held, words, [])));
		expect(longest).toBeLessThan(took / 3);

		const changed = new AbortController();
		const given = inTurns(findInside(index, held, words, []), changed.signal);
		changed.abort();
		expect(await given).toBeUndefined();
	});
});
