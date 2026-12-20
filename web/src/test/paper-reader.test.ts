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

import { passageShortcut } from "../components/documents/PaperPassage";

test("the moves bar handles only its focused, unmodified shortcuts", () => {
	for (const key of ["1", "2", "3", "4"]) {
		const event = { key, altKey: false, ctrlKey: false, metaKey: false, repeat: false };
		expect(passageShortcut(event, false)).toBeUndefined();
		expect(passageShortcut({ ...event, ctrlKey: true }, true)).toBeUndefined();
		expect(passageShortcut(event, true)).toBe(key === "4" ? undefined : Number(key));
	}
});

test("only explicit section actions record learning progress", () => {
	let state: Mark = "unstarted";
	for (const action of ["lost", "told", "explained", "checked", "skipped"] as const) {
		state = transition(state, action, 1);
		expect(state).toBe(action);
		expect(transition(state, "scroll", 1)).toBe(action);
	}
});

test("the signed-out reader loads all pages without starting an agent", async () => {
	const path = new URL("./fixtures/paper-signed-out.tsx", import.meta.url).pathname;
	const child = Bun.spawn([process.execPath, path], { stderr: "pipe" });
	const [code, errors] = await Promise.all([child.exited, new Response(child.stderr).text()]);
	expect(code, errors).toBe(0);
});
