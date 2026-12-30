import { authorLine, OWN_PAPER, PAPER_SOURCES, paperKey, type OpenPaperIndex, type PaperRef } from "../../../../shared/papers/index.js";
import { loadPrepared } from "./library";
import { summarise, type PaperProgress, type PaperSummary } from "./progress";
import type { Asking } from "./sources";
import { deletePaper, listPapers, listProgress, type ShelvedPaper } from "./store";

/** A paper the learner opened, with how far they are. */
export interface ShelfEntry {
	key: string;
	keys: string[];
	ref: PaperRef;
	title: string;
	/** "Weinstein and 2 others", when that is known. */
	authors: string;
	/** Its file is on this device. */
	kept: boolean;
	openedAt: number;
	summary: PaperSummary;
}

/** The address behind a key such as `doi:10.1371/…`. */
export function refOfKey(key: string): PaperRef | undefined {
	const source = PAPER_SOURCES.find((name) => key.startsWith(`${name}:`));
	return source && { source, id: key.slice(source.length + 1) };
}

/** What to carry on with, the last one first. A paper whose file is gone is fetched again, so it is listed all the same. */
export function shelve(papers: readonly ShelvedPaper[], records: readonly PaperProgress[], now: number): ShelfEntry[] {
	const own = paperKey(OWN_PAPER);
	const of = (keys: readonly string[]) => records.find((record) => record.keys.some((key) => keys.includes(key)));
	const entries = papers.map((paper): ShelfEntry => {
		const record = of(paper.keys);
		return { key: paper.key, keys: paper.keys, ref: paper.key === own ? OWN_PAPER : paper.ref, title: paper.meta.title, authors: authorLine(paper.meta.authors, 2), kept: true, openedAt: Math.max(paper.openedAt, record?.studiedAt ?? 0), summary: summarise(record, now) };
	});
	for (const record of records) {
		if (entries.some((entry) => entry.keys.some((key) => record.keys.includes(key)))) continue;
		// A file nobody else has can only come back from the learner, so its card would lead nowhere.
		const ref = record.keys.map(refOfKey).find((one) => one && one.source !== "file");
		if (ref) entries.push({ key: record.key, keys: record.keys, ref: record.keys.includes(own) ? OWN_PAPER : ref, title: record.title, authors: "", kept: false, openedAt: record.studiedAt, summary: summarise(record, now) });
	}
	return entries.sort((a, b) => b.openedAt - a.openedAt);
}

export async function loadShelf(now: number): Promise<{ entries: ShelfEntry[]; records: PaperProgress[] }> {
	const [papers, records] = await Promise.all([listPapers().catch(() => []), listProgress().catch(() => [])]);
	return { entries: shelve(papers, records, now), records };
}

/** Removes the file. What the learner did with the paper stays. */
export const forgetFile = ({ key }: Pick<ShelfEntry, "key">) => deletePaper(key);

/** Removes the file, and everything the learner did with the paper under any of its names. */
export const forgetPaper = ({ key, keys }: Pick<ShelfEntry, "key" | "keys">) => deletePaper(key, { progress: keys });

/** The whole index in one file: the list, and for every paper its outline and questions. */
export async function wholeIndex(index: OpenPaperIndex, onDone: (count: number) => void, asking: Asking = {}): Promise<Blob> {
	const prepared: unknown[] = [];
	for (const entry of index.papers) {
		prepared.push({ slug: entry.slug, ...await loadPrepared(entry, asking) });
		onDone(prepared.length);
	}
	return new Blob([`${JSON.stringify({ index, prepared }, null, "\t")}\n`], { type: "application/json" });
}
