import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyseFile, analyseText } from "../shared/codebase/analyse/index.js";
import { plainWords } from "../shared/codebase/analyse/source-text.js";
import { ANALYSED_LANGUAGES } from "../shared/codebase/classify.js";

const LANGUAGES = join(import.meta.dir, "fixtures/codebase/languages");

/** One line per fact, so a changed outline reads as a diff. */
function outline(path: string, text: string): string {
  const { language, lines, code, comments, complexity, facts } = analyseText(path, text);
  const names = (list: Array<{ name: string; local: string }>) => list.map(({ name, local }) => name === local ? name : `${name} as ${local}`).join(", ");
  return [
    `${language}: ${lines} lines, ${code} code, ${comments} comment, complexity ${complexity}`,
    ...(facts.summary ? [`summary: ${facts.summary}`] : []),
    ...(facts.package ? [`package: ${facts.package}`] : []),
    ...(facts.mainLine ? [`main: line ${facts.mainLine}`] : []),
    ...facts.imports.map((item) => `import ${item.line} ${item.form}${item.reexport ? " re-export" : ""} ${item.specifier}${item.names.length ? ` { ${names(item.names)} }` : ""}`),
    ...facts.symbols.map((item) => `${item.line}-${item.endLine} ${item.exported ? "+" : "-"} ${item.kind} ${item.parent ? `${item.parent}.` : ""}${item.name}${item.signature ? ` | ${item.signature}` : ""}${item.doc ? ` // ${item.doc}` : ""}`),
  ].join("\n") + "\n";
}

test("prose keeps its code spans and loses all other mark-up", () => {
  const cases: Array<[string, string]> = [
    ["it replaces our *voice* with a **much** better one", "it replaces our voice with a much better one"],
    ["Hono - _means flame in Japanese_ - is ~~slow~~ ***fast***", "Hono - means flame in Japanese - is slow fast"],
    ["takes *args, **kwargs, `a *b* _c_` and __init__", "takes *args, **kwargs, `a *b* _c_` and __init__"],
    ["`HL_*` defines, 2 * 3 * 4 and snake_case_name", "`HL_*` defines, 2 * 3 * 4 and snake_case_name"],
    ["[**Read** me](https://x.org/a_b_c) or ![logo](a.png)<b>this</b> [*guide*][g].", "Read me or this guide."],
  ];
  for (const [written, plain] of cases) expect(plainWords(written)).toBe(plain);
});

describe("outlines of awkward code in each language", () => {
  // Each fixture packs keywords and brackets into strings, comments, templates and heredocs, next to
  // decorators, generics and multi-line signatures. Set UPDATE_OUTLINES=1 to rewrite, then read the diff.
  for (const name of readdirSync(LANGUAGES).filter((file) => file.endsWith(".txt") && !file.endsWith(".outline.txt")).sort()) {
    const path = name.replace(/\.txt$/, "");
    test(path, () => {
      const golden = join(LANGUAGES, `${path}.outline.txt`);
      const found = outline(path, readFileSync(join(LANGUAGES, name), "utf8"));
      if (process.env.UPDATE_OUTLINES) writeFileSync(golden, found);
      expect(found).toBe(readFileSync(golden, "utf8"));
    });
  }
});

const EXTENSIONS: Record<typeof ANALYSED_LANGUAGES[number], string> = {
  typescript: "tsx", javascript: "js", vue: "vue", svelte: "svelte", astro: "astro", python: "py", go: "go", rust: "rs", java: "java", kotlin: "kt",
  c: "c", cpp: "cc", csharp: "cs", ruby: "rb", php: "php", swift: "swift", shell: "sh", markdown: "md",
};
const FRAGMENTS = [
  "class A", "class A {", "function f(", "def f(self):", "fn f<'a>(", "func (s *S) M(", "export default ", "import x from './y'", "from . import a", "use crate::a::{b, c};", "#include \"a.h\"",
  "{", "}", "(", ")", "[", "]", "<", ">", "\"", "'", "`", "\"\"\"", "/*", "*/", "//", "#", "<<EOF", "EOF", "${", "#{", "\\", "=>", "->", "=", ";", ",", ":", "::", "@decorated", "<script>", "</script>", "<?php", "?>",
  "\n", "\n\n", "  ", "\t", "end", "if x", "private", "public static", "const X", "type T", "---", "# Title", "```", "0", "é", "\u{1f600}", "\r\n",
];

describe("any text at all", () => {
  for (const [language, extension] of Object.entries(EXTENSIONS)) {
    test(`${language} outlines stay inside the file and never throw`, () => {
      fc.assert(fc.property(fc.array(fc.oneof(fc.constantFrom(...FRAGMENTS), fc.string({ maxLength: 6 })), { maxLength: 60 }), (parts) => {
        const text = parts.join("");
        const found = analyseFile(`a.${extension}`, text);
        expect(found.code + found.comments).toBeLessThanOrEqual(found.lines);
        for (const symbol of found.symbols) {
          expect(symbol.name).not.toBe("");
          expect(symbol.line).toBeGreaterThanOrEqual(1);
          expect(symbol.endLine).toBeGreaterThanOrEqual(symbol.line);
          expect(symbol.endLine).toBeLessThanOrEqual(found.lines);
          expect((symbol.signature ?? "").length).toBeLessThanOrEqual(160);
          expect((symbol.doc ?? "").length).toBeLessThanOrEqual(160);
        }
        expect(analyseFile(`a.${extension}`, text)).toEqual(found);
      }), { numRuns: 150 });
    });
  }
});

test("code nested far deeper than anyone writes is outlined without exhausting the stack", () => {
  for (const extension of Object.values(EXTENSIONS)) {
    for (const opening of ["class A { ", "mod a { ", "namespace a { ", "function f() { ", "use a::{", "(", "<", "`${", "\"${", "#{"]) {
      expect(analyseFile(`a.${extension}`, opening.repeat(4000)).lines).toBe(1);
    }
  }
}, 120_000);

test("a script without an extension is read by its first line", () => {
  expect(analyseFile("bin/run", "#!/usr/bin/env python3\ndef go():\n    pass\n")).toMatchObject({ language: "python", symbols: [{ name: "go", line: 2, endLine: 3 }] });
  expect(analyseFile("bin/run", "#!/bin/sh\ngo() {\n  :\n}\n")).toMatchObject({ language: "shell", symbols: [{ name: "go", line: 2, endLine: 4 }] });
  expect(analyseFile("bin/run", "go() {\n}\n")).toMatchObject({ language: null, lines: 2, code: 2, symbols: [] });
});

test("languages without an analyser still get line counts", () => {
  expect(analyseFile("schema.sql", "-- users\ncreate table users (\n  id int -- key\n);\n\n")).toEqual({ language: "sql", lines: 5, code: 3, comments: 1, complexity: 1, symbols: [] });
});
