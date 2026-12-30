import { describe, expect, test } from "bun:test";
import { codebaseSearch, codePath, linesParam, parseCodePath, parseLines, repositoryKey, sourceUrl } from "../keating/codebase/address";
import { createNavigator, identifierAt, outline, type CodeLocation } from "../keating/codebase/navigate";
import { composeRound, targetLevel } from "../keating/codebase/practice";
import { afterUpdate, dueQuestions, emptyProgress, moduleProgress, withAnswer, withStopRead, type CodebaseProgress } from "../keating/codebase/progress";
import { linkCodeReferences, locationFromHref, pastFromHref, resolveReference, type PastLocation } from "../keating/codebase/references";
import { MS_PER_DAY } from "../keating/srs";
import { BANK, INDEX, SHA, TOUR } from "./fixtures/codebase";

const navigator = createNavigator(INDEX);
const NOW = 1_800_000_000_000;
const start = () => emptyProgress("acme/serve", SHA, NOW);
const answer = (progress: CodebaseProgress, id: string, credit: number, now = NOW) => withAnswer(progress, BANK.questions.find((question) => question.id === id)!, credit, now);

describe("addresses", () => {
	test("any GitHub link opens by swapping the host", () => {
		for (const path of ["acme/serve", "acme/serve/tree/main/src", "acme/serve/blob/main/src/cli.ts", "acme/serve/pull/12", "acme/serve/commit/1234567"]) {
			const parsed = parseCodePath(path);
			if (!parsed.ok) throw new Error(parsed.message);
			expect(codePath(parsed.ref)).toBe(`/code/${path}`);
		}
		const file = parseCodePath("acme/serve/blob/main/src/cli.ts", "#L5-L8");
		expect(file.ok && file.ref.lines).toEqual({ start: 5, end: 8 });
		expect(parseCodePath("acme").ok).toBe(false);
	});

	test("a hand-edited query string falls back instead of failing", () => {
		expect(codebaseSearch.parse({ view: "nope", lines: "x", stop: "", path: "src/cli.ts" })).toEqual({ path: "src/cli.ts" });
		expect(codebaseSearch.parse({ view: "map", lines: 12 })).toEqual({ view: "map", lines: "12" });
		expect(parseLines("30-12")).toEqual({ startLine: 12, endLine: 30 });
		expect(linesParam({ startLine: 4, endLine: 4 })).toBe("4");
	});

	test("one repository keeps one key however it is written, and a folder of it another", () => {
		expect(repositoryKey({ owner: "Acme", name: "Serve" })).toBe(repositoryKey({ owner: "acme", name: "serve", subpath: "" }));
		expect(repositoryKey({ owner: "acme", name: "serve", subpath: "src" })).toBe("acme/serve/src");
		expect(sourceUrl(INDEX.repo, { path: "src/cli.ts", startLine: 5, endLine: 8 })).toBe(`https://github.com/acme/serve/blob/${SHA}/src/cli.ts#L5-L8`);
		expect(sourceUrl({ ...INDEX.repo, owner: null })).toBeUndefined();
	});
});

describe("following names", () => {
	test("an imported name leads to where it is defined", () => {
		expect(navigator.definition("src/cli.ts", "loadConfig", 6)).toMatchObject({ path: "src/config/load.ts", startLine: 6, endLine: 9, via: "import" });
	});

	test("a local name stays in its file and a name nothing defines goes nowhere", () => {
		expect(navigator.definition("src/config/load.ts", "parse", 8)).toMatchObject({ path: "src/config/load.ts", startLine: 11, via: "same-file" });
		expect(navigator.definition("src/cli.ts", "argv", 6)).toBeUndefined();
		expect(navigator.definition("missing.ts", "main", 1)).toBeUndefined();
	});

	test("users of a file come most depended-upon first, with the names they take", () => {
		expect(navigator.usedBy("src/config/load.ts").map((use) => [use.path, use.names])).toEqual([["src/server.ts", ["Config"]], ["src/cli.ts", ["loadConfig"]]]);
		expect(navigator.usesOf("src/config/load.ts", "loadConfig").map((use) => use.path)).toEqual(["src/cli.ts"]);
		expect(navigator.uses("src/cli.ts").map((use) => use.path)).toEqual(["src/config/load.ts", "src/server.ts"]);
	});

	test("the innermost symbol holds a line, and the outline nests by parent", () => {
		expect(navigator.symbolAt("src/server.ts", 6)?.name).toBe("listen");
		expect(navigator.symbolAt("src/server.ts", 9)).toBeUndefined();
		expect(outline(navigator.file("src/server.ts")!).map((node) => [node.symbol.name, node.children.map((child) => child.symbol.name)]))
			.toEqual([["Server", ["constructor", "listen"]], ["startServer", []]]);
	});

	test("an identifier is read whole from any offset inside it", () => {
		const line = "\tconst config = loadConfig(argv[0]);";
		expect(identifierAt(line, line.indexOf("Config("))).toMatchObject({ name: "loadConfig" });
		expect(identifierAt(line, line.indexOf("0"))).toBeUndefined();
		expect(identifierAt("  = ", 1)).toBeUndefined();
	});
});

describe("cited lines", () => {
	test("real lines become links that read back exactly", () => {
		const linked = linkCodeReferences("It starts at [src/cli.ts:5-8], then [`config/load.ts:6`].", navigator);
		const hrefs = [...linked.matchAll(/\]\((#[^)]+)\)/g)].map((match) => locationFromHref(match[1]!));
		expect(hrefs).toEqual([{ path: "src/cli.ts", startLine: 5, endLine: 8 }, { path: "src/config/load.ts", startLine: 6, endLine: 6 }]);
	});

	test("lines that do not exist are marked, not linked", () => {
		expect(resolveReference("src/cli.ts:5-800", navigator)).toBe("missing");
		expect(resolveReference("src/nope.ts:1", navigator)).toBe("missing");
		const linked = linkCodeReferences("See [src/cli.ts:5-800].", navigator);
		expect(locationFromHref(/\]\((#[^)]+)\)/.exec(linked)![1]!)).toBe("missing");
	});

	test("prose, ordinary links and code are left alone", () => {
		for (const text of ["[note: 3]", "[the docs](https://example.org)", "`[src/cli.ts:5]`", "```\n[src/cli.ts:5]\n```", "array[0]", "[1]"]) {
			expect(linkCodeReferences(text, navigator)).toBe(text);
		}
	});

	test("several references in one bracket each get their own link", () => {
		expect(linkCodeReferences("[src/cli.ts:5; src/server.ts:10-12]", navigator).match(/\]\(#code-/g)).toHaveLength(2);
	});

	const leadsTo = (text: string, at = navigator, writtenAt?: string): Array<CodeLocation | PastLocation | "missing" | undefined> => [...linkCodeReferences(text, at, undefined, writtenAt).matchAll(/\]\((#[^)]+)\)/g)].map(([, href]) => locationFromHref(href!) ?? pastFromHref(href!));

	test("a reference is one before a colon too, and a wrong one is marked there", () => {
		expect(leadsTo("[src/cli.ts:1-3]: this is where it begins")).toEqual([{ path: "src/cli.ts", startLine: 1, endLine: 3 }]);
		expect(leadsTo("- **[src/cli.ts:9000-9010]:** nothing")).toEqual(["missing"]);
		expect(linkCodeReferences("[src/cli.ts:1-3]: https://example.org", navigator)).toBe("[src/cli.ts:1-3]: https://example.org");
	});

	test("a range alone belongs to the file before it", () => {
		expect(leadsTo("[src/cli.ts:1-3, 5-6; src/server.ts:4, L10-L12]")).toEqual([
			{ path: "src/cli.ts", startLine: 1, endLine: 3 }, { path: "src/cli.ts", startLine: 5, endLine: 6 }, { path: "src/server.ts", startLine: 4, endLine: 4 }, { path: "src/server.ts", startLine: 10, endLine: 12 },
		]);
		expect(leadsTo("[src/cli.ts:1-3, 700]")).toEqual([{ path: "src/cli.ts", startLine: 1, endLine: 3 }, "missing"]);
		expect(linkCodeReferences("[3, 4-5]", navigator)).toBe("[3, 4-5]");
	});

	test("folders can have brackets in their names", () => {
		const named = ["app/[slug]/page.tsx", "app/[[...path]]/page.tsx"];
		const at = createNavigator({ ...INDEX, files: INDEX.files.map((file, position) => named[position] ? { ...file, path: named[position]! } : file) });
		for (const path of named) expect(leadsTo(`See [${path}:1-3].`, at)).toEqual([{ path, startLine: 1, endLine: 3 }]);
		expect(leadsTo("[as said in [src/server.ts:4] before]")).toEqual([{ path: "src/server.ts", startLine: 4, endLine: 4 }]);
		expect(linkCodeReferences("[see [the docs](https://example.org)]", navigator)).toBe("[see [the docs](https://example.org)]");
	});

	test("a long line of brackets does not hold up the page", () => {
		const before = performance.now();
		for (const text of ["[".repeat(6_000), "[a".repeat(6_000), "[[a] ".repeat(3_000)]) linkCodeReferences(text, navigator);
		expect(performance.now() - before).toBeLessThan(2_000);
	});

	test("lines cited at an earlier commit lead to that commit", () => {
		const then = "ab".repeat(20);
		expect(leadsTo("It is in [cli.ts:5-800], see [src/cli.ts].", navigator, then)).toEqual([{ sha: then, path: "src/cli.ts", startLine: 5, endLine: 800 }, { path: "src/cli.ts", startLine: 1, endLine: navigator.file("src/cli.ts")!.lines }]);
		expect(leadsTo("[src/cli.ts:5]", navigator, then)).toEqual([{ sha: then, path: "src/cli.ts", startLine: 5, endLine: 5 }]);
		expect(locationFromHref(`#past-${then}-src%2Fcli.ts:5-5`)).toBeUndefined();
	});
});

describe("progress", () => {
	test("a right answer comes back tomorrow and a wrong one within minutes", () => {
		const progress = answer(answer(start(), "q1", 1), "q3", 0);
		expect(dueQuestions(BANK, progress, NOW)).toEqual([]);
		expect(dueQuestions(BANK, progress, NOW + 11 * 60_000).map((question) => question.id)).toEqual(["q3"]);
		expect(dueQuestions(BANK, progress, NOW + 2 * MS_PER_DAY).map((question) => question.id)).toEqual(["q3", "q1"]);
	});

	test("a module reads as checked only when its stops are read and every latest answer is right", () => {
		const state = (progress: CodebaseProgress, now = NOW) => moduleProgress(INDEX, TOUR, BANK, progress, now).get("src/config")!.state;
		expect(state(start())).toBe("untouched");
		const answered = answer(answer(start(), "q1", 1), "q4", 1);
		expect(state(answered)).toBe("started");
		const read = withStopRead(answered, "config", NOW);
		expect(state(read)).toBe("checked");
		expect(state(answer(read, "q4", 0))).toBe("started");
		// Unseen for days, it asks to be checked again rather than claiming the learner still knows it.
		expect(state(read, NOW + 3 * MS_PER_DAY)).toBe("started");
	});

	test("an update keeps the learner's place and brings back what it touched", () => {
		const studied = withStopRead(withStopRead(answer(answer(start(), "q1", 1), "q2", 1), "config", NOW), "entry", NOW);
		const updated = afterUpdate(studied, {
			schemaVersion: 1, repo: { owner: "acme", name: "serve" }, from: SHA, to: "f".repeat(40), title: "", summary: "", steps: [],
			affected: { modules: ["src/config"], stops: ["config", "server"], questions: ["q1", "q6"] },
		}, NOW + 1);
		expect(updated.changed).toEqual(["config", "q1"]);
		expect(dueQuestions(BANK, updated, NOW + 1).map((question) => question.id)).toEqual(["q1"]);
		expect(moduleProgress(INDEX, TOUR, BANK, updated, NOW + 1).get("src/config")!.stopsRead).toBe(0);
		expect(withStopRead(updated, "config", NOW + 2).changed).toEqual(["q1"]);
		expect(updated.sha).toBe("f".repeat(40));
	});
});

describe("practice rounds", () => {
	const ids = (questions: ReturnType<typeof composeRound>) => questions.map((question) => question.id);

	test("a first round starts easy and never repeats a question", () => {
		const round = composeRound(BANK, undefined, { now: NOW, size: 5 });
		expect(round[0]!.difficulty).toBe("easy");
		expect(new Set(ids(round)).size).toBe(5);
	});

	test("due questions lead, with room left for new ones", () => {
		let progress = start();
		for (const id of ["q1", "q2", "q3", "q4"]) progress = answer(progress, id, 1, NOW - 10 * MS_PER_DAY);
		const round = ids(composeRound(BANK, progress, { now: NOW, size: 4 }));
		expect(round.slice(0, 2)).toEqual(["q1", "q2"]);
		expect(round.filter((id) => ["q5", "q6", "q7"].includes(id))).toHaveLength(2);
	});

	test("new questions follow what was read and how it went", () => {
		expect(targetLevel(undefined)).toBe(0);
		let progress = start();
		for (const id of ["q1", "q2", "q3"]) progress = answer(progress, id, 1);
		expect(targetLevel(progress)).toBe(2);
		expect(ids(composeRound(BANK, withStopRead(progress, "server", NOW), { now: NOW, size: 1 }))).toEqual(["q6"]);
	});

	test("filters hold, and a finished bank offers the oldest answers again", () => {
		expect(composeRound(BANK, undefined, { now: NOW, kinds: ["read"] }).every((question) => question.kind === "read")).toBe(true);
		expect(ids(composeRound(BANK, undefined, { now: NOW, stopId: "entry" }))).toEqual(["q3"]);
		let progress = start();
		BANK.questions.forEach((question, position) => { progress = answer(progress, question.id, 1, NOW + position); });
		expect(ids(composeRound(BANK, progress, { now: NOW + 100, size: 2 }))).toEqual(["q1", "q2"]);
	});
});
