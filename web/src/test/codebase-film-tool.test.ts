import { beforeEach, describe, expect, test } from "bun:test";
import { validateCodeExplainerSpec } from "@keating/learner-contracts";
import { TOOL_REGISTRATION_ORDER } from "../keating/browser-tools";
import { filmOfPlaces } from "../keating/codebase/film";
import { createFilmTool } from "../keating/codebase/film-tool";
import { MOST_SAID, type AskedFilm } from "../keating/codebase/films";
import { createNavigator } from "../keating/codebase/navigate";
import { emptyProgress } from "../keating/codebase/progress";
import { TUTOR_TOOLS, tutorPrompt, tutorTools, type TutorHost } from "../keating/codebase/tutor";
import { classifyTool } from "../keating/security/policy";
import { BANK, INDEX, SHA, TEXTS, TOUR } from "./fixtures/codebase";

/** A film the tutor makes: it names places and writes words, and the code comes from the repository. */

const navigator = createNavigator(INDEX);
const texts: TutorHost["texts"] = { peek: (path) => TEXTS[path], read: async (path) => TEXTS[path]!, all: async () => new Map(Object.entries(TEXTS)), fill: async () => undefined };
let kept: AskedFilm[] = [];
beforeEach(() => { kept = []; });
const tool = (isFree = true, long = navigator) => createFilmTool({ navigator: long, texts, keep: (film) => { kept.push(film); return isFree; }, missing: (path) => `There is no file ${path}.` });
const make = async (params: object, made = tool()) => ((await made.execute("call", params)).content[0] as { text: string }).text;

const STEPS = [
	{ title: "`main` starts the server", why: "`main` reads its settings first. Then it hands them to `startServer`.", path: "src/cli.ts", start_line: 5, end_line: 8 },
	{ title: "Settings come from one file", why: "`loadConfig` reads the file and lets `parse` make sense of it.", path: "src/config/load.ts", start_line: 6, end_line: 9 },
	{ title: "The server listens on that port", why: "`startServer` builds a `Server` and starts it.", path: "src/server.ts", start_line: 10, end_line: 12 },
];

describe("a film the learner asks for", () => {
	test("shows the code as it is in the repository, says the tutor's words, and links its places", async () => {
		const answer = await make({ title: "From a command to a server", steps: STEPS, opening: "What happens before the first request?", question: "Who reads the settings?", answer: "`loadConfig` does." });
		const [film] = kept;
		expect(film).toMatchObject({ title: "From a command to a server", sha: SHA, opening: "What happens before the first request?", check: { question: "Who reads the settings?", answer: "`loadConfig` does." } });
		expect(film!.places.map(({ code }) => code)).toEqual(STEPS.map(({ path, start_line, end_line }) => TEXTS[path]!.split("\n").slice(start_line - 1, end_line).join("\n")));
		expect(film!.places[0]!.next).toEqual([{ to: "place-2", via: "calls `loadConfig`", line: 6 }, { to: "place-3", via: "calls `startServer`", line: 7 }]);
		expect(film!.places[1]).toMatchObject({ symbols: ["loadConfig"], next: [] });

		const { spec, seconds, cut, lost } = filmOfPlaces(film!, INDEX)!;
		expect(validateCodeExplainerSpec(spec)).toBe(true);
		expect(spec.scenes.filter(({ id }) => id.startsWith("place-")).map(({ narration }) => narration)).toEqual([
			"main reads its settings first. Then it hands them to startServer.", "loadConfig reads the file and lets parse make sense of it.", "startServer builds a Server and starts it.",
		]);
		expect(spec.scenes[0]!.narration).toContain("What happens before the first request?");
		expect(JSON.stringify(spec.scenes.at(-1))).toContain("Who reads the settings?");
		expect(spec.scenes.some(({ layout }) => layout.type === "flow")).toBe(true);
		expect([cut, lost]).toEqual([[], []]);

		expect(answer).toStartWith("The film is made and is on the learner's screen");
		expect(answer).toContain(`“From a command to a server”, ${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}, 3 places. Link to it once as [film:${film!.id}].`);
	});

	test("waits on the shelf when the learner is in the middle of a question", async () => {
		expect(await make({ title: "One place", steps: STEPS.slice(0, 1) }, tool(false))).toStartWith("The film is made. It waits on the Films page");
		expect(kept).toHaveLength(1);
	});

	test("is not made of places that are not there, and says everything that is wrong at once", async () => {
		const steps = [{ ...STEPS[0], path: "src/gone.ts" }, { ...STEPS[1], start_line: 400, end_line: 410 }, { ...STEPS[2], why: " " }, { ...STEPS[0], start_line: 3, end_line: 3 }];
		const problem = await make({ title: "Nowhere", steps }).then(() => "", (error: Error) => error.message);
		for (const words of ["Step 1: There is no file src/gone.ts.", "Step 2: src/config/load.ts has only 13 lines.", "Step 3: it says nothing.", "Step 4: lines 3 to 3 of src/cli.ts are empty."]) expect(problem).toContain(words);
		expect(await make({ title: "Nothing", steps: [] }).then(() => "", (error: Error) => error.message)).toContain("must contain at least 1 item");
		expect(await make({ title: "Everything", steps: Array.from({ length: 9 }, () => STEPS[0]) }).then(() => "", (error: Error) => error.message)).toContain("Keep the 8 that matter most");
		expect(kept).toEqual([]);
	});

	test("keeps what fits, and tells the tutor what did not", async () => {
		const path = "src/long.ts";
		const long = createNavigator({ ...INDEX, files: [...INDEX.files, { ...INDEX.files[0]!, path, lines: 90, symbols: [], imports: [] }] });
		const read: TutorHost["texts"] = { ...texts, read: async () => Array.from({ length: 90 }, (_, line) => `const value${line} = ${line};`).join("\n") };
		const sentence = "This says a little more about the same lines than anybody would want to hear. ";
		const many = createFilmTool({ navigator: long, texts: read, keep: (film) => { kept.push(film); return true; }, missing: String });
		const answer = await make({ title: "Long", steps: [{ title: "Values", why: sentence.repeat(12), path, start_line: 10, end_line: 88 }] }, many);
		expect(kept[0]!.places[0]).toMatchObject({ startLine: 10, endLine: 49 });
		expect(answer).toContain("Step 1 shows lines 10 to 49 only");
		expect(answer).toContain(`Step 1 says more than ${MOST_SAID} characters`);
		const { spec } = filmOfPlaces(kept[0]!, INDEX)!;
		const said = spec.scenes.find(({ id }) => id === "place-1")!.narration;
		expect(said.length).toBeLessThanOrEqual(MOST_SAID);
		expect(said).toEndWith("want to hear.");
	});

	test("two places in one class are reached by its name once", async () => {
		await make({ title: "One class", steps: [STEPS[2], { ...STEPS[2], start_line: 4, end_line: 4 }, { ...STEPS[2], start_line: 5, end_line: 7 }] });
		expect(kept[0]!.places.map(({ symbols }) => symbols)).toEqual([["startServer"], ["Server.constructor"], ["Server.listen"]]);
		expect(kept[0]!.places[0]!.next).toEqual([{ to: "place-3", via: "calls `Server.listen`", line: 11 }, { to: "place-2", via: "calls `Server`", line: 11 }]);
	});
});

test("the tutor makes films only where there is a shelf for them", () => {
	const host = (more: Partial<TutorHost> = {}): TutorHost => ({
		navigator, tour: TOUR, questions: BANK, texts, progress: () => ({ ...emptyProgress("acme/serve", SHA, 1), films: { whole: 2 } }), sight: () => ({ view: "films" }), show: () => undefined, practise: () => [], ...more,
	});
	const names = (one: TutorHost) => tutorTools(one).map(({ name }) => name);
	const shelved = host({ keepFilm: () => true });
	expect(names(shelved)).toContain("make_film");
	expect(tutorPrompt(shelved, "guide")).toContain("make_film");
	expect(names(host())).not.toContain("make_film");
	expect(tutorPrompt(host(), "guide")).not.toContain("make_film");
	expect(TUTOR_TOOLS).toContain("make_film");
	expect(TOOL_REGISTRATION_ORDER).toContain("make_film");
	expect(classifyTool("make_film")).toMatchObject({ known: true, risk: "informational" });
});
