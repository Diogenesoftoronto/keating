import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CodeSpans, withoutCodeSpans } from "../components/lesson/CodeSpans";
import { Question } from "../keating/openui/shared-renderer";

test("only text in backticks becomes code, and markup in it stays text", () => {
	expect(renderToStaticMarkup(<CodeSpans text="Where is `parse<T>` used?" />)).toBe("Where is <code>parse&lt;T&gt;</code> used?");
	expect(renderToStaticMarkup(<CodeSpans text="A lone ` and *stars*" />)).toBe("A lone ` and *stars*");
	expect(withoutCodeSpans("Move `src/a.ts` up")).toBe("Move src/a.ts up");
});

test("a long name may go on to the next line between its parts, and nowhere else", () => {
	const parts = (name: string) => renderToStaticMarkup(<CodeSpans text={`\`${name}\``} />).replace(/<\/?code>/g, "").split("<wbr/>");
	expect(parts("src/middleware/__init__.py")).toEqual(["src/", "middleware/", "__init__.py"]);
	expect(parts("../lib/parse-options.test.ts")).toEqual(["../lib/", "parse-options.", "test.ts"]);
	expect(parts("get_connection_with_tls_context")).toEqual(["get_", "connection_", "with_", "tls_", "context"]);
	expect(parts("XMLHttpRequestBuilder.withHeaders")).toEqual(["XML", "Http", "Request", "Builder.", "with", "Headers"]);
	// A short one stays whole: it fits on a line of its own.
	expect(parts("Notebook.addNote")).toEqual(["Notebook.addNote"]);
});

test("a question shows code in its prompt, choices and rows, and reads it aloud without backticks", () => {
	const choice = renderToStaticMarkup(<Question disabled={false} node={{ id: "q", kind: "multiple_choice", prompt: "Which file defines `main`?", choices: [{ id: "a", label: "`src/cli.ts`" }, { id: "b", label: "None" }] }} />);
	expect(choice).toContain("Which file defines <code>main</code>?");
	expect(choice).toContain("<code>src/cli.ts</code>");
	const matching = renderToStaticMarkup(<Question disabled={false} node={{ id: "m", kind: "matching", prompt: "Match each.", items: ["`load`"], choices: [{ id: "a", label: "`src/load.ts`" }] }} />);
	expect(matching).toContain("<code>load</code>");
	expect(matching).toContain("Choice for load");
	expect(matching).not.toContain("`");
});
