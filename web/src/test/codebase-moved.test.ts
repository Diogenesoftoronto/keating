import { expect, test } from "bun:test";
import { findAgain, placeNow } from "../keating/codebase/moved";
import { arriveAt, earlierCommit } from "../keating/codebase/stays";
import { createPassageQuote } from "../../../shared/passage-quote";
import { excerpt, TEXTS } from "./fixtures/codebase";

const PATH = "src/config/load.ts";
const lines = { path: PATH, startLine: 6, endLine: 9, code: excerpt(PATH, 6, 9) };
const texts = (text: string) => ({ read: async () => text });

test("lines of an earlier commit are found where they are now", async () => {
	const moved = `// one\n// two\n${TEXTS[PATH]}`;
	expect(findAgain(TEXTS[PATH]!, lines)).toEqual({ startLine: 6, endLine: 9 });
	expect(await placeNow(texts(moved), lines)).toEqual({ path: PATH, startLine: 8, endLine: 11 });
	// A quote holds the same words on one line.
	const { quote } = createPassageQuote({ source: { kind: "document", id: "code:x" }, exact: lines.code })!;
	expect(findAgain(moved, { ...lines, code: quote.exact })).toEqual({ startLine: 8, endLine: 11 });
});

test("code that changed or went leads to its file and marks nothing", async () => {
	expect(await placeNow(texts(TEXTS[PATH]!.replace("utf8", "ascii")), lines)).toEqual({ path: PATH });
	expect(await placeNow({ read: async () => { throw new Error("offline"); } }, lines)).toEqual({ path: PATH });
	expect(findAgain("\n\n", { ...lines, code: "" })).toBeUndefined();
});

test("of code that is there more than once, the nearest is meant", () => {
	const text = ["}", "a()", "}", "b()", "}"].join("\n");
	expect(findAgain(text, { path: PATH, startLine: 4, endLine: 4, code: "}" })).toEqual({ startLine: 3, endLine: 3 });
	expect(findAgain(text, { path: PATH, startLine: 9, endLine: 9, code: "}" })).toEqual({ startLine: 5, endLine: 5 });
});

test("a conversation remembers which commit it stood at when", () => {
	const kept = new Map<string, string>();
	const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
	expect(arriveAt("codebase:a", "one", 10, storage)).toEqual([{ sha: "one", from: 10 }]);
	expect(arriveAt("codebase:a", "one", 20, storage)).toHaveLength(1);
	const stays = arriveAt("codebase:a", "two", 30, storage);
	expect([5, 15, 30, 99, undefined].map((at) => earlierCommit(stays, at))).toEqual([undefined, "one", undefined, undefined, undefined]);
	expect(arriveAt("codebase:b", "two", 30, storage)).toHaveLength(1);
	kept.set("keating:codebase-stays:codebase:a", "{broken");
	expect(arriveAt("codebase:a", "two", 40, storage)).toEqual([{ sha: "two", from: 40 }]);
});
