import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyseFile, analyseText } from "../shared/codebase/analyse/index.js";
import { describingParagraph, describingParagraphs } from "../shared/codebase/analyse/markdown.js";
import { firstSentence, plainWords } from "../shared/codebase/analyse/source-text.js";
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
    // Tags go. What a reader has to fill in, and the types of a list, only look like tags.
    ["one<br>two <br/> <a href=\"x\">three</a> <i>four</i>", "one two three four"],
    ["an address such as `at://<did>/<rkey>`", "an address such as `at://<did>/<rkey>`"],
    ["run it with <name>, giving Vec<u8> or Map<K, V>", "run it with <name>, giving Vec<u8> or Map<K, V>"],
    ["<Note kind=\"tip\">short</Note> of the <para>rest</para>", "short of the rest"],
    // Links in doc comments: the label, or else the name as code.
    ["all {@link Vet Vet's} and {@link Vet#visits|visits}", "all Vet's and visits"],
    ["read with [Source.select], as [`Source`] says in [Vec::push] and [1.0, 2.0]", "read with `Source.select`, as `Source` says in Vec::push and [1.0, 2.0]"],
    ["see {@link #visits}, {@link Vet#visits(int)} and {@code a < b}", "see `visits`, `Vet.visits(int)` and `a < b`"],
    ["as {@link https://x.org/spec the spec} and {@link https://x.org/a} say", "as the spec and https://x.org/a say"],
  ];
  for (const [written, plain] of cases) expect(plainWords(written)).toBe(plain);
});

test("a first sentence ends where the next one begins, in the author's own way of writing", () => {
  const cases: Array<[string, string]> = [
    ["Reads one row. Then it reads the next.", "Reads one row."],
    ["Works with e.g. rows. It is fast.", "Works with e.g. rows."],
    ["Reads v1.2 files, i.e. old ones, and new ones.", "Reads v1.2 files, i.e. old ones, and new ones."],
    ["Rows are read in turn. e is the last of them.", "Rows are read in turn. e is the last of them."],
    // Whoever starts with a small letter does so in every sentence.
    ["reads one row. then it reads the next.", "reads one row."],
  ];
  for (const [written, first] of cases) expect(firstSentence(written)).toBe(first);
});

test("the motto quoted under a title describes a project; a poem, a note and a saying do not", () => {
  const rest = "\n\nWalks a tree of folders and prints what it finds.\n";
  const cases: Array<[string, string]> = [
    ["> Tiny and elegant walks through a tree of folders", "Tiny and elegant walks through a tree of folders"],
    ["> Tiny and elegant walks\n> through a tree of folders", "Tiny and elegant walks through a tree of folders"],
    ["> The woods are lovely,\n> dark and deep,\n> but I have promises\n> to keep.", "Walks a tree of folders and prints what it finds."],
    ["> Note: this package has moved to another place", "Walks a tree of folders and prints what it finds."],
    ["> [!WARNING]\n> This is not finished in any way", "Walks a tree of folders and prints what it finds."],
    ["> \"Not all those who wander are lost\"", "Walks a tree of folders and prints what it finds."],
  ];
  for (const [quote, says] of cases) expect(describingParagraph(`# walk\n\n${quote}${rest}`)).toBe(says);
});

test("a README is introduced by the sentence that says what the project is", () => {
  const cases: Array<[string, string]> = [
    // The name of a project may also be a word that sends a reader elsewhere.
    ["# Click\n\nClick is a Python package for command line tools.", "Click is a Python package for command line tools."],
    ["# walk\n\nClick the button below to install it.\n\nwalk prints a tree of folders.", "walk prints a tree of folders."],
    ["# walk\n\nMake sure your compiler is new enough.\n\nwalk prints a tree of folders.", "walk prints a tree of folders."],
    // A link broken over two lines is still one link.
    ["# flags\n\nflags reads options the way the [guide for\ncommand lines](https://example.org/guide) asks for.", "flags reads options the way the guide for command lines asks for."],
    ["<p align=\"center\">\n  A small and fast store for state in one file.\n</p>\n\n## Install\n", "A small and fast store for state in one file."],
    ["# Patterns\n\nWelcome to Patterns. `patterns` turns words into rules.", "`patterns` turns words into rules."],
    ["# Patterns\n\nWelcome to Patterns.\n\nThis library turns words into rules.", "This library turns words into rules."],
    // One that leads to a list may say what the thing is before it does.
    ["This directory contains maps drawn from the following sources:\n\n- the coast guard\n", "This directory contains maps drawn from the following sources."],
    ["# Maps\n\nThis directory contains the following maps:\n\n- the coast\n\nEach map shows one hour of the tide.\n", "Each map shows one hour of the tide."],
  ];
  for (const [text, says] of cases) expect(describingParagraph(text)).toBe(says);
});

test("what stands around the introduction of a README is not taken for it", () => {
  const says = "walk prints every folder below the one it is given.";
  const cases: Array<[string, string]> = [
    // News, notices and thanks come and go.
    ["an announcement", `# walk\n\n**We are hiring!** Come and work on trees of folders with us.\n\n${says}`],
    ["a dated update", `# walk\n\nUpdate Nov 2025: walk has moved to a new home with new people.\n\n${says}`],
    ["a meeting", `# walk\n\nJoin our community meeting every first Monday of the month at noon.\n\n${says}`],
    ["a sponsor's table", `# walk\n\n<table>\n  <tr>\n    <td align="center">\n      <a href="https://example.org">\n        Acme makes the best ladders for every kind of tree.\n      </a>\n    </td>\n  </tr>\n</table>\n\n${says}`],
    // The first paragraph under another heading is about something else.
    ["how to install it", `# walk\n\n## Install\n\nDownload the program for your system and put it in your path.\n\n## About\n\n${says}`],
    ["a heading over several lines", `<h1 align="center">\n  <img src="logo.png">\n  walk\n</h1>\n\n${says}`],
  ];
  for (const [what, text] of cases) expect([what, describingParagraph(text, "walk")]).toEqual([what, says]);
});

test("the paragraph that a package's own description repeats is the introduction, wherever it stands", () => {
  const text = "# fetchling\n\n> New documentation is online\n\n## Contents\n\n- Features\n\n## Overview\n\nEverything about it is explained on the pages of the manual.\n\nPromise based client for asking servers from the browser and from node\n";
  expect(describingParagraph(text, "fetchling", "Promise based client for asking servers")).toBe("Promise based client for asking servers from the browser and from node");
  // A README without any such words says nothing, and nothing is made up for it.
  expect(describingParagraphs("# fetchling\n\n## Install\n\nRun the installer that belongs to your system first.\n", "fetchling")).toEqual([]);
});

test("a comment that swears is not quoted to a learner", () => {
  const [symbol] = analyseFile("term.c", "/* Raw mode: 1960 magic shit. */\nint raw(int fd) {\n  return fd;\n}\n").symbols;
  expect(symbol).toMatchObject({ name: "raw" });
  expect(symbol!.doc).toBeUndefined();
  expect(analyseFile("dam.c", "/* Opens the dam and measures the scraps. */\nint dam(int fd) {\n  return fd;\n}\n").symbols[0]!.doc).toBe("Opens the dam and measures the scraps.");
});

test("the header of a file is what it says about the file", () => {
  const summary = (path: string, text: string) => analyseFile(path, text).summary;
  // What a script needs to run, who wrote the types, and what a setting for the compiler is for, are about something else.
  expect(summary("tool.py", "# /// script\n# requires-python = \">=3.12\"\n# dependencies = []\n# ///\nimport sys\n\nprint(sys.argv)\n")).toBeUndefined();
  expect(summary("tool.py", "# /// script\n# requires-python = \">=3.12\"\n# ///\n\"\"\"Prints what it is given.\"\"\"\nimport sys\n")).toBe("Prints what it is given.");
  expect(summary("index.d.ts", "// Type definitions for walk 3.1\n// Original definitions by: Somebody <https://example.org/somebody>\n\nimport { Path } from \"path\";\nexport function walk(path: Path): void;\n")).toBe("Type definitions for walk 3.1");
  const code = "int read_text(const char *text) {\n  return text ? 1 : 0;\n}\n";
  expect(summary("read.c", `/* The compiler warns about this name, which is safe here. */\n#define QUIET 1\n\n${code}`)).toBeUndefined();
  expect(summary("read.c", `/* Reads text into numbers. */\n#include "read.h"\n\n${code}`)).toBe("Reads text into numbers.");
  expect(summary("read.h", "/* Reads text into numbers. */\n#ifndef READ_H\n#define READ_H\nint read_text(const char *text);\n#endif\n")).toBe("Reads text into numbers.");
  expect(summary("read.c", `/*\n * Reads text into numbers.\n */\n#define QUIET 1\n\n${code}`)).toBe("Reads text into numbers.");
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

test("text that opens brackets and never closes them is read in no time", () => {
  const start = performance.now();
  for (const [path, piece] of [["a.sh", "\"$(a "], ["a.sh", "A=\"$(b"], ["a.sh", "a() {\n"], ["a.rb", "\"#{a "], ["a.kt", "\"${a "], ["a.php", "<?php \"{$a "], ["a.rs", "::"], ["a.ts", "`${a "]] as const) analyseText(path, piece.repeat(Math.ceil(150_000 / piece.length)));
  expect(performance.now() - start).toBeLessThan(20_000);
}, 60_000);

test("a word of the language is never taken for the name of what it declares", () => {
  const names = (path: string, text: string) => analyseText(path, text).facts.symbols.map(({ name, kind, parent }) => `${kind} ${parent ? `${parent}.` : ""}${name}`);
  // Lua puts its names in brackets, which keeps a macro of the same name away from them. Redis hands out pointers.
  expect(names("shelf.h", "API void       (shelf_close) (Shelf *s);\nAPI Book *(shelf_take) (Shelf *s, int at);\nAPI long long (*Shelf_Count)(Shelf *s) ATTR;\ntypedef int (*Compare)(int, int);\n")).toEqual(["function shelf_close", "function shelf_take", "variable Shelf_Count", "type Compare"]);
  expect(names("shelf.c", "void (*listen(int event, void (*heard)(int)))(int) {\n  return 0;\n}\nstatic void (*stored)(int) = 0;\nint (count)(int from) { return from; }\nEND_OF_SHELF\n\ntypedef struct {\n  int width;\n} Board;\n")).toEqual(["function listen", "variable stored", "function count", "struct Board"]);
  expect(names("shelf.hpp", "static std::function<void()>   on_full;\nstd::vector<int> widths(int from);\nbool operator<(const Book& a, const Book& b);\nstruct Row { std::function<void()> done; int (*less)(int, int); void sort(); };\n")).toEqual(["variable on_full", "function widths", "function operator<", "struct Row", "method Row.sort"]);
  expect(names("up.php", "<?php\nreturn new class extends Migration\n{\n    public function up(): void\n    {\n    }\n};\n")).toEqual(["method Migration.up"]);
  expect(names("Id.cs", "class Id { public static implicit operator long(Id id) => id.Value; public int Plus(int a) => a; }\n")).toEqual(["class Id", "method Id.operator long", "method Id.Plus"]);
  expect(names("rows.py", "lambda: (x := 1)\nlimit: int = 3\n")).toEqual(["variable limit"]);
});

test("the type of an enum that is only announced is not a variable", () => {
  const names = (text: string) => analyseText("sides.h", text).facts.symbols.map(({ name, kind }) => `${kind} ${name}`);
  expect(names("struct Row;\nenum Side : int;   // left or right\nenum class Mode : unsigned char;\nenum Way : std::uint8_t\n{\n  Up,\n  Down,\n};\nextern int width;\nstatic int height = 3;\n")).toEqual(["enum Way", "variable height"]);
});

test("a Ruby class whose name is not finished yet keeps the part that is there", () => {
  const names = (text: string) => analyseText("a.rb", text).facts.symbols.map(({ name }) => name);
  expect([names("class Shelf::"), names("class ::Shelf::Book < Paper\nend\n"), names("module ::\nend\n")]).toEqual([["Shelf"], ["Book"], []]);
});

test("a script is asked which others it starts, by their path or by how their names begin", () => {
  const started = (...lines: string[]) => analyseText("run.sh", lines.join("\n")).facts.imports.map(({ specifier, runs }) => `${runs ? "starts" : "reads"} ${specifier}`);
  expect(started('. "$here/lib/log.sh"', 'folder=$("$here/where")', 'python3 -u "$here/tools/count.py" | sort', "if ! ./check.sh; then sh \"$(dirname \"$0\")/mend.sh\"; fi", 'exec env A="$A" B="${B:-1}" "$ROOT/libexec/walk" "$@"')).toEqual([
    "reads lib/log.sh", "starts where", "starts tools/count.py", "starts ./check.sh", "starts mend.sh", "starts libexec/walk",
  ]);
  expect(started('case "$1" in', '  start) ./bin/start-all.sh ;;', '  "stop" | halt) "$here/bin/stop" now;;', "  (*) echo no; ./help;; esac", "echo $(sort a) ./not/this")).toEqual(["starts ./bin/start-all.sh", "starts bin/stop", "starts ./help"]);
  // One of several, chosen when it runs.
  expect(started('command="$here/walk-$1"', '"$command" "$@"', '"$here/_walk_$2"', 'file="report-$day"', 'cat "$file"')).toEqual(["starts walk-*", "starts _walk_*"]);
  // What is only talked about, belongs to the system or is no command is not started.
  expect(started("# ./later.sh does the rest", 'echo "then run ./later.sh; or tools/other.sh"', "/usr/bin/env true", "cp a/b.sh c/d.sh", "name=${path/old/new}")).toEqual([]);
});

test("of two ways to begin a C program, the one that is not for Windows is read", () => {
  const program = (first: string, second: string) => analyseText("main.c", `static int count(int a) {\n  return a;\n}\n\n#ifdef WIN32\n${first}\n#else\n${second}\n#endif\n  return count(argc);\n}\n`).facts;
  const facts = program("int umain(int argc, char *argv[]);\n\nint wmain(int argc, wchar_t *wargv[]) {\n  int code = umain(argc, 0);\n  return code;\n}\n\nint umain(int argc, char *argv[]) {", "int main(int argc, char *argv[]) {");
  expect(facts.mainLine).toBe(15);
  expect(facts.symbols.map(({ name }) => name)).toEqual(["count", "main"]);
});

test("a script without an extension is read by its first line", () => {
  expect(analyseFile("bin/run", "#!/usr/bin/env python3\ndef go():\n    pass\n")).toMatchObject({ language: "python", symbols: [{ name: "go", line: 2, endLine: 3 }] });
  expect(analyseFile("bin/run", "#!/bin/sh\ngo() {\n  :\n}\n")).toMatchObject({ language: "shell", symbols: [{ name: "go", line: 2, endLine: 4 }] });
  expect(analyseFile("bin/run", "go() {\n}\n")).toMatchObject({ language: null, lines: 2, code: 2, symbols: [] });
});

test("languages without an analyser still get line counts", () => {
  expect(analyseFile("schema.sql", "-- users\ncreate table users (\n  id int -- key\n);\n\n")).toEqual({ language: "sql", lines: 5, code: 3, comments: 1, complexity: 1, symbols: [] });
});
