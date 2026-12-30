/**
 * What `reader.ts` answers about papers. It reads them, with the same code as the web app
 * (shared/papers and web/src/keating/papers). It calls no model. It asks the
 * paper's own source, and those that keep copies, for the one paper the learner
 * chose, and nobody for a paper that is on this computer already.
 *
 * Every method takes an object and has `paper.` before its name when a shell calls it:
 *
 *   index       the open index, with what its cards show
 *   recognise   { text }                       what a link or a number is, before anything is opened
 *   hold        { file }                       takes a PDF of the learner's own: { paper } to open it by, or { failure }
 *   open        { paper, allowed?, file? }     the paper, or { failure } with what to do next
 *   shelf       { records, now }               what to carry on with
 *   forget      { key }                        removes a file
 *   save_index  { to }                         writes the whole index into one file
 *   find        { key, query }                 every place that has these words
 *   place       { key, page, quote }           where a passage stands, or null
 *   marks       { key, passages }              where saved passages lie, in the text and on the printed pages
 *   pick        { key, page, from, to }        the words between two points of a printed page, or null
 *   prompt      { key, stance }                what the tutor beside the paper is told, and the general tools it keeps
 *   tools                                      the tools it has
 *   use_tool    { key, name, input, progress, sight }
 *   games       { key, made }                  what the arcade can ask about it, with the tutor's own questions, or null
 *
 * `paper` is what follows `/papers/` in the web app's address. Places in a text
 * count its bytes in UTF-8, because the shells are not written in JavaScript.
 * While a paper is opened, `paper.stage` says how far that is.
 */
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
	authorLine, describePaperRef, findQuote, licenceMeaning, locatePassage, mentionReader, paperPath, parsePaperRef, readingMinutes, refFromPath, sectionAt, sectionBlocks, sectionWords,
	type Block, type MentionReader, type OpenPaperIndex, type PageText, type PaperPage, type PaperQuestion, type PaperRef,
} from "../../../shared/papers/index.js";
import { parseRepoRef } from "../../../shared/codebase/ref.js";
import { folded } from "../../../shared/papers/passage.js";
import { paperFileAddress } from "../../../web/server/utils/paper-file.js";
import { openPdfInProcess } from "../../../web/src/keating/documents/pdf-in-process.js";
import { explainFailure, holdFile, loadIndex, openPaper, type OpenPaper, type OpenStage } from "../../../web/src/keating/papers/library.js";
import { findWords, pageOfSource, sectionName, untilTheResult } from "../../../web/src/keating/papers/reading.js";
import { refOfKey, shelve, wholeIndex } from "../../../web/src/keating/papers/shelf.js";
import { PaperSourceError, placeToGetIt } from "../../../web/src/keating/papers/sources.js";
import type { PaperProgress } from "../../../web/src/keating/papers/progress.js";
import { conversationOf, PAPER_KEEPS, paperPrompt, paperTools, type PaperSight, type PaperStance } from "../../../web/src/keating/papers/tutor.js";
import { paperGames } from "./games.js";
import { folderShelf } from "./paper-shelf.js";

type Params = Record<string, unknown>;
type Methods = Record<string, (params: Params) => Promise<unknown>>;

export interface PaperPlaces {
	/** Where the opened papers are kept. */
	folder: string;
	/** `web/public`, or a copy of the two things in it that this needs: `papers/` and Keating's own paper. */
	bundled: string;
	/** Tells the shell something it did not ask for. */
	tell(event: string, payload: unknown): void;
	/** The network. Tests bring their own. */
	fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

/** A name that says what this is and nothing about who runs it. */
const AGENT = "Mozilla/5.0 (compatible; paper-reader/1.0)";
const PROGRESS_MS = 80;
let isOffline = false;
/** A learner goes back and forth between a few. */
const KEPT_OPEN = 3;

const text = (value: unknown, name: string): string => {
	if (typeof value !== "string") throw new Error(`${name} must be a text.`);
	return value;
};
const number = (value: unknown, name: string): number => {
	if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${name} must be a number.`);
	return value;
};

/** Counts bytes instead of UTF-16 units. */
const inBytes = (whole: string) => {
	if (/^[\x00-\x7f]*$/.test(whole)) return (at: number) => at;
	const at = new Uint32Array(whole.length + 1);
	let bytes = 0;
	for (let unit = 0; unit < whole.length; unit += 1) {
		at[unit] = bytes;
		const code = whole.charCodeAt(unit);
		// A pair takes four bytes together, and nothing points between its halves.
		bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code <= 0xdfff ? 2 : 3;
	}
	at[whole.length] = bytes;
	return (unit: number) => at[unit]!;
};

// ── The words on the printed page ───────────────────────────────────────────

interface Letter { char: string; block: number; x: number; y: number; width: number; height: number }
interface Rect { x: number; y: number; width: number; height: number }

/** Every letter and digit that a page draws, in the order of its file, with the block it belongs to. */
function lettersOf(page: PaperPage, { runs }: PageText): Letter[] {
	return runs.flatMap((run) => {
		const middle = run.y - run.size * 0.3;
		const block = page.blocks.findIndex(({ box }) => run.x + 1 >= box.x && run.x <= box.x + box.width && middle >= box.y && middle <= box.y + box.height);
		const { text: letters, at } = folded(run.text);
		const each = run.width / Math.max(1, run.text.length);
		return [...letters].map((char, index) => ({ char, block, x: run.x + at[index]! * each, y: run.y - run.size * 0.82, width: each, height: run.size * 1.08 }));
	});
}

/** The rectangles around letters, one for each line. */
function around(letters: readonly Letter[]): Rect[] {
	const rects: Rect[] = [];
	for (const { x, y, width, height } of letters) {
		const last = rects.at(-1);
		if (last && Math.abs(last.y + last.height - y - height) < height * 0.5 && x >= last.x + last.width - 1 && x < last.x + last.width + height * 1.5) {
			const [top, bottom] = [Math.min(last.y, y), Math.max(last.y + last.height, y + height)];
			Object.assign(last, { width: x + width - last.x, y: top, height: bottom - top });
		} else rects.push({ x, y, width, height });
	}
	return rects;
}

// ── One open paper ──────────────────────────────────────────────────────────

class Opened {
	readonly mentions: MentionReader;
	readonly #letters = new Map<number, Letter[]>();

	constructor(readonly paper: OpenPaper, readonly printed: readonly PageText[]) {
		this.mentions = mentionReader(paper.pages);
	}

	page(number: number): PaperPage {
		const page = this.paper.pages[number - 1];
		if (!page) throw new Error("The paper has no such page.");
		return page;
	}

	letters(number: number): Letter[] {
		const known = this.#letters.get(number);
		if (known) return known;
		const letters = lettersOf(this.page(number), this.printed[number - 1]!);
		this.#letters.set(number, letters);
		return letters;
	}

	/** Where a stretch of a block is on the printed page. The block itself when its letters are not found there. */
	rects(number: number, block: number, start: number, end: number): Rect[] {
		const { text: whole, box } = this.page(number).blocks[block]!;
		const own = this.letters(number).filter((letter) => letter.block === block);
		const drawn = own.map(({ char }) => char).join("");
		const wanted = folded(whole.slice(start, end)).text;
		const before = folded(whole.slice(0, start)).text.length;
		const from = drawn.startsWith(wanted, before) ? before : drawn.indexOf(wanted);
		return wanted && from >= 0 ? around(own.slice(from, from + wanted.length)) : [box];
	}
}

/** Where a saved passage lies in one block. One that runs over several blocks covers the whole of those in its middle. */
function spanIn(body: string, exact: string) {
	const own = findQuote(body, exact);
	if (own) return own;
	if (exact.length < 40 || body.length < 20) return undefined;
	if (findQuote(exact, body)) return { start: 0, end: body.length };
	const opening = findQuote(body, exact.slice(0, 40));
	const ending = findQuote(body, exact.slice(-40));
	return opening ? { start: opening.start, end: body.length } : ending && { start: 0, end: ending.end };
}

const MENTIONS: ReadonlySet<Block["kind"]> = new Set(["paragraph", "item", "caption", "note"]);

function blockFor(block: Block, mentions: MentionReader) {
	const { kind, text: body, box, level, label, raised, lowered, formulas, continues } = block;
	const byte = inBytes(body);
	const spans = (list: Block["raised"]) => list?.length ? list.map(([start, end]) => [byte(start), byte(end)]) : undefined;
	const sides = ({ x, y, width, height }: Block["box"]) => [x, y, width, height];
	// The name of a figure at the start of its own caption leads nowhere.
	const links = MENTIONS.has(kind) ? mentions(body, raised).filter((link) => kind !== "caption" || link.start > 0 || link.kind !== "figure") : [];
	return {
		kind, text: body, box: sides(box), level, label, continues, raised: spans(raised), lowered: spans(lowered), formulas: formulas?.map(sides),
		mentions: links.length ? links.map((link) => ({ start: byte(link.start), end: byte(link.end), kind: link.kind, page: link.page, block: link.block })) : undefined,
	};
}

/** What the web app's reader works out while it draws: names, times, places. */
function paperFor(opened: Opened, file: string) {
	const { paper } = opened;
	const { key, keys, ref, meta, entry, outline, sections, pages, figures, words, scanned, doubtful, prepared } = paper;
	const own = sections.findIndex((section) => section.title === "Abstract");
	const abstract = meta.abstract ?? (own < 0 ? "" : sectionBlocks(pages, sections, own).filter(({ block }) => block.kind === "paragraph").map(({ block }) => block.text).join(" "));
	const code = (entry?.code ?? []).flatMap((address) => { const parsed = parseRepoRef(address); return parsed.ok ? [{ url: address, name: [parsed.ref.owner, parsed.ref.repo].filter(Boolean).join("/") }] : []; });
	const guess = paper.questions.find((question) => question.kind === "predict")?.passages[0];
	const held = guess && locatePassage(pages, guess);
	return {
		key, keys, path: paperSplat(ref), source: ref.source, file, title: meta.title, authors: meta.authors, byline: authorLine(meta.authors), shortByline: authorLine(meta.authors, 2),
		year: meta.year, venue: meta.venue, licence: meta.licence && { name: meta.licence.name, url: meta.licence.url, means: licenceMeaning(meta.licence), checked: entry?.licence.checked },
		page: placeToGetIt(ref) ?? entry?.source, entry, outline, code, ...untilTheResult(abstract), minutes: readingMinutes(words), words,
		sections: sections.map((section, index) => ({ ...section, name: sectionName(section), words: sectionWords(pages, sections, index) })),
		figures, questions: paper.questions, prepared, scanned, doubtful, guessSection: held && sectionAt(sections, held.page, held.block),
		pages: pages.map((page) => ({
			number: page.number, width: page.width, height: page.height, turned: page.turned, section: sectionAt(sections, page.number, 0),
			blocks: page.blocks.map((block) => blockFor(block, opened.mentions)),
		})),
	};
}

/** Keating's own paper has a page of its own in the web app. Here it opens like any other. */
const paperSplat = (ref: PaperRef) => ref.source === "keating" ? `keating/${ref.id}` : decodeURIComponent(paperPath(ref).replace(/^\/papers\//, ""));

/** The address of a paper as the shells hold it, or whatever a learner pasted. */
function refOf(paper: string): PaperRef {
	const own = refFromPath(paper);
	if (own) return own;
	const parsed = parsePaperRef(paper);
	if (!parsed.ok) throw new Error(parsed.message);
	return parsed.ref;
}

/** What pressing Open will do, for each kind of address. */
function plan(ref: PaperRef): string {
	const found = `This is ${describePaperRef(ref)}.`;
	switch (ref.source) {
		case "keating": return `${found} It opens at once.`;
		case "web": return `${found} Keating will ask that site for the file.`;
		case "openreview": return `${found} OpenReview gives its papers only to people, so you will be asked for the PDF.`;
		case "doi": case "pubmed": return `${found} Keating looks for a copy that is free to read.`;
		default: return `${found} It comes straight from its source.`;
	}
}

export function paperMethods({ folder, bundled, tell, fetch: network = globalThis.fetch }: PaperPlaces): Methods {
	const shelf = folderShelf(folder);
	const open = new Map<string, Opened>();
	// sources.ts asks the browser whether it is connected. Here the last request knows.
	if (globalThis.navigator && !("onLine" in globalThis.navigator)) Object.defineProperty(globalThis.navigator, "onLine", { get: () => !isOffline, configurable: true });

	/** The addresses a page of the web app would use: its own files are on the disk, the rest is asked directly. */
	const ask = async (url: string, init: RequestInit = {}): Promise<Response> => {
		if (url.startsWith("/api/papers/pdf?")) {
			const address = paperFileAddress(new URLSearchParams(url.slice(url.indexOf("?"))).get("paper") ?? "");
			return address ? ask(address.href, init) : new Response(null, { status: 404 });
		}
		if (url.startsWith("/")) {
			const path = url.slice(1).split("/").filter((part) => part !== "..");
			try { return new Response(new Uint8Array(await readFile(join(bundled, ...path)))); } catch { return new Response(null, { status: 404 }); }
		}
		if (!url.startsWith("https://")) return new Response(null, { status: 404 });
		try {
			const { credentials: _, referrerPolicy: __, ...plain } = init;
			const response = await network(url, { ...plain, headers: { ...plain.headers as Record<string, string>, "User-Agent": AGENT } });
			isOffline = false;
			return response;
		} catch (error) {
			const code = (error as { cause?: { code?: string } }).cause?.code ?? "";
			isOffline = /^(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH)$/.test(code);
			throw error;
		}
	};
	const known = (params: Params): Opened => {
		const opened = open.get(text(params.key, "The key"));
		if (!opened) throw new Error("This paper is not open.");
		return opened;
	};
	let opening: AbortController | undefined;

	const methods: Methods = {
		async index() {
			const index = await loadIndex({ fetch: ask });
			return { ...index, papers: index.papers.map((entry) => {
				const [address] = entry.code.flatMap((url) => { const parsed = parseRepoRef(url); return parsed.ok ? [{ url, name: parsed.ref.repo }] : []; });
				const ref = refOfKey(entry.key) ?? refFromPath(entry.key.replace(":", "/"))!;
				return { ...entry, path: paperSplat(ref), byline: authorLine(entry.authors, 2), minutes: readingMinutes(entry.words), codeAt: address };
			}) };
		},
		async recognise(params) {
			const parsed = parsePaperRef(text(params.text, "The link"));
			return parsed.ok ? { ok: true, paper: paperSplat(parsed.ref), source: parsed.ref.source, name: describePaperRef(parsed.ref), plan: plan(parsed.ref) } : { ok: false, message: parsed.message };
		},
		async hold(params) {
			const file = text(params.file, "The file");
			try { return { paper: paperSplat(await holdFile(new File([await readFile(file)], basename(file)))) }; } catch (error) {
				return { failure: error instanceof PaperSourceError ? error.message : "Keating could not read that file." };
			}
		},
		async open(params) {
			opening?.abort();
			const mine = opening = new AbortController();
			const paper = text(params.paper, "The paper");
			let ref: PaperRef;
			try { ref = refOf(paper); } catch (error) {
				return { failure: { problem: "missing", title: "That is not a paper's address", message: (error as Error).message, retry: false } };
			}
			let last = 0;
			const onStage = (stage: OpenStage) => {
				if (mine.signal.aborted) return;
				const isStep = stage.kind === "looking" || (stage.kind === "fetching" && !stage.received);
				if (!isStep && Date.now() - last < PROGRESS_MS) return;
				last = Date.now();
				tell("paper.stage", { paper, name: describePaperRef(ref), ...stage });
			};
			let printed: readonly PageText[] = [];
			try {
				const file = typeof params.file === "string" ? new File([await readFile(params.file)], basename(params.file)) : undefined;
				const paper = await openPaper(ref, {
					fetch: ask, signal: mine.signal, onStage, allowed: params.allowed === true, shelf, ...(file ? { file } : {}),
					openPdf: async (bytes) => {
						const pdf = await openPdfInProcess(bytes);
						return { ...pdf, text: async (onPage) => { const read = await pdf.text(onPage); printed = read.pages; return read; } };
					},
				});
				paper.pdf.close();
				const opened = new Opened(paper, printed);
				open.delete(paper.key);
				open.set(paper.key, opened);
				while (open.size > KEPT_OPEN) open.delete(open.keys().next().value!);
				// The shell draws the pages from the file, so it has to be there before the paper is shown.
				const id = paper.keys.find((key) => key.startsWith("file:"))!.slice(5);
				const kept = (await shelf.list()).some((row) => row.file === id);
				if (!kept) throw new Error("The file could not be kept.");
				return { paper: paperFor(opened, shelf.fileOf(id)), name: describePaperRef(ref) };
			} catch (error) {
				if (mine.signal.aborted) return { failure: { problem: "stopped", title: "", message: "", retry: true } };
				const failure = explainFailure(error, ref);
				return { failure: { ...failure, message: failure.message.replaceAll("this device", "this computer"), ...(failure.source ? { host: new URL(failure.source).host } : {}) }, name: describePaperRef(ref) };
			}
		},
		async stop() { opening?.abort(); return {}; },
		async shelf(params) {
			const records = (Array.isArray(params.records) ? params.records : []) as PaperProgress[];
			return shelve(await shelf.list(), records, number(params.now, "The time")).map(({ ref, ...entry }) => ({ ...entry, paper: paperSplat(ref) }));
		},
		async forget(params) {
			const key = text(params.key, "The key");
			await shelf.forget(key);
			open.delete(key);
			return {};
		},
		async save_index(params) {
			const index: OpenPaperIndex = await loadIndex({ fetch: ask });
			// The pieces come from the same folder as the index, through the page's own function.
			const whole = await wholeIndex(index, () => undefined, { fetch: ask });
			await writeFile(text(params.to, "The file"), new Uint8Array(await whole.arrayBuffer()));
			return { papers: index.papers.length };
		},
		async find(params) {
			const { paper } = known(params);
			return findWords(paper.pages, text(params.query, "The words")).map((hit) => {
				const byte = inBytes(paper.pages[hit.page - 1]!.blocks[hit.block]!.text);
				return { ...hit, start: byte(hit.start), end: byte(hit.end) };
			});
		},
		async place(params) {
			const opened = known(params);
			const page = number(params.page, "The page");
			const found = locatePassage(opened.paper.pages, { page, quote: text(params.quote, "The passage") });
			if (!found) return null;
			const byte = inBytes(opened.page(page).blocks[found.block]!.text);
			return { ...found, section: sectionAt(opened.paper.sections, page, found.block), start: byte(found.start), end: byte(found.end), rects: opened.rects(page, found.block, found.start, found.end) };
		},
		async marks(params) {
			const opened = known(params);
			const passages = (Array.isArray(params.passages) ? params.passages : []) as Array<{ source: string; exact: string }>;
			return passages.flatMap(({ source, exact }, passage) => {
				const page = pageOfSource(opened.paper.key, source);
				if (!page || page > opened.paper.pages.length) return [];
				return opened.page(page).blocks.flatMap((block, at) => {
					const span = block.text && block.kind !== "equation" ? spanIn(block.text, exact) : undefined;
					const byte = inBytes(block.text);
					return span ? [{ passage, page, block: at, start: byte(span.start), end: byte(span.end), rects: opened.rects(page, at, span.start, span.end) }] : [];
				});
			});
		},
		async pick(params) {
			const opened = known(params);
			const page = number(params.page, "The page");
			const letters = opened.letters(page).filter(({ block }) => block >= 0);
			if (!letters.length) return null;
			const nearest = ({ x, y }: { x: number; y: number }) => letters.reduce((best, letter, at) => {
				const [across, down] = [Math.max(letter.x - x, 0, x - letter.x - letter.width), Math.max(letter.y - y, 0, y - letter.y - letter.height)];
				const distance = across + down * 4;
				return distance < best.distance ? { at, distance } : best;
			}, { at: 0, distance: Infinity }).at;
			const ends = [nearest(params.from as { x: number; y: number }), nearest(params.to as { x: number; y: number })].sort((a, b) => a - b) as [number, number];
			// Whole words, as a double click takes them: the letters of the file say little about where one starts.
			const { block } = letters[ends[0]]!;
			const chosen = letters.slice(ends[0], ends[1] + 1).filter((letter) => letter.block === block);
			const body = opened.page(page).blocks[block]!.text;
			const own = letters.filter((letter) => letter.block === block);
			const first = own.indexOf(chosen[0]!);
			const { text: plain, at } = folded(body);
			if (plain !== own.map(({ char }) => char).join("")) return null;
			let [start, end] = [at[first]!, at[first + chosen.length - 1]!];
			while (start > 0 && /\S/.test(body[start - 1]!)) start -= 1;
			while (end < body.length && /\S/.test(body[end]!)) end += 1;
			return { page, block, text: body.slice(start, end), section: sectionAt(opened.paper.sections, page, block), rects: opened.rects(page, block, start, end) };
		},
		async prompt(params) {
			const { paper } = known(params);
			return { text: paperPrompt({ paper }, text(params.stance, "The stance") as PaperStance), keeps: PAPER_KEEPS, conversation: conversationOf(paper.key) };
		},
		async games(params) { return paperGames(known(params).paper, params.made); },
		async tools() {
			return paperTools({ paper: { pages: [] } as never, progress: () => { throw new Error(); }, sight: () => { throw new Error(); }, show() {}, pose() {} })
				.map(({ name, description, parameters }) => ({ name, description, parameters }));
		},
		async use_tool(params) {
			const { paper } = known(params);
			const name = text(params.name, "The tool");
			let show: { page: number; quote?: string } | undefined;
			let pose: PaperQuestion | undefined;
			const tool = paperTools({
				paper, progress: () => params.progress as PaperProgress, sight: () => params.sight as PaperSight,
				show: (page, quote) => { show = { page, ...(quote ? { quote } : {}) }; }, pose: (question) => { pose = question; },
			}).find((one) => one.name === name);
			if (!tool) throw new Error("There is no such tool.");
			const { content } = await tool.execute("paper", params.input as never);
			return { text: content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n"), ...(show ? { show } : {}), ...(pose ? { pose } : {}) };
		},
	};
	return methods;
}
