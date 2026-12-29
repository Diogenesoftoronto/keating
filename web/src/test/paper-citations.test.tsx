import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { mentionReader, type Block, type PaperPage } from "../../../shared/papers/index.js";
import { MarkdownBlock } from "../components/MarkdownBlock";
import { pageCitations, ReaderReply } from "../components/documents/ReaderReply";
import { PageText } from "../components/papers/PaperText";
import type { PdfPages } from "../keating/documents/pdf-pages";
import { pageReferences, quoteFrom } from "../keating/papers/reading";
import type { SavedPassage } from "../keating/papers/progress";

const KEY = "arxiv:2201.11903";
const pdf = {} as PdfPages;
const block = (kind: Block["kind"], text: string, more: Partial<Block> = {}): Block => ({ kind, text, box: { x: 50, y: 50, width: 400, height: 12 }, ...more });
const pages: PaperPage[] = [
	{ number: 1, width: 600, height: 800, blocks: [block("paragraph", "Tutoring helps (Bloom, 1984) and (Bloom, 2000)."), block("paragraph", "See Figure 1 for the <b>result</b>.")] },
	{ number: 2, width: 600, height: 800, blocks: [block("caption", "Figure 1: The gain.", { label: "Figure 1" }), block("heading", "References", { level: 1 }), block("reference", "Bloom, B. S. (1984). The 2 Sigma Problem.")] },
];
const shown = (saved: readonly SavedPassage[] = []) => renderToStaticMarkup(<PageText page={pages[0]!} paperKey={KEY} section="Opening" starts={[]} pdf={pdf} mentions={mentionReader(pages)} saved={saved} />);

test("page links become buttons only inside the paper reader", () => {
	const content = "See [p. 4] and [the site](https://example.org)";
	const reply = <MarkdownBlock content={pageReferences(content, 15)} />;
	expect(renderToStaticMarkup(reply)).toContain('href="#paper-page-4"');
	const reader = renderToStaticMarkup(<ReaderReply reader={{ cite: pageCitations(15, () => {}) }} content={content} />);
	expect(reader).toContain('class="rd-cite"');
	expect(reader).toContain('href="https://example.org"');
});

test("a citation leads to its entry in the list, and one that is not there stays plain text", () => {
	const html = shown();
	expect(html).toMatch(/<a [^>]*href="#p2-b2"[^>]*>[^<]*Bloom, 1984/);
	expect(html).not.toMatch(/>[^<]*Bloom, 2000[^<]*<\/a>/);
	expect(html).toMatch(/<a [^>]*href="#p2-b0"[^>]*>Figure 1<\/a>/);
});

test("the words of a paper are text, whatever they look like", () => {
	expect(shown()).toContain("the &lt;b&gt;result&lt;/b&gt;.");
});

test("a saved passage is marked where it stands, across a citation inside it", () => {
	const quote = quoteFrom(KEY, 1, "Opening", "Tutoring helps (Bloom, 1984)")!;
	const html = shown([{ quote, section: "opening", kind: "highlight" }]);
	expect(html.match(/<mark data-highlight="highlight">/g)!.length).toBeGreaterThan(1);
	expect(html.replace(/<[^>]+>/g, "")).toContain("Tutoring helps (Bloom, 1984) and (Bloom, 2000).");
});
