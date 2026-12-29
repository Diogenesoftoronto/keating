/**
 * Makes the things a learner does in a lesson out of real code. Every maker
 * returns null when the code does not settle one right answer, and depends only
 * on the seed and its own subject, so an activity stays the same when the code
 * around it changes.
 */
import { baseName, isExamplePath } from "./classify.js";
import { hide, isFunction, same, wordOf, type Body, type Call, type CourseCode, type Site } from "./course-code.js";
import type {
  ArrangeActivity, CardsActivity, ExplainActivity, ImpactActivity, QuestionActivity, ReadActivity, TraceActivity, TraceStep, WireActivity, WireEdge,
} from "./course-types.js";
import { compareText, seededRandom, shortHash, shuffled } from "./hash.js";
import { lineAt } from "./lex.js";
import type { Citation, CodebaseQuestion, TourStop } from "./types.js";

export interface Maker {
  code: CourseCode;
  seed: string;
}

const MAX_TRACE_LINES = 28;
const MAX_ARRANGED_LINES = 32;
const LETTERS = "abcdefgh";

const idOf = (kind: string, ...parts: Array<string | number>) => `${kind}-${shortHash(parts.join("\0")).slice(0, 12)}`;
const chance = ({ seed }: Maker, id: string) => seededRandom(`${seed}\0${id}`);
export const code = (text: string) => `\`${text.replace(/`/g, "")}\``;
export const quoted = (text: string) => `“${text.replace(/[“”]/g, '"')}”`;
export const nameOf = ({ symbol }: Site) => symbol.parent ? `${symbol.parent}.${symbol.name}` : symbol.name;
const keyOf = (maker: Maker, site: Site) => `${maker.code.files[site.file]!.path}\0${nameOf(site)}`;
const pathOf = ({ code: { files } }: Maker, file: number) => files[file]!.path;
const moduleOf = ({ code: { index } }: Maker, file: number) => index.modules[index.files[file]!.module]!.path;

/** Words in a row: "a", "a and b", "a, b and c". */
export function listed(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)!}`;
}
const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const spelled = (amount: number) => (NUMBERS[amount] ?? String(amount)).toLowerCase();
export const count = (amount: number, one: string, many = `${one}s`) => `${spelled(amount)} ${amount === 1 ? one : many}`;

/** The comment above a declaration, unless it holds nothing but tags such as `:rtype: str`. */
export const docOf = ({ doc }: Site["symbol"]) => doc && doc.length >= 12 && !/^[:@\\]/.test(doc) ? doc.replace(/`([^`]*)`/g, (_, name: string) => code(name.trim())) : null;
const saying = (site: Site) => { const doc = docOf(site.symbol); return doc ? ` Its comment says: ${quoted(sentence(doc))}` : ""; };
/** The folder a learner sees named; the index calls the top one ".". */
export const folder = (path: string) => path === "." ? "the top folder" : path;
/** A folder or file inside a sentence. */
export const folderCode = (path: string) => path === "." ? folder(path) : code(path);

const sentence = (text: string) => /[.!?…]$/.test(text) ? text : `${text}.`;
const words = (name: string) => name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z\d]+/).filter((word) => word.length > 2);
/** How much of a name its own description repeats, from 0 to 1. */
export function giveaway(name: string, text: string): number {
  const parts = words(name);
  const said = words(text).map((word) => word.slice(0, 5));
  return parts.length ? parts.filter((word) => said.includes(word.slice(0, 5))).length / parts.length : 0;
}

/** Calls that say little about where a program goes: logging, plain getters, raising an error. */
const DULL = /^(?:log|debug|info|warn|warning|error|trace|print|println|printf|echo|noop|assert\w*|get|set|has|format|toString|String|len|min|max)$|(?:Error|Exception|Warning)$/;

function lineSpan({ symbol }: Site): number { return symbol.endLine - symbol.line + 1; }

/** Where a call leads: the function itself, or the constructor of the class it makes. */
const entered = (maker: Maker, call: Call) => maker.code.entered(call.target);

/** The lines of a function to show around one of its calls. */
function around(site: Site, line: number): [number, number] {
  const { line: start, endLine: end } = site.symbol;
  if (end - start < MAX_TRACE_LINES) return [start, end];
  const from = line - 14 <= start + 4 ? start : line - 14;
  return [from, Math.min(end, from + MAX_TRACE_LINES - 1, Math.max(line + 9, from + 12))];
}

interface Chain {
  hops: Array<{ site: Site; call: Call }>;
  end: Site;
  worth: number;
}

const hopKey = (maker: Maker, site: Site, call: Call) => `${keyOf(maker, site)}\0${call.name}`;

/** The most telling chain of calls from a function: long, crossing files, through functions that do something. `barred` hops are gone around. */
export function longestChain(maker: Maker, start: Site, most = 5, barred: ReadonlySet<string> = new Set()): Chain | null {
  const { code: reader } = maker;
  const worth = (from: Site, to: Site) => {
    if (DULL.test(to.symbol.name)) return 0.05;
    const size = lineSpan(to);
    return (size <= 2 ? 0.3 : size <= 80 ? 1 : 0.8) + (to.file === from.file ? 0 : 0.6) + (to.symbol.doc ? 0.2 : 0) + Math.min(0.5, reader.calls(to).length / 10);
  };
  let best: Chain | null = null;
  const walk = (site: Site, hops: Chain["hops"], total: number) => {
    if (hops.length >= 2 && total > (best?.worth ?? 0)) best = { hops: [...hops], end: site, worth: total };
    if (hops.length >= most) return;
    const seen = new Set<string>();
    const next = reader.calls(site).flatMap((call) => {
      const target = entered(maker, call);
      if (!target || seen.has(keyOf(maker, target)) || same(target, site) || call.name === site.symbol.name || hops.some((hop) => same(hop.site, target)) || (barred.size > 0 && barred.has(hopKey(maker, site, call)))) return [];
      seen.add(keyOf(maker, target));
      // A function written inside one already on the screen would show its answer.
      if ([...hops.map((hop) => hop.site), site].some((shown) => shown.file === target.file && shown.symbol.line <= target.symbol.endLine && target.symbol.line <= shown.symbol.endLine)) return [];
      return [{ call, target, value: worth(site, target) }];
    }).filter(({ value }) => value > 0.1).sort((a, b) => b.value - a.value || a.call.line - b.call.line).slice(0, 4);
    for (const { call, target, value } of next) walk(target, [...hops, { site, call }], total + value);
  };
  walk(start, [], 0);
  return best;
}

/** Three function names a learner could take for the next step, none of them visible in the code shown. */
function otherNames(maker: Maker, site: Site, { name: right, target }: Call, shown: string, random: () => number): string[] {
  const { code: reader } = maker;
  const names = (sites: readonly Site[]) => sites.map(({ symbol }) => symbol.name);
  const known = [...reader.taken(site.file).values()].filter((one): one is Site => one !== null);
  const taken = known.filter((one) => isFunction(one.symbol));
  /** The likeliest mistakes first: what sits beside the right answer, then what this file could call. */
  const near = [
    reader.symbols(target.file).filter((symbol) => symbol.kind === target.symbol.kind && symbol.parent === target.symbol.parent).map((symbol) => symbol.name),
    [...names(taken), ...names(reader.functions(site.file).filter(({ symbol }) => !symbol.parent || symbol.parent === site.symbol.parent))],
    names(known.flatMap((one) => reader.functions(one.file).filter(({ symbol }) => !symbol.parent || symbol.parent === one.symbol.name))),
    names([...new Set(known.map((one) => one.file))].flatMap((file) => [...reader.taken(file).values()].filter((one): one is Site => one !== null && isFunction(one.symbol)))),
  ];
  const fits = (name: string) => name !== right && name !== site.symbol.name && name.length > 2 && !DULL.test(name) && !/^__\w+__$/.test(name) && /^#?[A-Za-z_$][\w$]*[!?]?$/.test(name) && !wordOf(name).test(shown);
  return [...new Set(near.flatMap((tier) => shuffled([...new Set(tier)].filter(fits), random)))].slice(0, 3);
}

/** One step of a chain as a question, or null when too few wrong answers can be found for it. */
function traceStep(maker: Maker, { site, call }: Chain["hops"][number], next: Site, random: () => number): TraceStep | null {
  const { code: reader } = maker;
  const [from, to] = around(site, call.line);
  const shown = reader.excerpt(site.file, from, to);
  const citation = reader.cite(site.file, from, to);
  const others = shown && otherNames(maker, site, call, shown.text, random);
  if (!shown || !citation || !others || others.length < 2) return null;
  const choices = codeOptions(shuffled([call.name, ...others], random));
  const made = next.symbol.parent === call.name || !isFunction(call.target.symbol);
  return {
    symbol: nameOf(site), line: call.line, choices, citation, code: { ...shown, text: hide(shown.text, call.name) }, answer: choices.find(({ label }) => label === code(call.name))!.id,
    explanation: `${code(nameOf(site))} ${made ? "makes a" : "calls"} ${code(call.name)} on line ${call.line}. ${next.file === site.file ? "It is in the same file" : `It is in ${code(pathOf(maker, next.file))}`}.${saying(next)}`,
  };
}

/** The longest chain from a function of which every step can be asked, going around those that cannot. */
export function askableChain(maker: Maker, start: Site, most = 5): { chain: Chain; steps: TraceStep[] } | null {
  const barred = new Set<string>();
  for (let tries = 0; tries < 8; tries += 1) {
    const chain = longestChain(maker, start, most, barred);
    if (!chain) return null;
    const random = chance(maker, idOf("trace", keyOf(maker, start), nameOf(chain.end)));
    const steps = chain.hops.map((hop, at) => traceStep(maker, hop, chain.hops[at + 1]?.site ?? chain.end, random));
    if (steps.every((step) => step !== null) && maker.code.citeSite(chain.end)) return { chain, steps };
    chain.hops.forEach((hop, at) => { if (!steps[at]) barred.add(hopKey(maker, hop.site, hop.call)); });
    if (!barred.size) return null;
  }
  return null;
}

export function trace(maker: Maker, start: Site, most = 5): TraceActivity | null {
  const found = askableChain(maker, start, most);
  const citation = found && maker.code.citeSite(found.chain.end);
  if (!found || !citation) return null;
  const { chain, steps } = found;
  const end = nameOf(chain.end);
  return {
    id: idOf("trace", keyOf(maker, start), end), kind: "trace", steps,
    prompt: `Start in ${code(nameOf(start))} in ${code(pathOf(maker, start.file))}. At each step one name is missing. Say where the program goes next.`,
    end: { symbol: end, citation, note: `${NUMBERS[steps.length]} calls took you from ${code(nameOf(start))} to ${code(end)}${chain.end.file === start.file ? "" : ` in ${code(pathOf(maker, chain.end.file))}`}.` },
  };
}

/** A function with the name of one call taken out. The code is on the screen, so it can be asked about code no lesson showed. */
export function missingCall(maker: Maker, site: Site): QuestionActivity | null {
  const { code: reader } = maker;
  const id = idOf("missing", keyOf(maker, site));
  const random = chance(maker, id);
  const calls = reader.calls(site).filter(({ name }) => name !== site.symbol.name && name.length > 3 && !DULL.test(name));
  for (const call of shuffled(calls, random).slice(0, 4)) {
    const [from, to] = around(site, call.line);
    const shown = to - from < 4 ? null : reader.excerpt(site.file, from, to);
    const others = shown && otherNames(maker, site, call, shown.text, random);
    if (!shown || !others || others.length < 3) continue;
    const choices = codeOptions(shuffled([call.name, ...others], random));
    const target = entered(maker, call) ?? call.target;
    return question(maker, id, { kind: "trace", difficulty: "medium", module: moduleOf(maker, site.file), code: { ...shown, text: hide(shown.text, call.name) } }, {
      kind: "multiple_choice", level: "application", choices, correctAnswer: choices.find(({ label }) => label === code(call.name))!.id,
      prompt: `This is ${from === site.symbol.line && to === site.symbol.endLine ? "" : "part of "}${code(nameOf(site))} in ${code(pathOf(maker, site.file))}. What does it call where the name is missing?`,
      explanation: `It calls ${code(call.name)} on line ${call.line}.${saying(target)}`,
    }, [reader.cite(site.file, call.line, call.line)]);
  }
  return null;
}

const KEYWORDS = new Set(("if else for while do switch case return throw raise const let var new in of not and or is None True False null undefined true false this self await async yield func fn def class import from as with try except catch finally val auto final mut ref static void int string bool float double long char typeof instanceof delete break continue match unless until end then elif elsif nil super lambda pass del global nonlocal goto go defer range map chan struct interface type enum where impl pub use mod crate Self unsafe move dyn loop guard default").split(" "));
const EXIT = /^(?:return|throw|raise|panic!?)\b/;

/** Names a statement reads. Keys and keyword arguments only look like names. */
function readNames(text: string, language: string): Set<string> {
  const found = new Set<string>();
  for (const { 0: name, index } of text.matchAll(/(?<![\w$]|[^.]\.|->|::)[A-Za-z_$][\w$]*/g)) {
    if (KEYWORDS.has(name)) continue;
    const after = text.slice(index + name.length, index + name.length + 3);
    const before = text.slice(Math.max(0, index - 40), index).trimEnd().slice(-1);
    if (/^\s*:(?!:)/.test(after) && /[{,]/.test(before)) continue;
    if (language === "python" && /^\s*=(?!=)/.test(after) && /[(,]/.test(before)) continue;
    found.add(name);
  }
  return found;
}

/** Names a statement brings into being for the statements after it. */
function madeNames(statement: string, language: string): string[] {
  const text = statement.trim();
  const several = (pattern: string) => [...pattern.matchAll(/[A-Za-z_$][\w$]*(?!\s*:(?!:))(?![\w$])/g)].map(([name]) => name).filter((name) => !KEYWORDS.has(name) && name !== "_");
  const first = (...patterns: RegExp[]) => { for (const pattern of patterns) { const made = pattern.exec(text)?.[1]; if (made !== undefined) return several(made); } return []; };
  switch (language) {
    case "typescript": case "javascript": case "vue": case "svelte": case "astro":
      return first(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=;]/, /^(?:const|let|var)\s*([[{][^=]*[\]}])\s*(?::[^=]+)?=/, /^(?:async\s+)?function\*?\s+(\w+)/);
    case "python": return first(/^with\b[^\n]*\bas\s+(\w+)\s*:/, /^def\s+(\w+)/, /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?::[^=\n]+)?=(?!=)/);
    case "go": return first(/^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=/, /^var\s+(\w+)/);
    case "rust": return first(/^let\s+(?:mut\s+)?([^=;:]+?)\s*(?::[^=]+)?=/);
    case "kotlin": case "swift": return first(/^(?:guard\s+)?(?:val|var|let)\s+(\w+)/);
    case "ruby": return first(/^([a-z_]\w*(?:\s*,\s*[a-z_]\w*)*)\s*=(?![=~>])/);
    case "php": return first(/^\$(\w+)\s*=(?!=)/);
    case "java": case "csharp": case "c": case "cpp":
      return /^(?:return|throw|delete|goto|else|new)\b/.test(text) ? [] : first(/^(?:final\s+|const\s+|static\s+)*[A-Za-z_][\w:.]*(?:<[^;=]*>)?(?:\[\])*[\s*&]+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?:=(?!=)|;)/);
    default: return [];
  }
}

/** A check that can end the function early. */
const isCheck = (text: string) => /^(?:if|unless|guard)\b/.test(text.trim()) && /\b(?:return|throw|raise|continue|break|panic|exit)\b/.test(text) && !/\b(?:else|elif|elsif)\b/.test(text.replace(/^\s*guard[^{]*\belse\b/, ""));

/**
 * Cut a body into blocks that fit together one way only. Two neighbouring
 * statements are tied when the second needs a name the first makes, relies on
 * something the first checks, or ends the function. Neighbours that are not
 * tied could change places, so they stay together in one block. Every block is
 * then tied to the next, which leaves a single order.
 */
function blocksOf(body: Body, language: string, given: ReadonlySet<string>): { blocks: string[]; needs: string[]; checks: string[] } {
  const made = body.code.map((text) => madeNames(text, language));
  const read = body.code.map((text) => readNames(text, language));
  const known = new Map<string, number>();
  made.forEach((names, at) => { for (const name of names) if (!known.has(name)) known.set(name, at); });
  const blocks = [body.statements[0]!];
  const needs: string[] = [];
  const checks: string[] = [];
  for (let at = 1; at < body.statements.length; at += 1) {
    const before = at - 1;
    const needed = made[before]!.find((name) => known.get(name) === before && read[at]!.has(name));
    const checked = needed === undefined && isCheck(body.code[before]!) && !isCheck(body.code[at]!)
      ? [...read[before]!].find((name) => (given.has(name) || (known.get(name) ?? before) < before) && read[at]!.has(name)) : undefined;
    const ends = at === body.statements.length - 1 && (EXIT.test(body.code[at]!.trim()) || (language === "rust" && !/[;}]$/.test(body.code[at]!.trim())));
    if (needed === undefined && checked === undefined && !ends) { blocks[blocks.length - 1] += `\n${body.statements[at]!}`; continue; }
    if (needed !== undefined) needs.push(needed); else if (checked !== undefined) checks.push(checked);
    blocks.push(body.statements[at]!);
  }
  return { blocks, needs, checks };
}

export function arrange(maker: Maker, site: Site): ArrangeActivity | null {
  const { code: reader } = maker;
  const { language } = reader.files[site.file]!;
  if (language === null || lineSpan(site) > MAX_ARRANGED_LINES || lineSpan(site) < 6) return null;
  const body = reader.body(site);
  const citation = reader.citeSite(site);
  if (!body || !citation || body.statements.length < 4) return null;
  const { blocks, needs, checks } = blocksOf(body, language, readNames(body.head, language));
  if (blocks.length < 4 || blocks.length > 7 || new Set(blocks).size < 4 || blocks.some((block) => block.split("\n").length > 14)) return null;
  const id = idOf("arrange", keyOf(maker, site));
  const random = chance(maker, id);
  const order = blocks.map((_, at) => shortHash(`${id}\0${at}`).slice(0, 6));
  let mixed = shuffled(blocks.map((text, at) => ({ id: order[at]!, text })), random);
  // A shuffle can land on the answer.
  if (mixed.every((block, at) => block.text === blocks[at])) mixed = [...mixed.slice(1), mixed[0]!];
  return {
    id, kind: "arrange", symbol: nameOf(site), language, head: body.head, tail: body.tail, blocks: mixed, order, citation,
    prompt: `This is ${code(nameOf(site))} with its steps out of order. Put them back.${saying(site)}`,
    explanation: `Only one order works. ${[
      ...(needs.length ? [`${listed(needs.map(code))} must exist before the next block can use ${needs.length === 1 ? "it" : "them"}.`] : []),
      ...(checks.length ? [`${listed([...new Set(checks)].map(code))} must be checked before anything relies on ${new Set(checks).size === 1 ? "it" : "them"}.`] : []),
      ...(needs.length + checks.length < blocks.length - 1 ? ["The last block ends the function."] : []),
    ].join(" ")}`,
  };
}

/** Names a file defines that say what it is about, the most used first. */
function definedIn(maker: Maker, files: readonly number[], fits: (name: string) => boolean): Site[] {
  const { code: reader } = maker;
  const known = new Set<string>();
  return files.flatMap((file) => reader.symbols(file).flatMap((symbol) => {
    if (symbol.parent || symbol.kind === "constant" || symbol.kind === "variable" || symbol.kind === "module" || symbol.kind === "heading" || symbol.name.length < 4 || known.has(symbol.name) || !fits(symbol.name)) return [];
    known.add(symbol.name);
    return [{ file, symbol }];
  })).sort((a, b) => (b.symbol.uses ?? 0) - (a.symbol.uses ?? 0) || Number(b.symbol.exported) - Number(a.symbol.exported) || compareText(a.symbol.name, b.symbol.name)).slice(0, 3);
}

/**
 * What a file is for, so that a question about it can be reasoned out rather
 * than guessed: its opening comment, or what it defines. "" when neither says
 * anything. The name the question is about stays out of it.
 */
function aboutFile(maker: Maker, file: number, secret = ""): string {
  const { summary } = maker.code.files[file]!;
  const told = summary && summary.length >= 12 && !/^[:@\\]/.test(summary) ? sentence(summary) : "";
  if (told && !(secret && wordOf(secret).test(told))) return told;
  const defined = definedIn(maker, [file], (name) => name !== secret && !(secret && giveaway(secret, name) > 0.99));
  return defined.length ? `Defines ${listed(defined.map(({ symbol }) => code(symbol.name)))}.` : "";
}

/** Which files take a name directly? With `tests`, which tests would notice? */
export function impact(maker: Maker, site: Site, of: "source" | "test" = "source"): ImpactActivity | null {
  const { code: reader } = maker;
  const { files } = reader;
  const { name, kind } = site.symbol;
  if (site.symbol.parent || name.length < 3 || !(kind === "function" || kind === "class" || kind === "struct" || kind === "trait" || kind === "interface" || kind === "enum" || kind === "type" || kind === "macro")) return null;
  const users = reader.users(site);
  const using = new Set(users.map(({ file }) => file));
  const fits = (file: number) => file !== site.file && files[file]!.category === of && (of === "test" || !isExamplePath(files[file]!.path)) && !/(?:^|[/.])(?:index|mod|__init__)\.\w+$|\.d\.ts$/.test(files[file]!.path);
  const real = users.filter(({ file }) => fits(file));
  if (!real.length) return null;
  const definer = files[site.file]!;
  /** The best connected of some files that leave the name alone. */
  const without = (candidates: Iterable<number>, most: number) => {
    const found: number[] = [];
    for (const at of [...new Set(candidates)].filter((one) => !using.has(one) && fits(one)).sort((a, b) => files[b]!.rank - files[a]!.rank || a - b)) {
      if (found.length >= most) break;
      if (!reader.mentions(at, name)) found.push(at);
    }
    return found;
  };
  const beside = without(reader.importers(site.file), 6);
  const near = beside.length >= 6 ? [] : without([...reader.filesOf(definer.module), ...real.flatMap((use) => [...reader.filesOf(files[use.file]!.module), ...reader.importers(use.file)])].filter((one) => !beside.includes(one)), 6 - beside.length);
  const id = idOf(of === "test" ? "covers" : "impact", keyOf(maker, site));
  const random = chance(maker, id);
  const picked = shuffled(real, random).slice(0, real.length > 3 ? 3 : 4);
  const decoys = shuffled([...beside, ...near], random).slice(0, 6 - picked.length);
  if (!picked.length || decoys.length < 2 || picked.length + decoys.length < 4) return null;
  const citation = reader.citeSite(site);
  const candidates = [...picked.map(({ file, line }) => ({ path: pathOf(maker, file), about: aboutFile(maker, file, name), use: reader.cite(file, line, line) })), ...decoys.map((file) => ({ path: pathOf(maker, file), about: aboutFile(maker, file, name), use: null }))]
    .sort((a, b) => compareText(a.path, b.path));
  if (!citation || candidates.filter(({ use }) => use).length !== picked.length) return null;
  const others = users.length - picked.length;
  const sharing = decoys.filter((file) => beside.includes(file)).map((file) => code(pathOf(maker, file)));
  const found = listed(picked.map(({ file }) => code(pathOf(maker, file))).sort(compareText));
  return {
    id, kind: "impact", symbol: name, candidates, others, citation,
    prompt: of === "test"
      ? `You are about to change ${code(name)} in ${code(definer.path)}.${saying(site)} Which of these tests use it directly, so they could tell you that something broke?`
      : `You are about to change ${kind === "function" || kind === "macro" ? `what ${code(name)} does` : code(name)} in ${code(definer.path)}.${saying(site)} Which of these files use it directly, so you would check them first?`,
    hint: `${NUMBERS[picked.length]} of these ${count(candidates.length, "file")} ${picked.length === 1 ? "uses" : "use"} it.`,
    explanation: `${found} ${picked.length === 1 ? "uses" : "use"} ${code(name)}.${others > 0 ? ` So ${others === 1 ? "does one more file" : `do ${spelled(others)} more files`} that ${others === 1 ? "is" : "are"} not listed here.` : ""}${sharing.length ? ` ${listed(sharing)} ${sharing.length === 1 ? "takes" : "take"} other names from ${code(definer.path)}, but not this one.` : ""}`,
  };
}

interface Arrow { from: number; to: number; weight: number; file: number; line: number }

/** Most arrows a drawing holds before it is a knot. */
const MAX_ARROWS = 8;

/** Nodes that hang together, grown from the ones that matter here, with every arrow between them. */
function wire(maker: Maker, id: string, seeds: readonly number[], arrows: readonly Arrow[], { label, path, about }: Record<"label" | "path" | "about", (node: number) => string>, prompt: string): WireActivity | null {
  const chosen: number[] = seeds.slice(0, 2);
  let drawn = 0;
  while (chosen.length < 6) {
    const pull = new Map<number, { arrows: number; weight: number }>();
    for (const { from, to, weight } of arrows) {
      const next = chosen.includes(from) && !chosen.includes(to) ? to : chosen.includes(to) && !chosen.includes(from) ? from : null;
      if (next === null) continue;
      const known = pull.get(next) ?? { arrows: 0, weight: 0 };
      pull.set(next, { arrows: known.arrows + 1, weight: known.weight + weight });
    }
    const [next] = [...pull].filter(([, one]) => drawn + one.arrows <= MAX_ARROWS)
      .map(([node, one]) => ({ node, arrows: one.arrows, value: Math.min(one.weight, 8) / 8 + (one.arrows <= 2 ? 1 : one.arrows === 3 ? 0.5 : 0) })).sort((x, y) => y.value - x.value || x.node - y.node);
    if (!next) break;
    chosen.push(next.node);
    drawn += next.arrows;
  }
  const between = arrows.filter(({ from, to }) => chosen.includes(from) && chosen.includes(to));
  if (chosen.length < 4 || between.length < 3) return null;
  const { code: reader } = maker;
  const random = chance(maker, id);
  const oneWay = between.filter(({ from, to }) => !between.some((other) => other.from === to && other.to === from));
  const missing = new Set(shuffled(oneWay, random).slice(0, Math.min(3, Math.floor(between.length / 2))));
  if (!missing.size) return null;
  const nodes = [...chosen].sort((a, b) => compareText(path(a), path(b))).map((node) => ({ id: idOf("n", path(node)), label: label(node), path: path(node), about: about(node), node }));
  if (new Set(nodes.map((node) => node.label)).size !== nodes.length) return null;
  const nodeId = (node: number) => nodes.find((one) => one.node === node)!.id;
  const edges = between.map((arrow): { edge: WireEdge | null; missing: boolean } => {
    const citation = reader.cite(arrow.file, arrow.line, arrow.line);
    return { edge: citation && { from: nodeId(arrow.from), to: nodeId(arrow.to), citation }, missing: missing.has(arrow) };
  });
  if (edges.some(({ edge }) => !edge)) return null;
  return {
    id, kind: "wire", nodes: nodes.map(({ node: _, ...rest }) => rest),
    given: edges.flatMap(({ edge, missing: left }) => edge && !left ? [edge] : []),
    missing: edges.flatMap(({ edge, missing: left }) => edge && left ? [edge] : []),
    prompt: `${prompt} ${missing.size === 1 ? "One arrow is missing. Draw it." : `${NUMBERS[missing.size]} arrows are missing. Draw them.`}`,
  };
}

/** How the parts of the repository lean on one another. `seeds` are the parts it is about. */
export function wireModules(maker: Maker, seeds: readonly number[]): WireActivity | null {
  const { index } = maker.code;
  const counts = (at: number) => { const { kind } = index.modules[at]!; return kind === "source" || seeds.includes(at); };
  const strongest = new Map<string, Arrow>();
  index.files.forEach((file, at) => {
    if (file.category !== "source" || !counts(file.module)) return;
    for (const edge of file.imports) {
      const to = index.files[edge.to]!.module;
      if (to === file.module || !counts(to) || index.files[edge.to]!.category !== "source") continue;
      const key = `${file.module}>${to}`;
      const known = strongest.get(key);
      const weight = index.modules[file.module]!.dependsOn.find((one) => one.to === to)?.edges ?? 1;
      if (!known || (edge.names?.length ?? 0) > (index.files[known.file]!.imports.find((one) => one.line === known.line)?.names?.length ?? 0)) strongest.set(key, { from: file.module, to, weight, file: at, line: edge.line });
    }
  });
  const path = (at: number) => index.modules[at]!.path;
  const about = (at: number) => { const { purpose, purposeSource } = index.modules[at]!; return purposeSource === "derived" || purpose.length < 12 ? definesOf(maker, path(at), maker.code.filesOf(at))[0]?.text ?? "" : sentence(purpose); };
  return wire(maker, idOf("wire", "modules", ...seeds.slice(0, 2).map(path)), seeds, [...strongest.values()], { label: (at) => folder(path(at)), path, about }, "These are parts of the repository. An arrow goes from a part to a part it uses.");
}

/** The same for the files of one part. */
export function wireFiles(maker: Maker, seeds: readonly number[], among: ReadonlySet<number>): WireActivity | null {
  const { files } = maker.code;
  const arrows = [...among].sort((a, b) => a - b).flatMap((from) => files[from]!.imports.filter((edge) => among.has(edge.to)).map((edge): Arrow => ({ from, to: edge.to, weight: edge.names?.length ?? 1, file: from, line: edge.line })));
  const path = (at: number) => files[at]!.path;
  const label = (at: number) => { const base = baseName(path(at)); return [...among].some((other) => other !== at && baseName(path(other)) === base) ? path(at) : base; };
  return wire(maker, idOf("wire", ...seeds.slice(0, 2).map(path)), seeds, arrows, { label, path, about: (at) => aboutFile(maker, at) }, "An arrow goes from a file to a file it uses.");
}

type Payload = CodebaseQuestion["question"];
function question(maker: Maker, id: string, about: Pick<CodebaseQuestion, "kind" | "difficulty" | "module"> & Partial<Pick<CodebaseQuestion, "code">>, payload: Omit<Payload, "id">, citations: Array<Citation | null>): QuestionActivity | null {
  if (citations.some((citation) => !citation)) return null;
  return { id, kind: "question", question: { id, ...about, question: { id, ...payload } as Payload, citations: citations as Citation[], stopId: null } };
}

function options(labels: readonly string[]): Array<{ id: string; label: string }> { return labels.map((label, at) => ({ id: LETTERS[at]!, label })); }
/** Names or paths to choose from. */
const codeOptions = (names: readonly string[]) => options(names.map(code));

/** What a declaration's comment says of it, with its own name taken out. Null when there is none, or it gives the name away. */
export function description({ symbol }: Site): string | null {
  const doc = docOf(symbol);
  return !doc || doc.length < 18 || doc.endsWith("…") || giveaway(symbol.name, doc) > 0.67 ? null : sentence(hide(doc, symbol.name));
}

/** Match what comments say with the names they are written above. */
export function matchNames(maker: Maker, sites: readonly Site[], topic: string): QuestionActivity | null {
  const { code: reader } = maker;
  const id = idOf("names", ...sites.map((site) => keyOf(maker, site)).sort(compareText));
  const random = chance(maker, id);
  const known = new Set<string>();
  const items = shuffled(sites, random).flatMap((site) => {
    const text = description(site);
    if (!text || known.has(text) || known.has(site.symbol.name)) return [];
    known.add(text).add(site.symbol.name);
    return [{ site, text }];
  });
  const asked = items.slice(0, 4);
  if (asked.length < 3) return null;
  const choices = codeOptions(shuffled(items.slice(0, asked.length + 1).map(({ site }) => site.symbol.name), random));
  const matches = asked.map(({ site }) => choices.find(({ label }) => label === code(site.symbol.name))!.id);
  return question(maker, id, { kind: "structure", difficulty: "medium", module: moduleOf(maker, asked[0]!.site.file) }, {
    kind: "matching", level: "comprehension", prompt: `These comments are written above functions and types in ${topic}. Which name belongs to which?`,
    items: asked.map(({ text }) => text), choices, correctMatches: matches, correctAnswer: asked.map(({ text }, at) => `${text}:${matches[at]}`).join("; "),
    uniqueMatches: true, itemLabel: "Comment", choiceLabel: "Name",
    explanation: `${listed([...new Set(asked.map(({ site }) => site.file))].map((file) => `${listed(asked.filter(({ site }) => site.file === file).map(({ site }) => code(site.symbol.name)))} ${asked.filter(({ site }) => site.file === file).length === 1 ? "is" : "are"} in ${code(pathOf(maker, file))}`))}.`,
  }, asked.map(({ site }) => reader.citeSite(site)));
}

interface Row { path: string; text: string; citations: Array<Citation | null> }

/** What a file or folder defines, for one that does not say what it is for. */
function definesOf(maker: Maker, path: string, files: readonly number[]): Row[] {
  const defined = definedIn(maker, files.filter((file) => maker.code.files[file]!.category === "source"), (name) => giveaway(name, path) === 0);
  return defined.length < 3 ? [] : [{ path, text: `Defines ${listed(defined.map(({ symbol }) => code(symbol.name)))}.`, citations: defined.map((site) => maker.code.citeSite(site)) }];
}

function whichIsWhich(maker: Maker, all: readonly Row[], what: "folder" | "file"): QuestionActivity | null {
  const rows = all.filter(({ text }, at) => all.findIndex((other) => other.text === text) === at).slice(0, 5);
  if (rows.length < 3) return null;
  const id = idOf(`${what}s`, ...rows.map(({ path }) => path));
  const random = chance(maker, id);
  const asked = shuffled(rows, random).slice(0, 4);
  const choices = options(shuffled(rows.map(({ path }) => folderCode(path)), random));
  const matches = asked.map(({ path }) => choices.find(({ label }) => label === folderCode(path))!.id);
  return question(maker, id, { kind: "structure", difficulty: "easy", module: what === "folder" ? asked[0]!.path : moduleOf(maker, maker.code.file(asked[0]!.path)!) }, {
    kind: "matching", level: "comprehension", prompt: `Which ${what} is which? Match each one with what it holds.`,
    items: asked.map(({ text }) => text), choices, correctMatches: matches, correctAnswer: asked.map(({ text }, at) => `${text}:${matches[at]}`).join("; "),
    uniqueMatches: true, itemLabel: "What it holds", choiceLabel: what === "folder" ? "Folder" : "File",
    explanation: `The descriptions come from the ${what}s themselves: their opening comments, their README, or the names they define.`,
  }, asked.flatMap(({ citations }) => citations));
}

/** Match folders with what the project says they are for or, where it says nothing, with what they define. */
export function matchParts(maker: Maker, modules: readonly number[]): QuestionActivity | null {
  const { code: reader } = maker;
  return whichIsWhich(maker, modules.flatMap((at): Row[] => {
    const module = reader.index.modules[at]!;
    const [key] = module.keyFiles;
    const told = module.purposeSource === "derived" || module.purpose.length < 20 || module.purpose.endsWith("…") ? null : sentence(hide(hide(module.purpose, module.path), module.name));
    return told && key !== undefined && giveaway(module.name, told) <= 0.5
      ? [{ path: module.path, text: told, citations: [reader.cite(key, 1, Math.min(8, reader.files[key]!.lines))] }] : definesOf(maker, module.path, reader.filesOf(at));
  }), "folder");
}

/** The same for single files, by their opening comments. */
export function matchFiles(maker: Maker, files: readonly number[]): QuestionActivity | null {
  const { code: reader } = maker;
  return whichIsWhich(maker, files.flatMap((at): Row[] => {
    const { path, summary, lines } = reader.files[at]!;
    const base = baseName(path).replace(/\.\w+$/, "");
    const told = !summary || summary.length < 20 || summary.endsWith("…") ? null : sentence(hide(hide(summary, path), base));
    return told && giveaway(base, told) <= 0.5 ? [{ path, text: told, citations: [reader.cite(at, 1, Math.min(8, lines))] }] : definesOf(maker, path, [at]);
  }), "file");
}

/** Names every program has, which say nothing about where to look. */
const OPENERS = /^(?:constructor|__init__|initialize|init|__construct|new|main)$/;

/** From what is wanted to where it is. */
export function whereIs(maker: Maker, site: Site): QuestionActivity | null {
  const { code: reader } = maker;
  const { files } = reader;
  const { name, parent = "" } = site.symbol;
  const file = files[site.file]!;
  const base = baseName(file.path).replace(/\.\w+$/, "");
  const told = description(site);
  if (OPENERS.test(name) || (!told && [name, parent].some((one) => giveaway(one, base) > 0.5 || giveaway(base, one) > 0.5))) return null;
  const id = idOf("where", keyOf(maker, site));
  const random = chance(maker, id);
  const declares = (at: number) => reader.symbols(at).some((symbol) => symbol.name === name);
  const users = new Set(reader.users(site).map((use) => use.file));
  const others = [...new Set([...users, ...reader.filesOf(file.module), ...file.imports.map((edge) => edge.to)])]
    .filter((at) => at !== site.file && files[at]!.category === file.category && files[at]!.language === file.language && !declares(at))
    .sort((a, b) => Number(users.has(b)) - Number(users.has(a)) || files[b]!.rank - files[a]!.rank || a - b).slice(0, 8);
  const picked = shuffled(others, random).slice(0, 3);
  if (picked.length < 2) return null;
  const choices = codeOptions([site.file, ...picked].map((at) => files[at]!.path).sort(compareText));
  /** Words a path shares with what is wanted. Easy means that the paths alone lead there, hard that they lead elsewhere. */
  const wanted = words(`${told ? "" : nameOf(site)} ${site.symbol.doc ?? ""}`).map((word) => word.slice(0, 5));
  const hints = ({ path }: { path: string }) => new Set(words(path).map((word) => word.slice(0, 5)).filter((word) => wanted.includes(word))).size;
  const lead = hints(file) - Math.max(...picked.map((at) => hints(files[at]!)));
  return question(maker, id, { kind: "locate", difficulty: lead > 0 ? "easy" : lead === 0 ? "medium" : "hard", module: moduleOf(maker, site.file) }, {
    kind: "multiple_choice", level: "recall", choices, correctAnswer: choices.find(({ label }) => label === code(file.path))!.id,
    prompt: told ? `You need the code behind this comment: ${quoted(told)} Which file do you open?` : `You want to change ${isFunction(site.symbol) ? `how ${code(nameOf(site))} works` : code(nameOf(site))}. Which file do you open?`,
    explanation: `${code(nameOf(site))} is defined in ${code(file.path)}, on line ${site.symbol.line}.`,
  }, [reader.citeSite(site)]);
}

/** Which function calls this one? Asked only where the wrong choices never write its name. */
export function whoCalls(maker: Maker, site: Site, scope: readonly number[]): QuestionActivity | null {
  const { code: reader } = maker;
  const { name } = site.symbol;
  if (DULL.test(name) || name.length < 4) return null;
  const users = [site.file, ...reader.users(site).map((use) => use.file)].filter((file) => reader.files[file]!.category === "source");
  const callers = users.slice(0, 12).flatMap((file) => reader.functions(file).filter((caller) => !same(caller, site) && lineSpan(caller) >= 3).flatMap((caller) => {
    const call = reader.calls(caller).find(({ target }) => same(target, site));
    return call ? [{ caller, line: call.line }] : [];
  }));
  const id = idOf("callers", keyOf(maker, site));
  const random = chance(maker, id);
  const [right] = shuffled(callers.filter(({ caller }) => caller.symbol.name !== name), random);
  if (!right) return null;
  const label = (one: Site) => `${code(nameOf(one))} in ${code(baseName(pathOf(maker, one.file)))}`;
  const calling = new Set(callers.map(({ caller }) => caller.symbol.name));
  const labels = [label(right.caller)];
  // Functions beside the caller make the best wrong choices, then those of the files around it.
  const strangers = [[right.caller.file], [...new Set([...users, ...scope])].filter((file) => file !== right.caller.file).slice(0, 12)]
    .flatMap((files) => shuffled(files.flatMap((file) => reader.functions(file)), random));
  for (const stranger of strangers) {
    if (labels.length >= 4) break;
    if (lineSpan(stranger) < 3 || same(stranger, site) || calling.has(stranger.symbol.name) || labels.includes(label(stranger)) || /^__\w+__$/.test(stranger.symbol.name)) continue;
    const view = reader.masked(stranger);
    if (view && !wordOf(name).test(view.code)) labels.push(label(stranger));
  }
  if (labels.length < 3) return null;
  const choices = options(shuffled(labels, random));
  return question(maker, id, { kind: "trace", difficulty: "medium", module: moduleOf(maker, site.file) }, {
    kind: "multiple_choice", level: "comprehension", choices, correctAnswer: choices.find((choice) => choice.label === labels[0])!.id,
    prompt: `One of these functions calls ${code(nameOf(site))}. Which one?${saying(site)}`,
    explanation: `${code(nameOf(right.caller))} calls it on line ${right.line} of ${code(pathOf(maker, right.caller.file))}.`,
  }, [reader.cite(right.caller.file, right.line, right.line)]);
}

/** The calls of one function, in the order it writes them. Only calls every run comes past in turn are asked about. */
export function callOrder(maker: Maker, site: Site): QuestionActivity | null {
  const { code: reader } = maker;
  const body = reader.body(site);
  if (!body || lineSpan(site) > 90) return null;
  const seen = new Map<string, number>();
  for (const { name, line } of reader.calls(site)) if (!DULL.test(name) && !seen.has(name)) seen.set(name, line);
  const straight = [...seen].filter(([name]) => body.code.some((statement) => !/^\s*(?:if|for|while|switch|match|try|unless|elif|else|with|do|case|when)\b/.test(statement) && !/=>|\bfunction\b|\blambda\b|\bfunc\s*\(/.test(statement) && wordOf(name).test(statement)));
  const lines = new Set(straight.map(([, line]) => line));
  if (straight.length < 3 || lines.size !== straight.length) return null;
  const id = idOf("order", keyOf(maker, site));
  const asked = straight.slice(0, 5).map(([name]) => name);
  let items = shuffled(asked, chance(maker, id));
  if (items.every((name, at) => name === asked[at])) items = [...items.slice(1), items[0]!];
  return question(maker, id, { kind: "trace", difficulty: "medium", module: moduleOf(maker, site.file) }, {
    kind: "ordering", level: "comprehension", items: items.map(code), correctAnswers: asked.map(code),
    prompt: `${code(nameOf(site))} in ${code(pathOf(maker, site.file))} calls these one after another. Put them in that order, first to last.`,
    explanation: `${listed(straight.slice(0, 5).map(([name, line]) => `${code(name)} on line ${line}`))}.`,
  }, straight.slice(0, 5).map(([, line]) => reader.cite(site.file, line, line)));
}

/** First line of the comment that belongs to a declaration, or the declaration's own. */
function commentLine(maker: Maker, { file, symbol }: Site): number {
  const source = maker.code.source(file);
  if (!source || !symbol.doc) return symbol.line;
  const start = source.lineStarts[symbol.line - 1]!;
  let from = symbol.line;
  for (let at = source.comments.length - 1; at >= 0; at -= 1) {
    const comment = source.comments[at]!;
    if (comment.start >= start) continue;
    const between = source.code.slice(comment.end, source.lineStarts[from - 1]!);
    if (/[^\s]/.test(between.replace(/^\s*(?:@[\w.]+(?:\([^()]*\))?|#\[[^\]]*\])\s*$/gm, ""))) break;
    from = lineAt(source.lineStarts, comment.start);
  }
  return from;
}

/** Lines to read, for a declaration the tour does not stop at. */
export function reading(maker: Maker, site: Site): ReadActivity | null {
  const { code: reader } = maker;
  const from = Math.max(commentLine(maker, site), site.symbol.line - 12);
  const citation = reader.cite(site.file, from, Math.min(site.symbol.endLine, from + 59));
  if (!citation) return null;
  const users = reader.users(site).filter(({ file }) => reader.files[file]!.category === "source").length;
  const calls = new Set(reader.calls(site).map(({ name }) => name).filter((name) => !DULL.test(name)));
  const ends = reader.exits(site).length;
  return {
    id: idOf("read", keyOf(maker, site)), kind: "read", stopId: null, title: `${code(nameOf(site))} in ${code(baseName(pathOf(maker, site.file)))}`, symbols: [site.symbol.name], citation,
    why: `${users > 1 ? `${NUMBERS[users] ?? users} other files rely on ${code(nameOf(site))}. ` : ""}As you read, look for ${calls.size ? `what it hands to ${listed([...calls].slice(0, 3).map(code))}` : "what goes in and what comes back"}.${ends ? " Then find where it gives up with an error, and why." : ""}`,
  };
}

export function readingOfStop(stop: TourStop): ReadActivity {
  return { id: stop.id, kind: "read", stopId: stop.id, title: stop.title, why: stop.why, symbols: stop.symbols, citation: stop.citation };
}

/** The project's opening words: its title and the paragraph that says what it is. */
export function readingOfReadme(maker: Maker): ReadActivity | null {
  const { code: reader } = maker;
  const { readme, repo } = reader.index;
  const file = readme ? reader.file(readme.path) : undefined;
  const lines = file === undefined ? null : reader.lines(file);
  if (!readme || file === undefined || !lines) return null;
  const opening = readme.summary.split(/\s+/).slice(0, 4).join(" ").replace(/[*_`]/g, "");
  const at = opening ? lines.slice(0, 80).findIndex((line) => line.replace(/[*_`]/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").includes(opening)) : -1;
  let end = at < 0 ? Math.min(lines.length, 24) : at + 1;
  while (at >= 0 && end < lines.length && lines[end]!.trim()) end += 1;
  const from = Math.max(1, end - 39);
  const citation = reader.cite(file, from, end);
  return citation && { id: idOf("read", readme.path), kind: "read", stopId: null, title: `${repo.name} in its own words`, why: "This is how the project introduces itself. Look for what it does, and for whom.", symbols: [], citation };
}

/** A test that puts a declaration to use, from its first line to its last. */
export interface TestBlock {
  site: Site;
  file: number;
  from: number;
  to: number;
  read: ReadActivity;
}

const ASSERTION = /\b(?:expect|assert\w*|should|require|check|verify)\b\s*[.(!]|\bassert\b|\bt\.(?:Error|Fatal|Fail)\w*\(|\braises\(/;

export function readingOfTest(maker: Maker, site: Site): TestBlock | null {
  const { code: reader } = maker;
  const { name } = site.symbol;
  for (const { file } of reader.users(site).filter((use) => reader.files[use.file]!.category === "test").slice(0, 4)) {
    const source = reader.source(file);
    if (!source) continue;
    const spans = [
      ...reader.functions(file).map(({ symbol }) => [symbol.line, symbol.endLine] as const),
      // In JavaScript a test is a call, not a declaration.
      ...[...source.code.matchAll(/(?<![\w$.])(?:it|test)(?:\.\w+)*\s*\(/g)].map((match) => { const open = match.index + match[0].length - 1; return [lineAt(source.lineStarts, match.index), lineAt(source.lineStarts, Math.max(open, source.partner[open]!))] as const; }),
    ].filter(([from, to]) => to - from >= 3 && to - from < 40).sort((a, b) => a[0] - b[0]);
    for (const [from, to] of spans) {
      const inside = source.code.slice(source.lineStarts[from - 1]!, source.lineStarts[to] ?? source.code.length);
      const citation = wordOf(name).test(inside) && ASSERTION.test(inside) ? reader.cite(file, from, to) : null;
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
  const point = (at: number, text: string) => { const citation = reader.cite(file, at, at); return citation ? [{ text: `${text} ${code(lines[at - 1]!.trim().slice(0, 160))}`, citation }] : []; };
  const numbers = Array.from({ length: to - from + 1 }, (_, at) => from + at);
  const calls = numbers.filter((at) => wordOf(name).test(masked[at - 1]!)).slice(0, 1);
  const insists = numbers.filter((at) => ASSERTION.test(masked[at - 1]!) && !calls.includes(at)).slice(0, 3);
  const points = [...calls.flatMap((at) => point(at, `It puts ${code(name)} to use:`)), ...insists.flatMap((at) => point(at, "It insists on this:"))];
  return points.length < 2 ? null : { id: idOf("explain", pathOf(maker, file), name), kind: "explain", points, prompt: `Think back to that test. What would have to go wrong in ${code(name)} for it to fail?` };
}

/** Which of these does a test use? */
export function testUses(maker: Maker, file: number): QuestionActivity | null {
  const { code: reader } = maker;
  const test = reader.files[file]!;
  const used = [...reader.taken(file).values()].filter((site): site is Site => site !== null && reader.files[site.file]!.category === "source" && (isFunction(site.symbol) || site.symbol.kind === "class" || site.symbol.kind === "struct"));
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

/** A plan for a change of the learner's own, held against what the graph says it reaches. */
export function explainPlan(maker: Maker, site: Site): ExplainActivity | null {
  const { code: reader } = maker;
  const { name } = site.symbol;
  const own = reader.cite(site.file, site.symbol.line, site.symbol.line);
  const users = reader.users(site);
  const some = (uses: typeof users) => `${listed(uses.slice(0, 3).map(({ file }) => code(pathOf(maker, file))))}${uses.length > 3 ? `, and ${uses.length - 3} more` : ""}`;
  const program = users.filter(({ file }) => reader.files[file]!.category === "source");
  const tests = users.filter(({ file }) => reader.files[file]!.category === "test");
  const at = (use: { file: number; line: number }) => reader.cite(use.file, use.line, use.line);
  const points = [
    { text: `Start where it is defined: ${code(pathOf(maker, site.file))}, line ${site.symbol.line}.`, citation: own },
    ...(program[0] ? [{ text: `Then change every file that uses it: ${some(program)}.`, citation: at(program[0]) }] : []),
    ...(tests[0] ? [{ text: `Run the tests that use it, and add one for the new behaviour: ${some(tests)}.`, citation: at(tests[0]) }] : []),
  ].flatMap(({ text, citation }) => citation ? [{ text, citation }] : []);
  return points.length < 2 ? null : {
    id: idOf("plan", keyOf(maker, site)), kind: "explain", points,
    prompt: `Write your plan for ${code(name)}. Where do you start, what else has to change, and how would you know that it works?`,
  };
}

/** Explain one function to someone new, held against what the index knows of it. */
export function explain(maker: Maker, site: Site): ExplainActivity | null {
  const { code: reader } = maker;
  const own = reader.citeSite(site);
  if (!own) return null;
  const points: ExplainActivity["points"] = [];
  const add = (text: string, citation: Citation | null) => { if (citation) points.push({ text, citation }); };
  if (docOf(site.symbol)) { const from = Math.max(1, commentLine(maker, site)); add(`What it is for. Its comment says: ${quoted(sentence(docOf(site.symbol)!))}`, reader.cite(site.file, from, Math.max(from, site.symbol.line))); }
  const calls = new Map<string, Call>();
  for (const call of reader.calls(site)) if (!DULL.test(call.name) && !calls.has(call.name)) calls.set(call.name, call);
  const chosen = [...calls.values()].slice(0, 3);
  if (chosen.length) add(`What it relies on: it calls ${listed(chosen.map((call) => code(call.name)))}.`, reader.cite(site.file, chosen[0]!.line, chosen.at(-1)!.line));
  const [end] = reader.exits(site);
  if (end !== undefined) add(`When it stops early: ${code((reader.lines(site.file)![end - 1] ?? "").trim().slice(0, 100))}`, reader.cite(site.file, end, end));
  const users = site.symbol.parent ? [] : reader.users(site).filter(({ file }) => reader.files[file]!.category === "source");
  if (users.length) add(`Who relies on it: ${listed(users.slice(0, 3).map(({ file }) => code(pathOf(maker, file))))}${users.length > 3 ? `, and ${users.length - 3} more` : ""}.`, reader.cite(users[0]!.file, users[0]!.line, users[0]!.line));
  if (points.length < 2) return null;
  const asked = ["what is it for", ...(chosen.length ? ["what does it rely on"] : []), ...(end !== undefined ? ["when does it give up"] : []), ...(users.length ? ["who relies on it"] : [])];
  return { id: idOf("explain", keyOf(maker, site)), kind: "explain", points, prompt: `Explain ${code(nameOf(site))} to someone who has never opened this repository: ${listed(asked)}?` };
}

/** Tell a chain of calls back as one story. */
export function explainChain(maker: Maker, start: Site, activity: TraceActivity): ExplainActivity | null {
  const { code: reader } = maker;
  const points = activity.steps.flatMap((step) => {
    const file = reader.file(step.citation.path)!;
    const right = step.choices.find((choice) => choice.id === step.answer)!.label;
    const citation = reader.cite(file, step.line, step.line);
    const from = reader.functionAt(file, step.line);
    const call = from && reader.calls(from).find(({ name, line }) => name === right && line === step.line);
    return citation ? [{ text: `${code(step.symbol)} hands over to ${code(right)}.${call ? saying(entered(maker, call) ?? call.target) : ""}`, citation }] : [];
  });
  return points.length < 2 ? null : {
    id: idOf("explain", keyOf(maker, start), "path"), kind: "explain", points,
    prompt: `Tell it back as a story, in a few sentences. What happens between ${code(nameOf(start))} and ${code(activity.end.symbol)}?`,
  };
}

/** Names worth knowing by heart, with what their own comments say. */
export function cards(maker: Maker, sites: readonly Site[], title: string): CardsActivity | null {
  const known = new Set<string>();
  const made = sites.flatMap((site) => {
    const doc = docOf(site.symbol);
    const citation = maker.code.citeSite(site);
    if (!doc || !citation || known.has(nameOf(site)) || known.has(doc)) return [];
    known.add(nameOf(site)).add(doc);
    return [{ id: idOf("card", keyOf(maker, site)), front: code(nameOf(site)), back: `${sentence(doc)} In ${code(pathOf(maker, site.file))}.`, citation }];
  });
  const whole = made.filter(({ back }) => !back.includes("…"));
  const kept = (whole.length < 3 ? made : whole).slice(0, 6);
  return kept.length < 3 ? null : { id: idOf("cards", ...kept.map((card) => card.id)), kind: "cards", title, cards: kept };
}
