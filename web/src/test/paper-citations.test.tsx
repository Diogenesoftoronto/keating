import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownBlock } from "../components/MarkdownBlock";
import { pageCitations, ReaderReply } from "../components/documents/ReaderReply";
import { pageReferences } from "../keating/paper-reader";

test("page links become buttons only inside the paper reader", () => {
	const content = "See [p. 4] and [the site](https://example.org)";
	const reply = <MarkdownBlock content={pageReferences(content, 15)} />;
	expect(renderToStaticMarkup(reply)).toContain('href="#paper-page-4"');
	const reader = renderToStaticMarkup(<ReaderReply reader={{ cite: pageCitations(15, () => {}) }} content={content} />);
	expect(reader).toContain('class="rd-cite"');
	expect(reader).toContain('href="https://example.org"');
});

import { PaperPassage } from "../components/documents/PaperPassage";

test("only matching author and year references link to the bibliography", () => {
	const markup = renderToStaticMarkup(<PaperPassage text="Results (Bloom, 1984) and (Bloom, 2000)"
		bibliography="Bloom, B. S. (1984). The 2 Sigma Problem." jump={() => {}} />);
	expect(markup).toContain('href="#section-7"');
	expect(markup).toContain("(Bloom, 1984)</a>");
	expect(markup).not.toContain("(Bloom, 2000)</a>");
});
