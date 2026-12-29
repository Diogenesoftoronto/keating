/**
 * A small but complete project, as the files of two commits. The index, tour,
 * question and change tests all read it, so it has what they look for: a
 * command, a library entry, a chain of calls, a file many others need, tests,
 * settings, documents, and code with conditions and limits worth asking about.
 */
export const NOTES: Readonly<Record<string, string>> = {
  "README.md": [
    "# Jotter", "", "[![build](https://example.org/badge.svg)](https://example.org)", "",
    "Jotter keeps short notes in one file and finds them again by word.", "",
    "## Layout", "", "- `src/store/` keeps notes on disk and in memory.", "- `src/search/` finds notes by the words in them.", "",
  ].join("\n"),
  "LICENSE": [
    "MIT License", "", "Copyright (c) 2026 The Jotter authors", "",
    "Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the \"Software\"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:", "",
    "The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.", "",
    "THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.", "",
  ].join("\n"),
  "package.json": `{
  "name": "jotter",
  "description": "Short notes, kept in one file and found again by word",
  "main": "src/index.ts",
  "bin": { "jot": "src/cli.ts" },
  "dependencies": { "yaml": "^2.0.0" }
}
`,
  "tsconfig.json": `{ "compilerOptions": { "strict": true } }\n`,
  "docs/format.md": "# File format\n\nOne note per paragraph. A line that starts with `#` holds its tags.\n",
  "src/index.ts": `/** What programs that use Jotter as a library can reach. */
export { Notebook } from "./notebook.js";
export type { Note } from "./types.js";
`,
  "src/types.ts": `/** One note as it is kept in memory. */
export interface Note {
  id: number;
  text: string;
  tags: string[];
  /** Milliseconds since 1970. */
  created: number;
}

/** Longest text a note may have. */
export const MAX_LENGTH = 2000;
`,
  "src/cli.ts": `#!/usr/bin/env node
import { readOptions } from "./options.js";
import { Notebook } from "./notebook.js";
import { formatNote } from "./format.js";

/** Run one command and return the exit code. */
export async function main(args: string[]): Promise<number> {
  const options = readOptions(args);
  const notebook = await Notebook.open(options.file);
  if (options.command === "add") {
    const note = notebook.add(options.words.join(" "));
    await notebook.save();
    console.log(formatNote(note, options.width));
    return 0;
  }
  const found = notebook.find(options.words.join(" "), options.limit);
  for (const note of found) console.log(formatNote(note, options.width));
  return found.length > 0 ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
`,
  "src/options.ts": `/** What the command line asked for. */
export interface Options {
  command: "add" | "find";
  words: string[];
  file: string;
  width: number;
  limit: number;
}

const DEFAULT_WIDTH = 80;
const DEFAULT_LIMIT = 10;

/** Read the command line, falling back to sensible defaults. */
export function readOptions(args: string[]): Options {
  const [command = "find", ...rest] = args;
  const words: string[] = [];
  let file = "notes.txt";
  let width = DEFAULT_WIDTH;
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at]!;
    if (word === "--file" && at + 1 < rest.length) {
      file = rest[at + 1]!;
      at += 1;
    } else if (word === "--width" && at + 1 < rest.length) {
      width = Number(rest[at + 1]);
      at += 1;
    } else {
      words.push(word);
    }
  }
  return { command: command === "add" ? "add" : "find", words, file, width, limit: DEFAULT_LIMIT };
}
`,
  "src/notebook.ts": `import { readNotes, writeNotes } from "./store/file.js";
import { WordIndex } from "./search/word-index.js";
import { rankNotes } from "./search/rank.js";
import { splitWords } from "./search/words.js";
import { MAX_LENGTH, type Note } from "./types.js";

/** The notes of one file, with an index that is kept up to date as notes are added. */
export class Notebook {
  private readonly index = new WordIndex();

  private constructor(private readonly file: string, private readonly notes: Note[]) {
    for (const note of notes) this.index.insert(note);
  }

  /** Read a notes file, or start an empty notebook when there is none. */
  static async open(file: string): Promise<Notebook> {
    return new Notebook(file, await readNotes(file));
  }

  /** Add a note and make it findable at once. */
  add(text: string): Note {
    if (text.length > MAX_LENGTH) throw new Error("This note is too long.");
    const note: Note = { id: this.notes.length + 1, text, tags: tagsOf(text), created: Date.now() };
    this.notes.push(note);
    this.index.insert(note);
    return note;
  }

  /** The best matches for a query, best first. */
  find(query: string, limit: number): Note[] {
    const words = splitWords(query);
    if (words.length === 0) return this.notes.slice(-limit);
    const candidates = this.index.lookUp(words);
    return rankNotes(candidates, words).slice(0, limit);
  }

  /** Write every note back to the file. */
  async save(): Promise<void> {
    await writeNotes(this.file, this.notes);
  }
}

/** Words that start with a hash sign, without it. */
function tagsOf(text: string): string[] {
  return text.split(" ").filter((word) => word.startsWith("#") && word.length > 1).map((word) => word.slice(1));
}
`,
  "src/format.ts": `import type { Note } from "./types.js";

/** Fold a note to the width of the terminal, with its number in front. */
export function formatNote(note: Note, width: number): string {
  const label = String(note.id).padStart(4) + "  ";
  const room = width - label.length;
  const lines: string[] = [];
  let line = "";
  for (const word of note.text.split(" ")) {
    if (line.length + word.length + 1 > room && line !== "") {
      lines.push(line);
      line = "";
    }
    line = line === "" ? word : line + " " + word;
  }
  if (line !== "") lines.push(line);
  return label + lines.join("\\n" + " ".repeat(label.length));
}
`,
  "src/search/words.ts": `/** Words too common to help a search. */
const STOP_WORDS = new Set(["a", "an", "and", "of", "the", "to"]);
const SHORTEST = 2;

/** Split text into the lower-case words worth indexing. */
export function splitWords(text: string): string[] {
  const words = text.toLowerCase().match(/[\\p{L}\\p{N}]+/gu) ?? [];
  return words.filter((word) => word.length >= SHORTEST && !STOP_WORDS.has(word));
}
`,
  "src/search/word-index.ts": `import type { Note } from "../types.js";
import { splitWords } from "./words.js";

/** Which notes hold which word. */
export class WordIndex {
  private readonly byWord = new Map<string, Set<Note>>();

  /** Record every word of a note. */
  insert(note: Note): void {
    for (const word of splitWords(note.text)) {
      const holders = this.byWord.get(word);
      if (holders) holders.add(note);
      else this.byWord.set(word, new Set([note]));
    }
  }

  /** Every note that holds at least one of the words. */
  lookUp(words: string[]): Note[] {
    const found = new Set<Note>();
    for (const word of words) {
      for (const note of this.byWord.get(word) ?? []) found.add(note);
    }
    return [...found];
  }
}
`,
  "src/search/rank.ts": `import type { Note } from "../types.js";
import { splitWords } from "./words.js";

const DAY = 24 * 60 * 60 * 1000;

/** How well one note answers a query: matching words first, then age. */
export function scoreNote(note: Note, query: string[], now: number): number {
  const words = new Set(splitWords(note.text));
  let hits = 0;
  for (const word of query) {
    if (words.has(word)) hits += 1;
  }
  const age = (now - note.created) / DAY;
  return hits * 10 - Math.min(age, 9);
}

/** Notes with the best match first. */
export function rankNotes(notes: Note[], query: string[], now = Date.now()): Note[] {
  return [...notes].sort((a, b) => scoreNote(b, query, now) - scoreNote(a, query, now) || a.id - b.id);
}
`,
  "src/store/file.ts": `import { readFile, rename, writeFile } from "node:fs/promises";
import type { Note } from "../types.js";
import { parseNotes, serialiseNotes } from "./format.js";

/** Read all notes, or none when the file does not exist yet. */
export async function readNotes(path: string): Promise<Note[]> {
  try {
    return parseNotes(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return [];
    throw error;
  }
}

/** Replace the file in one step, so that a crash never leaves half of it. */
export async function writeNotes(path: string, notes: Note[]): Promise<void> {
  const draft = path + ".new";
  await writeFile(draft, serialiseNotes(notes));
  await rename(draft, path);
}
`,
  "src/store/format.ts": `import { parse, stringify } from "yaml";
import type { Note } from "../types.js";

/** Turn the text of a notes file into notes, skipping damaged entries. */
export function parseNotes(text: string): Note[] {
  const entries: unknown = parse(text);
  if (!Array.isArray(entries)) return [];
  return entries.filter(isNote);
}

/** The opposite of \`parseNotes\`. */
export function serialiseNotes(notes: Note[]): string {
  return stringify(notes);
}

function isNote(value: unknown): value is Note {
  const note = value as Note | null;
  return typeof note === "object" && note !== null && typeof note.id === "number" && typeof note.text === "string";
}
`,
  "test/rank.test.ts": `import { rankNotes, scoreNote } from "../src/search/rank.js";

const note = (id: number, text: string) => ({ id, text, tags: [], created: 0 });

test("more matching words win", () => {
  const [first] = rankNotes([note(1, "red apple"), note(2, "red apple pie")], ["apple", "pie"], 0);
  expect(first!.id).toBe(2);
  expect(scoreNote(note(1, "pear"), ["apple"], 0)).toBe(0);
});
`,
  "test/words.test.ts": `import { splitWords } from "../src/search/words.js";

test("drops short and common words", () => {
  expect(splitWords("The cat and a dog")).toEqual(["cat", "dog"]);
});
`,
  "test/notebook.test.ts": `import { Notebook } from "../src/index.js";

test("finds a note right after adding it", async () => {
  const notebook = await Notebook.open("missing.txt");
  notebook.add("Buy apples #shop");
  expect(notebook.find("apples", 5)).toHaveLength(1);
});
`,
};

/**
 * The next version: searching now takes a minimum score and tags count double,
 * folding moved to its own module, the stop words went away, and the command
 * can list everything.
 */
export const NOTES_NEXT: Readonly<Record<string, string>> = (() => {
  const { "src/format.ts": format, ...rest } = NOTES;
  const swap = (path: string, ...pairs: Array<[string, string]>): string => pairs.reduce((text, [from, to]) => {
    if (!text.includes(from)) throw new Error(`${path} does not hold ${from}`);
    return text.replace(from, to);
  }, NOTES[path]!);
  return {
    ...rest,
    "src/terminal/format.ts": format!.replace("./types.js", "../types.js"),
    "src/terminal/list.ts": `import type { Note } from "../types.js";
import { formatNote } from "./format.js";

/** Every note, oldest first, with an empty line between them. */
export function listNotes(notes: Note[], width: number): string {
  return notes.map((note) => formatNote(note, width)).join("\\n\\n");
}
`,
    "src/cli.ts": swap("src/cli.ts",
      [`import { formatNote } from "./format.js";`, `import { formatNote } from "./terminal/format.js";\nimport { listNotes } from "./terminal/list.js";`],
      [`  const found = notebook.find(`, `  if (options.command === "list") {\n    console.log(listNotes(notebook.all(), options.width));\n    return 0;\n  }\n  const found = notebook.find(`]),
    "src/options.ts": swap("src/options.ts",
      [`command: "add" | "find";`, `command: "add" | "find" | "list";`],
      [`command: command === "add" ? "add" : "find"`, `command: command === "add" || command === "list" ? command : "find"`]),
    "src/notebook.ts": swap("src/notebook.ts",
      [`  /** Write every note back to the file. */`, `  /** Every note in the order it was added. */\n  all(): Note[] {\n    return [...this.notes];\n  }\n\n  /** Write every note back to the file. */`]),
    "src/search/rank.ts": swap("src/search/rank.ts",
      [`export function rankNotes(notes: Note[], query: string[], now = Date.now()): Note[] {`, `export function rankNotes(notes: Note[], query: string[], least = 1, now = Date.now()): Note[] {`],
      [`  return [...notes].sort(`, `  return notes.filter((note) => scoreNote(note, query, now) >= least).sort(`],
      [`    if (words.has(word)) hits += 1;`, `    if (words.has(word)) hits += note.tags.includes(word) ? 2 : 1;`]),
    "src/search/words.ts": `const SHORTEST = 2;

/** Split text into the lower-case words worth indexing. */
export function splitWords(text: string): string[] {
  const words = text.toLowerCase().match(/[\\p{L}\\p{N}]+/gu) ?? [];
  return words.filter((word) => word.length >= SHORTEST);
}
`,
    "test/words.test.ts": swap("test/words.test.ts", [`toEqual(["cat", "dog"])`, `toEqual(["the", "cat", "and", "dog"])`]),
    "test/rank.test.ts": swap("test/rank.test.ts", [`["apple", "pie"], 0);`, `["apple", "pie"], 1, 0);`]),
  };
})();
