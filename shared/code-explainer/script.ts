/**
 * The words of an explainer when no model writes them: the outline's own, joined
 * so they read well aloud. Also names things the way a narrator would.
 */
import {
  CODE_EXPLAINER_LIMITS, codeExplainerWords, type CodeExplainerChange, type CodeExplainerOutline, type CodeExplainerOutlineStep,
} from "../../packages/learner-contracts/src/code-explainer.js";
import { plainText, startOf } from "./text.js";
import { TIMING_DEFAULTS } from "./timing.js";

/** Longer than this and a viewer looks at one piece of code for more than half a minute. */
const STEP_NARRATION = 480;
/** What the steps share, once the opening, the overview and the recap have had their part. */
const STEPS_NARRATION = 6_400;
/** The part of a video's length its steps share. */
const STEPS_SHARE = 0.55;
/** Characters a narrator says in a second, with the spaces between them. */
const PACE = 15;
/** Room for one good sentence. A video with too many steps for its length runs over rather than saying nothing. */
const LEAST_NARRATION = 120;
const NUMBERS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];

export const spell = (count: number): string => NUMBERS[count] ?? String(count);
export const counted = (count: number, thing: string): string => `${spell(count)} ${thing}${count === 1 ? "" : "s"}`;
export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
export const clean = (text: string): string => plainText(text).replace(/\s+/g, " ").trim();
export const sentence = (text: string): string => /[.!?。！？…]["'”’)\]]*$/.test(text) ? text : `${text}.`;
export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Shortens a label at a word, and says so. */
export function trimLabel(text: string, limit: number): string {
  const label = clean(text);
  if (label.length <= limit) return label;
  const cut = startOf(label, limit - 1);
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space > limit / 2 ? space : cut.length).replace(/[\s,;:.–—-]+$/, "")}…`;
}

const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf)\.$/i;

function sentencesOf(text: string): string[] {
  const sentences: string[] = [];
  for (const part of text.split(/(?<=[.!?。！？]["'”’)\]]*)\s+/)) {
    if (sentences.length && ABBREVIATION.test(sentences.at(-1)!)) sentences.push(`${sentences.pop()!} ${part}`);
    else sentences.push(part);
  }
  return sentences;
}

/** Keeps the whole sentences that fit. The first one may run on to `longest`, because half a sentence helps nobody. */
export function trimSentences(text: string, limit: number, longest: number = limit): string {
  const [first = "", ...rest] = sentencesOf(clean(text));
  let kept = trimLabel(first, longest);
  for (const next of rest) {
    if (kept.length + 1 + next.length > limit) break;
    kept = `${kept} ${next}`;
  }
  return kept;
}

export const IDENTIFIER = /^[\p{L}_$][\p{L}\p{N}_$]*(?:(?:\.|::|#)[\p{L}_$][\p{L}\p{N}_$]*)*$/u;
const UNNAMED = /^(?:default|exports|module|anonymous)$/;

/** The own name of `Store.save` or `fs::read`. */
export const lastPart = (name: string): string => name.split(/\.|::|#/).at(-1)!;
export const codeSpans = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]!.replace(/\(.*\)$/, "").trim());
/** A spoken word without the punctuation around it, and the name it stands for: `parse()` and "parse's" both mean parse. */
export const barePart = (word: string): string => word.replace(/^[^\p{L}\p{N}_$]+|[^\p{L}\p{N}_$]+$/gu, "");
export const nameIn = (word: string): string => barePart(word).replace(/['’]s$/, "");

/** What some code defines first, when that is a name a diagram has room for. */
export const leadSymbol = ({ symbols }: { symbols?: readonly string[] }): string | undefined =>
  symbols?.find((name) => IDENTIFIER.test(name) && !UNNAMED.test(name) && name.length <= CODE_EXPLAINER_LIMITS.nodeLabel);

export function uniqueId(wanted: string, taken: Set<string>): string {
  let id = wanted;
  for (let count = 2; taken.has(id); count++) id = `${wanted}-${count}`;
  taken.add(id);
  return id;
}

/** An edge of the outline with its far end found. */
export interface Link {
  /** The id of another step, or the name of something outside the outline. */
  to: string;
  stop?: Stop;
  label?: string;
  /** What to look for in the code: the name in the label, or else what the far end defines. */
  name?: string;
  /** Where the connection is written, when that line is in the step's range. */
  line?: number;
}

/** A step of the outline with what its scene needs to know. */
export interface Stop {
  step: CodeExplainerOutlineStep;
  /** The id its scene will have. */
  id: string;
  /** What to call its file: the name, with the folder when the name alone could mean another file. */
  place: string;
  links: Link[];
}

/** File names so common that they say nothing without their folder. */
const COMMON_NAME = /^(?:index|mod|page|route|layout|__init__|__main__|\[.*\])\./;
/** What to call a file: its name, with the folder when the name alone could be anything. */
export const placeOf = (path: string, vague = COMMON_NAME.test(baseName(path))): string => vague ? path.split("/").slice(-2).join("/") : baseName(path);

/** The path of a file in a sentence, but not in a web address. */
const FILE_PATH = /(?<![\p{L}\p{N}_/:.@-])(?:[\p{L}\p{N}_@.$+[\]-]+\/)+[\p{L}\p{N}_@.$+[\]-]*\.[a-z]\w*/giu;

/**
 * Leaves the folders out of the paths in a text. A listener cannot follow them,
 * and the picture shows where things are. A path keeps them when its file would
 * sound the same as another one that is talked about.
 */
export function withoutFolders(text: string, known: readonly string[] = []): string {
  const paths = [...known, ...text.match(FILE_PATH) ?? []];
  return text.replace(FILE_PATH, (path) => paths.some((other) => other !== path && placeOf(other) === placeOf(path)) ? path : placeOf(path));
}

export function stopsOf({ steps }: CodeExplainerOutline): Stop[] {
  const taken = new Set(steps.flatMap((step) => step.id ?? []));
  const stops = steps.map((step, index): Stop => {
    const twin = steps.some((other) => other.path !== step.path && baseName(other.path) === baseName(step.path));
    return { step, id: step.id ?? uniqueId(`step-${index + 1}`, taken), place: trimLabel(placeOf(step.path, twin || undefined), CODE_EXPLAINER_LIMITS.nodeLabel), links: [] };
  });
  const find = (name: string) => stops.find((stop) => stop.id === name) ?? stops.find(({ step }) => step.symbols?.[0] === name)
    ?? stops.find(({ step }) => step.symbols?.includes(name)) ?? stops.find(({ step }) => step.path === name);
  for (const { step, id, links } of stops) {
    for (const edge of step.edges ?? []) {
      const stop = find(edge.to);
      const to = stop?.id ?? clean(edge.to);
      if (!to || to === id || links.some((link) => link.to === to)) continue;
      const label = clean(edge.label ?? "");
      const name = [...codeSpans(edge.label ?? ""), stop ? leadSymbol(stop.step) : edge.to].find((option) => option !== undefined && IDENTIFIER.test(option));
      links.push({
        to, ...(stop ? { stop } : {}), ...(label ? { label } : {}), ...(name ? { name } : {}),
        ...(edge.line !== undefined && edge.line >= step.startLine && edge.line <= step.endLine ? { line: edge.line } : {}),
      });
    }
  }
  return stops;
}

/** The most characters one step may ever take, so that many steps still make a video someone will finish. */
const longestNarration = ({ steps }: CodeExplainerOutline): number => Math.min(STEP_NARRATION, Math.floor(STEPS_NARRATION / steps.length));

/** How many characters to give one step: its share of the time there is, or the most it may take when there is no hurry. */
export function stepNarrationLimit(outline: CodeExplainerOutline): number {
  const longest = longestNarration(outline);
  if (outline.seconds === undefined) return longest;
  const speaking = outline.seconds * STEPS_SHARE / outline.steps.length - TIMING_DEFAULTS.lead - TIMING_DEFAULTS.tail;
  return Math.min(longest, Math.max(LEAST_NARRATION, Math.round(speaking * PACE)));
}

/** A video of a minute or two shows fewer connections and repeats fewer points. */
export const isShort = ({ seconds }: CodeExplainerOutline): boolean => seconds !== undefined && seconds <= 150;

/** What a step is in a change. A step of a tour is nothing, and so is one that is only there for context. */
export const changeOf = (outline: CodeExplainerOutline, step: CodeExplainerOutlineStep): CodeExplainerChange | undefined =>
  outline.kind === "change" ? step.change ?? (step.before ? "changed" : undefined) : undefined;

/** Says where we are before saying why we are there. */
function opening(outline: CodeExplainerOutline, stops: readonly Stop[], index: number): string {
  const { step, place } = stops[index]!;
  const first = index === 0;
  const turn = (options: readonly string[]) => options[index % options.length]!;
  if (outline.kind === "change") {
    switch (changeOf(outline, step)) {
      case "added": return first ? `First, something new in ${place}.` : turn([`Also new, in ${place}.`, `There is something new in ${place}.`]);
      case "removed": return first ? `First, something is gone from ${place}.` : turn([`Something is gone from ${place}.`, `Next, a part of ${place} is removed.`]);
      case "changed": return first ? `First, a change in ${place}.` : turn([`Next, a change in ${place}.`, `Then a change in ${place}.`]);
      default: return `For context, here is ${place}.`;
    }
  }
  if (first) return `We start in ${place}.`;
  const previous = stops[index - 1]!.step;
  if (previous.path === step.path) return step.startLine > previous.endLine ? "Further down in the same file." : `Still in ${place}.`;
  if (stops.slice(0, index).some((other) => other.step.path === step.path)) return `Back in ${place}.`;
  if (index === stops.length - 1) return `The last stop is ${place}.`;
  return turn([`Next, ${place}.`, `From there, ${place}.`, `Then comes ${place}.`]);
}

/** What one piece of code does with another, when nothing but its name follows: "calls `parse`". */
const VERB = /^(?:asks|builds|calls|checks|covers|creates|depends on|exports|extends|fetches|handles|hands over to|implements|imports|includes|loads|mounts|notifies|opens|parses|passes|queries|reads|references|registers|renders|returns|runs|saves|sends|serves|spawns|starts|stores|tests|updates|uses|validates|wraps|writes)\b/;
/** Beginnings that need the rest of what they say: "takes `parse` from `src/parse.ts`", "is tested in `test/parse.test.ts`". */
const PREDICATE = /^(?:has|is|leads to|takes)\b/;

/** Says where the code on screen leads, for connections its explanation leaves out. */
function onward({ step, links }: Stop, why: string): string {
  const said = new Set(codeExplainerWords(why).map((word) => nameIn(word.text)));
  const subject = leadSymbol(step);
  const left = links.filter((link) => link.line !== undefined && link.name && link.name !== subject && !said.has(link.name)).slice(0, 2);
  const byVerb = new Map<string, string[]>();
  for (const link of left) {
    const verb = VERB.exec(link.label ?? "")?.[0] ?? "leads to";
    byVerb.set(verb, [...byVerb.get(verb) ?? [], link.name!]);
  }
  return byVerb.size ? ` ${subject ?? "It"} ${[...byVerb].map(([verb, names]) => `${verb} ${names.join(" and ")}`).join(" and ")}.` : "";
}

/** Narration for every step by scene id, made from the outline alone. */
export function templateNarration(outline: CodeExplainerOutline): Record<string, string> {
  const limit = stepNarrationLimit(outline);
  const longest = longestNarration(outline);
  const stops = stopsOf(outline);
  return Object.fromEntries(stops.map((stop, index) => {
    const start = opening(outline, stops, index);
    // In a change the folder can be the very thing that is new.
    const told = outline.kind === "tour" ? withoutFolders(stop.step.why, [stop.step.path]) : stop.step.why;
    const why = sentence(trimSentences(told, limit - start.length - 2, longest - start.length - 2));
    const end = onward(stop, why);
    return [stop.id, `${start} ${why}${start.length + 1 + why.length + end.length <= limit ? end : ""}`];
  }));
}

/** What to write on an arrow. The box it points at, called `to`, says the rest: "calls" is enough when that is what is called. */
export function arrowLabel({ label }: Link, to: string): string | undefined {
  const { edgeLabel } = CODE_EXPLAINER_LIMITS;
  const short = withoutFolders((label ?? "").replace(/^(takes .+) from \S+$/, "$1").replace(/^is (?=tested in )/, ""));
  const said = short.endsWith(` ${to}`) ? short.slice(0, -to.length - 1).replace(/ an?$/, "") : short;
  if (!said || said === "leads to") return undefined;
  const [, first, rest] = /^(\S+ [^\s,]+)((?:, [^\s,]+)* and [^\s,]+)$/.exec(said) ?? [];
  const counted = first && `${first} and ${rest!.split(/, | and /).length - 1} more`;
  return said.length > edgeLabel && counted && counted.length <= edgeLabel ? counted : trimLabel(said, edgeLabel);
}

/** One connection of a diagram as a sentence. `from` and `to` are the names its two ends go by. */
export function linkSentence(from: string, to: string, { label, stop }: Link): string {
  if (!label) return `${from} leads to ${to}.`;
  const [verb] = VERB.exec(label) ?? PREDICATE.exec(label) ?? [];
  const short = withoutFolders(label);
  const spoken = trimLabel(short, 90);
  if (!verb) return sentence(`${from} leads to ${to}, through ${spoken}`);
  if (verb === label) return `${from} ${label} ${to}.`;
  // Says which file the far end is in, unless the label already names a file or that end.
  const place = stop?.place ?? (baseName(to).includes(".") ? to : undefined);
  const names = [place, to, ...(stop?.step.symbols ?? [to]).map(lastPart).filter((name) => name.length > 2)];
  const isNamed = short !== label || names.some((name) => name && spoken.toLowerCase().includes(name.toLowerCase()));
  return sentence(isNamed || !place ? `${from} ${spoken}` : `${from} ${spoken}, in ${place}`);
}
