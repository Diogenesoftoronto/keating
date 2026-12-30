import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { paperMethods } from "../contract/reader/paper.js";
import { bundleReader } from "../scripts/build-reader.mjs";

const bundled = fileURLToPath(new URL("../../web/public", import.meta.url));
const OWN_FILE = join(bundled, "keating-metaharness.pdf");
const PDF = new Uint8Array(await readFile(OWN_FILE));
/** Reading fifteen pages takes a while on a busy computer. */
const READING = 60_000;

let folder: string;
let told: Array<{ event: string; payload: any }>;
let asked: string[];
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "papers-")); told = []; asked = []; });
afterEach(() => rm(folder, { recursive: true, force: true }));

/** The network of a test. An address it does not know is one that nobody should have asked. */
function reader(replies: Record<string, () => Response> = {}) {
	const methods = paperMethods({
		folder, bundled, tell: (event, payload) => told.push({ event, payload }),
		fetch: async (url) => { asked.push(url); const reply = Object.entries(replies).find(([start]) => url.startsWith(start)); return reply ? reply[1]() : new Response(null, { status: 404 }); },
	});
	return (name: string, params: Record<string, unknown> = {}): Promise<any> => methods[name]!(params);
}
/** The network of a computer that has none. */
const cut = () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); };
const slice = (text: string, start: number, end: number) => Buffer.from(text).subarray(start, end).toString();

describe("the index", () => {
	test("has an address, a byline and a length for every paper", async () => {
		const { groups, papers } = await reader()("index");
		expect(groups.length).toBeGreaterThan(5);
		expect(papers).toHaveLength(29);
		for (const paper of papers) {
			expect(paper).toMatchObject({ path: expect.stringMatching(/^[a-z]+\/./), byline: expect.any(String), minutes: expect.any(Number) });
			expect(await reader()("recognise", { text: paper.key.startsWith("doi:") ? paper.key.slice(4) : paper.source })).toMatchObject({ ok: true });
		}
		expect(asked).toEqual([]);
	});

	test("goes into one file as a whole", async () => {
		const to = join(folder, "index.json");
		await reader()("save_index", { to });
		const whole = JSON.parse(await readFile(to, "utf8"));
		expect(whole.prepared).toHaveLength(29);
		expect(whole.prepared[0]).toMatchObject({ slug: expect.any(String), questions: expect.anything() });
	});
});

describe("a link or a number", () => {
	test.each([
		["https://arxiv.org/abs/2201.11903v2", "arxiv/2201.11903v2"],
		["10.1371/journal.pmed.0020124", "doi/10.1371/journal.pmed.0020124"],
		["https://www.biorxiv.org/content/10.1101/2020.01.01.123456v2", "biorxiv/10.1101/2020.01.01.123456v2"],
		["PMC1182327", "pmc/PMC1182327"],
		["https://openreview.net/forum?id=YicbFdNTTy", "openreview/YicbFdNTTy"],
	])("%s", async (text, paper) => {
		const found = await reader()("recognise", { text });
		expect(found).toMatchObject({ ok: true, paper });
		expect(found.plan).toStartWith("This is ");
	});

	test("something else is told apart in a sentence", async () => {
		expect(await reader()("recognise", { text: "tides" })).toMatchObject({ ok: false, message: expect.stringMatching(/\.$/) });
	});
});

describe("opening", () => {
	test("Keating's own paper without a network, and what a reader does with it", async () => {
		const ask = reader();
		const { paper } = await ask("open", { paper: "keating/metaharness" });
		expect(paper).toMatchObject({ key: "keating:metaharness", path: "keating/metaharness", prepared: false, minutes: expect.any(Number) });
		expect(new Uint8Array(await readFile(paper.file))).toEqual(PDF);
		expect(new Set(told.map(({ payload }) => payload.kind))).toEqual(new Set(["looking", "fetching", "reading"]));
		expect(asked).toEqual([]);

		// Places count bytes, so that they fit the text as a shell holds it.
		const hits = await ask("find", { key: paper.key, query: "transfer" });
		expect(hits.length).toBeGreaterThan(3);
		for (const { page, block, start, end } of hits) expect(slice(paper.pages[page - 1].blocks[block].text, start, end).toLowerCase()).toContain("transfer");

		const [passage] = paper.questions[0].passages;
		const place = await ask("place", { key: paper.key, ...passage });
		expect(place).toMatchObject({ page: passage.page, section: expect.any(Number) });
		expect(place.rects.length).toBeGreaterThan(0);
		const { width, height } = paper.pages[place.page - 1];
		for (const rect of place.rects) expect(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width + 1 && rect.y + rect.height <= height).toBe(true);

		// What is under two points of the printed page is what the learner sees there.
		const [first] = place.rects;
		const picked = await ask("pick", { key: paper.key, page: place.page, from: { x: first.x + 1, y: first.y + 3 }, to: { x: first.x + first.width - 1, y: first.y + 3 } });
		expect(paper.pages[place.page - 1].blocks[place.block].text).toContain(picked.text);
		expect(picked.text.split(" ").length).toBeGreaterThan(3);

		const { text } = await ask("prompt", { key: paper.key, stance: "learn" });
		expect(text).toContain("Keating: A Metaharness");
		const games = await ask("games", { key: paper.key, made: [] });
		expect(games).toMatchObject({ id: "paper:keating:metaharness", origin: "paper", items: expect.arrayContaining([expect.objectContaining({ source: { page: expect.any(Number), quote: expect.any(String) } })]) });
		await expect(ask("find", { key: "arxiv:1", query: "x" })).rejects.toThrow("not open");
	}, READING);

	test("a paper from its source, and again from the disk", async () => {
		const found = { data: { attributes: { titles: [{ title: "Agency-Preserving AI Instruction" }], creators: [{ name: "Example, Ada", givenName: "Ada", familyName: "Example" }], publicationYear: 2026, rightsList: [{ rightsUri: "https://creativecommons.org/licenses/by/4.0/" }] } } };
		const ask = reader({ "https://api.datacite.org/": () => Response.json(found), "https://arxiv.org/pdf/2601.00001": () => new Response(PDF) });
		const { paper } = await ask("open", { paper: "https://arxiv.org/abs/2601.00001" });
		expect(paper).toMatchObject({ key: "arxiv:2601.00001", title: "Agency-Preserving AI Instruction", byline: "Ada Example", licence: { name: expect.stringContaining("CC BY"), means: expect.any(String) } });
		expect(asked.every((url) => url.startsWith("https://"))).toBe(true);

		asked = [];
		const later = reader({ "https://": cut });
		expect((await later("open", { paper: "arxiv/2601.00001" })).paper.title).toBe("Agency-Preserving AI Instruction");
		expect(asked).toEqual([]);
		expect(await later("shelf", { records: [], now: Date.now() })).toMatchObject([{ key: "arxiv:2601.00001", paper: "arxiv/2601.00001" }]);
		await later("forget", { key: "arxiv:2601.00001" });
		expect(await later("shelf", { records: [], now: Date.now() })).toEqual([]);
		expect(await readdir(folder)).toEqual(["shelf.json"]);
	}, READING);

	test("a preprint whose page keeps browsers out comes straight from its archive", async () => {
		const ask = reader({ "https://www.biorxiv.org/content/10.1101/2020.01.01.123456v2.full.pdf": () => new Response(PDF) });
		expect((await ask("open", { paper: "biorxiv/10.1101/2020.01.01.123456v2" })).paper.key).toBe("biorxiv:10.1101/2020.01.01.123456");
	}, READING);

	test("a file of the learner's own, also in the place of a paper that nobody may fetch", async () => {
		const ask = reader();
		const { paper: held } = await ask("hold", { file: OWN_FILE });
		expect(held).toMatch(/^file\/[0-9a-f]{32}$/);
		expect((await ask("open", { paper: held })).paper.title).toContain("Metaharness");
		const refused = await ask("open", { paper: "openreview/YicbFdNTTy" });
		expect(refused.failure).toMatchObject({ message: expect.stringContaining("OpenReview"), retry: false, source: "https://openreview.net/pdf?id=YicbFdNTTy", host: "openreview.net" });
		expect((await ask("open", { paper: "openreview/YicbFdNTTy", file: OWN_FILE })).paper.key).toBe("openreview:YicbFdNTTy");
	}, READING);
});

describe("what cannot be opened says what to do next", () => {
	const failing = async (paper: string, replies: Record<string, () => Response> = {}) => (await reader(replies)("open", { paper })).failure;

	test("without a network", async () => {
		expect(await failing("arxiv/2601.00001", { "https://": cut })).toMatchObject({ problem: "offline", retry: true, message: expect.stringContaining("connected") });
		// The next request that gets through ends that.
		expect(await failing("arxiv/2601.00001", { "https://": () => new Response(null, { status: 503 }) })).toMatchObject({ problem: "unreachable", retry: true });
	});
	test("a strange site is asked only when the learner says so", async () => {
		expect(await failing("https://example.org/one.pdf")).toMatchObject({ problem: "ask", source: "https://example.org/one.pdf" });
		expect(asked).toEqual([]);
	});
	test("a file that is no paper", async () => {
		const file = join(folder, "notes.pdf");
		await Bun.write(file, "Just words.");
		expect(await reader()("hold", { file })).toEqual({ failure: "That file is not a PDF." });
		expect(await reader()("hold", { file: join(folder, "gone.pdf") })).toEqual({ failure: "Keating could not read that file." });
	});
	test("words that are no address", async () => {
		expect(await failing("nothing/like/it")).toMatchObject({ problem: "missing", retry: false });
	});
});

test("the program speaks JSON lines and needs nothing but Node", async () => {
	const program = await bundleReader(join(folder, "reader"));
	const child = spawn("node", [join(program, "reader.js")], { env: { PATH: process.env.PATH ?? "", KEATING_PAPERS: join(folder, "papers") } });
	child.stdin.end(`${JSON.stringify({ id: 1, method: "paper.recognise", params: { text: "arXiv:2201.11903" } })}\n${JSON.stringify({ id: 2, method: "paper.sell" })}\n`);
	const lines = (await new Response(child.stdout as never).text()).trim().split("\n").map((line) => JSON.parse(line));
	expect(lines[0]).toEqual({ event: "host.ready", payload: { version: 1 } });
	expect(lines).toContainEqual({ id: 1, ok: true, result: expect.objectContaining({ paper: "arxiv/2201.11903" }) });
	expect(lines).toContainEqual({ id: 2, ok: false, error: { message: "The reader has no such method." } });
}, READING);
