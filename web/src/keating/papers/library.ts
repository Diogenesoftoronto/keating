import {
	countWords, findQuote, keysOf, locatePassage, OWN_PAPER, paperKey, readFigures, readLayout, readSections, sectionAt, structureQuestions, validateOpenIndex, validateOutline, validateQuestions,
	type IndexedPaper, type OpenPaperIndex, type PaperFigure, type PaperMeta, type PaperOutline, type PaperPage, type PaperQuestion, type PaperRef, type PaperSection,
} from "../../../../shared/papers/index.js";
import { documentId } from "../documents/document-store";
import { openPdfPages, type TextPdfPages } from "../documents/pdf-pages";
import { forgetLegacy, fromLegacy, readLegacy } from "./legacy";
import { emptyProgress, mergeProgress, sectionId, type PaperProgress } from "./progress";
import { allKeys, downloadPaper, findPaper, isPdf, MAX_PAPER_BYTES, PaperSourceError, placeToGetIt, reachable, type Asking, type FoundPaper, type PaperProblem, type Received } from "./sources";
import { loadPaper, loadProgress, savePaper, saveProgress, touchPaper } from "./store";

/**
 * Opening a paper: the copy on this device first, then its own source. What
 * comes back is the file, read into sections, with the questions somebody wrote
 * for it or the ones its structure gives. Storage is a cache here, so a browser
 * that refuses it only fetches the paper again.
 */

const GALLERY = "/papers";
export const OWN_FILE = "/keating-metaharness.pdf";
const OWN_META: PaperMeta = { title: "Keating: A Metaharness for Agency-Preserving AI Instruction", authors: ["Dio the Debugger"], year: 2026, keys: [paperKey(OWN_PAPER)] };
/** Longer files are books, and the reader would have to draw all of one at once. */
const MAX_PAGES = 300;

export type OpenStage = { kind: "looking" } | { kind: "fetching"; received?: Received } | { kind: "reading"; page: number; pages: number };

/** A part of an open paper, under the name its record knows it by. */
export interface OpenSection extends PaperSection {
	id: string;
	/** What it does, in our words, for a paper of the open index. */
	says?: string;
}

export interface OpenPaper {
	key: string;
	keys: string[];
	ref: PaperRef;
	meta: PaperMeta;
	/** Its card in the open index. */
	entry?: IndexedPaper;
	outline?: PaperOutline;
	questions: PaperQuestion[];
	/** Whether somebody read the paper to write its questions. Otherwise they come from how it is built. */
	prepared: boolean;
	file: Blob;
	pdf: TextPdfPages;
	pages: PaperPage[];
	sections: OpenSection[];
	figures: PaperFigure[];
	words: number;
	/** The file is pictures of pages, without any text. */
	scanned: boolean;
	/** The learner chose the file, and the title of the paper they asked for is not in it. */
	doubtful: boolean;
}

export interface OpenOptions extends Asking {
	onStage?(stage: OpenStage): void;
	/** A copy the learner chose. */
	file?: File;
	/** They have said that a PDF from this site may be fetched. */
	allowed?: boolean;
	/** Where opened papers are kept. The desktop apps keep them as files, a browser in its database. */
	shelf?: PaperShelf;
	/** Reads a file. A browser reads it with a worker, the desktop apps in a process of their own. */
	openPdf?(bytes: Uint8Array): Promise<PdfText>;
}

/** The papers on this device. */
export interface PaperShelf { loadPaper: typeof loadPaper; savePaper: typeof savePaper; touchPaper: typeof touchPaper }
const BROWSER_SHELF: PaperShelf = { loadPaper, savePaper, touchPaper };
/** What reading needs of an open file. Only a browser draws from it as well. */
export type PdfText = Pick<TextPdfPages, "pageCount" | "text" | "close"> & Partial<TextPdfPages>;

// ── The open index ──────────────────────────────────────────────────────────

let index: Promise<OpenPaperIndex> | null = null;

async function json(path: string, { fetch = globalThis.fetch.bind(globalThis), signal }: Asking): Promise<unknown> {
	const response = await fetch(`${GALLERY}/${path}`, signal ? { signal } : undefined);
	if (!response.ok) throw new Error(`${path} answered ${response.status}.`);
	return response.json();
}

/** The open index of papers. One that does not pass its own checks is not shown. */
export function loadIndex(asking: Asking = {}): Promise<OpenPaperIndex> {
	index ??= json("index.json", { ...asking, signal: undefined }).then((value) => {
		if (!validateOpenIndex(value)) throw new Error("The index of papers could not be read.");
		return value;
	}).catch((error: unknown) => {
		index = null;
		throw error;
	});
	return index;
}

/** Test seam: forget the index. */
export function resetIndex() {
	index = null;
}

export async function loadPrepared(entry: IndexedPaper, asking: Asking = {}): Promise<{ outline: PaperOutline; questions: PaperQuestion[] }> {
	const [outline, bank] = await Promise.all([json(`${entry.slug}/outline.json`, asking), json(`${entry.slug}/questions.json`, asking)]);
	if (!validateOutline(outline) || !validateQuestions(bank)) throw new Error("What was prepared for this paper is from another version of Keating.");
	return { outline, questions: bank.questions };
}

export const entryOf = (papers: OpenPaperIndex | undefined, keys: readonly string[]) => papers?.papers.find((entry) => [entry.key, ...entry.also].some((key) => keys.includes(key)));

// ── Files from the device ───────────────────────────────────────────────────

const held = new Map<string, File>();

/** Takes a file the learner chose, and gives the address it opens under. It stays on this device. */
export async function holdFile(file: File): Promise<PaperRef> {
	if (file.size > MAX_PAPER_BYTES) throw new PaperSourceError("too_large", "This PDF is larger than Keating opens.");
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (!isPdf(bytes)) throw new PaperSourceError("not_a_pdf", "That file is not a PDF.");
	const id = await documentId(bytes);
	held.set(id, file);
	return { source: "file", id };
}

// ── Opening ─────────────────────────────────────────────────────────────────

async function readFile(bytes: Uint8Array, { onStage, signal, openPdf = openPdfPages }: OpenOptions) {
	let pdf: PdfText;
	try { pdf = await openPdf(bytes); } catch { throw new PaperSourceError("unreadable", "This PDF is damaged or locked with a password."); }
	try {
		if (pdf.pageCount > MAX_PAGES) throw new PaperSourceError("too_long", `It has ${pdf.pageCount} pages. Keating reads papers of up to ${MAX_PAGES}.`);
		const text = await pdf.text((page) => {
			signal?.throwIfAborted();
			onStage?.({ kind: "reading", page, pages: pdf.pageCount });
		});
		const pages = readLayout(text.pages, text.bookmarks);
		return { pdf, pages, sections: readSections(pages).map((section) => ({ ...section, id: sectionId(section) })) };
	} catch (error) {
		pdf.close();
		throw error;
	}
}

/**
 * Keeps the questions whose passages are in this copy. Another version of a
 * paper can have a passage on another page, or not at all.
 */
export function fitting(questions: readonly PaperQuestion[], pages: readonly PaperPage[], sections: readonly PaperSection[], same: boolean): PaperQuestion[] {
	return questions.flatMap((question) => {
		const passages = question.passages.flatMap((passage) => {
			const page = locatePassage(pages, passage)?.page ?? pages.find((candidate) => locatePassage(pages, { ...passage, page: candidate.number }))?.number;
			return page ? [{ ...passage, page }] : [];
		});
		if (passages.length < question.passages.length) return [];
		const place = question.section === undefined || same ? undefined : locatePassage(pages, passages[0]!);
		return [{ ...question, passages, ...(place ? { section: sectionAt(sections, place.page, place.block) } : {}) }];
	});
}

/** The title as the file prints it, for a paper that came without a name. */
function titleOf(pages: readonly PaperPage[], fileName?: string): string {
	return pages[0]?.blocks.find((block) => block.kind === "title")?.text ?? pages[0]?.blocks.find((block) => block.kind === "heading")?.text ?? fileName?.replace(/\.pdf$/i, "") ?? "A paper";
}

const metaOf = ({ title, authors, year, venue, licence, key, also }: IndexedPaper): PaperMeta => ({ title, authors, year, venue, licence: { id: licence.id, name: licence.name, url: licence.url }, keys: [key, ...also] });

export async function openPaper(ref: PaperRef, options: OpenOptions = {}): Promise<OpenPaper> {
	const { onStage, signal, allowed = false, shelf = BROWSER_SHELF } = options;
	onStage?.({ kind: "looking" });
	const chosen = options.file ?? (ref.source === "file" ? held.get(ref.id) : undefined);
	// Without its index the gallery has nothing to add, but the paper still opens.
	const papers = await loadIndex(options).catch(() => undefined);
	signal?.throwIfAborted();
	let entry = entryOf(papers, keysOf(ref)) ?? (ref.source === "file" ? papers?.papers.find((paper) => paper.pdf.sha256.startsWith(ref.id)) : undefined);

	const kept = chosen ? undefined : await shelf.loadPaper(allKeys(ref, undefined, entry ? [entry.key, ...entry.also] : [])).catch(() => undefined);
	// A link to one version means that version, not the one read before.
	const saved = kept && (ref.version === undefined || kept.paper.ref.version === ref.version) ? kept : undefined;
	entry ??= saved && entryOf(papers, saved.paper.keys);

	let found: FoundPaper = { copies: [] };
	let bytes: Uint8Array;
	if (saved) bytes = new Uint8Array(await saved.file.arrayBuffer());
	else {
		if (ref.source === "web" && !allowed && !chosen) throw new PaperSourceError("ask", "This link opens a PDF from another site.");
		if (ref.source === "file" && !chosen) throw new PaperSourceError("gone", "This paper was opened from a file, and the file is no longer kept here.");
		if (ref.source === "keating") found = { meta: OWN_META, copies: [OWN_FILE] };
		else if (entry && ref.version === undefined) found = { meta: metaOf(entry), copies: [reachable(entry.pdf.url)] };
		else if (ref.source !== "file") found = await findPaper(ref, options);
		signal?.throwIfAborted();
		if (chosen) {
			bytes = new Uint8Array(await chosen.arrayBuffer());
			if (!isPdf(bytes)) throw new PaperSourceError("not_a_pdf", "That file is not a PDF.");
		} else {
			onStage?.({ kind: "fetching" });
			bytes = await downloadPaper(found.copies, { ...options, onReceived: (received) => onStage?.({ kind: "fetching", received }) });
		}
	}
	entry ??= found.meta && entryOf(papers, found.meta.keys);

	const id = await documentId(bytes);
	const { pdf, pages, sections } = await readFile(bytes, options);
	const known = saved?.paper.meta ?? found.meta;
	const meta: PaperMeta = { authors: [], keys: [], ...known, ...(entry ? metaOf(entry) : {}), title: entry?.title ?? known?.title ?? titleOf(pages, chosen?.name) };
	const keys = allKeys(ref, meta, [...(saved?.paper.keys ?? []), `file:${id}`]);
	const key = entry?.key ?? saved?.paper.key ?? paperKey(ref);
	const same = entry !== undefined && entry.pdf.sha256.startsWith(id);
	const prepared = entry && await loadPrepared(entry, options).catch(() => undefined);
	const says = new Map(prepared?.outline.sections.map((section) => [section.title, section.says]));
	const file = new Blob([bytes as BlobPart], { type: "application/pdf" });
	const now = Date.now();
	if (saved) void shelf.touchPaper(saved.paper.key, now).catch(() => undefined);
	else void shelf.savePaper({ key, keys, ref, meta, file: id, ...(chosen ? { fileName: chosen.name } : {}), pages: pages.length, savedAt: now, openedAt: now }, file).catch(() => { /* The next visit fetches it again. */ });

	const scanned = pages.every((page) => page.blocks.every((block) => block.kind === "note"));
	const front = pages.slice(0, 3).flatMap((page) => page.blocks.map((block) => block.text)).join(" ");
	return {
		key, keys, ref, meta, ...(entry ? { entry } : {}), ...(prepared ? { outline: prepared.outline } : {}),
		questions: prepared ? fitting(prepared.questions, pages, sections, same) : structureQuestions(key, pages, sections), prepared: prepared !== undefined,
		file, pdf: pdf as TextPdfPages, pages, sections: sections.map((section) => ({ ...section, ...(says.get(section.title) ? { says: says.get(section.title)! } : {}) })), figures: readFigures(pages), words: countWords(pages, sections),
		scanned, doubtful: chosen !== undefined && !scanned && known !== undefined && findQuote(front, known.title) === undefined,
	};
}

// ── Failing well ────────────────────────────────────────────────────────────

export interface OpenFailure {
	problem: PaperProblem;
	title: string;
	message: string;
	retry: boolean;
	/** Where the learner can get the file themselves. */
	source?: string;
}

const TITLES: Record<PaperProblem, string> = {
	offline: "You are offline", missing: "There is no paper at that address", closed: "This paper has to come from you", unreachable: "The paper could not be fetched", not_a_pdf: "That is not a PDF",
	too_large: "That file is too large", too_long: "That file is too long", unreadable: "That file cannot be read", gone: "Choose the file again", ask: "Fetch this PDF?",
};
const YOURS = "If you have the PDF, or can download it yourself, open the file here. It stays on this device.";

export function explainFailure(error: unknown, ref: PaperRef): OpenFailure {
	const problem: PaperProblem = error instanceof PaperSourceError ? error.problem : "unreadable";
	const said = error instanceof PaperSourceError ? error.message : "Something went wrong while Keating read it.";
	const source = placeToGetIt(ref);
	const message = ref.source === "openreview" ? `OpenReview only gives its papers to a person at a browser. ${YOURS}`
		: problem === "offline" ? "This paper is not on this device yet. Try again when you are connected."
			: problem === "ask" ? said : `${said} ${problem === "too_large" || problem === "too_long" ? "" : YOURS}`.trim();
	return { problem, title: ref.source === "openreview" ? TITLES.closed : TITLES[problem], message, retry: problem === "offline" || problem === "unreachable", ...(source ? { source } : {}) };
}

// ── Progress ────────────────────────────────────────────────────────────────

/** The record of this paper: what is stored under any of its names, and for Keating's own paper what the first reader left. */
export async function openProgress(paper: Pick<OpenPaper, "key" | "keys" | "ref" | "meta" | "sections">, storage: Storage | undefined = globalThis.localStorage): Promise<PaperProgress> {
	const now = Date.now();
	const records = await loadProgress(paper.keys).catch(() => []);
	let progress = records.length ? records.reduce(mergeProgress) : undefined;
	let old: ReturnType<typeof readLegacy>;
	try { old = paper.ref.source === "keating" && storage ? readLegacy(storage) : undefined; } catch { /* Storage is blocked, so there is nothing to carry over. */ }
	if (old) {
		const carried = fromLegacy(old, paper.sections, now);
		progress = progress ? mergeProgress(carried, progress) : carried;
	}
	const opened: PaperProgress = {
		...(progress ?? emptyProgress(paper.key, paper.keys, paper.meta.title, now)),
		title: paper.meta.title, sections: paper.sections.filter((section) => !section.back).length,
	};
	const complete = { ...opened, keys: [...new Set([...opened.keys, ...paper.keys])] };
	// The old record goes only once the new one is safely stored.
	if (old) await saveProgress(complete).then(() => forgetLegacy(storage!)).catch(() => undefined);
	return complete;
}

export async function keepProgress(progress: PaperProgress): Promise<void> {
	try { await saveProgress(progress); } catch { /* Reading goes on; it is remembered for this visit. */ }
}
