import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { validateCodeExplainerSpec } from "@keating/learner-contracts";
import type { ChangeWalkthrough, CodebaseCourse, CourseUnit } from "../../../shared/codebase/index.js";
import { codebaseSearch } from "../keating/codebase/address";
import { filmOf } from "../keating/codebase/film";
import { filmIdeas, onShelf, questionsAfter, shelfOf, type AskedFilm, type ShelfParts } from "../keating/codebase/films";
import { createNavigator } from "../keating/codebase/navigate";
import { emptyProgress, withFilmWatched } from "../keating/codebase/progress";
import { filmFromHref, linkCodeReferences, locationFromHref } from "../keating/codebase/references";
import { deleteCodebase, deleteFilm, loadFilms, resetCodebaseStore, saveFilm } from "../keating/codebase/store";
import { BANK, INDEX, SHA, TOUR, excerpt } from "./fixtures/codebase";

/** Which films a repository has, how they are kept, and how a conversation leads to one. */

const unit = (id: string, film?: string[]): CourseUnit => ({ id, kind: "part", title: `Inside \`${id}\``, outcome: "explain it", modules: [], lessons: [], checkpoint: [], ...(film ? { film } : {}) });
const course = (...units: CourseUnit[]): CodebaseCourse => ({ schemaVersion: 1, repo: TOUR.repo, seed: "test", title: "serve", promise: "", units } as CodebaseCourse);
const cite = (path: string, startLine: number, endLine: number) => ({ path, startLine, endLine, sha: SHA, excerptHash: "0".repeat(16) });
const update: ChangeWalkthrough = {
	schemaVersion: 1, repo: { owner: "acme", name: "serve" }, from: "0".repeat(40), to: SHA, title: "Load settings from a file", summary: "The server reads its settings from disk.",
	steps: [{ id: "load", kind: "added", title: "`loadConfig` is new", what: "Adds it.", why: "Two callers needed it.", path: "src/config/load.ts", module: "src/config", symbols: ["loadConfig"], before: null, after: cite("src/config/load.ts", 6, 9), excerpts: { after: excerpt("src/config/load.ts", 6, 9) } }],
	affected: { modules: [], stops: [], questions: [] },
} as unknown as ChangeWalkthrough;
const asked = (id: string, madeAt: number, sha = SHA): AskedFilm => ({
	id, title: `Film ${id}`, madeAt, sha, places: [{ id: "place-1", title: "Settings", why: "`loadConfig` reads one file.", path: "src/config/load.ts", startLine: 6, endLine: 9, code: excerpt("src/config/load.ts", 6, 9), symbols: ["loadConfig"], next: [] }],
});
const parts = (more: Partial<ShelfParts> = {}): ShelfParts => ({ name: "serve", tour: TOUR, updates: [], asked: [], ...more });

describe("the shelf", () => {
	test("has a film of the whole, of each part of the course, of each update, and those that were asked for", () => {
		const shelf = shelfOf(parts({ course: course(unit("src", ["entry", "server"]), unit("src/config", ["config"]), unit("nothing")), updates: [update], asked: [asked("aaaaaaaa", 1), asked("bbbbbbbb", 2)] }));
		expect(shelf.whole).toMatchObject({ id: "whole", title: "How serve works", about: "Through `cli.ts`, `load.ts`, and `server.ts`" });
		// One place is a lesson and not a film.
		expect(shelf.units).toMatchObject([{ id: "unit:src", title: "Inside `src`", about: "Through `cli.ts` and `server.ts`" }]);
		expect(shelf.updates).toMatchObject([{ id: "change:1234567890ab", title: "Load settings from a file", about: "The server reads its settings from disk." }]);
		expect(shelf.asked.map(({ id }) => id)).toEqual(["bbbbbbbb", "aaaaaaaa"]);
		for (const film of onShelf(shelf)) {
			const made = filmOf(film, TOUR, INDEX)!;
			expect(validateCodeExplainerSpec(made.spec)).toBe(true);
			expect(made.seconds).toBeGreaterThan(10);
			expect(film.places[0]!.title).not.toBe("");
		}
	});

	test("the film of the whole takes one place from every part, in the order of the tour", () => {
		const { whole } = shelfOf(parts({ course: course(unit("a", ["server", "entry"]), unit("b", ["entry"]), unit("c", ["config"])) }));
		expect(whole).toMatchObject({ about: "One place from each part of it", from: { stops: ["entry", "config", "server"] } });
	});

	test("has nothing to offer about a repository without a tour", () => {
		expect(onShelf(shelfOf(parts({ tour: { ...TOUR, stops: [] } })))).toEqual([]);
	});

	test("names films worth asking for after what the repository has", () => {
		expect(filmIdeas(INDEX)[0]).toBe("What happens when `src/cli.ts` runs");
		expect(filmIdeas(INDEX)[1]).toBe("Why so much depends on `src/config/load.ts`");
		expect(filmIdeas({ ...INDEX, entryPoints: [{ ...INDEX.entryPoints[0]!, kind: "exports" }] })[0]).toBe("What happens inside when another program uses serve");
		expect(filmIdeas({ ...INDEX, files: [], entryPoints: [] })).toHaveLength(1);
	});

	test("the questions after a film are about its lines, or else about its files", () => {
		const ids = (path: string, startLine: number, endLine: number) => questionsAfter(BANK, [{ path, startLine, endLine }]).map(({ id }) => id);
		expect(ids("src/config/load.ts", 6, 9)).toEqual(["q1", "q4"]);
		expect(ids("src/server.ts", 10, 12)).toEqual(["q5"]);
		expect(ids("src/server.ts", 3, 3)).toEqual(["q2", "q5", "q6"]);
		expect(ids("src/gone.ts", 1, 5)).toEqual([]);
	});
});

describe("films that were asked for", () => {
	// A previous test may have installed a window distinct from the global that the store reads.
	const originals = new Map<string, PropertyDescriptor | undefined>();
	beforeEach(() => {
		for (const [key, value] of Object.entries({ indexedDB: new IDBFactory(), IDBKeyRange })) {
			originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		resetCodebaseStore();
	});
	afterEach(() => {
		resetCodebaseStore();
		for (const [key, original] of originals) {
			if (original) Object.defineProperty(globalThis, key, original);
			else Reflect.deleteProperty(globalThis, key);
		}
		originals.clear();
	});

	test("stay on the device by repository, for as long as progress does", async () => {
		await saveFilm("acme/serve", asked("aaaaaaaa", 1));
		await saveFilm("acme/serve", asked("bbbbbbbb", 2));
		await saveFilm("acme/server", asked("cccccccc", 3));
		expect((await loadFilms("acme/serve")).map(({ id }) => id)).toEqual(["aaaaaaaa", "bbbbbbbb"]);
		await deleteFilm("acme/serve", "aaaaaaaa");
		await deleteCodebase("acme/serve");
		expect((await loadFilms("acme/serve")).map(({ id }) => id)).toEqual(["bbbbbbbb"]);
		await deleteCodebase("acme/serve", { progress: true });
		expect(await loadFilms("acme/serve")).toEqual([]);
		expect(await loadFilms("acme/server")).toHaveLength(1);
	});

	test("a browser that kept repositories before there were films gets a shelf for them, and loses nothing", async () => {
		await new Promise<void>((done) => {
			const request = indexedDB.open("keating-codebases", 1);
			request.onupgradeneeded = () => { for (const name of ["shelf", "progress"]) request.result.createObjectStore(name, { keyPath: "key" }); for (const name of ["documents", "texts", "stories", "history"]) request.result.createObjectStore(name); };
			request.onsuccess = () => { const put = request.result.transaction("texts", "readwrite"); put.objectStore("texts").put("kept", ["snapshot", "a.ts"]); put.oncomplete = () => { request.result.close(); done(); }; };
		});
		await saveFilm("acme/serve", asked("aaaaaaaa", 1));
		const { loadText } = await import("../keating/codebase/store");
		expect(await loadText("snapshot", "a.ts")).toBe("kept");
		expect(await loadFilms("acme/serve")).toHaveLength(1);
	});

	test("still play when the code has moved on", () => {
		const [film] = shelfOf(parts({ asked: [asked("aaaaaaaa", 1, "f".repeat(40))] })).asked;
		const index = { ...INDEX, files: INDEX.files.filter(({ path }) => path !== "src/config/load.ts").map((file) => ({ ...file, imports: [] })), modules: INDEX.modules.map((module) => ({ ...module, dependsOn: [] })), hotPaths: [] };
		const { spec } = filmOf(film!, TOUR, index)!;
		expect(spec.repo?.commit).toBe("f".repeat(40));
		expect(spec.files[0]!.source).toContain("export function loadConfig");
	});

	test("a watched film is remembered without counting as anything shown", () => {
		const before = emptyProgress("acme/serve", SHA, 1);
		const after = withFilmWatched(before, "whole", 5);
		expect(after).toEqual({ ...before, studiedAt: 5, films: { whole: 5 } });
	});
});

test("the tutor links to a film by its id, and an address opens it", () => {
	const navigator = createNavigator(INDEX);
	const names = (id: string) => id === "3fa9c1d2" ? "How `serve` [starts]" : undefined;
	const linked = linkCodeReferences("Watch [film:3fa9c1d2], then read [src/cli.ts:5-8]. Gone: [film: 00000000].", navigator, names);
	expect(linked).toStartWith("Watch [How serve starts](#film-3fa9c1d2), then read [src/cli.ts:5-8](#code-");
	expect(linked).toEndWith("Gone: [The film](#film-00000000).");
	expect(filmFromHref("#film-3fa9c1d2")).toBe("3fa9c1d2");
	expect(filmFromHref("#code-src%2Fcli.ts:5-8")).toBeUndefined();
	expect(locationFromHref("#film-3fa9c1d2")).toBeUndefined();
	expect(linkCodeReferences("```\n[film:3fa9c1d2]\n```", navigator, names)).toBe("```\n[film:3fa9c1d2]\n```");
	expect(codebaseSearch.parse({ view: "films", film: "unit:part-a", path: "src/cli.ts" })).toEqual({ view: "films", film: "unit:part-a", path: "src/cli.ts" });
});
