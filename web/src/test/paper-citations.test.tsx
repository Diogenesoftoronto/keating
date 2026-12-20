import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownBlock, ReaderContext } from "../components/MarkdownBlock";
import { pageReferences } from "../keating/paper-reader";

test("page links become buttons only inside the paper reader", () => {
	const reply = <MarkdownBlock content={pageReferences("See [p. 4] and [the site](https://example.org)", 15)} />;
	expect(renderToStaticMarkup(reply)).toContain('href="#paper-page-4"');
	const reader = renderToStaticMarkup(<ReaderContext.Provider value={{ pageCount: 15, onPage: () => {} }}>{reply}</ReaderContext.Provider>);
	expect(reader).toContain('class="rd-cite"');
	expect(reader).toContain('href="https://example.org"');
});
