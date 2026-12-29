/**
 * Finds JavaScript and TypeScript functions a learner can run on their own: no
 * network, clock, chance or shared state, and nothing from another file. The
 * inputs come from the repository's own tests where they can be read there.
 * Nothing is run here. What a call gives back is found by running the original
 * in the reader's sandbox.
 */
import type { UiCodeValue } from "../../packages/learner-contracts/src/ui.js";
import { nameOf, type Maker } from "./course-activities.js";
import { everyWord, isFunction, type Site } from "./course-code.js";
import type { TryActivity } from "./course-types.js";
import { shortHash } from "./hash.js";
import { matchBrackets } from "./lex.js";
import type { MutationOperator } from "./types.js";

const MAX_LINES = 80;
const MAX_HELPER_LINES = 100;
const MAX_HELPERS = 12;

const PURE_GLOBALS = new Set([
  "Math", "JSON", "String", "Number", "Boolean", "Array", "Object", "Map", "Set", "WeakMap", "RegExp", "BigInt", "Symbol", "Error", "TypeError", "RangeError", "SyntaxError",
  "parseInt", "parseFloat", "isNaN", "isFinite", "encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI", "undefined", "NaN", "Infinity", "Uint8Array", "URL", "URLSearchParams",
]);
const WORDS = new Set(("if else for while do switch case return throw const let var new in of null true false typeof instanceof delete break continue default function class extends try catch finally void as is satisfies keyof infer readonly type interface string number boolean unknown never any object bigint symbol asserts export static get set").split(" "));
/** Anything here makes a result depend on more than the arguments. */
const IMPURE = /\b(?:this|await|yield|async|import|require|arguments|eval|debugger)\b|\bMath\s*\.\s*random\b|\bDate\b|\bIntl\b|\.\s*toLocale\w*\s*\(|\bdocument\b|\bwindow\b|\bglobalThis\b|\bprocess\b|\bconsole\b|(?:\breturn|[(=>?:&|,[{])\s*<\/?[A-Za-z][\w.]*[\s/>]/;

/** Names a list of parameters binds. What stands behind `=` is a default, which is read and not bound. */
function parameterNames(list: string): string[] {
  const names = (text: string) => [...text.matchAll(/[A-Za-z_$][\w$]*/g)].map(([name]) => name).filter((name) => !WORDS.has(name));
  const partner = matchBrackets(list);
  const found: string[] = [];
  for (let at = 0, naming = true; at < list.length; at += 1) {
    const char = list[at]!;
    const end = "([{<".includes(char) ? Math.max(partner[at] ?? -1, at) : at;
    if (naming && (char === "{" || char === "[")) { found.push(...names(list.slice(at, end).replace(/=\s*[^,}\]]+/g, ""))); naming = false; }
    else if (naming && /[A-Za-z_$]/.test(char)) { const [name] = /^[\w$]+/.exec(list.slice(at))!; if (!WORDS.has(name)) found.push(name); naming = false; at += name.length - 1; continue; }
    else if (char === ",") naming = true;
    at = end;
  }
  return found;
}

/** Names a stretch of script gives a meaning to: variables, parameters, inner functions. */
function boundNames(code: string): Set<string> {
  const found = new Set<string>();
  const partner = matchBrackets(code);
  const words = (text: string) => { for (const [name] of text.matchAll(/[A-Za-z_$][\w$]*/g)) if (!WORDS.has(name)) found.add(name); };
  const parameters = (list: string) => { for (const name of parameterNames(list)) found.add(name); };
  for (const { 0: opening, index } of code.matchAll(/\b(?:const|let|var)\s+/g)) {
    // `let a, b = [], { c } = d` names something at the start and after every comma that stands outside brackets.
    let at = index + opening.length;
    for (let naming = true; at < code.length && code[at] !== ";" && code[at] !== ")"; at += 1) {
      const char = code[at]!;
      const inside = "([{".includes(char) ? partner[at]! : -1;
      if (naming && /[A-Za-z_$[{]/.test(char)) {
        const end = inside > at ? inside + 1 : at + /^[\w$]*/.exec(code.slice(at))![0].length;
        words(code.slice(at, Math.max(end, at + 1)));
        at = Math.max(end, at + 1) - 1;
        naming = false;
      } else if (inside > at) at = inside;
      else if (char === ",") naming = true;
      else if (char === "\n" && !naming && !/[=+\-*/%&|?:<>.]$/.test(code.slice(index, at).trimEnd()) && !/^\s*[=+\-*/%&|?:<>.,]/.test(code.slice(at, at + 40))) break;
    }
  }
  for (const [, name, list] of code.matchAll(/\bfunction\*?\s*([\w$]*)\s*(?:<[^(]*>)?\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)) { if (name) found.add(name); parameters(list!); }
  for (const [, list] of code.matchAll(/\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*(?::[^=;{}]+)?=>/g)) parameters(list!);
  for (const [, name] of code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*=>/g)) found.add(name!);
  for (const [, name] of code.matchAll(/\bcatch\s*\(\s*([\w$]+)/g)) found.add(name!);
  return found;
}

/** Names a stretch of script needs from outside itself. Names that stand only where a type can are left out: running strips them. */
function neededNames(code: string): Set<string> {
  const bound = boundNames(code);
  const found = new Set<string>();
  for (const { 0: name, index } of code.matchAll(/(?<![\w$.]|\?\.)[A-Za-z_$][\w$]*/g)) {
    // The letters after a regular expression are its flags.
    if (WORDS.has(name) || bound.has(name) || PURE_GLOBALS.has(name) || (code[index - 1] === "/" && /^[dgimsuvy]+$/.test(name))) continue;
    const before = code.slice(Math.max(0, index - 60), index).trimEnd();
    const after = code.slice(index + name.length, index + name.length + 2);
    if (/^\s*:(?!:)/.test(after) && /[{,(]$/.test(before)) continue;
    if (/(?:[:|&<]|\bas|\bextends|\bkeyof|\bis|\bsatisfies)$/.test(before) && /^[A-Z]/.test(name) && !/^\s*\(/.test(after)) continue;
    found.add(name);
  }
  return found;
}

/** A top-level declaration as it is written, with the words that export it taken off. */
function written({ code: reader }: Maker, { file, symbol }: Site): string | null {
  const text = reader.lines(file)?.slice(symbol.line - 1, symbol.endLine).join("\n");
  return text === undefined || /^\s/.test(text) ? null : text.replace(/^export\s+(?:default\s+)?/, "");
}

/** The function and what it needs from its own file, in the order the file has them; null when it needs more. */
function alone(maker: Maker, site: Site): { source: string; helpers: string } | null {
  const { code: reader } = maker;
  const needed = new Map<string, Site>();
  const waiting = [site];
  while (waiting.length) {
    const view = reader.masked(waiting.pop()!);
    if (!view || IMPURE.test(view.code)) return null;
    for (const name of neededNames(view.code.replace(/^export\s+(?:default\s+)?/, ""))) {
      if (name === site.symbol.name || needed.has(name)) continue;
      const symbol = reader.symbols(site.file).find((one) => one.name === name && !one.parent);
      if (!symbol || !(symbol.kind === "function" || symbol.kind === "constant" || symbol.kind === "variable") || needed.size >= MAX_HELPERS) return null;
      const helper = { file: site.file, symbol };
      // A variable that is given a new value elsewhere is shared state.
      const source = reader.source(site.file)!;
      if (!isFunction(symbol) && (/^(?:export\s+)?(?:let|var)\b/.test(written(maker, helper) ?? "") || new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}\\s*(?:\\.\\s*(?:push|set|add|delete|clear|pop|shift|splice)\\s*\\(|\\[[^\\]]*\\]\\s*=(?!=)|[-+*/]?=(?![=>]))`).test(source.code.replace(new RegExp(`\\bconst\\s+${name.replace(/\$/g, "\\$")}\\s*(?::[^=]+)?=`), "")))) return null;
      needed.set(name, helper);
      waiting.push(helper);
    }
  }
  const source = written(maker, site);
  const texts = [...needed.values()].sort((a, b) => a.symbol.line - b.symbol.line).map((helper) => written(maker, helper));
  const helpers = texts.join("\n");
  return source === null || texts.includes(null) || helpers.split("\n").length > MAX_HELPER_LINES ? null : { source, helpers };
}

/** Read the arguments of a call when all of them are plain values. */
export function literalArguments(text: string): UiCodeValue[] | null {
  let at = 0;
  const space = () => { while (/\s/.test(text[at] ?? "")) at += 1; };
  const FAIL = Symbol("not a plain value");
  const value = (depth: number): UiCodeValue | typeof FAIL => {
    space();
    const char = text[at];
    if (depth > 6 || char === undefined) return FAIL;
    if (char === '"' || char === "'" || char === "`") {
      let out = "";
      for (at += 1; at < text.length && text[at] !== char; at += 1) {
        if (char === "`" && text.startsWith("${", at)) return FAIL;
        if (text[at] !== "\\") { out += text[at]; continue; }
        at += 1;
        const plain: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"', "`": "`" };
        const unescaped = plain[text[at] ?? ""];
        if (unescaped === undefined) return FAIL;
        out += unescaped;
      }
      if (text[at] !== char) return FAIL;
      at += 1;
      return out;
    }
    if (char === "[" || char === "{") {
      const close = char === "[" ? "]" : "}";
      const items: UiCodeValue[] = [];
      const entries: Array<[string, UiCodeValue]> = [];
      at += 1;
      for (space(); text[at] !== close; space()) {
        let key: string | undefined;
        if (char === "{") {
          const named = /^(?:([A-Za-z_$][\w$]*)|"([^"\\]*)"|'([^'\\]*)')\s*:/.exec(text.slice(at, at + 80));
          if (!named) return FAIL;
          key = named[1] ?? named[2] ?? named[3]!;
          if (key === "__proto__") return FAIL;
          at += named[0].length;
        }
        const item = value(depth + 1);
        if (item === FAIL) return FAIL;
        if (key === undefined) items.push(item as UiCodeValue); else entries.push([key, item as UiCodeValue]);
        space();
        if (text[at] === ",") at += 1; else if (text[at] !== close) return FAIL;
      }
      at += 1;
      return char === "[" ? items : Object.fromEntries(entries);
    }
    const word = /^(?:-?(?:\d[\d_]*(?:\.\d+)?(?:e[-+]?\d+)?|\.\d+)|true|false|null)(?![\w$.(])/i.exec(text.slice(at, at + 40));
    if (!word) return FAIL;
    at += word[0].length;
    return word[0] === "true" ? true : word[0] === "false" ? false : word[0] === "null" ? null : Number(word[0].replace(/_/g, ""));
  };
  const found: UiCodeValue[] = [];
  for (space(); at < text.length; space()) {
    const one = value(0);
    if (one === FAIL || (typeof one === "number" && !Number.isFinite(one))) return null;
    found.push(one as UiCodeValue);
    space();
    if (at < text.length) { if (text[at] !== ",") return null; at += 1; }
  }
  return found;
}

/** What the repository itself calls a function with, its tests first. */
function calledWith(maker: Maker, site: Site): UiCodeValue[][] {
  const { code: reader } = maker;
  const { files } = reader;
  const callers = [...reader.users(site).map(({ file }) => file), ...files.flatMap((file, at) => file.category === "test" && file.imports.some((edge) => edge.to === site.file) ? [at] : []), site.file];
  const found = new Map<string, UiCodeValue[]>();
  for (const caller of [...new Set(callers)].sort((a, b) => Number(files[b]!.category === "test") - Number(files[a]!.category === "test")).slice(0, 12)) {
    const source = reader.source(caller);
    if (!source) continue;
    // A default export goes by whatever name the importing file gives it.
    const names = site.symbol.name === "default"
      ? files[caller]!.imports.filter((edge) => edge.to === site.file).flatMap((edge) => [...(reader.lines(caller)?.[edge.line - 1] ?? "").matchAll(/(?:import\s+|(?:const|let|var)\s+)([A-Za-z_$][\w$]*)\s*(?:,|from\b|=\s*require)/g)].map(([, name]) => name!))
      : [site.symbol.name];
    for (const name of names) for (const { index } of source.code.matchAll(everyWord(name))) {
      const open = /^\s*(?:<[^<>()]*>)?\s*\(/.exec(source.code.slice(index + name.length, index + name.length + 60));
      if (!open || source.code.slice(0, index).trimEnd().endsWith(".")) continue;
      const from = index + name.length + open[0].length - 1;
      const to = source.partner[from]!;
      const args = to > from && to - from < 400 ? literalArguments(source.text.slice(from + 1, to)) : null;
      const key = JSON.stringify(args);
      if (args?.length && key.length <= 240 && !found.has(key)) found.set(key, args);
      if (found.size >= 24) return [...found.values()];
    }
  }
  return [...found.values()];
}

interface Change { from: number; to: number; text: string; operator: MutationOperator }

/** Small mistakes that keep a function running and make it wrong, one to a copy. */
function mistakes(code: string): Change[] {
  const found: Change[] = [];
  const body = code.indexOf("{");
  const add = (from: number, length: number, text: string, operator: MutationOperator) => { if (from > body) found.push({ from, to: from + length, text, operator }); };
  const flips: Record<string, string> = { "<": ">=", ">": "<=", "<=": ">", ">=": "<", "===": "!==", "!==": "===" };
  for (const match of code.matchAll(/(?<=[\w$)\]'"`]\s)(===|!==|<=|>=|<|>)(?=\s[\w$('"`[-])/g)) add(match.index, match[1]!.length, flips[match[1]!]!, "flipped-comparison");
  for (const match of code.matchAll(/\bif\s*\((!?)(?=[\w$.]+\))/g)) { const at = match.index + match[0].length - match[1]!.length; add(at, match[1]!.length, match[1] ? "" : "!", "negated-condition"); }
  for (const match of code.matchAll(/([+-])\s1\b(?!\s*\.\d)/g)) add(match.index, 1, match[1] === "+" ? "-" : "+", "off-by-one");
  for (const match of code.matchAll(/(?<![\w$.])(\d+)(?![\w$.])/g)) add(match.index, match[1]!.length, String(Number(match[1]) + 1), "wrong-constant");
  for (const match of code.matchAll(/(?<=[\w$]\()([\w$]+), ([\w$]+)(?=\))/g)) if (match[1] !== match[2]) add(match.index, match[0].length, `${match[2]}, ${match[1]}`, "swapped-arguments");
  return found;
}

/** A few items from the whole length of a list: neighbouring test calls tend to be alike. */
function spread<T>(items: readonly T[], most: number): T[] {
  return items.length <= most ? [...items] : Array.from({ length: most }, (_, at) => items[Math.floor(at * items.length / most)]!);
}

export function tryIt(maker: Maker, site: Site): TryActivity | null {
  const { code: reader } = maker;
  const { language, path } = reader.files[site.file]!;
  const { symbol } = site;
  const lines = symbol.endLine - symbol.line + 1;
  if ((language !== "typescript" && language !== "javascript") || /\.(?:tsx|jsx|d\.ts)$/.test(path) || symbol.kind !== "function" || symbol.parent || lines < 4 || lines > MAX_LINES) return null;
  const made = alone(maker, site);
  const view = reader.masked(site);
  const citation = reader.citeSite(site);
  if (!made || !view || !citation || !/\breturn\b|=>\s*[^{\s]/.test(view.code)) return null;
  const inputs = calledWith(maker, site);
  if (inputs.length < 2) return null;
  // A function exported without a name still needs one to be called by.
  const unnamed = symbol.name === "default";
  const entrypoint = unnamed ? "solve" : symbol.name;
  const named = (text: string) => unnamed ? text.replace(/^(function)\s*(?=\()/, "$1 solve").replace(/^(?=\(|[\w$]+\s*=>)/, "const solve = ") : text;
  if (unnamed && !/^(?:function\b|\(|[\w$]+\s*=>)/.test(made.source)) return null;
  const id = `try-${shortHash(`${path}\0${nameOf(site)}`).slice(0, 12)}`;
  const stripped = view.code.replace(/^export\s+(?:default\s+)?/, "").slice(0, made.source.length);
  const seen = new Set<string>();
  // One change of each sort at most, spread over the function, so the reader can pick one that shows.
  const broken = mistakes(stripped).sort((a, b) => shortHash(`${maker.seed}${id}${a.from}${a.operator}`) < shortHash(`${maker.seed}${id}${b.from}${b.operator}`) ? -1 : 1)
    .filter(({ operator }) => { if (seen.has(operator)) return false; seen.add(operator); return true; }).slice(0, 4)
    .map(({ from, to, text, operator }) => ({ operator, source: named(made.source.slice(0, from) + text + made.source.slice(to)) }));
  return {
    id, kind: "try", symbol: unnamed ? `the function ${path} exports` : symbol.name, language, entrypoint, citation, broken,
    helpers: made.helpers, source: named(made.source),
    cases: spread(inputs, 6).map((args, at) => ({ id: `case-${at + 1}`, args })),
    prompt: unnamed ? `This is what \`${path}\` exports, and it runs on its own.` : `\`${symbol.name}\` runs on its own, so you can try it here.`,
  };
}
