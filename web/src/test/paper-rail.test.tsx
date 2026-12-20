import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionRail } from "../components/SessionRail";
import { DocumentViewSwitch } from "../components/documents/DocumentReader";

test("paper contents use the same accessible rail navigation as chat", () => {
	const paper = ["Methods", "References"].map((title, i) => ({
		title, page: i ? 15 : 4, label: i ? "References, page 15" : "3 Methods, page 4, lost",
		symbol: "?", state: "lost", mark: "lost", id: "section-" + i,
	}));
	const html = renderToStaticMarkup(<SessionRail sections={{ paper, expanded: false, skip: () => {} }}
		activeSessionId="section-0" onOpen={() => {}} />);
	expect(html).toContain('aria-label="3 Methods, page 4, lost"');
	expect(html).toContain('aria-current="location"');
	expect(html).toContain('href="#section-0"');
	expect(html.match(/Not for me/g)).toHaveLength(1);
});

test("the shared view switch keeps the existing attachment labels", () => {
	const render = (paper: boolean) => renderToStaticMarkup(<DocumentViewSwitch paper={paper} side="text" onChange={() => {}} />);
	expect(render(true)).toContain('role="radiogroup"');
	expect(render(true)).toContain(">Read<");
	expect(render(true)).toContain(">PDF<");
	expect(render(false)).toContain(">Text<");
	expect(render(false)).toContain(">Page<");
});
