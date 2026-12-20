import { expect, test } from "bun:test";
import { findPassages, marks, questionIn, pageReferences, quoteAttributes, transition, type Mark } from "../keating/paper-reader";

test("only present, well-formed page citations are linked", () => {
	expect(pageReferences("[p. 1] [p. 15] [p. 0] [p. 16] [p. x] [p. 1](url)", 15))
		.toBe("[p. 1](#paper-page-1) [p. 15](#paper-page-15) [p. 0] [p. 16] [p. x] [p. 1](url)");
});

test("one stable document anchor identifies each page", () => {
	expect(quoteAttributes(4, "Methods")).toEqual({
		"data-quote-source-kind": "document",
		"data-quote-source-id": "keating-paper:p4",
		"data-quote-source-label": "p. 4 · Methods",
	});
});

test("scrolling and references cannot change understanding", () => {
	for (const state of Object.keys(marks) as Mark[]) {
		expect(transition(state, "scroll", 1)).toBe(state);
		expect(transition("unstarted", state, 7)).toBe("unstarted");
	}
	expect(transition("lost", "told", 3)).toBe("told");
	expect(transition("lost", "explained", 3)).toBe("explained");
	expect(quoteAttributes(15, "A".repeat(100))["data-quote-source-label"]).toHaveLength(80);
});

test("Find resolves the same paragraph and page in Read and PDF", () => {
	expect(findPassages(["Intro", "Header\n\nResults table"], " RESULTS ")).toEqual([
		{ page: 2, paragraph: 1, text: "Results table" },
	]);
	expect(findPassages(["Intro"], " ")).toEqual([]);
});

test("quick help is available for questions even with a trailing citation", () => {
	expect(questionIn("What would change? [p. 4]")).toBe("What would change? [p. 4]");
	expect(questionIn("The study ends here.")).toBe("");
});
