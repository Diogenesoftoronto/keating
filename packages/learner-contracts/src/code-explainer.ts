/**
 * Scene data for narrated code walkthroughs.
 *
 * An author, human or model, writes this data and nothing else: no markup, no
 * styles, no motion. The compiler in `shared/code-explainer/` owns how it looks.
 * Every path and line range has to exist in the bundled sources, so an explainer
 * can only ever point at code that is really there.
 */
import { isRecord } from "./validation.js";

export const CODE_EXPLAINER_VERSION = 1;
export const CODE_EXPLAINER_THEMES = ["paper", "terminal"] as const;
export const CODE_EXPLAINER_LAYOUTS = ["title", "map", "tree", "code", "diff", "flow", "split", "recap"] as const;
export const CODE_EXPLAINER_CHANGES = ["added", "changed", "removed"] as const;

/** Public bounds, so an authoring surface can state the limits the validators enforce. */
export const CODE_EXPLAINER_LIMITS = {
  id: 400,
  path: 240,
  title: 90,
  subtitle: 160,
  sceneTitle: 60,
  narration: 900,
  totalNarration: 9_000,
  caption: 900,
  note: 140,
  cue: 80,
  minSeconds: 60,
  scenes: 24,
  steps: 8,
  ranges: 6,
  files: 32,
  fileCharacters: 120_000,
  totalCharacters: 480_000,
  contextPaths: 400,
  marks: 400,
  windowLines: 80,
  nodes: 10,
  edges: 16,
  nodeLabel: 48,
  edgeLabel: 28,
  /** On one level of a map. */
  mapBoxes: 16,
  mapLinks: 40,
  /** How many boxes deep a map goes, and how many it has on all of its levels. */
  mapDepth: 8,
  mapTotal: 400,
  recapPoints: 5,
  recapPoint: 140,
  question: 220,
  outlineSteps: 16,
  /** Outlines come from other tools, so their text may run long; `outlineToSpec` trims it to what fits on screen. */
  outlineLabel: 240,
  outlineText: 2_000,
  outlineSeconds: 600,
} as const;

export type CodeExplainerTheme = typeof CODE_EXPLAINER_THEMES[number];
export type CodeExplainerChange = typeof CODE_EXPLAINER_CHANGES[number];

export interface CodeExplainerRepo {
  name: string;
  url?: string;
  /** The commit the current sources come from. */
  commit?: string;
  /** The commit the `before` sources come from. */
  baseCommit?: string;
}

/** A source file, or an excerpt of one that keeps its real line numbers. */
export interface CodeExplainerFile {
  path: string;
  language: string;
  source: string;
  /** Line number of the first line of `source`. Defaults to 1. */
  startLine?: number;
  /** Set for the old side of a change. Absent for the current version. */
  revision?: "before";
}

export interface CodeExplainerLineRange { startLine: number; endLine: number }

export interface CodeExplainerWindow extends CodeExplainerLineRange {
  path: string;
  revision?: "before";
}

export interface CodeExplainerStepBase {
  /** Words from the narration. The step starts when they are spoken; without a cue it takes its even share of the scene. */
  cue?: string;
  /** A short margin note beside what the step points at. */
  note?: string;
}

export interface CodeExplainerTreeStep extends CodeExplainerStepBase { paths: string[] }
/** An empty `highlight` shows the whole window at full strength, for an overview before the first focus. */
export interface CodeExplainerCodeStep extends CodeExplainerStepBase { highlight: CodeExplainerLineRange[] }
export interface CodeExplainerDiffStep extends CodeExplainerStepBase { before?: CodeExplainerLineRange[]; after?: CodeExplainerLineRange[] }
export interface CodeExplainerMapStep extends CodeExplainerStepBase {
  /** The box whose inside is on screen: the camera flies there from wherever it was. Absent for the whole map. */
  into?: string;
  /** Boxes to light on that level. */
  boxes?: string[];
}
/** The ends of an active edge count as active nodes. */
export interface CodeExplainerFlowStep extends CodeExplainerStepBase { nodes?: string[]; edges?: string[] }
export interface CodeExplainerSplitStep extends CodeExplainerCodeStep { nodes?: string[]; edges?: string[] }

export interface CodeExplainerNode {
  id: string;
  label: string;
  /** Where the node lives. A bundled path is checked against its source. */
  path?: string;
  startLine?: number;
  endLine?: number;
  /** An identifier in that file. */
  symbol?: string;
}

export interface CodeExplainerEdge { id: string; from: string; to: string; label?: string }

export interface CodeExplainerGraph { nodes: CodeExplainerNode[]; edges: CodeExplainerEdge[] }

export interface CodeExplainerTitleLayout {
  type: "title";
  /** A short line above the heading, such as "Guided tour". */
  kicker?: string;
  /** Defaults to the explainer's own title and subtitle, so a later title card can open a part. */
  heading?: string;
  subheading?: string;
}

/** A folder, a file, or a few of them that share a box. */
export interface CodeExplainerMapBox {
  /** The path, for a box that stands for one folder or file. */
  id: string;
  label: string;
  /** What it is for, in a sentence. */
  purpose?: string;
  /** Lines of code in it. The more there are, the wider the box. */
  lines?: number;
  /** What is in it, for a box the camera can go into. */
  inside?: CodeExplainerMapLevel;
}

export interface CodeExplainerMapLevel {
  /** From the top down: a box stands above the ones it uses. */
  rows: CodeExplainerMapBox[][];
  /** Which box uses which, by id. */
  links?: Array<{ from: string; to: string }>;
}

/**
 * A repository as boxes inside boxes, and a camera that goes from the whole into
 * a part. It shows far more than an explainer has sources for, so its boxes are
 * not checked against them: draw it from an index, as `tourOutline` does.
 */
export interface CodeExplainerMapLayout {
  type: "map";
  /** What the whole is called: the repository, or the folder of it that is on the map. */
  name: string;
  whole: CodeExplainerMapLevel;
  steps: CodeExplainerMapStep[];
}

export interface CodeExplainerMark { path: string; change: CodeExplainerChange }

export interface CodeExplainerTreeLayout {
  type: "tree";
  /** Show only this directory. */
  root?: string;
  /** What happened to each path, for an update. */
  marks?: CodeExplainerMark[];
  steps: CodeExplainerTreeStep[];
}

export interface CodeExplainerCodeLayout extends CodeExplainerWindow {
  type: "code";
  steps: CodeExplainerCodeStep[];
}

/** The compiler works out which lines changed; the data only says which lines to compare. */
export interface CodeExplainerDiffLayout {
  type: "diff";
  /** Lines of a `revision: "before"` file. Absent when the change only adds. */
  before?: CodeExplainerLineRange & { path: string };
  /** Lines of the current file. Absent when the change only removes. */
  after?: CodeExplainerLineRange & { path: string };
  steps: CodeExplainerDiffStep[];
}

export interface CodeExplainerFlowLayout extends CodeExplainerGraph {
  type: "flow";
  steps: CodeExplainerFlowStep[];
}

export interface CodeExplainerSplitLayout {
  type: "split";
  code: CodeExplainerWindow;
  flow: CodeExplainerGraph;
  steps: CodeExplainerSplitStep[];
}

export interface CodeExplainerRecapLayout {
  type: "recap";
  points: Array<{ text: string; cue?: string }>;
  /** A question to answer before moving on. The answer never appears in the video. */
  check?: { question: string; answer?: string };
}

export type CodeExplainerLayout =
  | CodeExplainerTitleLayout
  | CodeExplainerMapLayout
  | CodeExplainerTreeLayout
  | CodeExplainerCodeLayout
  | CodeExplainerDiffLayout
  | CodeExplainerFlowLayout
  | CodeExplainerSplitLayout
  | CodeExplainerRecapLayout;

export interface CodeExplainerScene {
  id: string;
  /** The chapter name. */
  title: string;
  /** What is said. Code names are written as they appear in the source. */
  narration: string;
  /** On-screen words, when they should differ from what is said. */
  caption?: string;
  minSeconds?: number;
  layout: CodeExplainerLayout;
}

export interface CodeExplainerSpec {
  version: typeof CODE_EXPLAINER_VERSION;
  title: string;
  subtitle?: string;
  /** What the narration is written in, as a language tag such as `fr` or `pt-BR`. English when absent. */
  language?: string;
  repo?: CodeExplainerRepo;
  theme?: CodeExplainerTheme;
  files: CodeExplainerFile[];
  /** Repository paths without source, shown around the bundled files in a tree. */
  paths?: string[];
  scenes: CodeExplainerScene[];
}

/** One place to look at, in a tour of how something works or in a walk through a change. */
export interface CodeExplainerOutlineStep extends CodeExplainerLineRange {
  /** Becomes the id of this step's scene. Defaults to `step-1`, `step-2` and so on. */
  id?: string;
  title: string;
  /** Why the learner is looking here, in one to three sentences. Code spans are fine. */
  why: string;
  path: string;
  /** Parts of the range to take in turn, each with an optional margin note. */
  focus?: Array<CodeExplainerLineRange & { note?: string }>;
  /** The old side of a change. */
  before?: CodeExplainerLineRange & { path: string };
  /** What happened here in a change. A removed step's own range is on the old side, so it needs no `before`. */
  change?: CodeExplainerChange;
  /** Names of what is defined here, the most important first. */
  symbols?: string[];
  /** Calls or data that leave this step, to another step's id, path or symbol, or to something outside the outline. */
  edges?: CodeExplainerOutlineEdge[];
}

export interface CodeExplainerOutlineEdge {
  to: string;
  /** What connects the two, such as "calls `loadConfig`". */
  label?: string;
  /** The line of this step's file where the connection is written. */
  line?: number;
}

/** The repository as nested boxes, to begin with the whole of it and go to where the steps are. */
export interface CodeExplainerOutlineMap extends Pick<CodeExplainerMapLayout, "name" | "whole"> {
  /** The box the steps are in. Absent when they are spread over the whole. */
  into?: string;
  /** The boxes there that hold the steps' code, in the order of the steps. */
  boxes: string[];
}

/** The neutral input: a tour stop or an update hunk maps onto a step in a few lines. */
export interface CodeExplainerOutline {
  title: string;
  kind: "tour" | "change";
  subtitle?: string;
  /** Said after the title instead of the usual announcement: where in the repository this is, or since when things changed. */
  opening?: string;
  /** About how long the video should run. Its steps share the time, so more of them say less each. */
  seconds?: number;
  repo?: CodeExplainerRepo;
  theme?: CodeExplainerTheme;
  /** Repository paths without source, for context in the file tree. */
  paths?: string[];
  map?: CodeExplainerOutlineMap;
  /** What happened to whole files in a change. Files the steps visit count as changed unless this says otherwise. */
  marks?: CodeExplainerMark[];
  steps: CodeExplainerOutlineStep[];
  /** A question to close on. */
  check?: { question: string; answer?: string };
}

export interface CodeExplainerWord { text: string; start: number; end: number }

const SPACELESS = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}";
const WORD = new RegExp(`[${SPACELESS}]|[^\\s${SPACELESS}]+`, "gu");
const normalizedWord = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The words of a narration, with their place in the text. Punctuation on its own is not a word. */
export function codeExplainerWords(text: string): CodeExplainerWord[] {
  const words: CodeExplainerWord[] = [];
  for (const match of text.matchAll(WORD)) {
    if (normalizedWord(match[0])) words.push({ text: match[0], start: match.index, end: match.index + match[0].length });
  }
  return words;
}

/** Index of the word where `cue` starts, at or after `fromWord`, or -1. Case and punctuation do not matter. */
export function findCodeExplainerCue(narration: string, cue: string, fromWord = 0): number {
  const words = codeExplainerWords(narration).map((word) => normalizedWord(word.text));
  const wanted = codeExplainerWords(cue).map((word) => normalizedWord(word.text));
  if (!wanted.length) return -1;
  for (let index = Math.max(0, fromWord); index + wanted.length <= words.length; index++) {
    if (wanted.every((word, offset) => words[index + offset] === word)) return index;
  }
  return -1;
}

/** Lines as an editor numbers them: a final line break does not open another line. */
export function codeExplainerSourceLines(source: string): string[] {
  const lines = source.split(/\r\n|\r|\n/);
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}

/** The bundled file or excerpt that holds every line of a window. */
export function findCodeExplainerFile(files: readonly CodeExplainerFile[], window: CodeExplainerWindow): CodeExplainerFile | undefined {
  return files.find((file) => {
    if (file.path !== window.path || file.revision !== window.revision) return false;
    const first = file.startLine ?? 1;
    return window.startLine >= first && window.endLine < first + codeExplainerSourceLines(file.source).length;
  });
}

const MAX_ISSUES = 24;
const LANGUAGE = /^[a-z0-9][a-z0-9+#.-]{0,23}$/;
const SPOKEN_LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;
const COMMIT = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/;
const SYMBOL = /^[\p{L}\p{N}_$#@.:<>~!?*-]{1,80}$/u;
// Line breaks, control characters, bidirectional overrides and unpaired surrogates.
const UNPRINTABLE = /[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]|\p{Surrogate}/u;

const FILE_KEYS = new Set(["path", "language", "source", "startLine", "revision"]);
const REPO_KEYS = new Set(["name", "url", "commit", "baseCommit"]);
const RANGE_KEYS = new Set(["startLine", "endLine"]);
const PLACE_KEYS = new Set([...RANGE_KEYS, "path"]);
const WINDOW_KEYS = new Set([...PLACE_KEYS, "revision"]);
const STEP_KEYS = ["cue", "note"];
const NODE_KEYS = new Set(["id", "label", "path", "startLine", "endLine", "symbol"]);
const EDGE_KEYS = new Set(["id", "from", "to", "label"]);
const MAP_KEYS = new Set(["name", "whole", "into", "boxes"]);
const MAP_LEVEL_KEYS = new Set(["rows", "links"]);
const MAP_BOX_KEYS = new Set(["id", "label", "purpose", "lines", "inside"]);
const CHECK_KEYS = new Set(["question", "answer"]);
const SCENE_KEYS = new Set(["id", "title", "narration", "caption", "minSeconds", "layout"]);
const SPEC_KEYS = new Set(["version", "title", "subtitle", "language", "repo", "theme", "files", "paths", "scenes"]);
const OUTLINE_KEYS = new Set(["title", "kind", "subtitle", "opening", "seconds", "repo", "theme", "paths", "map", "marks", "steps", "check"]);
const OUTLINE_EDGE_KEYS = new Set(["to", "label", "line"]);
const OUTLINE_STEP_KEYS = new Set([...PLACE_KEYS, "id", "title", "why", "focus", "before", "change", "symbols", "edges"]);

interface Report { issues: string[]; add: (at: string, problem: string) => void }

function createReport(): Report {
  const issues: string[] = [];
  return {
    issues,
    // Hostile input can be wrong in a million places; the author needs the first few.
    add: (at, problem) => { if (issues.length < MAX_ISSUES) issues.push(`${at} ${problem}`); },
  };
}

function quote(value: unknown): string {
  const text = String(value).replace(/[\u0000-\u001f\u007f]/g, " ");
  return `"${text.length > 80 ? `${text.slice(0, 79)}…` : text}"`;
}

function checkRecord(report: Report, at: string, value: unknown, keys: ReadonlySet<string>): value is Record<string, unknown> {
  if (!isRecord(value)) {
    report.add(at, "must be an object.");
    return false;
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !keys.has(key)) report.add(at, `has an unknown field ${quote(key)}.`);
  }
  return true;
}

function checkList(report: Report, at: string, value: unknown, minimum: number, maximum: number): value is unknown[] {
  if (!Array.isArray(value)) report.add(at, "must be a list.");
  else if (value.length < minimum) report.add(at, `needs at least ${minimum} ${minimum === 1 ? "entry" : "entries"}.`);
  else if (value.length > maximum) report.add(at, `has ${value.length} entries; the limit is ${maximum}.`);
  else if (value.includes(undefined)) report.add(at, "has an empty entry.");
  else return true;
  return false;
}

function checkText(report: Report, at: string, value: unknown, maximum: number, multiline = false): value is string {
  if (typeof value !== "string" || !value.trim()) report.add(at, "must be text.");
  else if (value.length > maximum) report.add(at, `has ${value.length} characters; the limit is ${maximum}.`);
  else if (UNPRINTABLE.test(multiline ? value.replace(/\r?\n/g, " ") : value)) report.add(at, "contains characters that cannot be shown.");
  else return true;
  return false;
}

function checkOptionalText(report: Report, at: string, value: unknown, maximum: number, multiline = false): void {
  if (value !== undefined) checkText(report, at, value, maximum, multiline);
}

/** Any short text will do: other tools make their ids from paths, which may hold spaces, brackets and accents. */
function checkId(report: Report, at: string, value: unknown, taken: Set<string>): void {
  if (!checkText(report, at, value, CODE_EXPLAINER_LIMITS.id)) return;
  if (taken.has(value)) report.add(at, `repeats ${quote(value)}.`);
  taken.add(value);
}

/** True for a path that stays inside its repository, written with forward slashes. */
export function isCodeExplainerPath(value: unknown): value is string {
  return typeof value === "string" && value.length <= CODE_EXPLAINER_LIMITS.path && !UNPRINTABLE.test(value) && !value.includes("\\")
    && value.split("/").every((segment) => segment.trim() !== "" && segment !== "." && segment !== "..");
}

function checkPath(report: Report, at: string, value: unknown): value is string {
  const valid = isCodeExplainerPath(value);
  if (!valid) report.add(at, "must be a path relative to the repository root, such as src/main.ts.");
  return valid;
}

function checkRange(report: Report, at: string, value: Record<string, unknown>): CodeExplainerLineRange | null {
  const { startLine, endLine } = value;
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || (startLine as number) < 1 || (endLine as number) < (startLine as number)) {
    report.add(at, "needs whole numbers startLine and endLine, counted from 1, with endLine not before startLine.");
    return null;
  }
  return { startLine: startLine as number, endLine: endLine as number };
}

const linesLabel = ({ startLine, endLine }: CodeExplainerLineRange): string =>
  startLine === endLine ? `line ${startLine}` : `lines ${startLine}-${endLine}`;

const fileRange = (file: CodeExplainerFile): CodeExplainerLineRange => {
  const startLine = file.startLine ?? 1;
  return { startLine, endLine: startLine + codeExplainerSourceLines(file.source).length - 1 };
};

/** Bundled sources that passed their own checks; later checks look paths and lines up here. */
interface Sources { files: CodeExplainerFile[]; paths: Set<string>; directories: Set<string> }

function sourcesOf(files: CodeExplainerFile[], paths: readonly string[]): Sources {
  const known = new Set([...files.map((file) => file.path), ...paths]);
  const directories = new Set<string>();
  for (const path of known) {
    for (let cut = path.lastIndexOf("/"); cut > 0; cut = path.lastIndexOf("/", cut - 1)) directories.add(path.slice(0, cut));
  }
  return { files, paths: known, directories };
}

/** Confirms that every line of a window is bundled, and reports what is there instead. */
function checkBundled(report: Report, at: string, sources: Sources, window: CodeExplainerWindow): CodeExplainerFile | undefined {
  const file = findCodeExplainerFile(sources.files, window);
  if (file) return file;
  const old = window.revision === "before" ? ' with revision "before"' : "";
  const candidates = sources.files.filter((entry) => entry.path === window.path && entry.revision === window.revision);
  if (!candidates.length) report.add(at, `names ${quote(window.path)}, which is not in files${old}.`);
  else report.add(at, `asks for ${linesLabel(window)} of ${quote(window.path)}, but files${old} only has ${candidates.map((entry) => linesLabel(fileRange(entry))).join(" and ")}.`);
  return undefined;
}

function checkWindow(report: Report, at: string, value: Record<string, unknown>, sources: Sources, revision: "before" | undefined): CodeExplainerWindow | null {
  if (!checkPath(report, `${at}.path`, value.path)) return null;
  const range = checkRange(report, at, value);
  if (!range) return null;
  const window: CodeExplainerWindow = { path: value.path, ...range, ...(revision ? { revision } : {}) };
  const count = range.endLine - range.startLine + 1;
  if (count > CODE_EXPLAINER_LIMITS.windowLines) {
    report.add(at, `shows ${count} lines; the limit is ${CODE_EXPLAINER_LIMITS.windowLines}.`);
    return null;
  }
  return checkBundled(report, at, sources, window) ? window : null;
}

function checkRevision(report: Report, at: string, value: unknown): "before" | undefined {
  if (value !== undefined && value !== "before") report.add(at, 'must be "before" when it is set.');
  return value === "before" ? value : undefined;
}

function checkRanges(report: Report, at: string, value: unknown, window: CodeExplainerLineRange | null, minimum: number): void {
  if (!checkList(report, at, value, minimum, CODE_EXPLAINER_LIMITS.ranges)) return;
  value.forEach((entry, index) => {
    const place = `${at}[${index}]`;
    if (!checkRecord(report, place, entry, RANGE_KEYS)) return;
    const range = checkRange(report, place, entry);
    if (range && window && (range.startLine < window.startLine || range.endLine > window.endLine)) {
      report.add(place, `is ${linesLabel(range)}, outside the window (${linesLabel(window)}).`);
    }
  });
}

/** Checks the fields every step has, and that cues are spoken in the order the steps are listed. */
function checkSteps(
  report: Report, at: string, value: unknown, narration: string | null, keys: readonly string[],
  checkStep: (place: string, step: Record<string, unknown>) => void,
): void {
  if (!checkList(report, at, value, 1, CODE_EXPLAINER_LIMITS.steps)) return;
  const allowed = new Set([...STEP_KEYS, ...keys]);
  const cues = cueChecker(report, narration);
  value.forEach((step, index) => {
    const place = `${at}[${index}]`;
    if (!checkRecord(report, place, step, allowed)) return;
    checkOptionalText(report, `${place}.note`, step.note, CODE_EXPLAINER_LIMITS.note);
    cues(`${place}.cue`, step.cue);
    checkStep(place, step);
  });
}

function cueChecker(report: Report, narration: string | null): (at: string, cue: unknown) => void {
  let nextWord = 0;
  return (at, cue) => {
    if (cue === undefined || !checkText(report, at, cue, CODE_EXPLAINER_LIMITS.cue) || narration === null) return;
    const found = findCodeExplainerCue(narration, cue, nextWord);
    if (found >= 0) nextWord = found + 1;
    else if (findCodeExplainerCue(narration, cue) >= 0) report.add(at, `${quote(cue)} is spoken before the previous step's cue; list steps in the order they are said.`);
    else report.add(at, `${quote(cue)} does not appear in the scene's narration.`);
  };
}

function checkKnownPath(report: Report, at: string, value: unknown, sources: Sources, directories: boolean): void {
  if (!checkPath(report, at, value) || sources.paths.has(value) || (directories && sources.directories.has(value))) return;
  report.add(at, `names ${quote(value)}, which is not in files or paths.`);
}

function mentionsSymbol(source: string, symbol: string): boolean {
  const name = symbol.split(/[.#:<>]+/).filter(Boolean).at(-1) ?? symbol;
  return source.includes(name);
}

function checkNode(report: Report, at: string, value: unknown, sources: Sources, ids: Set<string>): void {
  if (!checkRecord(report, at, value, NODE_KEYS)) return;
  checkId(report, `${at}.id`, value.id, ids);
  checkText(report, `${at}.label`, value.label, CODE_EXPLAINER_LIMITS.nodeLabel);
  const hasSymbol = value.symbol !== undefined;
  if (hasSymbol && (typeof value.symbol !== "string" || !SYMBOL.test(value.symbol))) {
    report.add(`${at}.symbol`, "must be one identifier, such as parseOptions or Store.save.");
    return;
  }
  const hasRange = value.startLine !== undefined || value.endLine !== undefined;
  if (value.path === undefined) {
    if (hasRange) report.add(at, "has line numbers but no path.");
    return;
  }
  if (!checkPath(report, `${at}.path`, value.path)) return;
  const path = value.path;
  let text: string | undefined;
  if (hasRange) {
    const range = checkRange(report, at, value);
    const file = range && checkBundled(report, at, sources, { path, ...range });
    if (!range || !file) return;
    const offset = range.startLine - (file.startLine ?? 1);
    text = codeExplainerSourceLines(file.source).slice(offset, offset + range.endLine - range.startLine + 1).join("\n");
  } else {
    checkKnownPath(report, `${at}.path`, path, sources, true);
    const bundled = sources.files.filter((file) => file.path === path);
    if (bundled.length) text = bundled.map((file) => file.source).join("\n");
  }
  if (hasSymbol && text !== undefined && !mentionsSymbol(text, value.symbol as string)) {
    report.add(`${at}.symbol`, `${quote(value.symbol)} does not appear in the bundled source of ${quote(path)}.`);
  }
}

/** Returns the ids a step may light up, so steps can be checked after their graph. */
function checkGraph(report: Report, at: string, value: Record<string, unknown>, sources: Sources): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  if (checkList(report, `${at}.nodes`, value.nodes, 1, CODE_EXPLAINER_LIMITS.nodes)) {
    value.nodes.forEach((node, index) => checkNode(report, `${at}.nodes[${index}]`, node, sources, nodes));
  }
  if (!checkList(report, `${at}.edges`, value.edges, 0, CODE_EXPLAINER_LIMITS.edges)) return { nodes, edges };
  const pairs = new Set<string>();
  value.edges.forEach((edge, index) => {
    const place = `${at}.edges[${index}]`;
    if (!checkRecord(report, place, edge, EDGE_KEYS)) return;
    checkId(report, `${place}.id`, edge.id, edges);
    checkOptionalText(report, `${place}.label`, edge.label, CODE_EXPLAINER_LIMITS.edgeLabel);
    for (const end of ["from", "to"] as const) {
      if (typeof edge[end] !== "string" || !nodes.has(edge[end])) report.add(`${place}.${end}`, `names ${quote(edge[end])}, which is not a node.`);
    }
    if (edge.from === edge.to) report.add(place, "starts and ends at the same node.");
    const pair = JSON.stringify([edge.from, edge.to]);
    if (pairs.has(pair)) report.add(place, "repeats an edge between the same two nodes.");
    pairs.add(pair);
  });
  return { nodes, edges };
}

function checkActive(report: Report, at: string, step: Record<string, unknown>, graph: { nodes: Set<string>; edges: Set<string> }): void {
  for (const kind of ["nodes", "edges"] as const) {
    const listed = step[kind];
    if (listed === undefined || !checkList(report, `${at}.${kind}`, listed, 0, CODE_EXPLAINER_LIMITS[kind])) continue;
    listed.forEach((id, index) => {
      if (typeof id !== "string" || !graph[kind].has(id)) report.add(`${at}.${kind}[${index}]`, `names ${quote(id)}, which is not in the diagram.`);
    });
  }
}

/** The ids of the boxes on each level that is there, by the box it is inside of; "" is the whole. */
type MapLevels = Map<string, Set<string>>;

function checkMap(report: Report, at: string, whole: unknown): MapLevels {
  const { mapBoxes, mapLinks, mapDepth, mapTotal, nodeLabel, note } = CODE_EXPLAINER_LIMITS;
  const levels: MapLevels = new Map();
  const ids = new Set<string>();
  let count = 0;
  const checkLevel = (place: string, value: unknown, inside: string, depth: number): void => {
    if (!checkRecord(report, place, value, MAP_LEVEL_KEYS)) return;
    if (depth > mapDepth) return report.add(place, `is more than ${mapDepth} boxes deep.`);
    const own = new Set<string>();
    levels.set(inside, own);
    if (!checkList(report, `${place}.rows`, value.rows, 1, mapBoxes)) return;
    const rows = value.rows.map((row, index) => checkList(report, `${place}.rows[${index}]`, row, 1, mapBoxes) ? row : []);
    const size = rows.reduce((sum, row) => sum + row.length, 0);
    if (size > mapBoxes) return report.add(`${place}.rows`, `hold ${size} boxes; the limit is ${mapBoxes}.`);
    count += size;
    if (count > mapTotal) return report.add(place, `brings the map to ${count} boxes; the limit is ${mapTotal}.`);
    rows.forEach((row, index) => row.forEach((box, position) => {
      const here = `${place}.rows[${index}][${position}]`;
      if (!checkRecord(report, here, box, MAP_BOX_KEYS)) return;
      checkId(report, `${here}.id`, box.id, ids);
      checkText(report, `${here}.label`, box.label, nodeLabel);
      checkOptionalText(report, `${here}.purpose`, box.purpose, note);
      if (box.lines !== undefined && (!Number.isInteger(box.lines) || (box.lines as number) < 0)) report.add(`${here}.lines`, "must be a whole number of lines.");
      if (typeof box.id !== "string") return;
      own.add(box.id);
      if (box.inside !== undefined) checkLevel(`${here}.inside`, box.inside, box.id, depth + 1);
    }));
    if (value.links === undefined || !checkList(report, `${place}.links`, value.links, 0, mapLinks)) return;
    value.links.forEach((link, index) => {
      const here = `${place}.links[${index}]`;
      if (!checkRecord(report, here, link, new Set(["from", "to"]))) return;
      for (const end of ["from", "to"] as const) {
        if (typeof link[end] !== "string" || !own.has(link[end])) report.add(`${here}.${end}`, `names ${quote(link[end])}, which is not a box on this level.`);
      }
      if (link.from === link.to) report.add(here, "starts and ends at the same box.");
    });
  };
  checkLevel(at, whole, "", 1);
  return levels;
}

/** Checks which level a step shows, and that the boxes it lights are there. */
function checkMapView(report: Report, at: string, view: Record<string, unknown>, levels: MapLevels): void {
  const { into, boxes } = view;
  const level = into === undefined ? levels.get("") : typeof into === "string" && into ? levels.get(into) : undefined;
  if (into !== undefined && !level) report.add(`${at}.into`, `names ${quote(into)}, which is not a box with something inside.`);
  if (boxes === undefined || !checkList(report, `${at}.boxes`, boxes, 0, CODE_EXPLAINER_LIMITS.mapBoxes) || !level) return;
  boxes.forEach((id, index) => {
    if (typeof id !== "string" || !level.has(id)) report.add(`${at}.boxes[${index}]`, `names ${quote(id)}, which is not ${into === undefined ? "on the first level" : `inside ${quote(into)}`}.`);
  });
}

function checkQuestion(report: Report, at: string, value: unknown): void {
  if (value === undefined || !checkRecord(report, at, value, CHECK_KEYS)) return;
  checkText(report, `${at}.question`, value.question, CODE_EXPLAINER_LIMITS.question);
  checkOptionalText(report, `${at}.answer`, value.answer, CODE_EXPLAINER_LIMITS.narration, true);
}

function checkLayout(report: Report, at: string, value: unknown, sources: Sources, narration: string | null): void {
  if (!isRecord(value) || !(CODE_EXPLAINER_LAYOUTS as readonly unknown[]).includes(value.type)) {
    report.add(at, `needs a type: ${CODE_EXPLAINER_LAYOUTS.join(", ")}.`);
    return;
  }
  const keyed = (...keys: string[]) => checkRecord(report, at, value, new Set(["type", ...keys]));
  const steps = `${at}.steps`;
  switch (value.type as CodeExplainerLayout["type"]) {
    case "title":
      keyed("kicker", "heading", "subheading");
      checkOptionalText(report, `${at}.kicker`, value.kicker, CODE_EXPLAINER_LIMITS.sceneTitle);
      checkOptionalText(report, `${at}.heading`, value.heading, CODE_EXPLAINER_LIMITS.title);
      checkOptionalText(report, `${at}.subheading`, value.subheading, CODE_EXPLAINER_LIMITS.subtitle);
      return;
    case "map": {
      keyed("name", "whole", "steps");
      checkText(report, `${at}.name`, value.name, CODE_EXPLAINER_LIMITS.nodeLabel);
      const levels = checkMap(report, `${at}.whole`, value.whole);
      checkSteps(report, steps, value.steps, narration, ["into", "boxes"], (place, step) => checkMapView(report, place, step, levels));
      return;
    }
    case "tree":
      keyed("root", "marks", "steps");
      if (value.root !== undefined && checkPath(report, `${at}.root`, value.root) && !sources.directories.has(value.root)) {
        report.add(`${at}.root`, `names ${quote(value.root)}, which is not a directory in files or paths.`);
      }
      checkMarks(report, `${at}.marks`, value.marks, sources);
      checkSteps(report, steps, value.steps, narration, ["paths"], (place, step) => {
        if (!checkList(report, `${place}.paths`, step.paths, 0, CODE_EXPLAINER_LIMITS.steps)) return;
        step.paths.forEach((path, index) => {
          checkKnownPath(report, `${place}.paths[${index}]`, path, sources, true);
          if (typeof value.root === "string" && typeof path === "string" && path !== value.root && !path.startsWith(`${value.root}/`)) {
            report.add(`${place}.paths[${index}]`, `is outside the shown directory ${quote(value.root)}.`);
          }
        });
      });
      return;
    case "code": {
      keyed(...WINDOW_KEYS, "steps");
      const window = checkWindow(report, at, value, sources, checkRevision(report, `${at}.revision`, value.revision));
      checkSteps(report, steps, value.steps, narration, ["highlight"], (place, step) => {
        checkRanges(report, `${place}.highlight`, step.highlight, window, 0);
      });
      return;
    }
    case "diff": {
      keyed("before", "after", "steps");
      if (value.before === undefined && value.after === undefined) report.add(at, "needs lines to show: before, after or both.");
      const side = (key: "before" | "after") => value[key] !== undefined && checkRecord(report, `${at}.${key}`, value[key], PLACE_KEYS)
        ? checkWindow(report, `${at}.${key}`, value[key], sources, key === "before" ? key : undefined) : null;
      const windows = { before: side("before"), after: side("after") };
      checkSteps(report, steps, value.steps, narration, ["before", "after"], (place, step) => {
        for (const key of ["before", "after"] as const) {
          if (step[key] === undefined) continue;
          if (value[key] === undefined) report.add(`${place}.${key}`, `points at lines the diff does not show.`);
          else checkRanges(report, `${place}.${key}`, step[key], windows[key], 0);
        }
      });
      return;
    }
    case "flow": {
      keyed("nodes", "edges", "steps");
      const graph = checkGraph(report, at, value, sources);
      checkSteps(report, steps, value.steps, narration, ["nodes", "edges"], (place, step) => {
        checkActive(report, place, step, graph);
      });
      return;
    }
    case "split": {
      keyed("code", "flow", "steps");
      const window = checkRecord(report, `${at}.code`, value.code, WINDOW_KEYS)
        ? checkWindow(report, `${at}.code`, value.code, sources, checkRevision(report, `${at}.code.revision`, value.code.revision)) : null;
      const graph = checkRecord(report, `${at}.flow`, value.flow, new Set(["nodes", "edges"]))
        ? checkGraph(report, `${at}.flow`, value.flow, sources) : { nodes: new Set<string>(), edges: new Set<string>() };
      checkSteps(report, steps, value.steps, narration, ["highlight", "nodes", "edges"], (place, step) => {
        checkRanges(report, `${place}.highlight`, step.highlight, window, 0);
        checkActive(report, place, step, graph);
      });
      return;
    }
    case "recap": {
      keyed("points", "check");
      if (checkList(report, `${at}.points`, value.points, 1, CODE_EXPLAINER_LIMITS.recapPoints)) {
        const cues = cueChecker(report, narration);
        value.points.forEach((point, index) => {
          const place = `${at}.points[${index}]`;
          if (!checkRecord(report, place, point, new Set(["text", "cue"]))) return;
          checkText(report, `${place}.text`, point.text, CODE_EXPLAINER_LIMITS.recapPoint);
          cues(`${place}.cue`, point.cue);
        });
      }
      checkQuestion(report, `${at}.check`, value.check);
    }
  }
}

function checkChange(report: Report, at: string, value: unknown): void {
  if (!(CODE_EXPLAINER_CHANGES as readonly unknown[]).includes(value)) report.add(at, `must be ${CODE_EXPLAINER_CHANGES.join(", ")}.`);
}

function checkMarks(report: Report, at: string, value: unknown, sources: Sources): void {
  if (value === undefined || !checkList(report, at, value, 0, CODE_EXPLAINER_LIMITS.marks)) return;
  const marked = new Set<unknown>();
  value.forEach((mark, index) => {
    const place = `${at}[${index}]`;
    if (!checkRecord(report, place, mark, new Set(["path", "change"]))) return;
    checkKnownPath(report, `${place}.path`, mark.path, sources, false);
    checkChange(report, `${place}.change`, mark.change);
    if (marked.has(mark.path)) report.add(place, `marks ${quote(mark.path)} twice.`);
    marked.add(mark.path);
  });
}

/** Excerpts of one file may overlap, as neighbouring tour stops do, but they have to tell the same story. */
function conflictingLine(left: CodeExplainerFile, right: CodeExplainerFile): number | undefined {
  if (left.path !== right.path || left.revision !== right.revision) return undefined;
  const [first, second] = [left, right].map((file) => ({ ...fileRange(file), lines: codeExplainerSourceLines(file.source) }));
  for (let line = Math.max(first!.startLine, second!.startLine); line <= Math.min(first!.endLine, second!.endLine); line++) {
    if (first!.lines[line - first!.startLine] !== second!.lines[line - second!.startLine]) return line;
  }
  return undefined;
}

function checkFiles(report: Report, value: unknown): CodeExplainerFile[] {
  if (!checkList(report, "files", value, 0, CODE_EXPLAINER_LIMITS.files)) return [];
  const files: CodeExplainerFile[] = [];
  let total = 0;
  value.forEach((file, index) => {
    const at = `files[${index}]`;
    if (!checkRecord(report, at, file, FILE_KEYS) || !checkPath(report, `${at}.path`, file.path)) return;
    const before = report.issues.length;
    checkRevision(report, `${at}.revision`, file.revision);
    if (typeof file.language !== "string" || !LANGUAGE.test(file.language)) report.add(`${at}.language`, "must be a short lower-case name, such as typescript.");
    if (file.startLine !== undefined && (!Number.isInteger(file.startLine) || (file.startLine as number) < 1)) report.add(`${at}.startLine`, "must be a whole number, counted from 1.");
    if (typeof file.source !== "string" || !file.source) report.add(`${at}.source`, "must hold the file's text.");
    else if (file.source.length > CODE_EXPLAINER_LIMITS.fileCharacters) report.add(`${at}.source`, `has ${file.source.length} characters; the limit is ${CODE_EXPLAINER_LIMITS.fileCharacters}. Bundle an excerpt with startLine instead.`);
    else if (file.source.includes("\u0000")) report.add(`${at}.source`, "is not a text file.");
    else total += file.source.length;
    if (report.issues.length > before) return;
    const candidate = file as unknown as CodeExplainerFile;
    const conflict = files.map((other) => conflictingLine(candidate, other)).find((line) => line !== undefined);
    if (conflict !== undefined) report.add(at, `gives line ${conflict} of ${quote(candidate.path)} a different text than another entry does.`);
    else files.push(candidate);
  });
  if (total > CODE_EXPLAINER_LIMITS.totalCharacters) report.add("files", `hold ${total} characters in total; the limit is ${CODE_EXPLAINER_LIMITS.totalCharacters}.`);
  return files;
}

/** Checks what a spec and an outline have in common, and returns the context paths. */
function checkHeader(report: Report, value: Record<string, unknown>, limits: { title: number; subtitle: number }): string[] {
  checkText(report, "title", value.title, limits.title);
  checkOptionalText(report, "subtitle", value.subtitle, limits.subtitle, true);
  if (value.theme !== undefined && !(CODE_EXPLAINER_THEMES as readonly unknown[]).includes(value.theme)) {
    report.add("theme", `must be ${CODE_EXPLAINER_THEMES.join(" or ")}.`);
  }
  if (value.repo !== undefined && checkRecord(report, "repo", value.repo, REPO_KEYS)) {
    checkText(report, "repo.name", value.repo.name, CODE_EXPLAINER_LIMITS.title);
    if (value.repo.url !== undefined && (typeof value.repo.url !== "string" || value.repo.url.length > 300 || !/^https:\/\/[^\s"'<>\\]+$/.test(value.repo.url))) {
      report.add("repo.url", "must be an https address.");
    }
    for (const key of ["commit", "baseCommit"] as const) {
      if (value.repo[key] !== undefined && (typeof value.repo[key] !== "string" || !COMMIT.test(value.repo[key]))) report.add(`repo.${key}`, "must be a commit id, branch or tag.");
    }
  }
  if (value.paths === undefined || !checkList(report, "paths", value.paths, 0, CODE_EXPLAINER_LIMITS.contextPaths)) return [];
  return value.paths.filter((path, index): path is string => checkPath(report, `paths[${index}]`, path));
}

/** Everything wrong with a spec, in words its author can act on. An empty list means it is valid. */
export function codeExplainerSpecIssues(value: unknown): string[] {
  const report = createReport();
  if (!checkRecord(report, "The spec", value, SPEC_KEYS)) return report.issues;
  if (value.version !== CODE_EXPLAINER_VERSION) report.add("version", `must be ${CODE_EXPLAINER_VERSION}.`);
  if (value.language !== undefined && (typeof value.language !== "string" || !SPOKEN_LANGUAGE.test(value.language))) report.add("language", "must be a language tag, such as fr or pt-BR.");
  const paths = checkHeader(report, value, CODE_EXPLAINER_LIMITS);
  const sources = sourcesOf(checkFiles(report, value.files), paths);
  if (!checkList(report, "scenes", value.scenes, 1, CODE_EXPLAINER_LIMITS.scenes)) return report.issues;
  const ids = new Set<string>();
  let spoken = 0;
  value.scenes.forEach((scene, index) => {
    const at = `scenes[${index}]`;
    if (!checkRecord(report, at, scene, SCENE_KEYS)) return;
    checkId(report, `${at}.id`, scene.id, ids);
    checkText(report, `${at}.title`, scene.title, CODE_EXPLAINER_LIMITS.sceneTitle);
    const narrated = checkText(report, `${at}.narration`, scene.narration, CODE_EXPLAINER_LIMITS.narration, true);
    if (narrated) {
      spoken += (scene.narration as string).length;
      if (!codeExplainerWords(scene.narration as string).length) report.add(`${at}.narration`, "has no words to say.");
    }
    checkOptionalText(report, `${at}.caption`, scene.caption, CODE_EXPLAINER_LIMITS.caption, true);
    if (scene.minSeconds !== undefined && (typeof scene.minSeconds !== "number" || !(scene.minSeconds > 0) || scene.minSeconds > CODE_EXPLAINER_LIMITS.minSeconds)) {
      report.add(`${at}.minSeconds`, `must be a number of seconds, ${CODE_EXPLAINER_LIMITS.minSeconds} at most.`);
    }
    checkLayout(report, `${at}.layout`, scene.layout, sources, narrated ? scene.narration as string : null);
  });
  if (spoken > CODE_EXPLAINER_LIMITS.totalNarration) report.add("scenes", `hold ${spoken} characters of narration in total; the limit is ${CODE_EXPLAINER_LIMITS.totalNarration}.`);
  return report.issues;
}

export function validateCodeExplainerSpec(value: unknown): value is CodeExplainerSpec {
  return codeExplainerSpecIssues(value).length === 0;
}

/** Everything wrong with an outline and the sources it points at. An empty list means both are valid. */
export function codeExplainerOutlineIssues(value: unknown, files: unknown): string[] {
  const report = createReport();
  if (!checkRecord(report, "The outline", value, OUTLINE_KEYS)) return report.issues;
  if (value.kind !== "tour" && value.kind !== "change") report.add("kind", "must be tour or change.");
  const { outlineLabel, outlineText } = CODE_EXPLAINER_LIMITS;
  const paths = checkHeader(report, value, { title: outlineLabel, subtitle: outlineText });
  checkOptionalText(report, "opening", value.opening, outlineText, true);
  if (value.seconds !== undefined && (typeof value.seconds !== "number" || !(value.seconds >= 30) || value.seconds > CODE_EXPLAINER_LIMITS.outlineSeconds)) {
    report.add("seconds", `must be a number of seconds from 30 to ${CODE_EXPLAINER_LIMITS.outlineSeconds}.`);
  }
  const sources = sourcesOf(checkFiles(report, files), paths);
  checkMarks(report, "marks", value.marks, sources);
  if (value.map !== undefined && checkRecord(report, "map", value.map, MAP_KEYS)) {
    checkText(report, "map.name", value.map.name, CODE_EXPLAINER_LIMITS.nodeLabel);
    checkMapView(report, "map", value.map, checkMap(report, "map.whole", value.map.whole));
    if (value.map.boxes === undefined) report.add("map.boxes", "must be a list.");
  }
  checkQuestion(report, "check", value.check);
  if (!checkList(report, "steps", value.steps, 1, CODE_EXPLAINER_LIMITS.outlineSteps)) return report.issues;
  const ids = new Set<string>();
  value.steps.forEach((step, index) => {
    const at = `steps[${index}]`;
    if (!checkRecord(report, at, step, OUTLINE_STEP_KEYS)) return;
    if (step.id !== undefined) checkId(report, `${at}.id`, step.id, ids);
    checkText(report, `${at}.title`, step.title, outlineLabel);
    checkText(report, `${at}.why`, step.why, outlineText, true);
    // A removed file has only an old side, so its own range is read from there.
    const window = checkWindow(report, at, step, sources, step.change === "removed" ? "before" : undefined);
    if (step.change !== undefined) checkChange(report, `${at}.change`, step.change);
    if (step.before !== undefined && checkRecord(report, `${at}.before`, step.before, PLACE_KEYS)) {
      if (step.change === "removed") report.add(`${at}.before`, "is not needed: a removed step's own lines are the old side.");
      checkWindow(report, `${at}.before`, step.before, sources, "before");
    }
    if (step.focus !== undefined && checkList(report, `${at}.focus`, step.focus, 0, CODE_EXPLAINER_LIMITS.steps)) {
      step.focus.forEach((entry, position) => {
        const place = `${at}.focus[${position}]`;
        if (!checkRecord(report, place, entry, new Set([...RANGE_KEYS, "note"]))) return;
        checkOptionalText(report, `${place}.note`, entry.note, CODE_EXPLAINER_LIMITS.note);
        const range = checkRange(report, place, entry);
        if (range && window && (range.startLine < window.startLine || range.endLine > window.endLine)) {
          report.add(place, `is ${linesLabel(range)}, outside the step (${linesLabel(window)}).`);
        }
      });
    }
    if (step.symbols !== undefined && checkList(report, `${at}.symbols`, step.symbols, 0, CODE_EXPLAINER_LIMITS.contextPaths)) {
      step.symbols.forEach((symbol, position) => checkText(report, `${at}.symbols[${position}]`, symbol, outlineLabel));
    }
    if (step.edges !== undefined && checkList(report, `${at}.edges`, step.edges, 0, CODE_EXPLAINER_LIMITS.edges)) {
      step.edges.forEach((edge, position) => {
        const place = `${at}.edges[${position}]`;
        if (!checkRecord(report, place, edge, OUTLINE_EDGE_KEYS)) return;
        checkText(report, `${place}.to`, edge.to, CODE_EXPLAINER_LIMITS.id);
        checkOptionalText(report, `${place}.label`, edge.label, outlineLabel);
        if (edge.line !== undefined && (!Number.isInteger(edge.line) || (edge.line as number) < 1)) report.add(`${place}.line`, "must be a whole number, counted from 1.");
      });
    }
  });
  return report.issues;
}

export function validateCodeExplainerOutline(value: unknown, files: unknown): value is CodeExplainerOutline {
  return codeExplainerOutlineIssues(value, files).length === 0;
}
