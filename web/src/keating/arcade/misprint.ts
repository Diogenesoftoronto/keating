import type { RecessQuestionKind } from "../../components/recess/types";
import { gameItemsOf, quoted, statementKey, type GameChoice, type GameContent, type GameFault, type GameSkill, type GameSource } from "./content";
import { randomInt, roundRng, shuffled, type Rng } from "./rng";
import {
  READING_PACE, adaptDifficulty, answerPoints, plainLength, readingMs, startDifficulty,
  type Difficulty, type GameCheck, type GameHud, type GameSummary, type RoundPip,
} from "./session";

/* Misprint: the lesson is on the press and some of its lines have come out wrong. In an edition the paper
 * moves up a line at a time; a misprint has to be struck before it goes under the roller, and a true line
 * has to be left alone. Between editions comes a page proof: a listing with exactly one wrong line to
 * find. What was missed returns in the late edition, and a statement seen wrong comes back right, so what
 * has to be remembered is the idea and never the sentence.
 * These are the rules only: no clock is read and nothing is drawn here. */

/** Mistakes the red pencil survives. */
export const MISPRINT_INK = 5;
/** Lines on the paper before the oldest goes under the roller. */
export const MISPRINT_PAPER = 4;
/** Clean strikes in a row that win a drop of ink back. */
export const INK_STREAK = 5;
const EDITION_LINES = 6;
const PROOF_LINES = 4;
/** On top of reading: time to decide. */
const DECIDE_MS = 1300;
/** With nothing new to read, the paper moves on at this pace. */
const TAIL_MS = 1700;
const LINE_LIMIT = 190;

/** One statement the press can print right or wrong. */
export interface PrintText {
  itemId: string;
  skill: GameSkill;
  kind?: RecessQuestionKind;
  source?: GameSource;
  /** The question a line answers, printed above it. */
  lead?: string;
  right: string;
  wrongs: readonly string[];
}

export interface PrintedLine {
  /** Unique in the session: a statement can be printed more than once. */
  key: number;
  print: PrintText;
  text: string;
  misprint: boolean;
  /** How many times the paper has moved since it was printed. */
  age: number;
  mark: "open" | "struck" | "stet";
}

/** Lines of which exactly one is wrong. */
export interface PageProof {
  itemId: string;
  kind?: RecessQuestionKind;
  source?: GameSource;
  prompt: string;
  lines: readonly { lead?: string; text: string }[];
  wrong: number;
  fix: string;
  format: "markdown" | "code";
  /** The number of the first line, for code from a file. */
  firstLine?: number;
  budgetMs: number;
}

export type MisprintSheet = { type: "edition"; lines: number; late: boolean } | { type: "proof" };

export type MisprintEvent =
  | { type: "start" }
  | { type: "sheet"; sheet: MisprintSheet }
  | { type: "feed" }
  | { type: "print"; key: number }
  | { type: "strike"; key: number; combo: number; points: number }
  | { type: "stet"; key: number; ink: number }
  | { type: "slip"; line: PrintedLine; ink: number }
  | { type: "pass"; line: PrintedLine }
  | { type: "found"; combo: number; points: number }
  | { type: "wrongline"; line: number; ink: number }
  | { type: "shown"; ink: number }
  | { type: "ink"; ink: number }
  | { type: "warning" }
  | { type: "won" }
  | { type: "lost" };

/** A statement waiting to be printed, by its place in `prints`. */
interface Queued { print: number; misprint: boolean; again: boolean }

export interface MisprintState {
  content: GameContent;
  seed: number;
  /** With the clock off the paper moves only when the learner feeds it, and a proof waits. */
  timed: boolean;
  prints: readonly PrintText[];
  /** Listings from the lesson still to be set as proofs. */
  faults: readonly GameFault[];
  /** The session's sheets, fixed at the start. */
  sheets: readonly MisprintSheet[];
  index: number;
  /** `rest` is an edition that has run out and `proved` a finished proof; both hold until `misprintNext`. */
  phase: "edition" | "rest" | "proof" | "proved" | "done";
  queue: readonly Queued[];
  /** Lines still to be printed in this edition. */
  left: number;
  /** On the paper, oldest first. */
  paper: readonly PrintedLine[];
  nextKey: number;
  /** Until the paper moves by itself, and how long that wait was when it began. */
  feedMs: number;
  waitMs: number;
  proof: PageProof | null;
  /** Right lines of the proof that were struck. */
  tried: readonly number[];
  proofMs: number;
  warned: boolean;
  ink: number;
  /** Misprints caught, and misprints that went to print. */
  caught: number;
  missed: number;
  /** Whether each finished sheet was free of mistakes, in order. */
  outcomes: readonly boolean[];
  sheetClean: boolean;
  score: number;
  combo: number;
  bestCombo: number;
  difficulty: Difficulty;
  checks: readonly GameCheck[];
  won: boolean;
  totalMs: number;
  /** What the last action caused, for sound and effects. */
  events: readonly MisprintEvent[];
}

/** Kinds whose question and answer read as a statement. Orderings belong to Trace, and "which was not listed" has no true line to print. */
const PRINTABLE: readonly (RecessQuestionKind | undefined)[] = [undefined, "cloze", "name", "formula", "meaning", "compare", "apply", "example", "correction", "why"];
const BLANK = /_{3,}/;
/** The "n" of "an" in front of these words. A word that the letter does not settle, such as "hour" or a formula, keeps what was there. */
const articleN = (words: string, was: string) => /^[*_“"]*[aeio]/i.test(words) ? "n" : /^[*_“"]*[bcdfgj-np-tv-z][a-z]/i.test(words) ? "" : was;
const capital = (text: string) => text.replace(/^([*_“"]*)(\p{Ll})/u, (_, marks: string, letter: string) => marks + letter.toUpperCase());

/** A question as something that can be printed: its sentence filled in, or its answer under it. */
export function printFromChoice(choice: GameChoice): PrintText | null {
  if (!PRINTABLE.includes(choice.kind) || choice.format === "code") return null;
  const base = { itemId: choice.id, skill: choice.skill, ...(choice.kind ? { kind: choice.kind } : {}), ...(choice.source ? { source: choice.source } : {}) };
  if (!BLANK.test(choice.prompt)) return { ...base, lead: choice.prompt, right: choice.answer, wrongs: choice.distractors };
  const frame = choice.prompt.replace(/^\s*Fill in:\s*/i, "").replace(/^“([\s\S]*)”$/, "$1");
  if (frame.split(BLANK).length !== 2) return null;
  const opens = /^[*_“"]*_{3,}/.test(frame);
  const fill = (answer: string) => {
    const line = frame.replace(/(?<=\b[Aa])(n?)(\s+[*“"]*)_{3,}|_{3,}/, (_, an?: string, gap?: string) => gap ? `${articleN(answer, an!)}${gap}${answer}` : answer);
    return opens ? capital(line) : line;
  };
  // "The Fritz Fischer turned a quarrel into a war" is caught by its grammar, so a name stands in for a word only when nothing else can.
  const named = (text: string) => /^[*_`$]*\p{Lu}/u.test(text), alike = choice.distractors.filter(text => named(text) === named(choice.answer));
  return { ...base, right: fill(choice.answer), wrongs: (alike.length ? alike : choice.distractors).map(fill) };
}

/** Everything in the content the press can print: its claims, then questions that do not repeat one. */
export function printTexts(content: GameContent): PrintText[] {
  const claims = gameItemsOf(content, "claim").filter(claim => claim.format !== "code").map((claim): PrintText => ({
    itemId: claim.id, skill: claim.skill, right: claim.truth, wrongs: claim.falsehoods, ...(claim.source ? { source: claim.source } : {}),
  }));
  const questions = gameItemsOf(content, "choice").map(printFromChoice).filter((print): print is PrintText => print !== null);
  const out: PrintText[] = [], seen: string[] = [];
  for (const print of [...claims, ...questions]) {
    const whole = `${print.lead ?? ""} ${print.right}`, key = statementKey(whole);
    if (plainLength(whole) > LINE_LIMIT || seen.some(other => other.includes(key) || key.includes(other))) continue;
    seen.push(key);
    out.push(print);
  }
  return out;
}

/** Four statements fill a short session; so do listings with a wrong line. */
export function misprintReady(content: GameContent): boolean {
  return printTexts(content).length >= PROOF_LINES || gameItemsOf(content, "fault").length >= 3;
}

function planSheets(prints: number, faults: number): MisprintSheet[] {
  const proof: MisprintSheet = { type: "proof" };
  if (prints < PROOF_LINES) return Array.from({ length: Math.min(5, faults) }, () => proof);
  // A statement is printed at most twice, so a short lesson gets shorter editions.
  const lines = Math.max(PROOF_LINES, Math.min(EDITION_LINES, Math.floor(prints * 2 / 3)));
  const edition: MisprintSheet = { type: "edition", lines, late: false }, late: MisprintSheet = { type: "edition", lines, late: true };
  if (faults >= 3) return [edition, proof, proof, edition, proof, late];
  return prints < 6 ? [edition, proof, late] : [edition, proof, edition, proof, late];
}

/** Every statement once, half of them wrong, then all of them again the other way round. */
function planQueue(count: number, rng: Rng): Queued[] {
  const flip = randomInt(rng, 2);
  const once = shuffled(Array.from({ length: count }, (_, print) => print), rng).map((print, place) => ({ print, misprint: place % 2 === flip, again: false }));
  // Shuffled four at a time, right and wrong neither alternate nor run long.
  const first = Array.from({ length: Math.ceil(count / 4) }, (_, at) => shuffled(once.slice(at * 4, at * 4 + 4), rng)).flat();
  const recent = new Set(first.slice(-MISPRINT_PAPER).map(line => line.print));
  const second = shuffled(first.map(line => ({ ...line, misprint: !line.misprint })), rng);
  // Two versions of one statement must never share the paper: each would give the other away.
  return [...first, ...second.filter(line => !recent.has(line.print)), ...second.filter(line => recent.has(line.print))];
}

export function createMisprint(content: GameContent, options: { seed: number; level?: number; timed?: boolean }): MisprintState {
  if (!misprintReady(content)) throw new Error("Misprint needs statements or listings to print.");
  const prints = printTexts(content), faults = shuffled(gameItemsOf(content, "fault"), roundRng(options.seed, -2));
  const state = openSheet({
    content, seed: options.seed, timed: options.timed ?? true, prints, faults, sheets: planSheets(prints.length, faults.length), index: 0, phase: "rest",
    queue: planQueue(prints.length, roundRng(options.seed, -1)), left: 0, paper: [], nextKey: 0, feedMs: 0, waitMs: 1, proof: null, tried: [],
    proofMs: 0, warned: false, ink: MISPRINT_INK, caught: 0, missed: 0, outcomes: [], sheetClean: true, score: 0, combo: 0, bestCombo: 0,
    difficulty: startDifficulty(options.level), checks: [], won: false, totalMs: 0, events: [],
  });
  return { ...state, events: [{ type: "start" }, ...state.events] };
}

function openSheet(state: MisprintState): MisprintState {
  const sheet = state.sheets[state.index];
  const base: MisprintState = { ...state, paper: [], tried: [], proof: null, proofMs: 0, warned: false, sheetClean: true, events: [] };
  const opened = sheet.type === "proof" ? { ...setProof(base), phase: "proof" as const } : feed({
    ...base, phase: "edition", left: sheet.lines,
    // The late edition opens with what was missed.
    queue: sheet.late ? [...base.queue.filter(line => line.again), ...base.queue.filter(line => !line.again)] : base.queue,
  });
  return { ...opened, events: [{ type: "sheet", sheet }, ...opened.events] };
}

/** The first wrong version of a statement is the closest one; gentler levels print a plainer mistake as often. */
const wrongText = (print: PrintText, level: number, rng: Rng) => level >= 4 ? print.wrongs[0] : print.wrongs[randomInt(rng, print.wrongs.length)];

/** What to call lines that arrive without a name. */
const pageName = ({ format, source }: GameFault) => format !== "code" ? "One of these lines is wrong" : source?.path ? `\`${source.path}\`` : "A listing from the lesson";

/** A listing from the lesson while there are any, then four of its statements with one of them wrong. */
function setProof(state: MisprintState): MisprintState {
  const { level } = state.difficulty;
  const budget = (lines: PageProof["lines"]) => 6500 + readingMs(lines.map(line => `${line.lead ?? ""} ${line.text}`).join(" "), READING_PACE[level] * 1.15);
  const [fault, ...faults] = state.faults;
  if (fault) {
    const lines = fault.lines.map(text => ({ text }));
    return {
      ...state, faults, proof: {
        itemId: fault.id, kind: "correction", ...(fault.source ? { source: fault.source } : {}), prompt: fault.prompt ?? pageName(fault), lines,
        wrong: fault.wrong, fix: fault.fix, format: fault.format ?? "markdown", ...(fault.firstLine ? { firstLine: fault.firstLine } : {}), budgetMs: budget(lines),
      },
    };
  }
  const rng = roundRng(state.seed, state.index);
  const bad = state.queue.find(line => line.misprint) ?? { print: 0, misprint: true, again: false };
  // Its company comes from the far end of the queue, so nothing on this page is about to be printed again.
  const company = [...new Set([...state.prints.map((_, print) => print), ...state.queue.map(line => line.print)].reverse())].filter(print => print !== bad.print);
  const wrong = randomInt(rng, PROOF_LINES);
  const page = shuffled(company.slice(0, 6), rng).slice(0, PROOF_LINES - 1);
  page.splice(wrong, 0, bad.print);
  const lines = page.map((index, at) => {
    const print = state.prints[index];
    return { ...(print.lead ? { lead: print.lead } : {}), text: at === wrong ? wrongText(print, level, rng) : print.right };
  });
  const print = state.prints[bad.print];
  return {
    ...state, queue: state.queue.filter(line => line !== bad), proof: {
      itemId: print.itemId, ...(print.kind ? { kind: print.kind } : {}), ...(print.source ? { source: print.source } : {}),
      prompt: "One of these went wrong", lines, wrong, fix: print.right, format: "markdown", budgetMs: budget(lines),
    },
  };
}

/** The first judgment of a statement is the one that counts; missing it later still shows, at half credit. */
function withCheck(checks: readonly GameCheck[], check: GameCheck): readonly GameCheck[] {
  const old = checks.find(item => item.itemId === check.itemId);
  if (!old) return [...checks, check];
  return check.ok || !old.ok ? checks : checks.map(item => item === old ? { ...check, credit: 0.5 } : item);
}

const asked = (line: { lead?: string; text: string }) => `Right, or a misprint? ${quoted(`${line.lead ? `${line.lead} ` : ""}${line.text}`)}`;
const shouldRead = (right: string) => `A misprint. It should read: ${right}`;

function lineCheck(line: PrintedLine, ok: boolean): GameCheck {
  const { itemId, kind, lead, right, source } = line.print;
  return {
    itemId, skill: "discrimination", kind: kind ?? "truefalse", prompt: asked({ lead, text: line.text }), right: line.misprint ? shouldRead(right) : "It was right as printed.",
    picked: line.misprint === ok ? "Struck it out" : "Let it through", ok, credit: ok ? 1 : 0, ...(source ? { source } : {}),
  };
}

/** Moves the paper up a line: the oldest leaves when the paper is full or nothing is left to print, and the next one is printed. */
function feed(state: MisprintState): MisprintState {
  // Removing an already marked line may be the only change. The board redraws on events.
  const events: MisprintEvent[] = [{ type: "feed" }];
  let next: MisprintState = { ...state, paper: state.paper.map(line => ({ ...line, age: line.age + 1 })), events };
  if (next.paper.length && (next.paper.length >= MISPRINT_PAPER || !next.left)) next = roll(next, events);
  if (next.phase === "done") return next;
  const [entry, ...queue] = next.queue;
  if (next.left > 0 && entry) {
    const print = next.prints[entry.print], key = next.nextKey;
    const text = entry.misprint ? wrongText(print, next.difficulty.level, roundRng(next.seed, 100 + key)) : print.right;
    const waitMs = DECIDE_MS + readingMs(`${print.lead ?? ""} ${text}`, READING_PACE[next.difficulty.level]);
    events.push({ type: "print", key });
    return {
      ...next, queue, left: next.left - 1, nextKey: key + 1, waitMs, feedMs: waitMs,
      paper: [...next.paper, { key, print, text, misprint: entry.misprint, age: 0, mark: "open" }],
    };
  }
  if (next.paper.length) return { ...next, left: 0, waitMs: TAIL_MS, feedMs: TAIL_MS };
  return { ...next, left: 0, phase: "rest", outcomes: [...next.outcomes, next.sheetClean] };
}

/** The oldest line leaves. A misprint nobody struck has gone to print. */
function roll(state: MisprintState, events: MisprintEvent[]): MisprintState {
  const [line, ...paper] = state.paper;
  if (line.mark !== "open") return { ...state, paper };
  if (!line.misprint) {
    events.push({ type: "pass", line });
    return { ...state, paper, score: state.score + 20 };
  }
  events.push({ type: "slip", line, ink: state.ink - 1 });
  return mistake({ ...state, paper, missed: state.missed + 1, checks: withCheck(state.checks, lineCheck(line, false)) }, line.print, events);
}

/** A mistake of any kind costs ink and the combo, and its statement comes round again near the end. */
function mistake(state: MisprintState, print: PrintText | null, events: MisprintEvent[]): MisprintState {
  const at = print ? state.prints.indexOf(print) : -1;
  // Usually wrong again, but not always, or coming back would itself be the tell.
  const misprint = roundRng(state.seed, 500 + state.nextKey)() < 0.65;
  const ink = state.ink - 1;
  const next: MisprintState = {
    ...state, ink, combo: 0, sheetClean: false, difficulty: adaptDifficulty(state.difficulty, false), events,
    queue: at < 0 ? state.queue : [...state.queue.filter(line => line.print !== at), { print: at, misprint, again: true }],
  };
  if (ink > 0) return next;
  events.push({ type: "lost" });
  return { ...next, phase: "done", outcomes: [...next.outcomes, false] };
}

/** A misprint caught at the first look. */
function caught(state: MisprintState, quickness: number, event: (combo: number, points: number) => MisprintEvent): MisprintState {
  const combo = state.combo + 1, points = answerPoints({ combo, level: state.difficulty.level, quickness: state.timed ? quickness : 0 });
  const refill = combo % INK_STREAK === 0 && state.ink < MISPRINT_INK;
  const ink = state.ink + (refill ? 1 : 0);
  return {
    ...state, combo, bestCombo: Math.max(state.bestCombo, combo), score: state.score + points, caught: state.caught + 1, ink,
    difficulty: adaptDifficulty(state.difficulty, true), events: [event(combo, points), ...(refill ? [{ type: "ink", ink } as const] : [])],
  };
}

/** The learner struck a line out of an edition. */
export function misprintStrike(state: MisprintState, key: number): MisprintState {
  const line = state.phase === "edition" ? state.paper.find(item => item.key === key) : undefined;
  if (!line || line.mark !== "open") return state;
  const marked = (mark: PrintedLine["mark"]) => state.paper.map(item => item === line ? { ...item, mark } : item);
  const checks = withCheck(state.checks, lineCheck(line, line.misprint));
  if (line.misprint) {
    const age = line.age + 1 - state.feedMs / state.waitMs;
    return caught({ ...state, paper: marked("struck"), checks }, 1 - age / MISPRINT_PAPER, (combo, points) => ({ type: "strike", key, combo, points }));
  }
  return mistake({ ...state, paper: marked("stet"), checks }, line.print, [{ type: "stet", key, ink: state.ink - 1 }]);
}

/** The learner moved the paper on without waiting for it. */
export function misprintFeed(state: MisprintState): MisprintState {
  return state.phase === "edition" ? feed(state) : state;
}

function proofCheck(proof: PageProof, picked: number | null): GameCheck {
  const code = proof.format === "code", ok = picked === proof.wrong;
  const line = (index: number) => `Line ${index + (proof.firstLine ?? 1)}: ${proof.lines[index].text.trim()}`;
  return {
    itemId: proof.itemId, skill: "discrimination", kind: proof.kind ?? "truefalse", prompt: code ? `${proof.prompt}: which line is wrong?` : asked(proof.lines[proof.wrong]),
    right: code ? `Line ${proof.wrong + (proof.firstLine ?? 1)}: ${proof.fix.trim()}` : shouldRead(proof.fix),
    picked: picked === null ? null : code ? line(picked) : ok ? "Struck it out" : "Struck a line that was right",
    ok, credit: ok ? 1 : 0, ...(proof.source ? { source: proof.source } : {}), ...(code ? { format: "code" as const } : {}),
  };
}

/** The proof is over: its misprint and the correction stay up until the learner goes on. */
const prove = (state: MisprintState): MisprintState =>
  state.phase === "done" ? state : { ...state, phase: "proved", outcomes: [...state.outcomes, state.sheetClean] };

/** The learner struck a line of the page proof. A second right line struck shows the misprint, and an empty line says nothing to strike. */
export function misprintMark(state: MisprintState, line: number): MisprintState {
  const { proof, tried } = state;
  if (state.phase !== "proof" || !proof || !proof.lines[line]?.text.trim() || tried.includes(line)) return state;
  const checks = tried.length ? state.checks : withCheck(state.checks, proofCheck(proof, line));
  if (line === proof.wrong) {
    if (!tried.length) return prove(caught({ ...state, checks }, 1 - state.proofMs / proof.budgetMs, (combo, points) => ({ type: "found", combo, points })));
    return prove({ ...state, score: state.score + 25, caught: state.caught + 1, events: [{ type: "found", combo: 0, points: 25 }] });
  }
  const next = mistake({ ...state, tried: [...tried, line], checks }, null, [{ type: "wrongline", line, ink: state.ink - 1 }]);
  return next.tried.length < 2 ? next : prove({ ...next, missed: next.missed + 1, events: [...next.events, { type: "shown", ink: next.ink }] });
}

/** The session clock moved on by `ms` of play. Paused time is never passed in. */
export function misprintAdvance(state: MisprintState, ms: number): MisprintState {
  if (!(ms > 0) || (state.phase !== "edition" && state.phase !== "proof")) return state;
  const next: MisprintState = { ...state, totalMs: state.totalMs + ms, events: [] };
  if (!state.timed) return next;
  if (state.phase === "edition") {
    const feedMs = state.feedMs - ms;
    return feedMs > 0 ? { ...next, feedMs } : feed(next);
  }
  const proof = state.proof!, proofMs = state.proofMs + ms;
  if (proofMs >= proof.budgetMs) {
    const checks = state.tried.length ? state.checks : withCheck(state.checks, proofCheck(proof, null));
    return prove(mistake({ ...next, proofMs: proof.budgetMs, missed: state.missed + 1, checks }, null, [{ type: "shown", ink: state.ink - 1 }]));
  }
  const warned = state.warned || proofMs >= proof.budgetMs * 0.75;
  return { ...next, proofMs, warned, events: warned && !state.warned ? [{ type: "warning" }] : [] };
}

/** Leave a finished sheet: set the next one, or end the session. */
export function misprintNext(state: MisprintState): MisprintState {
  if (state.phase !== "rest" && state.phase !== "proved") return state;
  if (state.index + 1 >= state.sheets.length) return { ...state, phase: "done", won: true, events: [{ type: "won" }] };
  return openSheet({ ...state, index: state.index + 1 });
}

export function misprintHud(state: MisprintState): GameHud {
  return {
    score: state.score, combo: state.combo, lives: Math.max(0, state.ink), maxLives: MISPRINT_INK, round: state.index + 1, rounds: state.sheets.length,
    urgent: state.phase === "proof" && state.warned, level: state.difficulty.level,
    pips: state.sheets.map((_, index): RoundPip => state.outcomes[index] === undefined ? index === state.index ? "now" : "next" : state.outcomes[index] ? "won" : "lost"),
  };
}

/** The record of the session. `quit` is for a learner who left before the last sheet. */
export function misprintSummary(state: MisprintState, quit = false): GameSummary {
  return {
    game: "misprint", contentId: state.content.id, topic: state.content.topic, seed: state.seed, won: state.phase === "done" && state.won,
    quit: quit && state.phase !== "done", score: state.score, bestCombo: state.bestCombo, level: state.difficulty.level,
    durationMs: Math.round(state.totalMs), checks: state.checks,
    notes: [`${state.caught} ${state.caught === 1 ? "misprint" : "misprints"} caught`, state.missed ? `${state.missed} went to print` : "none went to print"],
  };
}
