import { OWN_PAPER, paperKey, sectionAt, type PaperSection } from "../../../../shared/papers/index.js";
import { createPassageQuote, type PassageQuote } from "../passage-quote";
import { emptyProgress, MARKS, sectionId, type Mark, type PaperProgress, type SavedPassage } from "./progress";

/**
 * The first reader knew one paper, Keating's own, and kept what a learner did
 * with it in localStorage under this prefix. That record moves into the paper
 * store the first time the paper is opened there.
 */
const PREFIX = "keating-metaharness:";
const FIELDS = ["intent", "notes", "passages", "question", "question-section", "position", "checks", "skips", "sections"] as const;
/** The sections that reader had, in order. Its records count them from 0. */
const SECTIONS = ["Abstract", "Introduction", "Current System and Design Rationale", "Methods", "Results", "Discussion", "Limitations", "Bibliography"] as const;

type Fields = Partial<Record<(typeof FIELDS)[number], unknown>>;
type Kept = Pick<Storage, "getItem" | "removeItem">;

/** What the first reader left on this device, or nothing. */
export function readLegacy(storage: Kept): Fields | undefined {
	const found: Fields = {};
	for (const field of FIELDS) {
		const raw = storage.getItem(PREFIX + field);
		if (raw === null) continue;
		try { found[field] = JSON.parse(raw); } catch { /* A half-written value says nothing. */ }
	}
	return Object.keys(found).length ? found : undefined;
}

export function forgetLegacy(storage: Kept): void {
	for (const field of FIELDS) storage.removeItem(PREFIX + field);
}

const text = (value: unknown) => typeof value === "string" ? value : "";
const count = (value: unknown, below: number) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value < below ? value : undefined;
const quoteOf = (value: unknown): PassageQuote | undefined => {
	const raw = value as PassageQuote | undefined;
	return raw && typeof raw === "object" && raw.source && typeof raw.exact === "string" ? createPassageQuote(raw)?.quote : undefined;
};

/** Turns that record into one the reader of every paper understands. Sections are matched by name, so nothing lands beside its place. */
export function fromLegacy(fields: Fields, sections: readonly PaperSection[], now: number): PaperProgress {
	const key = paperKey(OWN_PAPER);
	const at = (index: number | undefined) => index === undefined ? undefined : sections.find((section) => section.title === SECTIONS[index]) ?? (index === SECTIONS.length - 1 ? sections.at(-1) : sections[index]);
	const idOf = (index: unknown) => { const section = at(count(index, SECTIONS.length)); return section && sectionId(section); };
	const progress = emptyProgress(key, [], "", now);

	const marks = Array.isArray(fields.sections) ? fields.sections : [];
	for (const [index, mark] of marks.entries()) {
		const section = at(count(index, SECTIONS.length));
		if (section && !section.back && typeof mark === "string" && Object.hasOwn(MARKS, mark) && mark !== "unstarted") progress.marks[sectionId(section)] = mark as Mark;
	}
	progress.passages = (Array.isArray(fields.passages) ? fields.passages : []).flatMap((value): SavedPassage[] => {
		const raw = value as { quote?: unknown; section?: unknown; kind?: unknown; answer?: unknown } | null;
		const quote = quoteOf(raw?.quote);
		const section = idOf(raw?.section);
		return quote && section && (raw!.kind === "lost" || raw!.kind === "highlight" || raw!.kind === "explained") ? [{ quote, section, kind: raw!.kind, ...(text(raw!.answer) ? { answer: text(raw!.answer) } : {}) }] : [];
	});
	progress.notes = text(fields.notes);
	if (fields.intent === "use") progress.intent = "use";
	if (fields.checks === "off") progress.quiet = true;
	const asked = idOf(fields["question-section"]);
	if (text(fields.question) && asked) progress.open = { question: text(fields.question), section: asked };

	// It counted paragraphs in its own way, so reading resumes at the start of the section, or of the page when that is further on.
	const position = fields.position as { page?: unknown; section?: unknown } | null | undefined;
	const page = count(position?.page, 1000);
	const section = at(count(position?.section, SECTIONS.length));
	if (page && section) {
		const onPage = page > section.page;
		progress.place = onPage ? { section: sectionId(sections[sectionAt(sections, page, 0)] ?? section), page, block: 0 } : { section: sectionId(section), page: section.page, block: section.block };
	}
	return progress;
}
