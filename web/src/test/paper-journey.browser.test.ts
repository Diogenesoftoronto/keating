/** Reading a paper in a real browser: from its link to an answer, away, and back. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { assembleIndex, prepareCard } from "../../../shared/papers/cards.js";
import { readLayout } from "../../../shared/papers/index.js";
import { openPdfPages } from "../keating/documents/pdf-pages";
import { BREAKS, BREAKS_CARD, BREAKS_PAGES, BREAKS_RECORD, breaksFacts, pdfFile, SCAN } from "./fixtures/paper-file";
import { openPaperSite, type PaperSite, type PaperVisit, type PaperVisitOptions } from "./fixtures/paper-page";

setDefaultTimeout(180_000);

const HOUR = 3_600_000;
const MONDAY = Date.parse("2027-01-04T09:00:00Z");
const PHONE = { width: 390, height: 844 };
const SLUG = "breaks-2026";
const FILE = pdfFile(BREAKS_PAGES);
/** Long enough to have read any section of these three pages. */
const READING = 30_000;
const METHOD = { title: "2 Method", id: "2-method" };

let site: PaperSite;
let served: PaperVisitOptions["served"];
const key = "arxiv:2601.00001";

beforeAll(async () => {
	const pdf = await openPdfPages(FILE);
	const { pages, bookmarks } = await pdf.text();
	pdf.close();
	const { entry, outline, questions } = prepareCard(SLUG, BREAKS_CARD, breaksFacts(FILE), readLayout(pages, bookmarks));
	const index = assembleIndex({ title: "Papers", about: "A small index for a test.", licence: "https://creativecommons.org/licenses/by/4.0/", groups: [{ id: "memory", question: "What makes a memory last?", about: "One paper.", papers: [SLUG] }] }, new Map([[SLUG, entry]]));
	served = { "/papers/index.json": index, [`/papers/${SLUG}/outline.json`]: outline, [`/papers/${SLUG}/questions.json`]: questions, "https://arxiv.org/pdf/2601.00001v1": FILE };
	site = await openPaperSite();
});
afterAll(() => site?.close());

const visit = (path: string, options: Partial<PaperVisitOptions> = {}) => site.visit({ path, at: MONDAY, served, ...options });
const press = ({ page }: PaperVisit, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }).first().click();

// Advancing the page clock fires timers, but IndexedDB writes still run in real time.
// On timeout the assertion gets the last stored value so it can show what was missing.
async function saved<T>(load: () => Promise<T>, ready: (value: T) => boolean): Promise<T> {
	const deadline = performance.now() + 20_000;
	let value = await load();
	while (!ready(value) && performance.now() < deadline) {
		await Bun.sleep(25);
		value = await load();
	}
	return value;
}

/** Reads to the end of a section, and stays there for as long as its words take. */
async function readTo(visit: PaperVisit, section: { title: string; id: string }) {
	const end = visit.page.getByRole("group", { name: `After ${section.title}` });
	await end.scrollIntoViewIfNeeded();
	// The page has seen it as well by then: its own observer is older, so it is called first.
	await end.evaluate((node: Element) => new Promise<void>((seen) => new IntersectionObserver((entries, observer) => {
		if (!entries.at(-1)!.isIntersecting) return;
		observer.disconnect();
		seen();
	}).observe(node)));
	await visit.pass(READING);
	const kept = await saved(() => visit.progress(key), (row) => row?.read[section.id] !== undefined);
	expect(kept?.read).toHaveProperty(section.id);
	return end;
}
async function paste({ page }: PaperVisit, link: string) {
	const field = page.getByLabel(/^A paper on arXiv/);
	await field.fill(link);
	return field;
}

test.concurrent("someone who is not signed in pastes a link, guesses, reads, answers, leaves and comes back", async () => {
	const first = await visit("/papers/");
	const { page, problems } = first;
	await paste(first, "https://arxiv.org/abs/2601.00001");
	await page.getByText("This is arXiv paper 2601.00001. It comes straight from its source.").waitFor();
	await press(first, "Open");

	// The first page asks for a guess and does not give the answer away.
	await page.getByRole("heading", { level: 1, name: BREAKS.title }).waitFor();
	expect(await page.getByText("fourteen of twenty").count()).toBe(0);
	await page.getByRole("radio", { name: "Both groups remember the map equally well" }).click();
	await press(first, "Keep my guess");
	await page.getByRole("region", { name: "What you expected" }).getByText("Both groups remember the map equally well").waitFor();

	await press(first, "Read it");
	await page.getByRole("region", { name: "Paper" }).getByText("Memory for places has mostly been studied").waitFor();
	const method = await readTo(first, METHOD);
	await method.getByRole("button", { name: "Answer a question" }).click();
	const question = page.getByRole("article", { name: "Settled by a passage" });
	await question.getByText("What could go wrong?").waitFor();
	expect(await question.getByText("so their hopes could not change the count").count()).toBe(0);
	await question.getByRole("radio", { name: "What she hopes for could change what she counts" }).click();
	await press(first, "Check");
	const verdict = question.getByRole("status");
	await verdict.getByText("Right.").waitFor();
	await verdict.getByText("so their hopes could not change the count").waitFor();
	// The words that settle it are shown where they stand.
	await verdict.getByRole("button", { name: "Show it on p. 2" }).click();
	await question.waitFor({ state: "detached" });
	expect(await page.evaluate(() => [...CSS.highlights].flatMap(([, marks]) => [...marks].map(String)).join(" "))).toContain("their hopes could not change the count");

	// The text was covered while they answered, so the answer is their own and checks the section.
	const checked = await saved(() => first.progress(key), (row) => row?.marks[METHOD.id] === "checked");
	expect(checked?.marks).toEqual({ "2-method": "checked" });
	// Without an account there is no tutor, and the page says what it takes to have one.
	await page.getByRole("complementary", { name: "Keating" }).getByText("Read freely.").waitFor();
	const answers = await saved(first.answers, (rows) => rows.length > 0);
	expect(answers.map(({ topic, score, assisted }) => ({ topic, score, assisted }))).toEqual([{ topic: BREAKS.title, score: 1, assisted: undefined }]);
	const fetched = ["/papers/index.json", "https://arxiv.org/pdf/2601.00001v1", `/papers/${SLUG}/outline.json`, `/papers/${SLUG}/questions.json`];
	expect(first.asked).toEqual(fetched);

	await page.getByRole("region", { name: "Paper" }).hover();
	await page.mouse.wheel(0, 5000);
	await page.locator(".pp-place", { hasText: "p. 3 of 3" }).waitFor();
	await first.pass(1000);
	const stopped = await saved(() => first.progress(key), (row) => row?.place?.page === 3);
	expect(stopped?.place?.page).toBe(3);

	// The next day the paper is on the shelf, and opens where they stopped, from this device.
	const back = await first.later("/papers/", MONDAY + 26 * HOUR);
	const shelf = back.page.getByRole("region", { name: "Carry on" });
	await shelf.getByText("1 of 1 answer right").waitFor();
	await shelf.getByRole("link", { name: new RegExp(BREAKS.title) }).click();
	await back.page.getByRole("region", { name: "Where you stopped" }).getByText(/^You stopped in (?:4 Discussion|References), p\. 3\./).waitFor();
	expect(await back.page.locator(".pp-place").textContent()).toStartWith("p. 3 of 3");
	expect(back.asked.slice(fetched.length)).toEqual(["/papers/index.json", `/papers/${SLUG}/outline.json`, `/papers/${SLUG}/questions.json`]);
	expect(problems).toEqual([]);
	await back.close();
});

test.concurrent("a place whose paragraph is gone since the text was laid out anew opens at its page", async () => {
	const opened = await visit("/papers/arxiv/2601.00001?view=read");
	await readTo(opened, METHOD);
	await opened.pass(60_000);
	const away = await opened.later("/away", MONDAY + HOUR);
	await away.page.evaluate(() => new Promise<void>((resolve, reject) => {
		const request = indexedDB.open("keating-papers");
		request.onsuccess = () => {
			const rows = request.result.transaction("progress", "readwrite").objectStore("progress");
			rows.getAll().onsuccess = ({ target }) => {
				const [row] = (target as IDBRequest<object[]>).result;
				rows.put({ ...row, place: { section: "3-what-came-of-it", page: 3, block: 400 } }).onsuccess = () => { request.result.close(); resolve(); };
			};
		};
		request.onerror = () => reject(request.error);
	}));
	const back = await away.later("/papers/arxiv/2601.00001?view=read", MONDAY + 26 * HOUR);
	await back.page.locator(".pp-place", { hasText: "p. 3 of 3" }).waitFor();
	await back.page.getByRole("region", { name: "Where you stopped" }).getByText("You stopped in References, p. 3.").waitFor();
	expect(back.problems).toEqual([]);
	await back.close();
});

test.concurrent("a page whose browser has no room left says so, and keeps what was done once there is room", async () => {
	const opened = await visit("/papers/arxiv/2601.00001?view=check");
	const { page } = opened;
	const retold = page.getByLabel(/^In three sentences/);
	await retold.waitFor();
	await page.evaluate(() => {
		const { put } = IDBObjectStore.prototype;
		IDBObjectStore.prototype.put = () => { throw new DOMException("No room", "QuotaExceededError"); };
		Object.assign(window, { makeRoom: () => { IDBObjectStore.prototype.put = put; } });
	});
	const notice = page.getByRole("alert").getByText("What you do here is not being kept.");
	expect(await notice.count()).toBe(0);
	await retold.fill("They asked whether rest protects a map.");
	await press(opened, "Keep it");
	await notice.waitFor();
	await page.evaluate(() => (window as unknown as { makeRoom(): void }).makeRoom());
	await page.getByRole("tab", { name: "Read", exact: false }).click();
	await readTo(opened, METHOD);
	await notice.waitFor({ state: "detached" });
	const kept = await opened.progress(key);
	expect(kept?.retold?.text).toBe("They asked whether rest protects a map.");
	expect(kept?.read).toHaveProperty("2-method");
	await opened.close();
});

test.concurrent("the whole paper in their own words stays on the device of someone who is not signed in", async () => {
	const opened = await visit("/papers/arxiv/2601.00001?view=check");
	const { page } = opened;
	await page.getByLabel(/^In three sentences/).fill("They asked whether rest protects a map. Some rested and some read. Rest helped.");
	await press(opened, "Keep it");
	await page.getByText("Hold it against what the paper lets you explain:").waitFor();
	await press(opened, "Ask Keating to compare it with the paper");
	await page.getByRole("complementary", { name: "Keating" }).getByRole("button", { name: "Sign in with Not Organic" }).waitFor();
	await opened.pass(60_000);
	const kept = await saved(() => opened.progress(key), (row) => row?.retold !== undefined);
	expect(kept?.retold?.text).toStartWith("They asked whether rest protects a map.");
	const answers = await saved(opened.answers, (rows) => rows.length > 0);
	expect(answers.map(({ score }) => score)).toEqual([undefined]);
	expect(opened.asked.filter((address) => !address.startsWith("/papers/"))).toEqual(["https://arxiv.org/pdf/2601.00001v1"]);
	expect(opened.problems).toEqual([]);
	await opened.close();
});

test.concurrent("with a key of one's own the tutor starts beside the text, and not before it is wanted", async () => {
	const opened = await visit("/papers/arxiv/2601.00001", { key: true });
	await opened.page.getByRole("heading", { level: 1, name: BREAKS.title }).waitFor();
	expect(opened.asked).not.toContain("/tutor");
	const starts = opened.page.waitForRequest("**/tutor");
	await press(opened, "Read it");
	await opened.page.getByText("The tutor").waitFor();
	await starts;
	await opened.close();
});

test.concurrent("a paper nobody prepared opens on a phone, with questions from how it is built", async () => {
	const link = "https://arxiv.org/abs/2601.00002";
	const record = structuredClone(BREAKS_RECORD);
	record.data.attributes.doi = "10.48550/arxiv.2601.00002";
	const register = "https://api.datacite.org/dois/10.48550/arXiv.2601.00002";
	const opened = await visit("/papers/", { viewport: PHONE, served: { ...served, [register]: record, "https://arxiv.org/pdf/2601.00002": pdfFile([...BREAKS_PAGES, { runs: [{ text: "One more page.", x: 80, y: 80, size: 10 }] }]) } });
	const { page } = opened;
	await paste(opened, link);
	await press(opened, "Open");
	await page.getByRole("heading", { level: 1, name: BREAKS.title }).waitFor();
	await page.getByText("The rest of the abstract, with what they found").waitFor();
	expect(await page.getByText("We found that ten quiet minutes helped").isVisible()).toBe(false);
	await page.getByRole("tab", { name: "Check yourself" }).click();
	await page.getByText(/Nobody has prepared this paper/).first().waitFor();
	await press(opened, /^Start \d questions$/);
	await page.getByText("Made from how the paper is built, not from what it means.").waitFor();
	await press(opened, "I don't know");
	await page.getByText("Here is the answer.").waitFor();
	for (const view of ["About", "Read", "Check yourself"]) {
		await page.getByRole("tab", { name: view }).click();
		await page.getByRole("tabpanel", { name: view }).waitFor();
		const { width, content } = await page.evaluate(() => ({ width: innerWidth, content: document.documentElement.scrollWidth }));
		expect(content, `${view} fits across`).toBeLessThanOrEqual(width);
	}
	expect(opened.asked).toEqual(["/papers/index.json", register, "https://arxiv.org/pdf/2601.00002"]);
	expect(opened.problems).toEqual([]);
	await opened.close();
});

test.concurrent("a file of one's own opens without asking anybody, and one that is only pictures says so", async () => {
	const opened = await visit("/papers/");
	const { page } = opened;
	const choose = (name: string, bytes: Uint8Array) => page.getByLabel("A PDF from this device").setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(bytes) });
	await choose("scan of a book.pdf", SCAN);
	await page.getByText(/^This file holds pictures of its pages and no text/).first().waitFor();
	expect(await page.getByText(/its questions come from/).count()).toBe(0);
	// Scanners write their pages as a fax does, and those pages are all there is to read.
	await page.getByRole("tab", { name: "Read" }).click();
	await page.waitForFunction(() => [...document.querySelectorAll("canvas")].some((canvas) => canvas.width > 0 && canvas.getContext("2d")!.getImageData(canvas.width / 2, canvas.height / 4, 1, 1).data.join() === "0,0,0,255"));
	await page.getByRole("tab", { name: "Check yourself" }).click();
	await page.getByText("This file has no text, so there is nothing to ask about it here.").waitFor();
	expect(await page.getByRole("button", { name: /^Start/ }).count()).toBe(0);
	await page.getByRole("link", { name: "Papers" }).click();
	await choose("breaks.pdf", FILE);
	// It is the listed paper, whatever the file is called.
	await page.getByRole("heading", { level: 1, name: BREAKS.title }).waitFor();
	await page.getByText("Why the story had to be easy").waitFor();
	expect(opened.asked.filter((address) => !address.startsWith("/papers/"))).toEqual([]);
	expect(opened.problems).toEqual([]);
	await opened.close();
});
