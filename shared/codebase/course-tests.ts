/**
 * What the tests of a repository have a learner do: read one, say what it would
 * catch, and work out the value it insists on. A test is the one place where
 * somebody wrote down what the code should do for a given input, so its answer
 * is settled without running anything.
 */
import { baseName } from "./classify.js";
import { chance, code, codeOptions, idOf, listed, moduleOf, pathOf, question, quoted, type Maker } from "./course-activities.js";
import { isFunction, wordOf } from "./course-code.js";
import type { Site } from "./course-code.js";
import { GAP, type ExplainActivity, type QuestionActivity, type ReadActivity } from "./course-types.js";
import { shuffled } from "./hash.js";
import { lineAt } from "./lex.js";
import type { SourceText } from "./analyse/source-text.js";

/** A test that puts a declaration to use, from its first line to its last. */
export interface TestBlock {
  site: Site;
  file: number;
  from: number;
  to: number;
  read: ReadActivity;
}

/** The object a runner hands to every test, as tape, ava, tap, node:test and QUnit users call it. */
const HANDED = "(?:t|tt|st|q|qt|tap|test|assert)";
const ASSERTION = new RegExp([
  /\b(?:expect|assert\w*|should|require|check|verify)\b\s*[.(!]|\bassert\b|\bt\.(?:Error|Fatal|Fail)\w*\(|\braises\(/.source,
  // tape, ava and tap: `t.is(…)`, `t.same(…)`, `t.notOk(…)`.
  `(?<![\\w$.])${HANDED}\\.(?:is|isNot|not|ok|notOk|true|false|truthy|falsy|match|notMatch|like|regex|notRegex|snapshot|error|ifError|(?:not|doesNot)?[tT]hrows?\\w*|rejects|resolves|(?:not|is)?(?:[dD]eep|[sS]trict|[lL]oose)*(?:Not)?(?:[sS]ame|[eE]quals?|[eE]quivalent))\\s*\\(`,
  // Taken by name from `node:assert`.
  /(?<![\w$.])(?:(?:not)?(?:[dD]eep)?(?:[sS]trict)?[eE]qual|ok|rejects|throws|doesNotThrow|doesNotReject)\s*\(/.source,
].join("|"));

/** The tests of a file, from their first line to their last. In JavaScript a test is a call, not a declaration. */
function testsIn({ code: reader }: Maker, file: number, source: SourceText): Array<readonly [from: number, to: number]> {
  return [
    ...reader.functions(file).map(({ symbol }) => [symbol.line, symbol.endLine] as const),
    ...[...source.code.matchAll(/(?<![\w$.])(?:it|test)(?:\.\w+)*\s*\(/g)].map((match) => { const open = match.index + match[0].length - 1; return [lineAt(source.lineStarts, match.index), lineAt(source.lineStarts, Math.max(open, source.partner[open]!))] as const; }),
  ].filter(([from, to]) => to - from < 40).sort((a, b) => a[0] - b[0]);
}

export function readingOfTest(maker: Maker, site: Site): TestBlock | null {
  const { code: reader } = maker;
  const { name } = site.symbol;
  for (const { file } of reader.users(site).filter((use) => reader.files[use.file]!.category === "test").slice(0, 4)) {
    const source = reader.source(file);
    if (!source) continue;
    const written = reader.nameIn(file, site);
    for (const [from, to] of testsIn(maker, file, source).filter(([from, to]) => to - from >= 3)) {
      const inside = source.code.slice(source.lineStarts[from - 1]!, source.lineStarts[to] ?? source.code.length);
      const citation = wordOf(written).test(inside) && ASSERTION.test(inside) ? reader.cite(file, from, to) : null;
      if (citation) return { site, file, from, to, read: { id: idOf("read", pathOf(maker, file), name), kind: "read", stopId: null, title: `A test of ${code(name)}`, why: "Look for three things: what it sets up, what it calls, and what it insists on.", symbols: [name], citation } };
    }
  }
  return null;
}

/** What a test is there to catch. */
export function explainTest(maker: Maker, { site, file, from, to }: TestBlock): ExplainActivity | null {
  const { code: reader } = maker;
  const source = reader.source(file);
  const lines = reader.lines(file);
  if (!source || !lines) return null;
  const masked = source.code.split("\n");
  const { name } = site.symbol;
  const written = reader.nameIn(file, site);
  const point = (at: number, text: string) => { const citation = reader.cite(file, at, at); return citation ? [{ text: `${text} ${code(lines[at - 1]!.trim().slice(0, 160))}`, citation }] : []; };
  const numbers = Array.from({ length: to - from + 1 }, (_, at) => from + at);
  const calls = numbers.filter((at) => wordOf(written).test(masked[at - 1]!)).slice(0, 1);
  const insists = numbers.filter((at) => ASSERTION.test(masked[at - 1]!) && !calls.includes(at)).slice(0, 3);
  const points = [...calls.flatMap((at) => point(at, `It puts ${code(name)} to use:`)), ...insists.flatMap((at) => point(at, "It insists on this:"))];
  return points.length < 2 ? null : { id: idOf("explain", pathOf(maker, file), name), kind: "explain", points, prompt: `Think back to that test. What would have to go wrong in ${code(name)} for it to fail?` };
}

/** Which of these does a test use? */
export function testUses(maker: Maker, file: number): QuestionActivity | null {
  const { code: reader } = maker;
  const test = reader.files[file]!;
  const used = [...reader.taken(file).values()].filter((site) => reader.files[site.file]!.category === "source" && (isFunction(site.symbol) || site.symbol.kind === "class" || site.symbol.kind === "struct"));
  const right = [...new Map(used.map((site) => [site.symbol.name, site])).values()].filter(({ symbol }) => symbol.name.length > 2);
  if (!right.length) return null;
  const targets = new Set(right.map((site) => site.file));
  const names = new Set(right.map(({ symbol }) => symbol.name));
  const wrong = [...targets].flatMap((target) => reader.symbols(target).filter((symbol) => symbol.exported && !symbol.parent && (isFunction(symbol) || symbol.kind === "class" || symbol.kind === "struct") && symbol.name.length > 2 && !names.has(symbol.name) && !reader.mentions(file, symbol.name)).map((symbol) => symbol.name));
  const id = idOf("tested", test.path);
  const random = chance(maker, id);
  const asked = shuffled(right, random).slice(0, 3);
  const labels = shuffled([...asked.map(({ symbol }) => symbol.name), ...shuffled([...new Set(wrong)], random).slice(0, 5 - asked.length)], random);
  if (labels.length < asked.length + 2) return null;
  const choices = codeOptions(labels);
  const lines = asked.map(({ symbol }) => reader.useLine(file, symbol.name));
  if (lines.includes(null)) return null;
  return question(maker, id, { kind: "structure", difficulty: "medium", module: moduleOf(maker, file) }, {
    kind: "multi_select", level: "comprehension", choices, correctAnswers: choices.filter((_, at) => names.has(labels[at]!)).map((choice) => choice.id),
    prompt: `The tests in ${code(test.path)} use some of these directly. Which ones?`, explanation: `${listed(asked.map(({ symbol }, at) => `${code(symbol.name)} on line ${lines[at]}`))}.`,
  }, lines.map((line) => reader.cite(file, line!, line!)));
}


/** Comparisons of what came out with what should have. Which of the two is written first differs, and shows by itself. */
const COMPARES = new RegExp(`(?<![\\w$.])(?:${HANDED}\\.(?:is|same|strictSame|equals?|(?:deep|strict|deepStrict|loose)[eE]quals?|isEqual|isDeep)|self\\.assert(?:Equals?|Is)|assert(?:Equals?|Same|_equal|_eq!)|(?:strict|deep|deepStrict)Equal|equal)\\s*\\(`, "g");
const EXPECTS = /(?<![\w$.])expect\s*\(/g;
const EXPECTED = /^\s*\.(?:to\.(?:deep\.)?(?:equal|eql|eq|be)|toBe|toEqual|toStrictEqual|toBeEqualTo)\s*\(/;
/** Names that are there without anybody bringing them in. */
const GIVEN = new Set("await new typeof void null undefined true false None True False NaN Infinity this self Object Array String Number Boolean JSON Math Date Map Set Symbol BigInt RegExp Error Buffer len str int float list dict set tuple sorted repr bool sum min max not and or in is lambda for if else".split(" "));
const MOST_SHOWN = 22;
const LONGEST_VALUE = 60;

/** Text with every string in it reduced to `0`, given as it is written and with the insides of strings blanked. */
const withoutStrings = (masked: string) => masked.replace(/([rbuf]?)("""|\'\'\'|["\'`])\s*\2/g, "0");

/** Whether something is a value written out: numbers, text and lists or records of them, on one line. */
function isWritten(text: string, masked: string): boolean {
  if (!text || text.length > LONGEST_VALUE || text.includes("\n") || text.includes("`")) return false;
  const rest = withoutStrings(masked).replace(/[A-Za-z_$][\w$]*\s*:/g, "").replace(/(?<![\w$])(?:true|false|null|undefined|None|True|False)(?![\w$])/g, "0");
  return /\d|[[{]\s*[\]}]/.test(rest) && /^[\s{}[\](),:+\-.\d_]*$/.test(rest);
}

const sortOf = (value: string) => /^[[({]/.test(value) ? value[0]! : /^["\'rbu]/.test(value) ? "text" : /^[-+.\d]/.test(value) ? "number" : "word";
/** Two values that a loose comparison could take for each other look the same here. */
const plainValue = (value: string) => {
  const bare = value.replace(/["\'\s]/g, "").replace(/,(?=[}\])])/g, "");
  return /^(?:0|false|null|undefined|None|False|)$/.test(bare) ? "nothing" : /^(?:1|true|True)$/.test(bare) ? "yes" : /^[-+]?\d[\d_]*(?:\.\d+)?$/.test(bare) ? String(Number(bare.replace(/_/g, ""))) : bare.split(/(?=[[\]{}(),])|(?<=[[\]{}(),])/).sort().join(" ");
};

/** The same value with one thing in it changed. */
function nearby(value: string): string[] {
  const made: string[] = [];
  for (const { 0: found, index } of value.matchAll(/(?<![\w$."\'-])(?:true|false|True|False|\d+)(?![\w$."\'])/g)) {
    const put = (other: string) => made.push(value.slice(0, index) + other + value.slice(index + found.length));
    if (/^\d/.test(found)) { if (found.length < 9) { put(String(Number(found) + 1)); if (Number(found) > 1) put(String(Number(found) - 1)); } }
    else put({ true: "false", false: "true", True: "False", False: "True" }[found]!);
  }
  return made;
}

interface Insisted { from: number; line: number; actual: string; value: string; at: number; end: number }

/** Every place in a file where a test compares what came out with a value written there. */
function insistedIn(maker: Maker, file: number, source: SourceText): Insisted[] {
  const { text, code: masked, partner, lineStarts } = source;
  const tests = testsIn(maker, file, source);
  const found: Insisted[] = [];
  const cut = (from: number, to: number): [number, number] => { while (from < to && /\s/.test(text[from]!)) from += 1; while (to > from && /\s/.test(text[to - 1]!)) to -= 1; return [from, to]; };
  /** What stands between the brackets that open at `open`, taken apart at its commas. */
  const parts = (open: number): Array<[number, number]> => {
    const close = partner[open]!;
    const all: Array<[number, number]> = [];
    let from = open + 1;
    for (let at = open + 1; at <= close; at += 1) {
      if (at < close && partner[at]! > at) { at = partner[at]!; continue; }
      if (at === close || masked[at] === ",") { const one = cut(from, at); if (one[1] > one[0]) all.push(one); from = at + 1; }
    }
    return all;
  };
  const add = (one: [number, number], other: [number, number]) => {
    const [value, actual] = [[one, other], [other, one]].find(([side]) => isWritten(text.slice(...side!), masked.slice(...side!))) ?? [];
    if (!value || !actual || isWritten(text.slice(...actual), masked.slice(...actual))) return;
    const line = lineAt(lineStarts, value[0]);
    const block = tests.filter(([from, to]) => from <= line && to >= line).at(-1);
    if (block) found.push({ from: block[0], line, actual: withoutStrings(masked.slice(...actual)), value: text.slice(...value), at: value[0], end: value[1] });
  };
  for (const match of masked.matchAll(COMPARES)) { const open = match.index + match[0].length - 1; const [one, other] = partner[open]! > open ? parts(open) : []; if (one && other) add(one, other); }
  for (const match of masked.matchAll(EXPECTS)) {
    const open = match.index + match[0].length - 1;
    const close = partner[open]!;
    const next = close > open ? EXPECTED.exec(masked.slice(close + 1, close + 80)) : null;
    if (!next) continue;
    const [actual, value] = [parts(open), parts(close + next[0].length)];
    if (actual.length === 1 && value.length === 1) add(value[0]!, actual[0]!);
  }
  if (source.language === "python") for (const match of masked.matchAll(/^[ \t]*assert[ \t]+([^\n]+?)[ \t]==[ \t]([^\n]+)$/gm)) {
    if (/ (?:and|or|if|==) |,\s*(?:f?["\']\s*["\'])\s*$/.test(` ${match[1]} == `.slice(0, -4) + match[2])) continue;
    const from = match.index + match[0].indexOf(match[1]!);
    const other = match.index + match[0].length - match[2]!.length;
    add(cut(from, from + match[1]!.length), cut(other, other + match[2]!.length));
  }
  return found.sort((a, b) => a.at - b.at);
}

/**
 * Tests with the value they insist on taken out, for the learner to work out.
 * One is asked about only where everything it needs is on the screen or comes
 * from the program, so that reading the code settles it.
 */
export function expectations(maker: Maker, file: number): QuestionActivity[] {
  const { code: reader } = maker;
  const source = reader.source(file);
  const test = reader.files[file]!;
  if (!source) return [];
  const own = [...reader.taken(file)].filter(([, { file: from }]) => reader.files[from]!.category === "source").map(([name]) => name);
  if (!own.length) return [];
  const lines = source.code.split("\n");
  /** Helpers of the tests themselves, which stand somewhere else: what they do cannot be seen beside a question. */
  const helpers = [
    ...[...source.code.matchAll(/^([ \t]*)(?:(?:export|async)\s+)*(?:const|let|var|function\*?|class|def)\s+(?:([A-Za-z_$][\w$]*)|[{[]([^}\]]*)[}\]])(?!\s*=\s*(?:await\s+)?(?:require|import)\b)/gm)].flatMap(({ 1: indent, 2: name, 3: record, index }) => (name ? [name] : [...record!.matchAll(/[A-Za-z_$][\w$]*/g)].map(([found]) => found)).map((name) => ({ name, indent: indent!.length, line: lineAt(source.lineStarts, index) }))),
    ...[...reader.taken(file)].flatMap(([name, { file: from }]) => reader.files[from]!.category === "source" ? [] : [{ name, indent: 0, line: 1 }]),
  ].filter(({ name }) => !own.includes(name));
  const all = insistedIn(maker, file, source);
  const asked = new Set<number>();
  const ranked = all.map((found, at) => ({ found, at, worth: sortOf(found.value) === "word" ? 1 : 0 })).sort((a, b) => a.worth - b.worth || a.at - b.at);
  return ranked.flatMap(({ found: { from, line, actual, value, at, end } }) => {
    // One of each test: the first shows what the next one asks.
    if (asked.has(from) || line - from >= MOST_SHOWN) return [];
    /** The code before the comparison, in order: what the program gave it is in these names. */
    const before = lines.slice(from - 1, line - 1).join("\n");
    const depth = /^\s*/.exec(lines[from - 1]!)![0].length;
    if (helpers.some((one) => (one.line < from || one.line > line) && one.indent <= depth && wordOf(one.name).test(`${before}\n${actual}`) && !helpers.some((own) => own.name === one.name && own.line >= from && own.line <= line))) return [];
    // A test that is left out proves nothing, and one that runs for many inputs shows none of them.
    if (/^\s*(?:it|test)[\w.]*\.(?:skip|todo|fails?|failing|each|for)\b/.test(lines[from - 1]!) || lines.slice(Math.max(0, from - 5), from - 1).some((above) => /^\s*@\w[\w.]*(?:skip|xfail|param)/i.test(above))) return [];
    const handed = /^\s*(?:async\s+)?def\s+\w+\s*\(([^)]*)\)|(?:,|\()\s*(?:async\s*)?(?:function\s*\w*\s*)?(?:\(([^()]*)\)|([\w$]+))\s*(?:=>|\{)/.exec(lines.slice(from - 1, line).join("\n"));
    const params = [...(handed?.slice(1).find((found) => found !== undefined) ?? "").matchAll(/[A-Za-z_$][\w$]*/g)].map(([name]) => name).filter((name) => name !== "self");
    const work = `${before.slice((handed?.index ?? 0) + (handed?.[0].length ?? 0))}\n${actual}`;
    if (params.some((name) => (new RegExp(`^${HANDED}$`).test(name) ? new RegExp(`(?<![\\w$.])${name}\\.(?:context|params?)\\b`) : wordOf(name)).test(work))) return [];
    const made = new Set(own);
    const bound = new Set(own);
    for (const [, name, record, tail] of before.matchAll(/(?<![\w$.])(?:(?:const|let|var)\s+)?(?:([A-Za-z_$][\w$]*)|[{[]([^\n}\]]*)[}\]])\s*=(?![=>])\s*([^\n]*)/g)) {
      const names = name ? [name] : [...record!.matchAll(/[A-Za-z_$][\w$]*/g)].map(([found]) => found);
      for (const local of names) { bound.add(local); if ([...made].some((known) => wordOf(known).test(tail!))) made.add(local); }
    }
    const used = [...actual.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*(?!\s*:)/g)].map(([name]) => name);
    if (!used.some((name) => made.has(name)) || !used.every((name) => bound.has(name) || GIVEN.has(name))) return [];
    const id = idOf("expects", test.path, actual, value);
    const random = chance(maker, id);
    const known = new Set([plainValue(value)]);
    const isOther = (other: string) => { const plain = plainValue(other); return !known.has(plain) && Boolean(known.add(plain)); };
    // What the same thing is elsewhere makes the best wrong choice, then what stands near.
    const last = (text: string) => /[\w$]+(?=\W*$)/.exec(text)?.[0];
    const like = all.filter((other) => sortOf(other.value) === sortOf(value)).sort((a, b) => Number(last(b.actual) === last(actual)) - Number(last(a.actual) === last(actual)) || Math.abs(a.at - at) - Math.abs(b.at - at)).map((other) => other.value);
    const beside = sortOf(value) === "text" ? [...source.text.slice(source.lineStarts[from - 1]!, at).matchAll(/(["\'])((?:(?!\1)[^\\\n]){1,40})\1/g)].slice(1).map(([found]) => found) : [];
    const words = source.language === "python" ? ["None"] : ["undefined"];
    const wrong = [...shuffled(nearby(value), random).slice(0, 2), ...like, ...shuffled(beside, random), ...(sortOf(value) === "word" ? words : []), ...(/^(["'])[^\\]{4,}\1$/.test(value) ? [value.slice(0, -2) + value.at(-1), value[0] + value.slice(2)] : [])].filter(isOther).slice(0, 3);
    if (wrong.length < 2) return [];
    const name = /^\s*(?:it|test)(?:\.\w+)*\s*\(\s*(["\'`])((?:(?!\1)[^\\\n])*)\1/.exec(source.text.slice(source.lineStarts[from - 1]!, source.lineStarts[from] ?? source.text.length))?.[2];
    // What a test is called can give its value away. Then the lines below its name are enough.
    const isTold = name !== undefined && plainValue(value).split(" ").some((part) => part.length > 0 && !/^[[\]{}(),]$/.test(part) && wordOf(part.replace(/^.*:/, "")).test(name));
    const start = isTold ? from + 1 : from;
    if (start > line) return [];
    const head = source.lineStarts[start - 1]!;
    const tail = source.text.slice(end, source.lineStarts[line] ?? source.text.length).split("\n")[0]!;
    // A message after the value can say what it is.
    const text = `${source.text.slice(head, at)}${GAP}${/^\s*,/.test(tail) ? ")" : tail}`;
    const choices = codeOptions(shuffled([value, ...wrong], random));
    const one = question(maker, id, { kind: "read", difficulty: "medium", module: moduleOf(maker, file), code: { path: test.path, startLine: start, language: test.language, text } }, {
      kind: "multiple_choice", level: "application", choices, correctAnswer: choices.find(({ label }) => label === code(value))!.id,
      prompt: "This test passes. What stands in the gap?",
      explanation: `Line ${line} of ${code(test.path)} insists on ${code(value)}.${name && !name.includes("${") ? ` The test is called ${quoted(name)}.` : ""}`,
    }, [reader.cite(file, line, line)]);
    if (!one) return [];
    asked.add(from);
    return [one];
  });
}
