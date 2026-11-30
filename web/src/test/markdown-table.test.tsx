import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownBlock } from "../components/MarkdownBlock";

test("Markdown tables render as a labelled, keyboard-scrollable region with column headers", () => {
	const html = renderToStaticMarkup(<MarkdownBlock content={["| Term | Meaning |", "| :-- | --: |", "| Base case | Stops recursion |"].join("\n")} />);

	expect(html).toMatch(/<div role="region" aria-label="Markdown table" tabindex="0"/);
	expect(html.match(/<th scope="col"/g)).toHaveLength(2);
	expect(html).toMatch(/<td style="text-align:right"[^>]*>Stops recursion<\/td>/);
});
