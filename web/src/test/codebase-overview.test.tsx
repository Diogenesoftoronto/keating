import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { stepStart, type CodebaseStory, type StoryPerson, type StoryPulse } from "../../../shared/codebase/index.js";
import type { CourseStudy } from "../components/codebase/course/study";
import { DeskProvider, type CodebaseDesk } from "../components/codebase/desk";
import { Moment } from "../components/codebase/story/Moment";
import { OverviewPanes } from "../components/codebase/story/OverviewPanes";
import { Because } from "../components/codebase/story/parts";
import { People } from "../components/codebase/story/People";
import type { History } from "../components/codebase/use-story";
import { flowing, Written } from "../components/codebase/WrittenWords";
import { codebaseMap } from "../keating/codebase/map";
import { createNavigator } from "../keating/codebase/navigate";
import { placeIn } from "../keating/codebase/course-place";
import { courseStanding, emptyCourse, withActivity } from "../keating/codebase/course-progress";
import { emptyProgress } from "../keating/codebase/progress";
import type { SavedCodebase } from "../keating/codebase/store";
import { chapterAt, momentsIn, partsChanged, people, peopleAround, peopleIn, placeOf, rolesOf, questionIn, streamPath, streamsOf, streamWidth, ticksOf } from "../keating/codebase/story";
import { BANK, INDEX, SHA, TOUR } from "./fixtures/codebase";
import { STORY, WHY } from "./fixtures/codebase-story";
import { jotter } from "./fixtures/jotter";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const { atlas } = codebaseMap(INDEX);
const nothing = () => {};
const text = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
/** Words alone, to compare what was written with what is shown however it is set. */
const bare = (words: string) => words.replace(/[\s`]/g, "");
const sum = (counts: readonly number[]) => counts.reduce((total, count) => total + count, 0);

/** Repeatable numbers from 0 up to a limit. */
function numbers(seed: number) {
	return (limit: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };
}

describe("the record as streams", () => {
	const streams = streamsOf(atlas, STORY);

	test("a module that lies open on the first level is told apart by its files", () => {
		expect(streams.map((stream) => stream.box).sort()).toEqual(["src/cli.ts", "src/config/load.ts", "src/server.ts"]);
		const inModule = streams.filter((stream) => stream.box !== "src/config/load.ts");
		STORY.pulse.modules[0]!.forEach((count, step) => { for (const stream of inModule) expect(stream.counts[step]!).toBeLessThanOrEqual(count); });
		expect(inModule.every((stream) => stream.total > 0)).toBe(true);
	});

	test("a module inside one box counts there in full, in the order the parts appeared", () => {
		const config = streams.find((stream) => stream.box === "src/config/load.ts")!;
		expect(config.counts).toEqual(STORY.pulse.modules[1]!);
		expect(config.total).toBe(sum(STORY.pulse.modules[1]!));
		expect(streams.map((stream) => stream.from)).toEqual(streams.map((stream) => stream.from).sort((a, b) => a - b));
	});

	test("a record that cannot tell which files changed is one stream", () => {
		const story: CodebaseStory = { ...STORY, pulse: { ...STORY.pulse, modules: [] } };
		expect(streamsOf(atlas, story)).toMatchObject([{ box: null, total: sum(STORY.pulse.all) }]);
		expect(streamsOf(atlas, { ...story, pulse: { ...story.pulse, all: [0, 0] } })).toEqual([]);
	});

	test("an outline starts and ends as a thread and never leaves its row", () => {
		const next = numbers(7);
		for (let round = 0; round < 60; round += 1) {
			const counts = Array.from({ length: 1 + next(40) }, () => (next(3) ? 0 : next(500)));
			const from = Math.max(0, counts.findIndex(Boolean));
			const path = streamPath({ counts, from }, Math.max(1, ...counts), 24);
			const values = path.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
			const heights = values.filter((_, position) => position % 2);
			expect(Math.min(...heights)).toBeGreaterThanOrEqual(0);
			expect(Math.max(...heights)).toBeLessThanOrEqual(24);
			expect(values[0]).toBe(from);
			expect(path.endsWith("Z")).toBe(true);
		}
	});

	test("more changes never make a stream thinner, and none leave it visible", () => {
		for (let count = 1; count <= 200; count += 1) expect(streamWidth(count, 200)).toBeGreaterThanOrEqual(streamWidth(count - 1, 200));
		expect(streamWidth(0, 200)).toBeGreaterThan(0);
		expect(streamWidth(200, 200)).toBe(1);
	});
});

describe("time along the page", () => {
	const pulses: StoryPulse[] = [
		STORY.pulse,
		{ step: "week", start: "2026-03-30", all: new Array(40).fill(1), modules: [], files: [] },
		{ step: "month", start: "1999-11-01", all: new Array(320).fill(1), modules: [], files: [] },
		{ step: "week", start: "2026-12-21", all: [3], modules: [], files: [] },
	];

	test("each step begins at its own number, and a day lies between the two around it", () => {
		for (const pulse of pulses) {
			pulse.all.forEach((_, step) => expect(placeOf(pulse, stepStart(pulse, step))).toBeCloseTo(step, 9));
			let last = -1;
			const [start, end] = [stepStart(pulse, 0), stepStart(pulse, pulse.all.length)];
			for (let part = 0; part <= 100; part += 1) {
				const place = placeOf(pulse, start + ((end - start) * part) / 100);
				expect(place).toBeGreaterThanOrEqual(last);
				last = place;
			}
			expect(placeOf(pulse, start - 1e12)).toBe(0);
			expect(placeOf(pulse, end + 1e12)).toBe(pulse.all.length);
		}
	});

	test("labels leave each other room, whatever the width and the length", () => {
		for (const pulse of pulses) for (const room of [2, 5, 9, 16]) {
			const ticks = ticksOf(pulse, room);
			expect(ticks.length).toBeLessThanOrEqual(room + 1);
			const least = (pulse.all.length / room) * 0.75;
			ticks.slice(1).forEach((tick, position) => expect(tick.place - ticks[position]!.place).toBeGreaterThanOrEqual(least));
			for (const tick of ticks) expect(tick.place).toBeLessThan(pulse.all.length);
		}
	});

	test("a turning point stands in the chapter that tells of it", () => {
		for (const era of STORY.eras) for (const id of era.moments) {
			expect(chapterAt(STORY, STORY.moments.find((moment) => moment.id === id)!.date)!.id).toBe(era.id);
		}
		expect(chapterAt(STORY, "1970-01-01")!.id).toBe("first");
	});
});

describe("parts, people and questions", () => {
	test("a turning point belongs to every part whose files it changed", () => {
		const moment = STORY.moments.find((entry) => entry.id === "check-first")!;
		expect([...partsChanged(atlas, moment)].sort()).toEqual(["src/cli.ts", "src/config/load.ts"]);
		expect(momentsIn(atlas, STORY, "src/server.ts").map((entry) => entry.id)).toEqual(["one-file", "finish-answers"]);
	});

	test("people are the ones who came first, first; helpers are not among them", () => {
		expect(people(STORY).map((person) => person.id)).toEqual(["wren", "ovid", "juno"]);
		expect(peopleIn(atlas, STORY, "src/server.ts").map((person) => person.id)).toEqual(["wren", "ovid"]);
		expect(peopleIn(atlas, STORY, "src/config/load.ts").map((person) => person.id)).toEqual(["wren"]);
	});

	test("whoever a repository names as looking after it is there, whether or not its record shows them at work", () => {
		const keeper: StoryPerson = { ...STORY.people[0]!, id: "ada", name: "Ada Quill", handle: null, url: null, roles: ["maintains"], areas: [], since: null, latest: null };
		const { around, earlier } = peopleAround({ ...STORY, people: [...STORY.people, keeper] });
		expect(around).toContain(keeper);
		expect(earlier).not.toContain(keeper);
		expect(rolesOf(STORY, keeper)).toEqual(["looks after it"]);
	});

	test("what somebody did who has left is told as past", () => {
		const gone: StoryPerson = { ...STORY.people[0]!, id: "ada", name: "Ada Quill", roles: ["started", "maintains", "writes"], latest: STORY.coverage.from };
		const story = { ...STORY, people: [...STORY.people, gone] };
		expect(peopleAround(story).earlier).toContain(gone);
		expect(rolesOf(story, gone)).toEqual(["started it", "looked after it", "wrote code"]);
	});

	test("a chapter is checked with a question about something written in it", () => {
		const bank = { ...BANK, questions: [...BANK.questions, ...WHY] };
		const of = (id: string, right = false) => questionIn(STORY, STORY.eras.find((era) => era.id === id)!, bank, () => right)?.id;
		expect(of("config")).toBe("why-check-first");
		expect(of("config", true)).toBe("why-check-first");
		expect(of("first")).toBeUndefined();
	});
});

describe("other people's words", () => {
	const shown = (words: string) => renderToStaticMarkup(<Written text={words} />);

	test("marks are shown as what they mean, and a link is only its words", () => {
		expect(shown("it replaces our *voice*. **Not** `thought`")).toBe("it replaces our <em>voice</em>. <strong>Not</strong> <code>thought</code>");
		expect(shown("**The goal is `mastery`.**")).toBe("<strong>The goal is <code>mastery</code>.</strong>");
		expect(shown("see [the guide](https://example.com/a?b=1) and _this_ ![a map](map.png)")).toBe("see the guide and <em>this</em> a map");
		expect(shown("a ``b`c`` d")).toBe("a <code>b`c</code> d");
	});

	test("code and sums that only look like marks are left alone", () => {
		for (const words of ["src/**/*.ts and lib/**/*.js", "a * b * c", "a*b*c", "snake_case_name and __init__", "[not a link] (here)", "5 ** 2 ** 3"]) expect(shown(words)).toBe(words);
	});

	test("lines broken to fit a terminal are joined; paragraphs and lists are not", () => {
		expect(flowing("The socket stayed open after\nthe worker had gone, so the\r\nport was never free.")).toBe("The socket stayed open after the worker had gone, so the port was never free.");
		expect(flowing("One idea.\n\nAnother one,\non two lines.")).toBe("One idea.\n\nAnother one, on two lines.");
		expect(flowing("It drops:\n- the old flag\n- the retry,\n  which never ran\n2. and this")).toBe("It drops:\n- the old flag\n- the retry,\n  which never ran\n2. and this");
	});

	test("markup in them stays text", () => {
		expect(shown("<img src=x onerror=alert(1)> [x](javascript:alert)")).toBe("&lt;img src=x onerror=alert(1)&gt; x");
	});
});

describe("the overview", () => {
	const codebase = { key: "acme/serve", repo: INDEX.repo, description: null, files: 3, lines: 33, languages: ["typescript"], documents: { index: INDEX, tour: TOUR, taught: TOUR, questions: BANK } } as unknown as SavedCodebase;
	const progress = emptyProgress("acme/serve", SHA, NOW);
	const deskWith = (rest: Partial<CodebaseDesk> = {}) => ({ repo: INDEX.repo, navigator: createNavigator(INDEX), tour: TOUR, taught: TOUR, questions: BANK, progress, now: NOW, open: nothing, openModule: nothing, show: nothing, ask: nothing, review: nothing, ...rest }) as unknown as CodebaseDesk;
	const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
	const page = (history: History, rest?: Partial<CodebaseDesk>, study?: CourseStudy) => renderToStaticMarkup(<RouterContextProvider router={router}><DeskProvider value={deskWith({ ...(history.story ? { story: history.story } : {}), ...rest })}>
		<OverviewPanes codebase={codebase} study={study} due={0} history={history} settle={nothing} /></DeskProvider></RouterContextProvider>);
	const ready = page({ status: "ready", story: STORY });

	test("the first thing to do from here is the course, and the button says where it leads", async () => {
		const { course } = await jotter();
		const studying = (course: CourseStudy["course"], record = emptyCourse(NOW)): CourseStudy => ({ course, record, standing: courseStanding(course, record, NOW), place: placeIn(course, {}, record), now: NOW, arrived: { current: undefined }, go: nothing, change: nothing });
		const actions = (study?: CourseStudy, rest?: Partial<CodebaseDesk>) => /<div class="cb-actions">(.*?)<\/div>(.*?)<\/header>/s.exec(page({ status: "unread" }, rest, study))!.slice(1).map((part) => text(part!).trim());
		const [unmade] = actions();
		expect(unmade).toStartWith("Start the course Explore the map");
		const [fresh, brief] = actions(studying(course));
		expect(fresh).toStartWith("Start the course");
		expect(brief).toMatch(/^A course in \d units · .+\.$/);
		const begun = withActivity(emptyCourse(NOW), course.units[0]!.lessons[0]!.activities[0]!.id, "exposure", undefined, NOW);
		const [going, next] = actions(studying(course, begun));
		expect(going).toStartWith("Go on with the course");
		expect(next).toContain("Next: ");
		// Before the course has been made again, only the learner's own record says that they had begun.
		expect(actions(undefined, { progress: { ...progress, course: begun } })[0]).toStartWith("Go on with the course");
		const [tooSmall, nothingMore] = actions(studying({ ...course, units: [] }));
		expect(tooSmall).toStartWith("Explore the map");
		expect(nothingMore).toBe("");
	});

	test("answers what it is, how it got here, who makes it, and where it is going", () => {
		const headings = [...ready.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((match) => text(match[1]!).trim());
		expect(headings.slice(headings.indexOf("serve") + 1)).toEqual(["How it got here", "Who makes it", "What is happening now", "What comes next", "What it rests on", "Joining in"]);
		const words = text(ready);
		for (const quote of STORY.purpose) expect(bare(words)).toContain(bare(quote.text));
		expect(words).toContain("back to the first");
		expect(words).toContain(STORY.coverage.gaps[0]!);
	});

	test("leaves out what the record does not hold", () => {
		const empty: CodebaseStory = { ...STORY, people: [], threads: [], foundations: [], direction: { parts: [], wanted: [], planned: [] }, takingPart: { guide: null, conduct: null, decisions: null, owners: [], firstIssues: [] } };
		const words = text(page({ status: "ready", story: empty }));
		for (const title of ["Who makes it", "What is happening now", "What comes next", "What it rests on", "Joining in"]) expect(words).not.toContain(title);
	});

	test("a paper it rests on can be read here, and a standard only where it is published", () => {
		const papers = page({ status: "ready", story: { ...STORY, foundations: [{ ...STORY.foundations[1]!, id: "arxiv:1706.03762", words: "" }, STORY.foundations[0]!] } });
		expect([...papers.matchAll(/<a [^>]*href="([^"]*)"[^>]*>Read it with Keating<\/a>/g)].map(([, href]) => href)).toEqual(["/papers/arxiv/1706.03762"]);
		// A reference that stands alone has no sentence around it.
		expect(papers.match(/class="cs-around"/g)).toHaveLength(1);
	});

	test("every reason nobody wrote down is marked as a guess, and only those", () => {
		const inferred = STORY.moments.filter((moment) => moment.reasons[0]?.basis === "inferred").length;
		expect(inferred).toBeGreaterThan(0);
		expect(ready.match(/class="cs-guess"/g)).toHaveLength(inferred);
	});

	test("the numbers behind the drawing can be read as a table", () => {
		const table = ready.slice(ready.indexOf("<table>"), ready.indexOf("</table>"));
		expect(table.match(/<th scope="row">/g)).toHaveLength(streamsOf(atlas, STORY).length);
		for (const year of ["2024", "2025", "2026"]) expect(table).toContain(`<th scope="col">${year}</th>`);
	});

	test("offers to read the history only where it can", () => {
		const unread = page({ status: "unread" });
		expect(text(unread)).not.toContain("Read its history");
		expect(text(page({ status: "unread", read: nothing }))).toContain("Read its history");
		const failure = { title: "GitHub is not answering", message: "Try again in a while." } as Extract<History, { status: "failed" }>["failure"];
		expect(text(page({ status: "failed", failure, read: nothing }))).toContain("Try again in a while. Try again");
		expect(text(page({ status: "reading" }))).toContain("Keating is asking GitHub for its commits");
		expect(text(page({ status: "unread", why: "Only 3 questions are left.", read: nothing }))).toContain("Only 3 questions are left. Read its history");
	});

	test("a story stays on the page while it is read again, and when that fails", () => {
		const failure = { title: "GitHub is not answering", message: "Try again in a while." } as Extract<History, { status: "failed" }>["failure"];
		for (const [history, says] of [
			[{ status: "ready", read: nothing }, "Read it again"], [{ status: "reading" }, "Reading it again…"],
			[{ status: "failed", failure, read: nothing }, "It could not be read again, so this is what was read before. GitHub is not answering. Try again in a while."],
		] as const) {
			const words = text(page({ ...history, story: STORY }));
			expect(words).toContain(says);
			expect(words).toContain(STORY.eras[0]!.title);
		}
	});

	const opened = (id: string, rest?: Partial<CodebaseDesk>) => renderToStaticMarkup(<DeskProvider value={deskWith({ story: STORY, ...rest })}><Moment moment={STORY.moments.find((moment) => moment.id === id)!} open toggle={nothing} /></DeskProvider>);

	test("an opened turning point tells the problem, the reason, what was turned down and who took part, each in its own words", () => {
		const words = text(opened("check-first"));
		for (const heading of ["The problem", "Why it was done", "What was turned down", "What it changed"]) expect(words).toContain(heading);
		expect(words).toContain("Raised by Juno Prake . Made by Ovid Marsh . Reviewed by Wren Halloway .");
		expect(words).toContain("We could fall back to port 3000");
		expect(opened("check-first").match(/<blockquote>/g)).toHaveLength(3);
	});

	test("without a recorded reason it says so", () => {
		const words = text(opened("finish-answers"));
		expect(words).toContain("Why, as far as anyone can tell");
		expect(words).toContain("Keating’s guess");
	});

	test("in short, a reason is the words that say so; only a guess is in Keating's", () => {
		const because = (id: string) => text(renderToStaticMarkup(<DeskProvider value={deskWith({ story: STORY })}><Because reason={STORY.moments.find((moment) => moment.id === id)!.reasons[0]!} /></DeskProvider>));
		expect(because("check-first").trim()).toBe("So a mistake stops the program, instead of a server nobody can reach.");
		expect(because("finish-answers")).toContain("Keating’s guess");
	});

	test("a change can be walked through only where it can be read", () => {
		expect(text(opened("check-first"))).toContain("Walk through the change");
		expect(text(opened("check-first", { review: undefined }))).not.toContain("Walk through the change");
		expect(text(opened("one-point-oh"))).not.toContain("Walk through the change");
	});

	test("says what each person does here, and never how much", () => {
		const words = text(renderToStaticMarkup(<DeskProvider value={deskWith({ story: STORY })}><People /></DeskProvider>));
		expect(words).toContain("Wren Halloway started it and looks after it");
		expect(words).not.toMatch(/\d+ (?:commits?|changes?|pull requests?|issues?|lines?)/);
		expect(words.indexOf("Wren")).toBeLessThan(words.indexOf("Ovid"));
		expect(words).toContain("written with AI coding agents");
		expect(words).not.toContain("No commit names");
		// As on Radicle: a name in the commits, and an account that nothing ties to it.
		const [wren, ovid, ...rest] = STORY.people;
		const apart = { ...STORY, people: [{ ...wren!, handle: null }, { ...ovid!, roles: ["maintains" as const] }, ...rest] };
		expect(text(renderToStaticMarkup(<DeskProvider value={deskWith({ story: apart })}><People /></DeskProvider>))).toContain("No commit names this account, so it may belong to someone who is listed here under another name: Ovid Marsh");
	});
});
