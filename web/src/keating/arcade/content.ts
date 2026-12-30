import type { RecessQuestionKind } from "../../components/recess/types";
import type { HabitLesson } from "../habits/lesson";

/* The arcade's one content contract. Every game is fed a GameContent and nothing else, so anything that
 * can describe a lesson in these five item shapes can be played: a chat or a flashcard deck
 * (lesson-content.ts), an authored demo (demo-content.ts) or another feature's own lesson, such as one
 * about a code repository whose items cite a file and a line range. */

/** What playing an item exercises. The arcade says which of these each game trains. */
export type GameSkill = "recall" | "ordering" | "discrimination" | "transfer";

/**
 * Where an item was taught, so a result can point back at it. A chat lesson cites the tutor turn and a
 * verbatim plain excerpt; a repository lesson cites a file and an inclusive, 1-based line range; a paper cites
 * a page and the words on it.
 */
export interface GameSource {
  turn?: number;
  quote?: string;
  path?: string;
  lines?: readonly [number, number];
  page?: number;
}

interface GameItemBase {
  /** Stable for the same lesson, so a result can name the item it came from. */
  id: string;
  skill: GameSkill;
  source?: GameSource;
  /** Why the right answer is right, where the question came with a reason. A miss shows it. */
  why?: string;
  /** How the item's text is drawn: Markdown with $maths$ (the default) or verbatim code. */
  format?: "markdown" | "code";
}

/** A prompt with one right answer and plausible wrong ones. */
export interface GameChoice extends GameItemBase {
  type: "choice";
  prompt: string;
  answer: string;
  distractors: readonly string[];
  /** The Recess question kind it came from, when it came from one. */
  kind?: RecessQuestionKind;
}

/** A cue and what it should bring to mind: a term and its meaning, a card's front and back. */
export interface GamePair extends GameItemBase {
  type: "pair";
  cue: string;
  answer: string;
}

/** Steps in their one right order: a procedure, a causal chain, an execution or import path. */
export interface GameSequence extends GameItemBase {
  type: "sequence";
  /** What the steps are the order of: "How a request is authenticated". */
  prompt: string;
  steps: readonly string[];
  /** Aligned with `steps`, when each step is its own place in a file. */
  stepSources?: readonly (GameSource | undefined)[];
  /** Plausible steps that are not part of the sequence. */
  decoys?: readonly string[];
}

/** A true statement and corrupted versions of it. */
export interface GameClaim extends GameItemBase {
  type: "claim";
  truth: string;
  falsehoods: readonly string[];
}

/** Lines of which exactly one is wrong, and what that line should say: a "which line is wrong" item. */
export interface GameFault extends GameItemBase {
  type: "fault";
  /** What the lines are: "The retry loop in fetchWithBackoff". */
  prompt?: string;
  lines: readonly string[];
  /** Index into `lines` of the wrong one. */
  wrong: number;
  /** The line as it should read. */
  fix: string;
  /** Other corrections that look plausible and are wrong. */
  decoys?: readonly string[];
  /** The number of the first line in its file, for code. */
  firstLine?: number;
}

export type GameItem = GameChoice | GamePair | GameSequence | GameClaim | GameFault;
export type GameItemType = GameItem["type"];

export interface GameContent {
  /** Stable for the same lesson content. */
  id: string;
  /** Markdown; shown as the lesson's name. */
  title: string;
  /** Plain text; the topic results are recorded under in the learner record. */
  topic: string;
  origin: "chat" | "deck" | "repository" | "paper" | "demo";
  items: readonly GameItem[];
}

export function gameItemsOf<T extends GameItemType>(content: GameContent, type: T): Extract<GameItem, { type: T }>[] {
  return content.items.filter((item): item is Extract<GameItem, { type: T }> => item.type === type);
}

/** FNV-1a over the parts, as the Recess question ids are made: short, stable and free of the text itself. */
export function gameItemId(prefix: string, ...parts: readonly string[]): string {
  let hash = 0x811c9dc5;
  for (const char of parts.join("\u0001")) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${prefix}_${hash.toString(16).padStart(8, "0")}`;
}

/** Two texts that say the same thing, apart from emphasis, case and a closing stop, share a key. Signs in a formula always count. */
export function textKey(text: string): string {
  return text.replace(/\*+|`|[“”"]/g, "").replace(/\s+/g, " ").trim().replace(/[.,;:]+$/, "").toLowerCase();
}

/** The key of a statement, to tell whether two of them say the same: one cut short with an ellipsis is still the one it was cut from. */
export const statementKey = (text: string): string => textKey(text.replace(/^\s*…|…(?=["”’)\s]*$)/g, ""));

/** In quotation marks, with any that the words already hold turned into single ones. */
export const quoted = (text: string): string => `“${text.replace(/“/g, "‘").replace(/”/g, "’")}”`;

/** "src/auth/login.ts:12–18", "p. 4", or the quoted words, for a results list. */
export function gameSourceLabel(source: GameSource | undefined): string | null {
  if (!source) return null;
  if (source.path) {
    const lines = source.lines;
    return lines ? `${source.path}:${lines[0]}${lines[1] > lines[0] ? `–${lines[1]}` : ""}` : source.path;
  }
  return source.page ? `p. ${source.page}` : source.quote?.trim() || null;
}

const SKILLS: readonly GameSkill[] = ["recall", "ordering", "discrimination", "transfer"];
const text = (value: unknown, limit = 600): string | null =>
  typeof value === "string" && value.trim() && value.length <= limit ? value : null;
const texts = (value: unknown, min: number, max: number, limit?: number): string[] | null => {
  if (!Array.isArray(value)) return null;
  const out = value.map(item => text(item, limit));
  return out.length >= min && out.every((item): item is string => item !== null) ? out.slice(0, max) as string[] : null;
};

function cleanSource(value: unknown): GameSource | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const source: GameSource = {};
  if (Number.isInteger(raw.turn) && (raw.turn as number) >= 0) source.turn = raw.turn as number;
  const quote = text(raw.quote, 400), path = text(raw.path, 400);
  if (quote) source.quote = quote;
  if (path) source.path = path;
  if (Number.isInteger(raw.page) && (raw.page as number) >= 1) source.page = raw.page as number;
  if (Array.isArray(raw.lines) && raw.lines.length === 2 && raw.lines.every(line => Number.isInteger(line) && line >= 1) && raw.lines[1] >= raw.lines[0]) {
    source.lines = [raw.lines[0], raw.lines[1]];
  }
  return Object.keys(source).length ? source : undefined;
}

/** The most lines a "which line is wrong" item shows, a key for each, and the fewest that still make a search. */
const LISTING_LINES = 9, LISTING_LEAST = 5;
/** What a narrow page has room for, in characters. */
const LISTING_ROOM = 420;

/**
 * The lines of a listing that are shown: as many around line `at` as the page has room for, so dense code gets
 * fewer. Where the line falls among them gives nothing away.
 */
export function listingCut(id: string, at: number, lines: readonly string[]): readonly [from: number, to: number] {
  const place = parseInt(gameItemId("", id).slice(1), 16);
  for (let size = Math.min(LISTING_LINES, lines.length); ; size--) {
    const from = Math.max(0, Math.min(at - place % size, lines.length - size)), to = from + size;
    if (size <= LISTING_LEAST || lines.slice(from, to).reduce((room, line) => room + line.trim().length, 0) <= LISTING_ROOM) return [from, to];
  }
}

/** Code as a narrow page shows it: tabs as two spaces, without the indentation that all of `lines` share. */
export function outdent(lines: readonly string[]): (line: string) => string {
  const spaced = (line: string) => line.replace(/\t/g, "  ").trimEnd(), depth = (line: string) => /^ */.exec(line)![0].length;
  const shared = Math.min(...lines.map(spaced).filter(Boolean).map(depth));
  return line => { const text = spaced(line); return text.slice(Math.min(shared, depth(text))); };
}

function cleanItem(value: unknown): GameItem | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id, 200);
  if (!id || !SKILLS.includes(raw.skill as GameSkill)) return null;
  const source = cleanSource(raw.source), why = text(raw.why);
  const base = {
    id, skill: raw.skill as GameSkill, ...(source ? { source } : {}), ...(why ? { why } : {}),
    ...(raw.format === "code" ? { format: "code" as const } : {}),
  };
  const distinct = (items: readonly string[]) => new Set(items.map(item => item.trim().toLowerCase())).size === items.length;
  switch (raw.type) {
    case "choice": {
      const prompt = text(raw.prompt), answer = text(raw.answer, 240), distractors = texts(raw.distractors, 1, 5, 240);
      if (!prompt || !answer || !distractors || !distinct([answer, ...distractors])) return null;
      return { ...base, type: "choice", prompt, answer, distractors, ...(typeof raw.kind === "string" ? { kind: raw.kind as RecessQuestionKind } : {}) };
    }
    case "pair": {
      const cue = text(raw.cue), answer = text(raw.answer);
      return cue && answer ? { ...base, type: "pair", cue, answer } : null;
    }
    case "sequence": {
      const prompt = text(raw.prompt), steps = texts(raw.steps, 3, 12, 240);
      if (!prompt || !steps || !distinct(steps)) return null;
      const decoys = (texts(raw.decoys, 0, 6, 240) ?? []).filter(decoy => distinct([...steps, decoy]));
      const stepSources = Array.isArray(raw.stepSources) && raw.stepSources.length === steps.length ? raw.stepSources.map(cleanSource) : undefined;
      return { ...base, type: "sequence", prompt, steps, ...(decoys.length ? { decoys } : {}), ...(stepSources?.some(Boolean) ? { stepSources } : {}) };
    }
    case "claim": {
      const truth = text(raw.truth, 320), falsehoods = texts(raw.falsehoods, 1, 4, 320);
      return truth && falsehoods && distinct([truth, ...falsehoods]) ? { ...base, type: "claim", truth, falsehoods } : null;
    }
    case "fault": {
      const all = raw.lines, wrong = raw.wrong as number, fix = text(raw.fix, 320), prompt = text(raw.prompt);
      if (!Array.isArray(all) || all.length < 2 || !all.every((line): line is string => typeof line === "string" && line.length <= 320)) return null;
      if (!fix || !Number.isInteger(wrong) || !all[wrong]?.trim() || all[wrong].trim() === fix.trim()) return null;
      const [from, to] = listingCut(id, wrong, all);
      // Blank lines stay: without them, the lines after would be under the wrong numbers.
      const lines = all.slice(from, to), tidy = raw.format === "code" ? outdent(lines) : (line: string) => line;
      const decoys = (texts(raw.decoys, 0, 3, 320) ?? []).filter(decoy => distinct([fix, all[wrong], decoy]));
      return {
        ...base, type: "fault", lines: lines.map(tidy), wrong: wrong - from, fix: tidy(fix), ...(prompt ? { prompt } : {}),
        ...(decoys.length ? { decoys: decoys.map(tidy) } : {}),
        ...(Number.isInteger(raw.firstLine) && (raw.firstLine as number) >= 1 ? { firstLine: (raw.firstLine as number) + from } : {}),
      };
    }
    default: return null;
  }
}

/**
 * Content from outside this module is checked before a game sees it: an item that is malformed, has no
 * single right answer or repeats an id is dropped, never repaired. A listing longer than a page is cut to the
 * lines around its wrong one, which keep their numbers. Null when nothing playable is left.
 */
export function checkGameContent(value: unknown): GameContent | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id, 200), title = text(raw.title, 200), topic = text(raw.topic, 200);
  const origin = raw.origin;
  if (!id || !title || !topic || !Array.isArray(raw.items)) return null;
  if (origin !== "chat" && origin !== "deck" && origin !== "repository" && origin !== "paper" && origin !== "demo") return null;
  const seen = new Set<string>();
  const items = raw.items.map(cleanItem).filter((item): item is GameItem => {
    if (!item || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  return items.length ? { id, title, topic, origin, items } : null;
}

/** Adds another source's items to a lesson's own; the first content keeps its name and origin. */
export function mergeGameContent(base: GameContent, ...more: readonly (GameContent | null | undefined)[]): GameContent {
  const seen = new Set(base.items.map(item => item.id));
  const items = [...base.items];
  for (const extra of more) for (const item of extra?.items ?? []) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  return { ...base, items };
}

export interface GameContentContext { sessionId?: string; lesson: HabitLesson }
export type GameContentSource = (context: GameContentContext) => GameContent | null | undefined;

const sources = new Set<GameContentSource>();

/**
 * How another feature feeds the arcade without the arcade knowing about it: a lesson about a repository
 * registers a source that returns its orderings and "which line is wrong" items for the session it owns.
 * Returns a function that removes the source again.
 */
export function registerGameContentSource(source: GameContentSource): () => void {
  sources.add(source);
  return () => { sources.delete(source); };
}

/** Everything the registered sources offer for this chat, checked. A source that throws offers nothing. */
export function registeredGameContent(context: GameContentContext): GameContent[] {
  const out: GameContent[] = [];
  for (const source of sources) {
    try {
      const content = checkGameContent(source(context));
      if (content) out.push(content);
    } catch { /* one feature's failure never takes the arcade down */ }
  }
  return out;
}
