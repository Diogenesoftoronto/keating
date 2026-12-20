export const paperId = "keating-metaharness";
export const sections = [
	{ name: "Abstract", page: 1 },
	{ name: "Introduction", page: 1 },
	{ name: "Current System and Design Rationale", page: 2 },
	{ name: "Methods", page: 4 },
	{ name: "Results", page: 7 },
	{ name: "Discussion", page: 11 },
	{ name: "Limitations", page: 13 },
	{ name: "Bibliography", page: 15 },
];

export const marks = {
	unstarted: ["○", "not started"], lost: ["?", "lost"], explained: ["◧", "in your words"],
	checked: ["■", "checked"], told: ["", "told by Keating"], skipped: ["–", "skipped"],
} as const;
export type Mark = keyof typeof marks;
export function transition(mark: Mark, action: Mark | "scroll", index: number): Mark {
	return action === "scroll" || index === sections.length - 1 ? mark : action;
}
export const pageId = (page: number) => "keating-paper:p" + page;
export function quoteAttributes(page: number, section: string) {
	return {
		"data-quote-source-kind": "document",
		"data-quote-source-id": pageId(page),
		"data-quote-source-label": ("p. " + page + " · " + section).slice(0, 80),
	};
}

export function findPassages(pages: readonly string[], query: string) {
	const needle = query.trim().toLowerCase();
	if (!needle) return [];
	return pages.flatMap((page, index) => page.split("\n\n").flatMap((paragraph, i) =>
		paragraph.toLowerCase().includes(needle) ? [{ page: index + 1, paragraph: i, text: paragraph }] : []));
}

export function questionIn(reply: string) {
	return reply.split(/\n+/).findLast(line => line.includes("?"))?.trim() ?? "";
}

export function pageReferences(text: string, count: number) {
	return text.replace(/\[p\. ([1-9]\d*)\](?!\()/g, (token, page) =>
		Number(page) <= count ? `[p. ${page}](#paper-page-${page})` : token);
}
