/**
 * Finds the places in a repository that a few words, a name or a piece of code point at. Words are
 * compared the way code writes them (`rateLimit`, `RATE_LIMIT` and "rate limits" are the same two),
 * and each place is weighed by BM25 over its name, comment, head, path and the lines that match best.
 * Nothing is learnt or stored: the same index, texts and query always give the same list.
 */
import { homeOf, isExamplePath } from "./classify.js";
import { normaliseNewlines } from "./hash.js";
import { lineAt } from "./lex.js";
import { fullName } from "./project.js";
import type { CodebaseIndex, FileTexts, IndexedFile, IndexedSymbol, SearchResult } from "./types.js";

export interface SearchOptions {
  /** Texts of the indexed files, as many as are at hand. Without them only names, comments, heads and paths are searched. */
  files?: FileTexts;
  /** Most results to return; 20 when absent. */
  limit?: number;
}

// ---- Words ----

/** What a character is to the words around it. */
const NONE = 0, SMALL = 1, CAPITAL = 2, DIGIT = 3, UNSPACED = 4;
function kindAt(text: string, at: number): number {
  const code = text.charCodeAt(at);
  if (code < 128) return code >= 97 && code <= 122 ? SMALL : code >= 65 && code <= 90 ? CAPITAL : code >= 48 && code <= 57 ? DIGIT : NONE;
  if (!(code >= 128)) return NONE;
  // Chinese, Japanese and Korean text has no spaces to go by, so each character stands for itself.
  if (code >= 0x2e80 && code < 0xd800) return /[\p{L}\p{N}]/u.test(text[at]!) ? UNSPACED : NONE;
  return /\p{Lu}/u.test(text[at]!) ? CAPITAL : /[\p{L}\p{M}\p{N}]/u.test(text[at]!) ? SMALL : NONE;
}

/** Whether a word ends, or a new one begins, before an offset: `parse|Json`, `HTTP|Server`, `base64|url`, `max|_|size`. */
function breaks(text: string, at: number): boolean {
  const before = kindAt(text, at - 1), here = kindAt(text, at);
  if (!before || !here || before === UNSPACED || here === UNSPACED) return true;
  return here === CAPITAL ? before !== CAPITAL || kindAt(text, at + 1) === SMALL : before === DIGIT && here === SMALL;
}
function wordEnd(text: string, from: number): number {
  let end = from;
  while (!breaks(text, end)) end += 1;
  return end;
}
function wordsIn(text: string): string[] {
  const words: string[] = [];
  for (let at = 0; at < text.length;) {
    const end = kindAt(text, at) ? wordEnd(text, at + 1) : at + 1;
    if (kindAt(text, at)) words.push(lowered(text.slice(at, end)));
    at = end;
  }
  return words;
}

/** Lower case at the same offsets: a letter that would become two is left as it is. */
function lowered(text: string): string {
  const small = text.toLowerCase();
  return small.length === text.length ? small : Array.from(text, (letter) => { const one = letter.toLowerCase(); return one.length === letter.length ? one : letter; }).join("");
}

/** A word without its ending: "parser", "parsing" and "parsed" give "pars", "query" and "queries" give "queri". */
function stemOf(word: string): string {
  let stem = word.replace(/(?<=\w\w(?:[sxz]|[cs]h))es$|(?<=\w\w[^\Ws])s$/, "");
  for (let round = 0; round < 2; round += 1) {
    const bare = stem.replace(/(?<=\w{3})(?:ation|at(?:e|ed|ing|or)|ing|ion|er|(?<=[st])or|ed)$/, "");
    stem = bare === stem ? stem : bare.replace(/(?<=\w\w)([bdgmnpr])\1$|(?<=\w{3})tt$/, (_, letter?: string) => letter ?? "t");
  }
  return stem.replace(/(?<=\w{3})e$/, "").replace(/(?<=\w[^aeiou\W])y$/, "i");
}
/** Whether two words of one stem belong together. "not" and "note" do not: an "e" is no ending. */
function isSameWord(a: string, b: string, stem: string): boolean {
  const isLess = (one: string, other: string) => one === stem && (other === `${stem}e` || (other === `${stem}es` && !/(?:[sxz]|[cs]h)$/.test(stem)));
  return !isLess(a, b) && !isLess(b, a);
}

/** Words that code shortens. Learners ask in whole words. */
const SHORTENED = [
  "application app", "argument arg", "asynchronous async", "attribute attr", "authentication authenticate authorization authorize auth", "button btn",
  "callback cb", "character char", "command cmd", "configuration configure config conf cfg", "connection conn", "context ctx", "database db", "destination dest dst",
  "development dev", "directory folder dir", "documentation document doc", "element elem el", "environment env", "error exception err", "expression expr",
  "function func fn", "identifier id", "image img", "implementation implement impl", "initialization initialize initialise init", "length len", "library lib",
  "maximum max", "message msg", "minimum min", "number num", "object obj", "package pkg", "parameter param", "password passwd pwd", "pointer ptr", "position pos",
  "previous prev", "process proc", "production prod", "property prop", "reference ref", "repository repo", "request req", "response resp res", "source src",
  "specification spec", "statement stmt", "string str", "synchronize synchronise sync", "temporary temp tmp", "utility util", "value val", "variable var",
].map((row) => row.split(" "));
const FAMILIES: ReadonlyMap<string, readonly string[]> = new Map(SHORTENED.flatMap((family) => family.map((word) => [stemOf(word), family] as const)));

/** Words of a question that say nothing about the code it asks for. */
const PUT_ASIDE = new Set(("a about all an and any are as at be been being but by can code could did do does done for from had has have how i if in into is it its located me my of on or our please "
  + "should show so some such tell that the their them then there these they this those to used uses using was we were what when where whether which who why will with work works would you your happen happens implemented defined").split(" "));

interface Word {
  text: string;
  /** Beginnings under which a form of the word can stand in a text. */
  roots: readonly string[];
  /** How well a word of the code answers this one, for every word met so far. */
  worths: Map<string, number>;
}

function sharedLength(a: string, b: string): number {
  let length = 0;
  while (length < a.length && a[length] === b[length]) length += 1;
  return length;
}

function wordOf(text: string): Word {
  const rootOf = (word: string) => word.slice(0, Math.max(1, Math.min(4, sharedLength(word, stemOf(word)))));
  const roots = [text, ...FAMILIES.get(stemOf(text)) ?? []].map(rootOf);
  return { text, roots: [...new Set(roots)].filter((root) => !roots.some((other) => other !== root && root.startsWith(other))), worths: new Map([[text, 1]]) };
}

function worthOf(asked: Word, word: string): number {
  const known = asked.worths.get(word);
  if (known !== undefined) return known;
  const [stem, wanted] = [stemOf(word), stemOf(asked.text)];
  const shorter = Math.min(stem.length, wanted.length);
  const family = FAMILIES.get(wanted);
  const worth = stem === wanted && isSameWord(word, asked.text, stem) ? 0.85
    : family && family === FAMILIES.get(stem) ? 0.6
    : word.startsWith(asked.text) && asked.text.length > 2 ? asked.text.length > 3 ? 0.4 : 0.2
    : shorter > 3 && stem.slice(0, shorter) === wanted.slice(0, shorter) ? 0.35 : 0;
  asked.worths.set(word, worth);
  return worth;
}

// ---- The question ----

/** Its terms are, in this order: each word, each two words that follow one another, and the whole question. */
interface Query {
  words: readonly Word[];
  /** Words that stand side by side in the question. In code they may have changed places: "template rendering" is `render_template`. */
  pairs: ReadonlyArray<readonly [number, number]>;
  /** The question as it was typed, in small letters. */
  whole: string;
  /** Names in the question: what it asks for, inside what, and whether it reads as a name rather than a plain word. */
  names: ReadonlyArray<{ name: string; parent: string | null; path: string; isName: boolean; words: readonly number[] }>;
}

const MOST_WORDS = 24;

function readQuery(query: string): Query | null {
  const typed = query.replace(/\s+/g, " ").replace(/(?<=\p{L})['’]s(?= |$)/gu, "").trim().slice(0, 500);
  if (!typed) return null;
  const tokens = typed.split(" ").map((token) => ({ token, words: wordsIn(token) })).filter(({ words }) => words.length);
  const telling = tokens.filter(({ words }) => words.length > 1 || !PUT_ASIDE.has(words[0]!));
  const kept = telling.length ? telling : tokens;
  const order = kept.flatMap(({ words }) => words).slice(0, MOST_WORDS);
  const texts = [...new Set(order)];
  const pairs = new Map(order.slice(1).map((word, at) => [`${order[at]} ${word}`, [texts.indexOf(order[at]!), texts.indexOf(word)] as const]));
  return {
    words: texts.map(wordOf),
    pairs: [...pairs.values()],
    whole: lowered(typed),
    names: kept.map(({ token, words }) => {
      const path = token.replace(/^[^\p{L}\p{N}_$@.~]+|[^\p{L}\p{N}_$!?]+$/gu, "").replace(/^\.\//, "");
      const parts = path.split(/\.|::|#|->|\//);
      return { name: parts.pop()!, parent: parts.pop() ?? null, path, isName: kept.length === 1 || words.length > 1 || /\p{Lu}/u.test(token.slice(1)), words: [...new Set(words)].map((word) => texts.indexOf(word)).filter((at) => at >= 0) };
    }),
  };
}

interface Hit {
  term: number;
  worth: number;
  at: number;
  end: number;
  /** Set where the text declares the very name that was asked for. */
  declares?: true;
}

const termsOf = ({ words, pairs }: Query): number => words.length + pairs.length + 1;
/** What stands before a name on the line that declares it; an indented `const` is some function's own business. */
const DECLARES = /(?:^|\s)(?:function|class|interface|type|enum|struct|trait|protocol|extension|record|module|namespace|object|defp?|func?|fun|macro_rules!|#define)\s*[*&]?\s*$|^(?:\w+\s+)*(?:const|let|var|val|static)\s+$/;

/** Every place in a text where a term of the question stands, in order. */
function hitsIn(text: string, { words, pairs, whole }: Query): Hit[] {
  const small = lowered(text);
  const hits: Hit[] = [];
  words.forEach((word, term) => {
    for (const root of word.roots) for (let at = small.indexOf(root); at >= 0; at = small.indexOf(root, at + 1)) {
      if (!breaks(text, at)) continue;
      const end = wordEnd(text, at + (small.startsWith(word.text, at) ? word.text.length : root.length));
      const worth = worthOf(word, small.slice(at, end));
      if (worth) hits.push({ term, worth, at, end });
    }
  });
  // "file name" is `filename` to many a programmer.
  for (const [left, right] of pairs) {
    const joined = words[left]!.text + words[right]!.text;
    for (let at = small.indexOf(joined); at >= 0; at = small.indexOf(joined, at + 1)) {
      const end = at + joined.length;
      if (breaks(text, at) && wordEnd(text, at + 1) >= end) hits.push({ term: left, worth: 0.9, at, end }, { term: right, worth: 0.9, at: end, end });
    }
  }
  const inOrder = (a: Hit, b: Hit) => a.at - b.at || a.term - b.term;
  if (words.length > 1) hits.sort(inOrder);
  if (pairs.length) for (let first = 0, count = hits.length; first < count; first += 1) {
    const { term, worth, at, end } = hits[first]!;
    for (let next = first + 1; next < count && hits[next]!.at <= end + 2; next += 1) {
      const other = hits[next]!;
      const pair = other.at < end ? -1 : pairs.findIndex(([left, right]) => left === term ? right === other.term : right === term && left === other.term);
      if (pair >= 0) hits.push({ term: words.length + pair, worth: Math.min(worth, other.worth), at, end: other.end });
    }
  }
  for (let at = small.indexOf(whole); at >= 0; at = small.indexOf(whole, at + whole.length)) {
    const end = at + whole.length;
    if (!breaks(text, at) || !breaks(text, end)) continue;
    const isPart = /[\w$]/.test(text[end] ?? "") || /[\w$]/.test(text[at - 1] ?? "");
    hits.push({ term: words.length + pairs.length, worth: isPart ? 0.5 : 1, at, end, ...(!isPart && DECLARES.test(text.slice(text.lastIndexOf("\n", at - 1) + 1, at)) && { declares: true }) });
  }
  return hits.sort(inOrder);
}

// ---- Places ----

/** A file by its name, a declaration, some lines outside any declaration, or the import lines of a file, with what the question finds there. */
interface Place {
  file: number;
  symbol: IndexedSymbol | null;
  isImport: boolean;
  /** What its name, comment, head and path say about each term. */
  said: readonly number[];
  /** Terms its name, comment or head holds. */
  own: ReadonlySet<number>;
  /** Matches in the lines that belong to it and to nothing inside it, in order. */
  hits: ReadonlyArray<Hit & { line: number }>;
}

/** Lines and characters that are read together: words further apart than this are not about one thing. */
const REACH = 30, REACH_WIDE = 1500;
/** How much a term counts, by where it stands. In a line of code it counts 1. */
const IN_NAME = 5, IN_COMMENT = 2, IN_HEAD = 1, IN_PARENT = 1.5, IN_FILE_NAME = 1.5, IN_FOLDER = 0.75;
const extensionless = (path: string): string => path.slice(path.lastIndexOf("/") + 1).replace(/(?<=.)\.\w+$/, "");

/** Adds what a text says about each term, at its best; a name says more the more of it the words cover. */
function hear(text: string | undefined, weight: number, asked: Query, said: number[], own?: Set<number>): void {
  const hits = text ? hitsIn(text, asked) : [];
  if (!hits.length) return;
  let share = weight;
  if (weight === IN_NAME) {
    let covered = 0, until = 0;
    for (const { term, at, end } of hits) if (term < asked.words.length && end > until) { covered += end - Math.max(at, until); until = end; }
    share *= 0.4 + 0.6 * Math.min(1, covered / text!.replace(/[^\p{L}\p{N}]+/gu, "").length);
  }
  const best = new Map<number, number>();
  for (const { term, worth } of hits) best.set(term, Math.max(best.get(term) ?? 0, worth));
  for (const [term, worth] of best) { said[term]! += share * worth; own?.add(term); }
}

const TOP = -1, IMPORTS = -2;
const TAKES = /^\s*(?:import|from|use|using|require\w*|include|#include|export\s*(?:type\s*)?[{*]|pub use|package|mod)\b|^\s*(?:const|let|var)\s[^=]+=\s*(?:await\s+)?(?:require|import)\(/;
const LEADS = /^\s*(?:\/\/|\/?\*|#|--|;|@|"""|''')/;
/** What each line belongs to: the innermost declaration, by its position in `symbols`, the file's imports, or the file itself. A comment goes with the declaration below it. */
function ownersOf({ symbols }: IndexedFile, lines: readonly string[]): Int32Array {
  const owners = new Int32Array(lines.length + 1).fill(TOP);
  for (const at of symbols.map((_, at) => at).sort((a, b) => symbols[a]!.line - symbols[b]!.line || symbols[b]!.endLine - symbols[a]!.endLine || a - b)) {
    const { line, endLine, kind } = symbols[at]!;
    const around = owners[line - 1] ?? TOP;
    owners.fill(at, line, endLine + 1);
    if (kind !== "heading") for (let above = line - 1; above > 0 && owners[above] === around && LEADS.test(lines[above - 1]!); above -= 1) owners[above] = at;
  }
  for (let line = 1; line <= lines.length; line += 1) {
    const text = lines[line - 1]!;
    if (owners[line] !== TOP || !TAKES.test(text)) continue;
    owners[line] = IMPORTS;
    const open = /[({][^)}]*$/.exec(text)?.[0][0];
    while (open && line < lines.length && owners[line + 1] === TOP) { line += 1; owners[line] = IMPORTS; if (lines[line - 1]!.includes(open === "(" ? ")" : "}")) break; }
  }
  return owners;
}

function* placesFor(index: CodebaseIndex, files: FileTexts | undefined, asked: Query): Generator<void, Place[]> {
  const places: Place[] = [];
  const terms = termsOf(asked);
  for (const [at, file] of index.files.entries()) {
    yield;
    const folder = file.path.slice(0, file.path.lastIndexOf("/") + 1);
    const [around, itself] = [new Array<number>(terms).fill(0), new Array<number>(terms).fill(0)];
    const own = new Set<number>();
    hear(file.path.slice(folder.length), IN_FILE_NAME, asked, around);
    hear(folder, IN_FOLDER, asked, around);
    hear(extensionless(file.path), IN_NAME, asked, itself, own);
    hear(folder, IN_FILE_NAME, asked, itself, own);
    hear(file.summary, IN_COMMENT, asked, itself, own);

    const text = normaliseNewlines(files?.get(file.path) ?? "");
    const hits = text ? hitsIn(text, asked) : [];
    const lines = hits.length ? text.split("\n") : [];
    const starts = [0];
    for (const line of lines) starts.push(starts[starts.length - 1]! + line.length + 1);
    const owners = ownersOf(file, lines);
    const inside = new Map<number, Array<Hit & { line: number }>>();
    const between: Array<Array<Hit & { line: number }>> = [];
    for (const hit of hits) {
      const found = { ...hit, line: Math.min(lineAt(starts, hit.at), file.lines) };
      const owner = owners[found.line]!;
      const last = owner === TOP ? between[between.length - 1] : undefined;
      if (owner !== TOP) (inside.get(owner) ?? inside.set(owner, []).get(owner)!).push(found);
      else if (last && found.line < last[last.length - 1]!.line + REACH) last.push(found);
      else between.push([found]);
    }
    if (own.size && file.lines) places.push({ file: at, symbol: null, isImport: false, said: itself, own, hits: [] });
    for (const some of between) places.push({ file: at, symbol: null, isImport: false, said: around, own: new Set(), hits: some });
    if (inside.has(IMPORTS)) places.push({ file: at, symbol: null, isImport: true, said: new Array<number>(terms).fill(0), own: new Set(), hits: inside.get(IMPORTS)! });
    file.symbols.forEach((symbol, position) => {
      const within = inside.get(position) ?? [];
      // What the index says of a declaration stands in its own lines too, so with the text at hand most need no second look.
      if (text && !within.length && (!hits.length || owners[symbol.line] === position)) return;
      const said = [...around];
      const named = new Set<number>();
      hear(symbol.name, IN_NAME, asked, said, named);
      hear(symbol.doc, IN_COMMENT, asked, said, named);
      hear(symbol.signature?.replace(symbol.name, " "), IN_HEAD, asked, said, named);
      if (!named.size && !within.length) return;
      hear(symbol.parent, IN_PARENT, asked, said);
      places.push({ file: at, symbol, isImport: false, said, own: named, hits: within });
    });
  }
  return places;
}

// ---- Weighing ----

/** Matches needed for half of a term's full weight. */
const HALF = 1.5;

/** Base-two logarithm by squaring. `Math.log` may differ in its last digit between engines, which could reorder results. */
function log2(value: number): number {
  let left = value, log = 0;
  while (left >= 2) { left /= 2; log += 1; }
  for (let part = 0.5; part > 0.0001; part /= 2) { left *= left; if (left >= 2) { left /= 2; log += part; } }
  return log;
}

/** What each term is worth: the fewer places hold it, the more. The root keeps one rare word, which may not be the word this code uses, from outweighing the rest. */
function weightsOf(places: readonly Place[], count: number, asked: Query): number[] {
  const { words, pairs } = asked;
  const held = new Array<number>(termsOf(asked)).fill(0);
  for (const { said, own, hits } of places) {
    const best = new Map([...own].map((term) => [term, Math.min(1, said[term]!)]));
    for (const { term, worth } of hits) best.set(term, Math.max(best.get(term) ?? 0, worth));
    for (const [term, worth] of best) held[term]! += worth;
  }
  return held.map((found, term) => Math.sqrt(log2(1 + (Math.max(0, count - found) + 0.5) / (found + 0.5))) * (term < words.length ? 1 : term < words.length + pairs.length ? 0.5 : words.length > 1 ? 2 : 1));
}

/** The matches of a place that answer best together: a window slides over them, and a term adds less the more often it is repeated. */
function bestLines({ said, hits }: Place, weights: readonly number[]): { sum: number; window: Place["hits"] } {
  const worth = (term: number, found: number) => weights[term]! * found / (found + HALF);
  const inSight = [...said];
  let sum = said.reduce((total, found, term) => total + worth(term, found), 0);
  const change = (term: number, found: number) => { sum += worth(term, found) - worth(term, inSight[term]!); inSight[term] = found; };
  let best = { sum, from: 0, to: 0 };
  for (let from = 0, to = 0; from < hits.length; from += 1) {
    const first = hits[from]!;
    for (; to < hits.length && hits[to]!.line < first.line + REACH && hits[to]!.at < first.at + REACH_WIDE; to += 1) change(hits[to]!.term, inSight[hits[to]!.term]! + hits[to]!.worth);
    if (sum > best.sum + 1e-9) best = { sum, from, to };
    change(first.term, Math.max(said[first.term]!, inSight[first.term]! - first.worth));
  }
  return { sum: best.sum, window: hits.slice(best.from, best.to) };
}

/** Extra weight for a place that bears exactly the name asked for. An index of a large repository leaves many declarations out, but their text still tells. */
function nameBonus(file: IndexedFile, { symbol, own }: Place, window: Place["hits"], { names }: Query, weights: readonly number[]): number {
  if (!own.size) return !symbol && window.some(({ declares }) => declares) ? 2 * names.reduce((total, { words }) => total + words.reduce((sum, term) => sum + weights[term]!, 0), 0) : 0;
  let bonus = 0;
  for (const { name, parent, path, isName, words } of names) {
    if (!isName) continue;
    const wanted = words.reduce((total, term) => total + weights[term]!, 0);
    if (!symbol) bonus += wanted * (file.path === path || file.path.endsWith(`/${path}`) ? 2.5 : names.length === 1 && lowered(extensionless(file.path)) === lowered(path) ? 1 : 0);
    else if (lowered(symbol.name) === lowered(name)) bonus += wanted * (symbol.name === name ? 2 : 1.5) * (parent === null || path.includes("/") || lowered(symbol.parent ?? "").endsWith(lowered(parent)) ? 1 : 0.6);
    else if (symbol.name === path) bonus += wanted * 2;
  }
  return bonus;
}

// ---- Results ----

/** Longest declaration shown whole when the match lies inside it. */
const SHOWN = 40;
const MOST_PREVIEW = 160;

/** The line of a text around an offset, cut to a length that fits a list. */
function lineAround(text: string, at: number): string {
  const start = text.lastIndexOf("\n", at - 1) + 1;
  const newline = text.indexOf("\n", at);
  const line = text.slice(start, newline < 0 ? text.length : newline);
  const from = line.trim().length > MOST_PREVIEW && at - start > MOST_PREVIEW * 0.75 ? at - start - MOST_PREVIEW / 2 : 0;
  const shown = line.slice(from).replace(/\s+/g, " ").trim();
  return `${from ? "…" : ""}${shown.length > MOST_PREVIEW ? `${shown.slice(0, MOST_PREVIEW).trimEnd()}…` : shown}`;
}

function resultOf(index: CodebaseIndex, files: FileTexts | undefined, asked: Query, weights: readonly number[], { file: at, symbol, said, own }: Place, window: Place["hits"]): Omit<SearchResult, "score"> {
  const file = index.files[at]!;
  const text = normaliseNewlines(files?.get(file.path) ?? "");
  const within = (line: number) => Math.max(1, Math.min(line, file.lines));
  const named = { path: file.path, ...(symbol && { symbol: fullName(symbol, file.language) }) };
  const range = symbol ? { startLine: within(symbol.line), endLine: within(symbol.endLine) } : { startLine: 1, endLine: within(SHOWN) };
  if (window.length && (!own.size || window.some(({ term }) => term < asked.words.length && !said[term]))) {
    // The lines answer something that the name does not: show the one that says most.
    const strength = new Map<number, number>();
    for (const { line, term, worth } of window) strength.set(line, (strength.get(line) ?? 0) + worth * weights[term]!);
    const shown = window.reduce((most, hit) => strength.get(hit.line)! > strength.get(most.line)! + 1e-9 ? hit : most);
    const isLong = !symbol || symbol.endLine - symbol.line >= SHOWN;
    return { ...named, ...(isLong ? { startLine: window[0]!.line, endLine: Math.max(...window.map(({ line }) => line)) } : { ...range, startLine: Math.min(range.startLine, shown.line) }), preview: lineAround(text, shown.at) };
  }
  if (!symbol) return { ...named, ...range, preview: file.summary ?? (file.symbols.filter(({ parent }) => parent === undefined).slice(0, 5).map(({ name }) => name).join(", ") || file.path) };
  const answers = (said: string) => hitsIn(said, asked).reduce((total, { term, worth }) => total + worth * weights[term]!, 0);
  const head = symbol.signature ?? (lineAround(text, text.split("\n", symbol.line - 1).join("\n").length + (symbol.line > 1 ? 1 : 0)) || `${symbol.kind} ${symbol.name}`);
  return { ...named, ...range, preview: symbol.doc && answers(symbol.doc) > answers(head) ? symbol.doc : head };
}

/** Places weighed between two steps of a search. */
const WEIGHED_AT_ONCE = 200;

/** Ranked places for a question, best first. Every range lies inside its file, so a result can be cited as it is. */
export function searchCodebase(index: CodebaseIndex, query: string, options: SearchOptions = {}): SearchResult[] {
  const steps = searchSteps(index, query, options);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** The same search in small steps, for a page that has to answer to its reader in between, or to give up when the question changes. */
export function* searchSteps(index: CodebaseIndex, query: string, { files, limit = 20 }: SearchOptions = {}): Generator<void, SearchResult[]> {
  const asked = readQuery(query);
  if (!asked || !(limit >= 1)) return [];
  const places = yield* placesFor(index, files, asked);
  const weights = weightsOf(places, index.files.reduce((sum, { symbols }) => sum + symbols.length + 1, 0), asked);
  const full = asked.words.reduce((total, _, term) => total + weights[term]!, 0);
  const average = index.files.reduce((sum, { rank }) => sum + rank, 0) / index.files.length;
  const home = homeOf(index.files, index.repo.subpath);
  const kinds = index.files.map(({ category, language, path }) => category === "test" ? 0.6 : isExamplePath(path, home) ? 0.7 : category !== "source" || language === "html" ? 0.75 : 1);

  const found: Array<{ place: Place; window: Place["hits"]; score: number }> = [];
  for (const [at, place] of places.entries()) {
    if (at % WEIGHED_AT_ONCE === 0) yield;
    const file = index.files[place.file]!;
    const { sum, window } = bestLines(place, weights);
    const met = new Map<number, number>();
    for (const { term, worth } of window) met.set(term, Math.max(met.get(term) ?? 0, worth));
    const answered = asked.words.reduce((total, _, term) => total + weights[term]! * Math.min(1, Math.max(place.said[term]!, met.get(term) ?? 0)), 0);
    const score = (sum * (full ? 0.25 + 0.75 * answered / full : 1) + nameBonus(file, place, window, asked, weights))
      * kinds[place.file]! * (place.isImport ? 0.4 : !place.symbol ? 0.85 : place.symbol.exported ? 1.15 : 1) * (1 + 0.3 * file.rank / (file.rank + average || 1));
    found.push({ place, window, score });
  }
  found.sort((a, b) => b.score - a.score);
  // One file should not fill the list: each further place in it counts for less.
  const taken = new Map<number, number>();
  const ranked = found.map(({ score, ...rest }) => {
    const before = taken.get(rest.place.file) ?? 0;
    taken.set(rest.place.file, before + 1);
    return { ...rest, score: Math.round(100 * score / (1 + 0.15 * before)) / 100 };
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || a.place.file - b.place.file);
  // A short file can answer by its name and by its text with the same lines. They are one place to go to.
  const results = new Map<string, SearchResult>();
  for (const { place, window, score } of ranked) {
    if (results.size >= limit) break;
    const { preview, ...where } = resultOf(index, files, asked, weights, place, window);
    const key = JSON.stringify([where.path, where.startLine, where.endLine, where.symbol]);
    if (!results.has(key)) results.set(key, { ...where, score, preview });
  }
  return [...results.values()];
}
