import { expect, test } from "bun:test";
import { openPdfPages } from "../keating/documents/pdf-pages";
import { sections } from "../keating/paper-reader";

test("the bundled paper yields readable pages and matching anchors in both views", async () => {
	const bytes = await Bun.file(new URL("../../public/keating-metaharness.pdf", import.meta.url)).bytes();
	const pdf = await openPdfPages(bytes);
	try {
		expect(pdf.pageCount).toBe(15);
		for (let number = 1; number <= pdf.pageCount; number++) {
			const page = await pdf.read(number);
			expect(page.markdown.length).toBeGreaterThan(100);
			for (const section of sections.slice(1).filter(item => item.page === number)) {
				expect(page.markdown.split("\n\n")).toContain(section.name);
				expect(page.lines.find(line => line.text === section.name)?.y).toBeGreaterThan(0);
			}
		}
	} finally {
		pdf.close();
	}
});
