import { beforeEach, describe, expect, test } from "bun:test";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { createHash } from "node:crypto";
import { parsePaperRef, type OpenPaperIndex, type PaperOutline, type PaperQuestion, type PaperQuestions, type PaperRef } from "../../../shared/papers/index.js";
import { forgetLegacy, readLegacy } from "../keating/papers/legacy";
import { explainFailure, holdFile, openPaper, openProgress, resetIndex } from "../keating/papers/library";
import { dueQuestions, emptyProgress, mergeProgress, sectionId, summarise, withAnswer, withMark, withPassage, withPlace, withRead, type PaperProgress } from "../keating/papers/progress";
import { RecordKeeper, type KeptRecord } from "../keating/record-keeper";
import { forgetFile, forgetPaper } from "../keating/papers/shelf";
import { PaperSourceError } from "../keating/papers/sources";
import { changeProgress, deletePaper, listPapers, listProgress, loadPaper, loadProgress, resetPaperStore, savePaper, saveProgress, type ShelvedPaper } from "../keating/papers/store";
import { createPassageQuote } from "../keating/passage-quote";

const PDF = await Bun.file(new URL("../../public/keating-metaharness.pdf", import.meta.url)).bytes();
const SHA = createHash("sha256").update(PDF).digest("hex");
const ref = (input: string): PaperRef => { const parsed = parsePaperRef(input); if (!parsed.ok) throw new Error(parsed.message); return parsed.ref; };
const OWN: PaperRef = { source: "keating", id: "metaharness" };
/** Reading all fifteen pages takes a while on a busy computer. */
const READING = 60_000;

beforeEach(() => {
	globalThis.indexedDB = new IDBFactory();
	resetPaperStore();
	resetIndex();
});

/** A question settled by the first sentence of the bundled paper's abstract. */
const QUESTION: PaperQuestion = {
	id: "persuasive", kind: "passage", section: 0, passages: [{ page: 1, quote: "without establishing that learners can reconstruct, retain, or transfer an idea" }],
	question: { id: "persuasive", kind: "multiple_choice", prompt: "What does a persuasive explanation leave open?", choices: [{ id: "a", label: "Whether the learner can use the idea" }, { id: "b", label: "Whether the tutor is fast" }], correctAnswer: "a", explanation: "It says so in its first sentence." },
};
/** An index that lists the bundled file as if it were a paper on arXiv. */
const INDEX: OpenPaperIndex = {
	version: 1, title: "Papers", about: "A small index for a test.", licence: { id: "cc-by-4.0", name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" }, checked: "2026-12-29",
	groups: [{ id: "learning", question: "How do people learn?", about: "One paper.", papers: ["example-2026"] }],
	papers: [{
		slug: "example-2026", key: "arxiv:2601.00001", also: ["doi:10.1000/example"], title: "Agency-Preserving AI Instruction", authors: ["A. Example"], year: 2026, venue: "arXiv", field: "Education", summary: "What it asks.",
		licence: { id: "cc-by-4.0", name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/", readAt: "https://arxiv.org/abs/2601.00001", checked: "2026-12-29" }, source: "https://arxiv.org/abs/2601.00001",
		pdf: { url: "https://arxiv.org/pdf/2601.00001v1", bytes: PDF.length, sha256: SHA }, pages: 15, words: 6000, level: 2, before: [], after: ["Say what it is about"], code: [], questions: 1, writer: { name: "Claude", is: "model", on: "2026-12-29" }, readers: [],
	}],
};
const OUTLINE: PaperOutline = { version: 1, slug: "example-2026", about: { who: "One person, on their own.", why: "To say what the tool is for." }, sections: [{ title: "Abstract", page: 1, says: "Says what the paper adds." }], terms: [], figures: [] };
const BANK: PaperQuestions = { version: 1, slug: "example-2026", questions: [QUESTION] };

/** Serves the bundled file and the small index. Anything else is a request the test did not expect. */
function served(more: Record<string, () => Response> = {}) {
	const asked: string[] = [];
	const replies: Record<string, () => Response> = { "/papers/index.json": () => Response.json(INDEX), "/papers/example-2026/outline.json": () => Response.json(OUTLINE), "/papers/example-2026/questions.json": () => Response.json(BANK), "/keating-metaharness.pdf": () => new Response(PDF), "https://arxiv.org/pdf/2601.00001v1": () => new Response(PDF), ...more };
	return { asked, fetch: async (url: string) => { asked.push(url); const reply = replies[url]; if (!reply) throw new TypeError(`Unexpected request to ${url}`); return reply(); } };
}

describe("opening a paper", () => {
	test("Keating's own paper, with its sections and questions from its structure", async () => {
		const { fetch, asked } = served();
		const stages: string[] = [];
		const paper = await openPaper(OWN, { fetch, onStage: (stage) => stages.push(stage.kind) });
		expect(paper.sections.map((section) => section.title)).toEqual(["Abstract", "Introduction", "Current System and Design Rationale", "Methods", "Results", "Discussion", "Limitations", "Notes and references"]);
		expect(paper).toMatchObject({ key: "keating:metaharness", prepared: false, scanned: false, doubtful: false, meta: { title: "Keating: A Metaharness for Agency-Preserving AI Instruction" } });
		expect(paper.questions.length).toBeGreaterThan(3);
		expect(paper.words).toBeGreaterThan(4000);
		expect(new Set(stages)).toEqual(new Set(["looking", "fetching", "reading"]));
		expect(asked).toEqual(["/papers/index.json", "/keating-metaharness.pdf"]);
		paper.pdf.close();

		// The second time it comes from this device.
		await Bun.sleep(20);
		const again = served();
		const second = await openPaper(OWN, { fetch: again.fetch });
		expect(again.asked).toEqual([]);
		expect(second.sections).toEqual(paper.sections);
		second.pdf.close();
	}, READING);

	test("one of the open index, under any of its names, with what was prepared for it", async () => {
		const { fetch, asked } = served();
		const paper = await openPaper(ref("10.1000/example"), { fetch });
		expect(paper).toMatchObject({ key: "arxiv:2601.00001", prepared: true, entry: { slug: "example-2026" }, meta: { title: "Agency-Preserving AI Instruction" }, questions: [{ id: "persuasive", section: 0 }] });
		expect(paper.keys).toEqual(expect.arrayContaining(["doi:10.1000/example", "arxiv:2601.00001", `file:${SHA.slice(0, 32)}`]));
		expect(paper.sections[0]).toMatchObject({ id: "1-abstract", says: "Says what the paper adds." });
		expect(asked).toEqual(["/papers/index.json", "https://arxiv.org/pdf/2601.00001v1", "/papers/example-2026/outline.json", "/papers/example-2026/questions.json"]);
		paper.pdf.close();
	}, READING);

	test("a file from the device, which is known by what is in it", async () => {
		const { fetch, asked } = served();
		const chosen = await holdFile(new File([PDF], "some download (3).pdf"));
		expect(chosen).toEqual({ source: "file", id: SHA.slice(0, 32) });
		const paper = await openPaper(chosen, { fetch });
		expect(paper).toMatchObject({ key: "arxiv:2601.00001", prepared: true, doubtful: false });
		expect(asked.some((url) => url.includes("arxiv.org"))).toBe(false);
		paper.pdf.close();
	}, READING);

	test("the reader's own copy of a paper that its publisher keeps to itself", async () => {
		const { fetch } = served();
		const file = new File([PDF], "paper.pdf");
		const paper = await openPaper(ref("https://openreview.net/forum?id=YicbFdNTTy"), { fetch, file });
		expect(paper.key).toBe("openreview:YicbFdNTTy");
		expect(paper.meta.title).toContain("Metaharness");
		paper.pdf.close();
		// The file chosen for a listed paper is not that paper, and the page will say so.
		await Bun.sleep(20);
		const other: OpenPaperIndex = { ...INDEX, papers: [{ ...INDEX.papers[0]!, title: "Quite another title", pdf: { ...INDEX.papers[0]!.pdf, sha256: "0".repeat(64) } }] };
		resetIndex();
		globalThis.indexedDB = new IDBFactory();
		resetPaperStore();
		const wrong = await openPaper(ref("2601.00001"), { fetch: served({ "/papers/index.json": () => Response.json(other) }).fetch, file });
		expect(wrong.doubtful).toBe(true);
		wrong.pdf.close();
	}, READING);

	test("without the index or without storage, the paper opens all the same", async () => {
		globalThis.indexedDB = undefined as never;
		resetPaperStore();
		const paper = await openPaper(OWN, { fetch: served({ "/papers/index.json": () => new Response("", { status: 500 }) }).fetch });
		expect(paper.pages).toHaveLength(15);
		const progress = await openProgress(paper, undefined);
		expect(progress).toMatchObject({ key: "keating:metaharness", sections: 7, marks: {} });
		paper.pdf.close();
	}, READING);

	test("questions whose passage is not in this copy are left out", async () => {
		const bank: PaperQuestions = { ...BANK, questions: [QUESTION, { ...QUESTION, id: "gone", question: { ...QUESTION.question, id: "gone" }, passages: [{ page: 2, quote: "words that this file does not have" }] }] };
		const paper = await openPaper(ref("2601.00001"), { fetch: served({ "/papers/example-2026/questions.json": () => Response.json(bank) }).fetch });
		expect(paper.questions.map((question) => question.id)).toEqual(["persuasive"]);
		paper.pdf.close();
	}, READING);
});

describe("what cannot be opened says why", () => {
	const failing = async (address: PaperRef, options: Parameters<typeof openPaper>[1]) => {
		try { await openPaper(address, options); } catch (error) { return explainFailure(error, address); }
		throw new Error("It opened.");
	};

	test("an address on the web is asked about first", async () => {
		const { fetch, asked } = served();
		const address = ref("https://example.org/papers/one.pdf");
		expect(await failing(address, { fetch })).toMatchObject({ problem: "ask", retry: false, source: "https://example.org/papers/one.pdf" });
		expect(asked).toEqual(["/papers/index.json"]);
		const paper = await openPaper(address, { fetch: served({ "https://example.org/papers/one.pdf": () => new Response(PDF) }).fetch, allowed: true });
		expect(paper.key).toBe("web:example.org/papers/one.pdf");
		paper.pdf.close();
	}, READING);

	test("a file that is gone, one that is no PDF, and one that is broken", async () => {
		expect(await failing({ source: "file", id: "0".repeat(32) }, { fetch: served().fetch })).toMatchObject({ problem: "gone" });
		expect(await failing(OWN, { fetch: served({ "/keating-metaharness.pdf": () => new Response("<html>") }).fetch })).toMatchObject({ problem: "not_a_pdf" });
		expect(await failing(OWN, { fetch: served({ "/keating-metaharness.pdf": () => new Response("%PDF-1.7 and then nothing") }).fetch })).toMatchObject({ problem: "unreadable" });
		await expect(holdFile(new File(["hello"], "a.pdf"))).rejects.toBeInstanceOf(PaperSourceError);
	}, READING);

	test("OpenReview gives its papers to people only, so the reader is asked for the file", async () => {
		const failure = await failing(ref("https://openreview.net/forum?id=YicbFdNTTy"), { fetch: served().fetch });
		expect(failure).toMatchObject({ title: "This paper has to come from you", source: "https://openreview.net/pdf?id=YicbFdNTTy", retry: false });
		expect(failure.message).toContain("stays on this device");
	}, READING);
});

describe("the record of a paper", () => {
	const progress = emptyProgress("arxiv:1", ["arxiv:1", "doi:10.1000/a"], "One", 1000);

	test("reading, saying and answering are kept apart", () => {
		let next = withRead(withPlace(progress, { section: "1-abstract", page: 1, block: 3 }, 2000), "1-abstract", 2000);
		expect(summarise({ ...next, sections: 4 }, 3000)).toEqual({ sections: 4, read: 1, explained: 0, answered: 0, right: 0, helped: 0, due: 0, predicted: false });
		expect(next.marks).toEqual({});
		next = withAnswer(next, QUESTION, 1, true, 4000);
		expect(summarise(next, 4000)).toMatchObject({ answered: 1, right: 0, helped: 1 });
		next = withAnswer(next, QUESTION, 1, false, 5000);
		expect(summarise(next, 5000)).toMatchObject({ answered: 1, right: 1, helped: 0 });
		expect(next.answers.persuasive!.attempts).toBe(2);
		next = withPassage(next, { quote: createPassageQuote({ source: { kind: "document", id: "p1" }, exact: "a claim" })!.quote, section: "1-abstract", kind: "explained", answer: "It means this." }, 6000);
		expect(next.marks).toEqual({ "1-abstract": "explained" });
		expect(summarise(next, 6000).explained).toBe(1);
	});

	test("a wrong answer comes back within the hour, a right one on another day, and a guess never", () => {
		const hour = 3_600_000;
		expect(dueQuestions([QUESTION], withAnswer(progress, QUESTION, 0, false, 0), hour)).toHaveLength(1);
		expect(dueQuestions([QUESTION], withAnswer(progress, QUESTION, 1, false, 0), hour)).toHaveLength(0);
		expect(dueQuestions([QUESTION], withAnswer(progress, QUESTION, 1, false, 0), 100 * 24 * hour)).toHaveLength(1);
		const guess: PaperQuestion = { ...QUESTION, id: "guess", kind: "predict" };
		expect(dueQuestions([guess], withAnswer(progress, guess, 0, false, 0), 100 * 24 * hour)).toHaveLength(0);
		expect(summarise(withAnswer(progress, guess, 0, false, 0), 1)).toMatchObject({ answered: 0, predicted: true });
	});

	test("two records of one paper become one", () => {
		const file = withMark({ ...emptyProgress("file:abc", [], "One", 10), notes: "From the file.", studiedAt: 10 }, "2-methods", "lost");
		const merged = mergeProgress({ ...withMark(progress, "1-abstract", "checked"), notes: "Later." }, file);
		expect(merged).toMatchObject({ key: "arxiv:1", startedAt: 10, notes: "From the file.\n\nLater.", marks: { "1-abstract": "checked", "2-methods": "lost" } });
		expect(merged.keys).toEqual(["arxiv:1", "doi:10.1000/a", "file:abc"]);
		// The paper read last can still hold the older answer to a question.
		const right = withAnswer(progress, QUESTION, 1, false, 40);
		expect(mergeProgress({ ...withAnswer(progress, QUESTION, 0, false, 10), studiedAt: 50 }, right).answers).toEqual(right.answers);
	});

	test("a section keeps its name", () => {
		expect(sectionId({ page: 4, title: "3.1 Méthodes & mesures" })).toBe("4-3-1-methodes-mesures");
	});
});

describe("the store", () => {
	const row = (key: string, openedAt: number, more: Partial<ShelvedPaper> = {}): ShelvedPaper => ({ key, keys: [key], ref: { source: "arxiv", id: key }, meta: { title: key, authors: [], keys: [] }, file: `file-${key}`, pages: 3, savedAt: openedAt, openedAt, ...more });

	test("finds a paper by any of its names, and replaces it when it comes under another", async () => {
		await savePaper(row("a", 1, { keys: ["a", "b"] }), new Blob(["one"]));
		expect((await loadPaper(["b"]))?.paper.key).toBe("a");
		await savePaper(row("b", 2, { keys: ["a", "b"] }), new Blob(["two"]));
		expect((await listPapers()).map((paper) => paper.key)).toEqual(["b"]);
		expect(await (await loadPaper(["a"]))!.file.text()).toBe("two");
		await deletePaper("b");
		expect(await loadPaper(["a", "b"])).toBeUndefined();
	});

	test("keeps the last dozen files, and all progress", async () => {
		for (let at = 0; at < 14; at += 1) { await savePaper(row(`p${at}`, at), new Blob([String(at)])); await saveProgress(emptyProgress(`p${at}`, [], `p${at}`, at)); }
		expect((await listPapers()).map((paper) => paper.key)).toEqual(Array.from({ length: 12 }, (_, at) => `p${13 - at}`));
		expect(await loadPaper(["p0"])).toBeUndefined();
		expect(await listProgress()).toHaveLength(14);
	});

	test("forgetting a paper takes what was done with it under any of its names, and nothing of another", async () => {
		await savePaper({ ...row("arxiv:1", 1), keys: ["arxiv:1", "file:x"] }, new Blob(["1"]));
		await saveProgress(emptyProgress("file:x", [], "One", 1));
		await savePaper(row("arxiv:2", 2), new Blob(["2"]));
		await saveProgress(emptyProgress("arxiv:2", [], "Two", 1));
		await forgetFile({ key: "arxiv:1" });
		expect(await listProgress()).toHaveLength(2);
		await forgetPaper({ key: "arxiv:1", keys: ["arxiv:1", "file:x"] });
		expect((await listProgress()).map(({ key }) => key)).toEqual(["arxiv:2"]);
		expect((await listPapers()).map(({ key }) => key)).toEqual(["arxiv:2"]);
	});

	test("two pages on one paper keep what was done in both, and what cannot be kept is said and goes along later", async () => {
		const known = { ...emptyProgress("arxiv:1", ["file:x"], "One", 1), sections: 3 };
		const page = () => {
			let shown!: KeptRecord<PaperProgress>;
			const keeper = new RecordKeeper<PaperProgress>(known, (change) => changeProgress(known, change), (now) => { shown = now; });
			return { keeper, now: () => shown };
		};
		const [first, second] = [page(), page()];
		await first.keeper.change((progress) => withRead(progress, "1-start", 10));
		await second.keeper.change((progress) => ({ ...progress, notes: "From the other tab" }));
		expect(second.now().progress).toMatchObject({ read: { "1-start": 10 }, notes: "From the other tab", sections: 3 });
		expect(await listProgress()).toEqual([second.now().progress]);

		// A place that changes with every scroll is shown, and stored when the page asks for it.
		expect(first.keeper.note((progress) => withRead(progress, "2-middle", 11))).toBe(true);
		const { put } = IDBObjectStore.prototype;
		IDBObjectStore.prototype.put = () => { throw new DOMException("No room", "QuotaExceededError"); };
		try { await first.keeper.keep(); } finally { IDBObjectStore.prototype.put = put; }
		expect(first.now()).toMatchObject({ isKept: false, progress: { read: { "1-start": 10, "2-middle": 11 } } });
		await first.keeper.change((progress) => withRead(progress, "3-end", 12));
		expect(first.now().isKept).toBe(true);
		expect(await loadProgress(["file:x"])).toMatchObject([{ key: "arxiv:1", read: { "1-start": 10, "2-middle": 11, "3-end": 12 }, notes: "From the other tab" }]);
	});

	test("a record saved under more names takes the place of the others", async () => {
		await saveProgress(emptyProgress("file:x", [], "One", 1));
		await saveProgress(emptyProgress("arxiv:1", ["file:x"], "One", 2));
		expect((await loadProgress(["file:x"])).map((record) => record.key)).toEqual(["arxiv:1"]);
		expect(await listProgress()).toHaveLength(1);
	});
});

describe("what the first reader kept", () => {
	const quote = (page: number, exact: string) => ({ source: { kind: "document", id: `keating-paper:p${page}`, label: `p. ${page}` }, exact });
	const kept = { intent: "use", notes: "Ask about the holdout.", question: "What would change? [p. 4]", "question-section": 3, checks: "off", skips: 2, sections: ["unstarted", "told", "unstarted", "checked", "lost", "unstarted", "unstarted", "checked"],
		passages: [{ quote: quote(5, "The tutor cannot change the scoring weights"), section: 3, kind: "explained", answer: "It cannot mark its own work." }, { quote: quote(7, "x"), section: 99, kind: "lost" }, { quote: null, section: 1, kind: "lost" }, "nonsense"],
		position: { section: 4, page: 9, paragraph: "keating-paper:p9-12" } };
	const storage = (fields: Record<string, unknown>) => {
		const held = new Map(Object.entries(fields).map(([key, value]) => [`keating-metaharness:${key}`, typeof value === "string" && value.startsWith("{broken") ? value : JSON.stringify(value)]));
		return { held, getItem: (key: string) => held.get(key) ?? null, removeItem: (key: string) => void held.delete(key), setItem: () => undefined, clear: () => undefined, key: () => null, length: 0 } as unknown as Storage & { held: Map<string, string> };
	};

	test("moves over once: marks, words, notes, the open question and the place", async () => {
		const { fetch } = served();
		const paper = await openPaper(OWN, { fetch });
		const old = storage(kept);
		const progress = await openProgress(paper, old);
		const id = (title: string) => paper.sections.find((section) => section.title === title)!.id;
		expect(progress).toMatchObject({ intent: "use", quiet: true, notes: "Ask about the holdout.", open: { question: "What would change? [p. 4]", section: id("Methods") } });
		expect(progress.marks).toEqual({ [id("Introduction")]: "told", [id("Methods")]: "checked", [id("Results")]: "lost" });
		expect(progress.passages).toEqual([{ quote: quote(5, "The tutor cannot change the scoring weights") as never, section: id("Methods"), kind: "explained", answer: "It cannot mark its own work." }]);
		expect(progress.place).toEqual({ section: id("Results"), page: 9, block: 0 });
		// It is stored now, and the old copy is gone.
		expect(old.held.size).toBe(0);
		expect(await openProgress(paper, old)).toMatchObject({ notes: "Ask about the holdout.", marks: progress.marks });
		paper.pdf.close();
	});

	test("stays where it is when the new store cannot keep it", async () => {
		const { fetch } = served();
		const paper = await openPaper(OWN, { fetch });
		await Bun.sleep(20);
		globalThis.indexedDB = undefined as never;
		resetPaperStore();
		const old = storage(kept);
		expect((await openProgress(paper, old)).notes).toBe("Ask about the holdout.");
		expect(old.held.size).toBe(Object.keys(kept).length);
		paper.pdf.close();
	});

	test("half-written values say nothing", () => {
		const old = storage({ notes: "{broken", intent: "learn" });
		expect(readLegacy(old)).toEqual({ intent: "learn" });
		expect(readLegacy(storage({}))).toBeUndefined();
		forgetLegacy(old);
		expect(old.held.size).toBe(0);
	});
});
