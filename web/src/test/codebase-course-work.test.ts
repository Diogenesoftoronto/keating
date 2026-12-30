import { beforeAll, describe, expect, test } from "bun:test";
import type { UiCodeValue } from "@keating/learner-contracts";
import type { CodebaseIndex, RepoChange, RepoCommit, TryActivity } from "../../../shared/codebase/index.js";
import { buildCodingProgram, type CodingRunResult } from "../components/labs/coding-runner";
import { findSmallChange, hunksOf } from "../keating/codebase/course-change";
import { prepareExercise, saysValue } from "../keating/codebase/course-try";
import { jotter } from "./fixtures/jotter";

/** Runs an exercise the way the page does, without the frame around it. */
const typescript = new Bun.Transpiler({ loader: "ts" });
async function run(node: Parameters<NonNullable<NonNullable<Parameters<typeof prepareExercise>[1]>["run"]>>[0], source: string): Promise<CodingRunResult> {
	const program = buildCodingProgram(node.language === "typescript" ? typescript.transformSync(source) : source, node.entrypoint, node.tests);
	return new Promise((resolve, reject) => {
		new Function("self", program)({ postMessage: (message: { kind: string; message?: string } & CodingRunResult) => message.kind === "result" ? resolve(message) : reject(new Error(message.message)) });
	});
}

const activity = (source: string, cases: UiCodeValue[][], broken: string[] = [], helpers = ""): TryActivity => ({
	id: "try-1", kind: "try", prompt: "Run it.", symbol: "clip", language: "typescript", helpers, source, entrypoint: "clip",
	cases: cases.map((args, at) => ({ id: `case-${at + 1}`, args })), broken: broken.map((each) => ({ source: each, operator: "swap-comparison" as never })), citation: { path: "src/clip.ts", startLine: 1, endLine: 3 } as never,
});
const CLIP = "function clip(text: string, most: number): string {\n\treturn text.length > most ? text.slice(0, most) + DOTS : text;\n}";
const DOTS = 'const DOTS = "...";';

describe("a function of the repository to work on", () => {
	test("asks for the first mistake that shows, against what the real one gives back", async () => {
		const exercise = await prepareExercise(activity(CLIP, [["abcdef", 3], ["ab", 3], ["abc", 3], ["", 1]], [CLIP.replace("text.length", "text.trim().length"), CLIP.replace(">", ">=")], DOTS), { run });
		const { node } = exercise!.repair!;
		expect(node.starterCode).toContain(">= most");
		expect(node.starterCode).toStartWith(DOTS);
		// The call that shows the mistake stays with the samples, however good it would be to predict.
		expect(node.tests.map((one) => one.label)).toEqual(['clip("abcdef", 3)', 'clip("abc", 3)']);
		const broken = await run(node, node.starterCode);
		expect(broken.cases.some((one) => !one.passed)).toBe(true);
		expect((await run(node, `${DOTS}\n\n${CLIP}`)).cases.every((one) => one.passed)).toBe(true);
	});

	test("keeps some calls for the learner to predict, and never shows them among the samples", async () => {
		const exercise = await prepareExercise(activity(CLIP, [["abcdef", 3], ["abcd", 3], ["abc", 3], ["hello there", 5]], [CLIP.replace(">", ">=")], DOTS), { run });
		expect(exercise!.predictions).toEqual([{ id: "case-2", call: 'clip("abcd", 3)', expected: "abc..." }, { id: "case-4", call: 'clip("hello there", 5)', expected: "hello..." }]);
		expect(exercise!.repair!.node.tests.map((one) => one.id)).toEqual(["case-1", "case-3"]);
	});

	test("without a mistake that shows is only predicted, and what cannot be told is left out", async () => {
		const same = CLIP.replace("text.slice(0, most)", "text.substring(0, most)");
		const onlyPredicted = await prepareExercise(activity(CLIP, [["abcdef", 3], ["abcd", 3], ["abc", 3]], [same], DOTS), { run });
		expect(onlyPredicted!.repair).toBeUndefined();
		expect(onlyPredicted!.predictions).toHaveLength(1);
		const drifting = "let calls = 0;";
		expect(await prepareExercise(activity("function clip(text: string) { return text + calls++ + Math.random(); }", [["a"], ["b"], ["c"]], [], drifting), { run })).toBeUndefined();
		expect(await prepareExercise(activity("function clip(text: string) { return window.top!.name + text; }", [["a"], ["b"], ["c"]]), { run })).toBeUndefined();
	});

	test("takes a value however JavaScript lets it be written", () => {
		for (const [typed, value] of [["{a: 1}", { a: 1 }], ["{ 'a': 1, }", { a: 1 }], ["['a', 'b']", ["a", "b"]], ["`it's`", "it's"], ['"it\\"s"', 'it"s'], [".5", 0.5], ["1_000", 1000], ["[1,2,]", [1, 2]], ["{ b: [2], a: 1 }", { a: 1, b: [2] }]] satisfies Array<[string, UiCodeValue]>) expect([typed, saysValue(typed, value)]).toEqual([typed, true]);
		for (const [typed, value] of [["{a: 2}", { a: 1 }], ["{a: 1, b: 2}", { a: 1 }], ["['b', 'a']", ["a", "b"]], ["1, 2", [1, 2]], ["1 2", 1], ["`${1}`", "1"], ["{}", []]] satisfies Array<[string, UiCodeValue]>) expect([typed, saysValue(typed, value)]).toEqual([typed, false]);
	});

	test("takes a value written as code or as bare text, and nothing else", () => {
		expect([saysValue('"abc"', "abc"), saysValue("abc", "abc"), saysValue("'abc'", "abc"), saysValue(" [1,2] ", [1, 2]), saysValue("true", true), saysValue("4", 4), saysValue("4.0", 4)]).toEqual([true, true, true, true, true, true, true]);
		expect([saysValue("abd", "abc"), saysValue("4", "5"), saysValue("[2, 1]", [1, 2]), saysValue("", 0), saysValue("{", {})]).toEqual([false, false, false, false, false]);
	});
});

describe("a commit to work through", () => {
	let index: CodebaseIndex;
	beforeAll(async () => { ({ index } = await jotter()); });
	const commits: RepoCommit[] = ["Merge pull request #4 from here", "Bump yaml to 2.1", "Rework every part of the notebook", "Rank newer notes first", "Read a word at a time"].map((subject, at) => ({ sha: String(at).repeat(40), subject, author: null, date: null }));
	const opened: string[] = [];
	const source = {
		listCommits: async () => commits,
		readChange: async (request: { commit: string } | { pull: number }): Promise<RepoChange> => {
			const sha = "commit" in request ? request.commit : "";
			opened.push(sha);
			const subject = commits.find((commit) => commit.sha === sha)!.subject;
			const large = subject.startsWith("Rework");
			return { kind: "commit", number: null, title: subject, body: null, author: null, date: null, url: "https://example.org", state: null, from: null, to: sha, files: [{ path: "src/search/rank.ts", status: "modified", additions: large ? 900 : 4, deletions: 1 }] };
		},
	};

	test("is the latest one worth a guess, opened after those that are too large and without opening housekeeping", async () => {
		const found = await findSmallChange(index.repo, index, { source });
		expect(found?.change.title).toBe("Rank newer notes first");
		expect(found?.question.files.filter((file) => file.touched).map((file) => file.path)).toEqual(["src/search/rank.ts"]);
		expect(opened).toEqual(["2".repeat(40), "3".repeat(40)]);
	});

	test("is missing when none fits, and when there is no history to ask", async () => {
		expect(await findSmallChange(index.repo, index, { source: { ...source, listCommits: async () => commits.slice(0, 3) } })).toBeUndefined();
		expect(await findSmallChange(index.repo, index)).toBeUndefined();
	});

	test("lets a failure be seen, so that the page can offer to try again", async () => {
		await expect(findSmallChange(index.repo, index, { source: { ...source, listCommits: async () => { throw new Error("rate limit"); } } })).rejects.toThrow("rate limit");
	});
});

test("a patch is told apart into both sides, each with its own line numbers", () => {
	expect(hunksOf("@@ -3,3 +3,4 @@ function rank() {\n a\n-b\n+c\n+d\n e\n@@ -20 +21 @@\n-old\n+new\n\\ No newline at end of file")).toEqual([
		{ before: { text: "a\nb\ne", startLine: 3 }, after: { text: "a\nc\nd\ne", startLine: 3 } },
		{ before: { text: "old", startLine: 20 }, after: { text: "new", startLine: 21 } },
	]);
	expect(hunksOf("")).toEqual([]);
});
