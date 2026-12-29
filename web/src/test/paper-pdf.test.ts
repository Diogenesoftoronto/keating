import { expect, test } from "bun:test";
import { readLayout, readSections } from "../../../shared/papers/index.js";
import { openPdfPages } from "../keating/documents/pdf-pages";

/** The sections the reader has always had for Keating's own paper, which older progress is kept under. */
const SECTIONS = [["Abstract", 1], ["Introduction", 1], ["Current System and Design Rationale", 2], ["Methods", 4], ["Results", 7], ["Discussion", 11], ["Limitations", 13], ["Notes and references", 14]] as const;

test("the bundled paper yields readable pages and the sections it has always had", async () => {
	const pdf = await openPdfPages(await Bun.file(new URL("../../public/keating-metaharness.pdf", import.meta.url)).bytes());
	try {
		expect(pdf.pageCount).toBe(15);
		const pages = readLayout(await Promise.all(Array.from({ length: pdf.pageCount }, (_, index) => pdf.text(index + 1))), await pdf.bookmarks());
		for (const page of pages) expect(page.blocks.map((block) => block.text).join(" ").length).toBeGreaterThan(100);
		const sections = readSections(pages);
		expect(sections.map(({ title, page }) => [title, page])).toEqual(expect.arrayContaining(SECTIONS.map((entry) => [...entry])));
	} finally {
		pdf.close();
	}
});
