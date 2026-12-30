/** The pages of a repository and of one change to it, in a real browser: what they keep, where their links lead and what they say about it. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import {
	buildChangeQuestions, buildChangeWalkthrough, buildCodebaseIndex, buildCourse, buildQuestions, buildTour, createMemorySource,
	type CodebaseQuestion, type RepoChange,
} from "../../../shared/codebase/index.js";
import { RUNNABLE_NOTES } from "../../../test/fixtures/codebase/runnable-notes";
import { repositoryKey } from "../keating/codebase/address";
import type { BuiltCodebase, ReviewedChange } from "../keating/codebase/indexer.worker";
import { emptyProgress, withAnswer } from "../keating/codebase/progress";
import type { SavedCodebase } from "../keating/codebase/store";
import { openCodebaseSite, type CodebaseSite, type CodebaseVisit, type Kept, type VisitOptions } from "./fixtures/codebase-page";

setDefaultTimeout(180_000);

const HOUR = 3_600_000;
const MONDAY = Date.parse("2027-01-04T09:00:00Z");
const [OLD, NEW, LATEST] = ["a", "b", "c"].map((letter) => letter.repeat(40)) as [string, string, string];
const RANK = "src/search/rank.ts";
const outside = { "https://api.github.com/": () => ({ resources: { core: { limit: 60, remaining: 0, reset: MONDAY / 1000 + 3600 } } }) };

/** The first text has other words in one function, the second one is as it was with a note on top, so that its lines move. */
const reworded = { ...RUNNABLE_NOTES, [RANK]: RUNNABLE_NOTES[RANK]!.replace("hits * 10", "hits * 5") };
const moved = { ...reworded, [RANK]: `// A note that moves everything down.\n// Another line of it.\n// And one more.\n${reworded[RANK]}` };

async function side(files: Readonly<Record<string, string>>, sha: string) {
	const memory = createMemorySource({ files, name: "jotter", committedAt: "2027-01-01T10:00:00Z" });
	const source = { ...memory, describe: async () => ({ ...await memory.describe(), kind: "github" as const, owner: "acme", defaultBranch: "main", sha }) };
	const built = await buildCodebaseIndex(source);
	const tour = buildTour(built.index, built.files);
	const questions = buildQuestions(built.index, built.files, { tour });
	return { index: built.index, files: built.files, tour, questions, course: buildCourse(built.index, built.files, { tour, questions }) };
}
type Side = Awaited<ReturnType<typeof side>>;
const copyOf = ({ index, files, tour, questions, course }: Side): BuiltCodebase => ({ index, texts: [...files], blobs: {}, tour, questions, course, description: null, defaultBranch: "main", ref: null });
const walk = (from: Side, to: Side) => buildChangeWalkthrough(from, to, { tour: from.tour, questions: from.questions });
const saved = ({ index, tour, questions, course }: Side, updates: SavedCodebase["documents"]["updates"] = []): SavedCodebase => ({
	key: repositoryKey(index.repo), repo: index.repo, ref: null, defaultBranch: "main", description: "Short notes", origin: "indexed",
	languages: index.stats.languages.map((share) => share.language), files: index.stats.analysedFiles, lines: index.stats.lines, questions: questions.questions.length,
	savedAt: MONDAY, openedAt: MONDAY, checkedAt: MONDAY, documents: { index, tour, questions, course, updates, blobs: {} },
});

let site: CodebaseSite;
let talking: CodebaseSite;
let older: Side, newer: Side, latest: Side;
let key: string;
let review: ReviewedChange;

beforeAll(async () => {
	[older, newer, latest] = await Promise.all([side(RUNNABLE_NOTES, OLD), side(reworded, NEW), side(moved, LATEST)]);
	key = repositoryKey(older.index.repo);
	const change: RepoChange = {
		kind: "commit", number: null, title: "Rank newer notes first", body: null, author: "Wren Halloway", date: "2027-01-02T10:00:00Z", url: `https://github.com/acme/jotter/commit/${NEW}`, state: null,
		from: OLD, to: NEW, files: [{ path: RANK, status: "modified", additions: 1, deletions: 1 }],
	};
	const walkthrough = walk(older, newer);
	const [before, after] = [copyOf(older), copyOf(newer)];
	review = { repo: newer.index.repo, change, walkthrough, questions: buildChangeQuestions(older, newer, walkthrough), older: before, newer: after };
	[site, talking] = await Promise.all([openCodebaseSite(), openCodebaseSite({ tutor: true })]);
});
afterAll(async () => { await site?.close(); await talking?.close(); });

const kept = (of: Side, rest: Partial<Kept> & { updates?: SavedCodebase["documents"]["updates"] } = {}): Kept => ({ codebase: saved(of, rest.updates), texts: Object.fromEntries(of.files), ...rest });
const open = (path: string, options: Partial<VisitOptions> = {}, on = site) => on.visit({ path, at: MONDAY, kept: [kept(older)], outside, ...options });
const address = (page: CodebaseVisit["page"]) => new URL(page.url()).searchParams;
const update = () => ({ codebase: copyOf(latest), walkthrough: walk(older, latest) });

/** Answers the question on screen, without knowing. */
const pass = async (page: CodebaseVisit["page"]) => {
	await page.getByRole("button", { name: "I don't know" }).click();
	await page.locator(".cb-verdict").waitFor();
};

test.concurrent("answers given in two tabs are all kept", async () => {
	const first = await open("/code/acme/jotter?view=practice");
	const second = await first.page.context().newPage();
	await second.goto(first.page.url());
	for (const page of [first.page, second]) await page.getByRole("button", { name: /^Start \d/ }).click();
	for (let count = 0; count < 3; count += 1) {
		await pass(first.page);
		await first.page.getByRole("button", { name: "Next question" }).click();
	}
	await second.getByRole("button", { name: "End round" }).click();
	const chosen = second.locator(".cb-kinds button").first();
	await chosen.click();
	await second.getByRole("button", { name: /^Start \d/ }).click();
	await pass(second);
	const asked = Object.values((await first.progress(key)).questions).reduce((sum, { attempts }) => sum + attempts, 0);
	expect(asked).toBe(4);
	expect(first.problems).toEqual([]);
	await first.close();
});

test.concurrent("a device that keeps nothing more says so, and stops saying it when it does again", async () => {
	const { page, progress, close } = await open("/code/acme/jotter?view=practice");
	await page.evaluate(() => {
		const { put } = IDBObjectStore.prototype;
		Object.assign(window, { full: true });
		IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...row: Parameters<typeof put>) {
			if ((window as unknown as { full: boolean }).full && this.name === "progress") throw new DOMException("No room", "QuotaExceededError");
			return put.apply(this, row);
		};
	});
	await page.getByRole("button", { name: /^Start \d/ }).click();
	await pass(page);
	await page.getByRole("alert").getByText("Your answers are not being kept.").waitFor();
	expect(await progress(key)).toBeUndefined();
	await page.evaluate(() => Object.assign(window, { full: false }));
	await page.getByRole("button", { name: "Next question" }).click();
	await pass(page);
	await page.getByRole("alert").waitFor({ state: "detached" });
	expect(Object.keys((await progress(key)).questions)).toHaveLength(2);
	await close();
});

/** What the tutor does when it is asked for a film. */
const makeFilm = (page: CodebaseVisit["page"], title: string): Promise<void> => page.evaluate(async ([title, path]: [string, string]) => {
	const tools = (window as unknown as { tutorTools(): Array<{ name: string; execute(id: string, params: object): Promise<unknown> }> }).tutorTools();
	await tools.find(({ name }) => name === "make_film")!.execute("1", { title, steps: [{ title: "Newer notes first", why: "This decides which note stands first.", path, start_line: 1, end_line: 12 }] });
}, [title, RANK] as [string, string]);

test.concurrent("a film that the browser will not keep says so, and can be kept once there is room", async () => {
	const { page, problems, close } = await open("/code/acme/jotter?view=films", { viewport: { width: 390, height: 844 } }, talking);
	await page.getByRole("heading", { name: "Watch how this code works" }).waitFor();
	await page.evaluate(() => {
		const { put } = IDBObjectStore.prototype;
		Object.assign(window, { full: true });
		IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...row: Parameters<typeof put>) {
			if ((window as unknown as { full: boolean }).full && this.name === "films") throw new DOMException("No room", "QuotaExceededError");
			return put.apply(this, row);
		};
	});
	const warning = page.getByRole("alert").filter({ hasText: "This film is only on this page." });
	await page.getByRole("button", { name: "Ask", exact: true }).click();
	await page.getByRole("region", { name: "Conversation" }).waitFor({ state: "attached" });
	await makeFilm(page, "How notes are ranked");
	await page.keyboard.press("Escape");
	await warning.waitFor();
	expect(await page.evaluate(() => ({ width: innerWidth, content: document.documentElement.scrollWidth }))).toEqual({ width: 390, content: 390 });
	const again = warning.getByRole("button", { name: "Try to keep it" });
	await again.click();
	await warning.getByText("that did not help").waitFor();
	await page.getByRole("button", { name: "Films", exact: true }).click();
	const shelf = page.getByRole("region", { name: "You asked for" });
	await shelf.getByText("This browser could not keep it. It is gone once you close or reload this page.").waitFor();
	const elsewhere = page.getByRole("alert").filter({ hasText: "A film you asked for is not saved." });
	expect(await elsewhere.count()).toBe(0);
	await page.getByRole("tab", { name: /^Overview/ }).click();
	await elsewhere.waitFor();
	await page.getByRole("tab", { name: /^Films/ }).click();
	// With room again it is put away, nothing warns any more, and a reload finds it.
	await shelf.getByRole("button", { name: /^How notes are ranked/ }).click();
	await page.evaluate(() => Object.assign(window, { full: false }));
	await again.click();
	await warning.waitFor({ state: "detached" });
	await page.reload();
	await page.getByRole("heading", { name: "How notes are ranked" }).waitFor();
	expect(await page.getByRole("alert").count()).toBe(0);
	expect(problems).toEqual([]);
	await close();
});

test.concurrent("a new film brings along those that were not kept, and one that cannot be deleted stays and says so", async () => {
	const { page, problems, close } = await open("/code/acme/jotter?view=films", {}, talking);
	await page.getByRole("heading", { name: "Watch how this code works" }).waitFor();
	await page.evaluate(() => {
		const { put } = IDBObjectStore.prototype;
		const here = Object.assign(window as unknown as { full: boolean }, { full: true });
		IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...row: Parameters<typeof put>) {
			if (here.full && this.name === "films") throw new DOMException("No room", "QuotaExceededError");
			return put.apply(this, row);
		};
	});
	const warning = page.getByRole("alert").filter({ hasText: "This film is only on this page." });
	const shelf = page.getByRole("region", { name: "You asked for" });
	const films = page.getByRole("button", { name: "Films", exact: true });
	await page.getByRole("button", { name: "Ask", exact: true }).click();
	await page.getByRole("region", { name: "Conversation" }).waitFor({ state: "attached" });
	for (const title of ["How notes are ranked", "How `notes` are found"]) {
		await makeFilm(page, title);
		await warning.waitFor();
	}
	await films.click();
	await shelf.getByText("This browser could not keep them. They are gone once you close or reload this page.").waitFor();
	await page.evaluate(() => Object.assign(window, { full: false }));
	await makeFilm(page, "How notes are written");
	await films.click();
	await shelf.getByText("This browser could not keep", { exact: false }).waitFor({ state: "detached" });
	await page.reload();
	await shelf.waitFor();
	expect(await shelf.getByRole("listitem").count()).toBe(3);
	await page.evaluate(() => {
		const { delete: remove } = IDBObjectStore.prototype;
		const here = Object.assign(window as unknown as { stuck: boolean }, { stuck: true });
		IDBObjectStore.prototype.delete = function (this: IDBObjectStore, ...key: Parameters<typeof remove>) {
			if (here.stuck && this.name === "films") throw new DOMException("The disk is asleep", "UnknownError");
			return remove.apply(this, key);
		};
	});
	const remove = async () => {
		await shelf.getByRole("button", { name: /^How notes are found/ }).click();
		await page.getByRole("button", { name: "Delete this film" }).click();
	};
	await remove();
	const stuck = page.getByRole("alert").filter({ hasText: "“How notes are found” is still here. This browser could not delete it. Open it and try again." });
	await stuck.waitFor();
	expect(await shelf.getByRole("listitem").count()).toBe(3);
	await page.evaluate(() => Object.assign(window, { stuck: false }));
	await remove();
	await stuck.waitFor({ state: "detached" });
	await shelf.getByRole("button", { name: /^How notes are found/ }).waitFor({ state: "detached" });
	expect(await page.getByRole("alert").count()).toBe(0);
	await page.reload();
	await shelf.waitFor();
	expect(await shelf.getByRole("listitem").count()).toBe(2);
	expect(problems).toEqual([]);
	await close();
});

/** One of the repositories that come with the site, whose story is long enough to fill the page. */
async function published(name: string): Promise<Kept> {
	const read = (what: string) => Bun.file(new URL(`../../public/codebases/${name}/${what}.json`, import.meta.url)).json();
	const [index, tour, questions, course, story] = await Promise.all(["index", "tour", "questions", "course", "story"].map(read));
	return { codebase: saved({ index, tour, questions, course, files: new Map() }), texts: {}, story };
}

test.concurrent("the history of a repository fits on a phone, with each part named above its bar", async () => {
	// Of the first, only the last months say which files changed, so its parts are told below the stream.
	for (const [name, rows] of [["sindresorhus/ky", 9], ["karpathy/micrograd", 0]] as const) {
		const { page, close } = await open(`/code/${name}`, { kept: [await published(name)], viewport: { width: 390, height: 844 }, hasTouch: true });
		await page.getByRole("button", { name: "Watch it grow" }).waitFor();
		const found = await page.evaluate(() => {
			const box = (one: Element) => { const { left, right, top, bottom } = one.getBoundingClientRect(); return { left, right, top, bottom }; };
			const [button, words, key] = [".cs-time figcaption > button", ".cs-readout", ".cs-key"].map((one) => box(document.querySelector(one)!));
			return {
				inside: [button!, words!, key!].every(({ left, right }) => left >= 0 && right <= innerWidth),
				apart: button!.right <= words!.left && Math.max(button!.bottom, words!.bottom) <= key!.top,
				cut: document.querySelector(".cs-time figcaption > button")!.scrollWidth > document.querySelector(".cs-time figcaption > button")!.clientWidth,
				parts: [...document.querySelectorAll(".cs-lately li")].filter((row) => box(row.querySelector(".cs-part")!).bottom <= box(row.querySelector("i")!).top + 1).length,
			};
		});
		expect({ name, ...found }).toEqual({ name, inside: true, apart: true, cut: false, parts: rows });
		await close();
	}
});

test.concurrent("on a phone the first page gives a finger room, and the button to remove a repository lies over nothing", async () => {
	const { page, close } = await open("/code/", { viewport: { width: 390, height: 844 }, hasTouch: true });
	const card = page.getByRole("region", { name: "Carry on" }).getByRole("listitem");
	const box = async (of: { boundingBox(): Promise<{ y: number; height: number } | null> }) => (await of.boundingBox())!;
	const [remove, bar] = [await box(card.getByRole("button", { name: /^Remove / })), await box(card.locator(".k-meter"))];
	expect(remove.height).toBeGreaterThanOrEqual(44);
	expect(remove.y + remove.height).toBeLessThanOrEqual(bar.y + 1);
	expect((await box(page.getByRole("button", { name: "Open", exact: true }))).height).toBeGreaterThanOrEqual(44);
	await close();
});

test.concurrent("a link to a file that is not there says so, and marks no other file", async () => {
	const { page, close } = await open("/code/acme/jotter?view=files&path=src/gone/away.ts&lines=4-6");
	await page.getByText("That file is not here").waitFor();
	expect(await page.locator("main code").first().textContent()).toBe("src/gone/away.ts");
	expect(await page.locator(".cb-line").count()).toBe(0);
	await page.getByRole("treeitem", { name: "README.md" }).click();
	await page.getByRole("region", { name: /^README\.md, / }).waitFor();
	expect(await page.locator("[data-tone=cited]").count()).toBe(0);
	await page.goto(new URL("/code/acme/jotter/blob/main/src/gone/away.ts#L4-L6", page.url()).href);
	await page.getByText("That file is not here").waitFor();
	await page.getByRole("tab", { name: "Map" }).click();
	await page.waitForURL((url: URL) => url.searchParams.get("view") === "map");
	await close();
});

test.concurrent("the code of an older update and of its film is marked where it is now", async () => {
	const { page, close } = await open(`/code/acme/jotter?view=changes&change=${NEW}`, { kept: [kept(latest, { updates: [walk(newer, latest), walk(older, newer)] })] });
	const step = walk(older, newer).steps.find((one) => one.path === RANK && one.after)!;
	await page.goto(new URL(`/code/acme/jotter?${new URLSearchParams({ view: "changes", change: NEW, stop: step.id })}`, page.url()).href);
	await page.getByRole("button", { name: "The file as it is now" }).click();
	await page.locator("[data-tone=cited]").first().waitFor();
	const marked = async () => (await page.locator("[data-tone=cited] code").allTextContents() as string[]).join("\n").trimEnd();
	expect(await marked()).toBe(step.excerpts.after!.trimEnd());
	expect(address(page).get("lines")).toStartWith(String(step.after!.startLine + 3));

	await page.goto(new URL(`/code/acme/jotter?${new URLSearchParams({ view: "films", film: `change:${NEW.slice(0, 12)}` })}`, page.url()).href);
	await page.getByText("This film shows commit").waitFor();
	await page.getByRole("button", { name: new RegExp(`rank\\.ts, lines ${step.after!.startLine} to`) }).click();
	await page.getByRole("button", { name: "Open the code beside it" }).click();
	await page.locator("[data-tone=cited]").first().waitFor();
	expect(await marked()).toBe(step.excerpts.after!.trimEnd());
	await close();
});

test.concurrent("questions that went with the old code are not promised again", async () => {
	const walkthrough = walk(older, latest);
	const now = new Set(latest.questions.questions.map(({ id }) => id));
	const touched = walkthrough.affected.questions.map((id) => older.questions.questions.find((question) => question.id === id)!);
	const gone: CodebaseQuestion[] = [...touched.filter(({ id }) => !now.has(id)), { ...older.questions.questions[0]!, id: "went-away" }];
	const stale = { ...walkthrough, affected: { ...walkthrough.affected, questions: gone.map(({ id }) => id) } };
	const progress = gone.reduce((current, question) => withAnswer(current, question, 1, MONDAY - HOUR), emptyProgress(key, OLD, MONDAY - HOUR));
	const { page, close } = await open(`/code/acme/jotter?${new URLSearchParams({ view: "changes", change: LATEST, stop: walkthrough.steps.at(-1)!.id })}`, { kept: [kept(latest, { updates: [stale], progress })] });
	await page.getByRole("heading", { name: "What you knew that this changed" }).waitFor();
	await page.getByText("cannot be asked again, because practice has moved on with the code.").waitFor();
	expect(await page.getByRole("button", { name: /^Ask me/ }).count()).toBe(0);
	await close();
});

test.concurrent("a step of a review has an address: Back, a reload and a copied link come to the same place", async () => {
	const { page, problems, close } = await open(`/code/acme/jotter/commit/${NEW}`, { indexer: () => review });
	const { steps } = review.walkthrough;
	await page.getByRole("button", { name: "Walk through it" }).click();
	await page.getByRole("article", { name: "Step 1", exact: true }).waitFor();
	expect(address(page).get("stop")).toBe(steps[0]!.id);
	await page.getByRole("button", { name: "Whole file" }).click();
	await page.locator("[data-tone=cited]").first().waitFor();
	const { path, lines } = Object.fromEntries(address(page));
	expect({ path, lines }).toEqual({ path: steps[0]!.path, lines: expect.stringMatching(/^\d+(-\d+)?$/) });
	await page.reload();
	await page.locator("[data-tone=cited]").first().waitFor();
	await page.getByRole("button", { name: "Step 1", exact: true }).click();
	await page.getByRole("button", { name: "Whole file" }).waitFor();
	await page.goBack();
	await page.locator("[data-tone=cited]").first().waitFor();
	await page.goBack();
	await page.getByRole("button", { name: "Whole file" }).waitFor();
	await page.goBack();
	await page.getByRole("button", { name: "Walk through it" }).waitFor();
	// The link that "Copy link" writes.
	await page.goto(new URL(`/code/acme/jotter/commit/${NEW}?${new URLSearchParams({ view: "files", path: RANK, lines: "3-4" })}`, page.url()).href);
	await page.getByRole("region", { name: new RegExp(`^${RANK}, `) }).waitFor();
	expect(await page.locator("[data-tone=cited]").count()).toBe(2);
	expect(problems).toEqual([]);
	await close();
});

test.concurrent("an answer given beside the change counts as one with help, and one in a round does not", async () => {
	const { page, progress, close } = await open(`/code/acme/jotter/commit/${NEW}`, { indexer: () => review });
	await page.getByRole("button", { name: "Walk through it" }).click();
	const card = page.getByRole("region", { name: "Check yourself" });
	while (!await card.count()) await page.getByRole("button", { name: "Next step" }).click();
	await pass(page);
	const beside = Object.values((await progress(key)).questions);
	expect(beside).toMatchObject([{ helped: true }]);
	await page.goto(new URL(`/code/acme/jotter/commit/${NEW}?${new URLSearchParams({ stop: review.walkthrough.steps.at(-1)!.id })}`, page.url()).href);
	await page.getByRole("button", { name: "Test yourself on it" }).click();
	for (;;) {
		await pass(page);
		const next = page.getByRole("button", { name: "Next question" });
		if (!await next.count()) break;
		await next.click();
	}
	expect(Object.values((await progress(key)).questions).some(({ helped }) => !helped)).toBe(true);
	await close();
});

test.concurrent("the keyboard goes along to what the finder opened, and into the panel of the tutor and out of it", async () => {
	const { page, problems, close } = await open("/code/acme/jotter?view=files&path=README.md");
	const focused = (): Promise<string> => page.evaluate(() => document.activeElement!.className || document.activeElement!.tagName);
	await page.getByRole("region", { name: /^README\.md, / }).waitFor();
	await page.keyboard.press("/");
	await page.getByRole("combobox").fill("rank.ts");
	await page.getByRole("option", { name: /rank\.ts/ }).first().waitFor();
	await page.keyboard.press("Enter");
	await page.getByRole("region", { name: new RegExp(`^${RANK}, `) }).waitFor();
	await page.waitForFunction(() => document.activeElement?.closest(".cb-main") !== null);

	const ask = page.getByRole("button", { name: "Ask", exact: true });
	await ask.focus();
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.activeElement?.closest(".cb-ask") !== null);
	await page.keyboard.press("Escape");
	await page.locator(".cb-ask").waitFor({ state: "hidden" });
	expect(await focused()).toContain("k-button");

	// What a name on a line means, without a mouse.
	const line = RUNNABLE_NOTES[RANK]!.split("\n").findIndex((text) => /rankNotes/.test(text)) + 1;
	await page.goto(new URL(`/code/acme/jotter?${new URLSearchParams({ view: "files", path: RANK, lines: String(line) })}`, page.url()).href);
	await page.locator(`[data-n="${line}"]`).focus();
	await page.keyboard.press("ArrowDown");
	expect(await page.evaluate(() => document.activeElement?.getAttribute("data-n"))).toBe(String(line + 1));
	await page.keyboard.press("ArrowUp");
	expect(await page.evaluate(() => document.activeElement?.getAttribute("data-n"))).toBe(String(line));
	// Open the definition before the next frame. Selecting the line must not take focus back.
	await page.clock.pauseAt(MONDAY + HOUR);
	await page.keyboard.press("Enter");
	const about = page.getByRole("button", { name: "What rankNotes is" });
	await about.focus();
	await page.keyboard.press("Enter");
	const definition = page.getByRole("dialog", { name: "rankNotes" });
	await definition.waitFor();
	await page.clock.runFor(20);
	expect(await definition.evaluate((node: Element) => node.contains(document.activeElement))).toBe(true);
	await page.keyboard.press("Escape");
	expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("What rankNotes is");
	expect(problems).toEqual([]);
	await close();
});

test.concurrent("after an update nothing is sent again, and an earlier citation leads to the code it was about", async () => {
	const visit = await open("/code/acme/jotter?view=changes", {
		indexer: ({ kind }) => kind === "update" ? update() : Promise.reject(new Error("Not asked for here.")),
		replies: [{ text: `Newer notes come first [${RANK}:4-6].`, at: MONDAY + HOUR / 60 }, { text: `They still do [${RANK}:8-9].`, at: MONDAY + 48 * HOUR }],
	}, talking);
	const { page } = visit;
	await page.evaluate(() => undefined);
	await page.getByRole("button", { name: "Ask", exact: true }).click();
	const cited = page.getByRole("region", { name: "Conversation" });
	await cited.getByRole("button", { name: `${RANK}:4-6` }).waitFor();
	await page.keyboard.press("/");
	await page.getByRole("combobox").fill("what does ranking do");
	await page.getByRole("button", { name: "Ask Keating" }).click();
	await page.waitForFunction(() => (window as unknown as { sent?: string[] }).sent?.length === 1);
	expect(await page.evaluate(() => (window as unknown as { tutorPrompt(): string }).tutorPrompt())).not.toContain("has been brought up to date");

	await page.clock.setSystemTime(MONDAY + 24 * HOUR);
	await page.getByRole("button", { name: /^Check for newer commits/ }).click();
	const then = cited.getByRole("link", { name: `${RANK}:4-6` });
	await then.waitFor();
	expect(await then.getAttribute("href")).toBe(`https://github.com/acme/jotter/blob/${OLD}/${RANK}#L4-L6`);
	await cited.getByRole("button", { name: `${RANK}:8-9` }).waitFor();
	expect(await visit.sent()).toEqual(["what does ranking do"]);
	expect(await page.evaluate(() => (window as unknown as { tutorPrompt(): string }).tutorPrompt())).toContain("has been brought up to date");
	expect(visit.problems).toEqual([]);
	await visit.close();
});
