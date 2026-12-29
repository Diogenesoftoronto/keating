import { expect, test } from "bun:test";
import { passageShortcut } from "../components/papers/Moves";
import { emptyProgress, MARKS, withMark, withPassage, withPlace, withRead, type Mark } from "../keating/papers/progress";
import { findWords, pageOfSource, pageReferences, pageSource, questionIn, quoteAttributes, untilTheResult } from "../keating/papers/reading";
import type { PaperPage } from "../../../shared/papers/index.js";

const OWN = "keating:metaharness";
const page = (number: number, ...texts: string[]): PaperPage => ({ number, width: 600, height: 800, blocks: texts.map((text, at) => ({ kind: "paragraph", text, box: { x: 50, y: 50 + at * 20, width: 500, height: 12 } })) });

test("only present, well-formed page citations are linked", () => {
	expect(pageReferences("[p. 1] [p. 15] [p. 0] [p. 16] [p. x] [p. 1](url)", 15))
		.toBe("[p. 1](#paper-page-1) [p. 15](#paper-page-15) [p. 0] [p. 16] [p. x] [p. 1](url)");
});

test("one stable document anchor identifies each page", () => {
	expect(quoteAttributes(OWN, 4, "Methods")).toEqual({
		"data-quote-source-kind": "document",
		"data-quote-source-id": "keating-paper:p4",
		"data-quote-source-label": "p. 4 · Methods",
	});
	expect(quoteAttributes(OWN, 15, "A".repeat(100))["data-quote-source-label"]).toHaveLength(80);
});

test("quotes from different papers never point into one another", () => {
	const long = `web:https://example.org/${"a".repeat(400)}.pdf`;
	for (const key of [OWN, "arxiv:2201.11903", "doi:10.1371/journal.pmed.0020124", long]) {
		const id = pageSource(key, 12);
		expect(id.length).toBeLessThanOrEqual(200);
		expect(pageOfSource(key, id)).toBe(12);
		for (const other of [OWN, "arxiv:2201.11904", "doi:10.1371/journal.pmed.0020125"]) if (other !== key) expect(pageOfSource(other, id)).toBeUndefined();
	}
});

test("scrolling cannot change what is known about understanding", () => {
	for (const mark of Object.keys(MARKS) as Mark[]) {
		const before = withMark(emptyProgress(OWN, [OWN], "A paper", 0), "methods", mark);
		const after = withRead(withPlace(before, { section: "methods", page: 5, block: 2 }, 1), "methods", 2);
		expect(after.marks).toEqual(before.marks);
	}
	const read = withRead(emptyProgress(OWN, [OWN], "A paper", 0), "methods", 2);
	expect(read.marks).toEqual({});
	expect(read.read).toEqual({ methods: 2 });
});

test("only what the learner does marks a section", () => {
	let progress = emptyProgress(OWN, [OWN], "A paper", 0);
	for (const mark of ["lost", "told", "explained", "checked", "skipped"] as const) {
		progress = withMark(progress, "methods", mark);
		expect(progress.marks).toEqual({ methods: mark });
	}
	const quote = { source: { kind: "document" as const, id: "keating-paper:p4", label: "p. 4 · Methods" }, exact: "A passage" };
	expect(withPassage(progress, { quote, section: "results", kind: "highlight" }, 1).marks).toEqual({ methods: "skipped" });
});

test("Find gives the page and the paragraph, whatever the case and the spaces", () => {
	const pages = [page(1, "Intro"), page(2, "Header", "Results\n table")];
	expect(findWords(pages, " RESULTS table ")).toMatchObject([{ page: 2, block: 1 }]);
	expect(findWords(pages, " ")).toEqual([]);
});

test("quick help is available for questions even with a trailing citation", () => {
	expect(questionIn("What would change? [p. 4]")).toBe("What would change? [p. 4]");
	expect(questionIn("The study ends here.")).toBe("");
});

test("an abstract stops before it gives the result away", () => {
	const { opening, rest } = untilTheResult("People forget. We asked whether spacing helps. We found that it doubled recall. This matters for schools.");
	expect(opening).toBe("People forget. We asked whether spacing helps.");
	expect(rest).toBe("We found that it doubled recall. This matters for schools.");
	expect(untilTheResult("")).toEqual({ opening: "", rest: "" });
});

test("the moves bar handles only its focused, unmodified shortcuts", () => {
	for (const key of ["1", "2", "3", "4"]) {
		const event = { key, altKey: false, ctrlKey: false, metaKey: false, repeat: false };
		expect(passageShortcut(event, false)).toBeUndefined();
		expect(passageShortcut({ ...event, ctrlKey: true }, true)).toBeUndefined();
		expect(passageShortcut(event, true)).toBe(key === "4" ? undefined : Number(key) as 1 | 2 | 3);
	}
});
