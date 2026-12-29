/** Lines cut out of a file are coloured as the file would colour them, however little of it they show. */
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CodeDiff, CodeExcerpt } from "../components/codebase/code-text";
import { FilesProvider } from "../components/codebase/desk";
import type { CodeTexts } from "../keating/codebase/library";

const PATH = "src/session.py";
const FILE = `class Session:
    """Keeps a connection open.

    It is closed for you, while a request
    may return at any time.
    """

    def close(self):
        """Lets go of every connection."""
        return self.pool.clear()
`;
const cut = (from: number, to: number) => FILE.split("\n").slice(from - 1, to).join("\n");
const files = (text?: string) => ({ peek: () => text, read: () => new Promise(() => undefined) }) as unknown as CodeTexts;
/** The kinds of token on each line of what is drawn. */
const kinds = (element: React.ReactNode, held?: string) => renderToStaticMarkup(<FilesProvider value={files(held)}>{element}</FilesProvider>)
	.split('class="cb-line"').slice(1).map((line) => [...new Set(Array.from(line.matchAll(/data-t="(\w+)"/g), ([, kind]) => kind))]);
const excerpt = (text: string, startLine: number) => <CodeExcerpt text={text} path={PATH} language="python" startLine={startLine} label="Code" />;

test("a line inside a docstring is part of the docstring, and what follows it is code", () => {
	// On its own, the text of the docstring looks like code, and its closing quotes seem to open one.
	const alone = kinds(excerpt(cut(4, 10), 4));
	expect(alone[0]).toContain("keyword");
	expect(alone[4]).toEqual(["string"]);

	const there = kinds(excerpt(cut(4, 10), 4), FILE);
	expect(there.slice(0, 4)).toEqual([["string"], ["string"], ["string"], []]);
	expect(there[4]).toContain("function");
	expect(there[5]).toEqual(["string"]);
	expect(there[6]).toContain("keyword");
});

test("a question may have changed a line of it", () => {
	const lines = kinds(excerpt(cut(4, 10).replace("clear()", "______()"), 4), FILE);
	expect(lines[0]).toEqual(["string"]);
	expect(lines[6]).toContain("keyword");
});

test("lines that are not in this version of the file are coloured on their own", () => {
	const moved = `"""A note at the top."""\n${FILE}`;
	expect(kinds(excerpt(cut(4, 10), 4), moved)).toEqual(kinds(excerpt(cut(4, 10), 4)));
	expect(kinds(excerpt(cut(8, 10), 80), FILE)).toEqual(kinds(excerpt(cut(8, 10), 80)));
});

test("both sides of a change stand in the place of the change", () => {
	const after = { text: cut(4, 6), startLine: 4 };
	const before = { text: after.text.replace("while a request", "if it has to"), startLine: 9 };
	const diff = <CodeDiff before={before} after={after} path={PATH} language="python" label="Before and after" />;
	expect(kinds(diff).flat()).toContain("keyword");
	expect(kinds(diff, FILE)).toEqual([["string"], ["string"], ["string"], ["string"]]);
});
