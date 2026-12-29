import { gameItemsOf, quoted, type GameContent, type GameSequence } from "./content";
import { roundRng, scrambled, shuffled } from "./rng";
import {
  READING_PACE, adaptDifficulty, answerPoints, plainLength, readingMs, startDifficulty,
  type Difficulty, type GameCheck, type GameHud, type GameSummary, type RoundPip,
} from "./session";

/* Trace: a pulse leaves the battery and has to find wire all the way to the lamp. The wire can only run
 * through the lesson's steps in the order they happen, so laying it means knowing what comes next. The
 * learner works ahead of the pulse; a wrong step, or a pulse that meets a loose end, blows one of the
 * circuit's three fuses. When a circuit is finished, lit or dark, its whole path is on the board to read.
 * These are the rules only: no clock is read and nothing is drawn here. */

export const TRACE_FUSES = 3;
/** Circuits in a session, before anything comes round again. */
export const TRACE_CIRCUITS = 4;
const MIN_CIRCUITS = 3;
/** Missed circuits that come round once more at the end. */
const SECOND_GOES = 2;
/** A board holds this many steps; a longer sequence is played as overlapping stretches. */
export const TRACE_MAX_STEPS = 6;
const MAX_NODES = 8;
/** By level: how long the pulse takes over one hop before its words are counted, and the steps that do not belong. */
const HOP_MS = [0, 6800, 5600, 4600, 3800, 3100];
const DECOYS = [0, 0, 1, 2, 2, 3];
/** The pulse this close to a loose end is worth a warning. */
const WARN_MS = 2600;
/** After a short the battery needs this long before it sends another pulse. */
const RECHARGE_MS = 3200;

export interface TraceNode {
  id: number;
  text: string;
  /** Place in the order being wired; null for a step that does not belong. */
  step: number | null;
}

export interface TraceRun {
  item: GameSequence;
  /** The stretch of the item's steps this run covers. */
  offset: number;
  length: number;
  /** Wired from the last step to the first: what had to happen before this? */
  back: boolean;
}

export interface TraceCircuit {
  item: GameSequence;
  back: boolean;
  offset: number;
  /** The steps in the order they are wired, which is the lesson's order unless the circuit runs back. */
  steps: readonly string[];
  /** In the order they sit on the board. */
  nodes: readonly TraceNode[];
  /** Opening steps that arrive already wired. */
  given: number;
  /** Before the pulse leaves: time to read the board. */
  leadMs: number;
  hopMs: number;
  /** The level it was dealt at. */
  level: number;
}

export type TraceEvent =
  | { type: "start" }
  | { type: "wire"; node: number; combo: number; points: number }
  | { type: "short"; cause: "pick"; node: number; fuses: number }
  | { type: "short"; cause: "pulse"; fuses: number }
  | { type: "hint"; node: number }
  | { type: "warning" }
  | { type: "lit"; clean: boolean; bonus: number }
  | { type: "dark" }
  | { type: "deal"; back: boolean; again: boolean }
  | { type: "won" }
  | { type: "lost" };

/** How a circuit stands: `clean` when every step was right first time, `late` when a dark lamp was lit on the second go. */
export type TraceOutcome = "clean" | "lit" | "late" | "dark";

export interface TraceState {
  content: GameContent;
  seed: number;
  /** With the clock off the pulse waits in the battery, and only a wrong step blows a fuse. */
  timed: boolean;
  /** The circuits this session plays, fixed at the start. */
  runs: readonly TraceRun[];
  /** The one on the board, by its place in `runs`. */
  index: number;
  /** Null while every circuit has its first go; then the ones still to come round once more. */
  again: readonly number[] | null;
  /** Circuits dealt so far, the one on the board included. */
  dealt: number;
  circuit: TraceCircuit;
  /** `lit` and `dark` hold a finished circuit on the board until `traceNext`. */
  phase: "play" | "lit" | "dark" | "done";
  /** The lamp of the circuit on the board. */
  lamp: "off" | "lit" | "dark";
  /** Node ids from the battery outward, the given ones included. */
  wired: readonly number[];
  /** Wrong picks at the hop in play. */
  tried: readonly number[];
  /** The node to point at after two wrong tries at one hop. */
  hint: number | null;
  /** First miss of this circuit: the hop it happened at and what was picked, null when the pulse got there first. */
  slip: { hop: number; text: string | null } | null;
  missedHops: number;
  hopFresh: boolean;
  /** Until the pulse leaves the battery. */
  waitMs: number;
  /** Where the pulse is, in hops along the wire. The loose end is at `wired.length`. */
  pulse: number;
  totalMs: number;
  warned: boolean;
  fuses: number;
  /** How each finished circuit stands, by its place in `runs`. */
  outcomes: readonly TraceOutcome[];
  /** Steps judged on the first go at their circuit, and how many of them were right first time. */
  answers: { right: number; of: number };
  score: number;
  combo: number;
  bestCombo: number;
  difficulty: Difficulty;
  checks: readonly GameCheck[];
  won: boolean;
  /** What the last action caused, for sound and effects. */
  events: readonly TraceEvent[];
}

/** Whether this content can be traced at all. */
export function traceReady(content: GameContent): boolean {
  return gameItemsOf(content, "sequence").length > 0;
}

/**
 * Every stretch once forwards, then again backwards until the session is full. One short sequence is not
 * a session yet, so it goes forwards a last time, by then against a quicker pulse.
 */
function planRuns(content: GameContent, seed: number): TraceRun[] {
  const forward: TraceRun[] = [];
  for (const item of shuffled(gameItemsOf(content, "sequence"), roundRng(seed, -1))) {
    const hops = item.steps.length - 1;
    const stretches = Math.ceil(hops / (TRACE_MAX_STEPS - 1));
    const each = Math.ceil(hops / stretches);
    for (let offset = 0; offset < hops; offset += each) forward.push({ item, offset, length: Math.min(each, hops - offset) + 1, back: false });
  }
  const runs = [...forward, ...forward.map(run => ({ ...run, back: true }))];
  return (runs.length < MIN_CIRCUITS ? [...runs, ...forward] : runs).slice(0, TRACE_CIRCUITS);
}

function deal(state: Pick<TraceState, "content" | "seed" | "runs">, index: number, dealt: number, level: number): TraceCircuit {
  const { item, offset, length, back } = state.runs[index];
  const rng = roundRng(state.seed, dealt);
  const stretch = item.steps.slice(offset, offset + length);
  const steps = back ? stretch.reverse() : stretch;
  const taken = new Set(item.steps.map(step => step.trim().toLowerCase()));
  const strays = shuffled(gameItemsOf(state.content, "sequence").filter(other => other !== item && other.format === item.format).flatMap(other => other.steps), rng);
  const decoys = [...(item.decoys ?? []), ...strays].filter(text => {
    const key = text.trim().toLowerCase();
    if (taken.has(key)) return false;
    taken.add(key);
    return true;
  }).slice(0, Math.min(DECOYS[level], MAX_NODES - steps.length));
  // Running back, or starting mid-sequence, the first step has to be shown; the gentlest level always shows it.
  const given = back || offset > 0 || level === 1 ? 1 : 0;
  const nodes = scrambled([
    ...steps.map((text, step) => ({ text, step: step as number | null })),
    ...decoys.map(text => ({ text, step: null })),
  ], rng).map((node, id) => ({ ...node, id }));
  const letters = nodes.reduce((sum, node) => sum + plainLength(node.text), 0);
  return {
    item, back, offset, steps, nodes, given, level,
    // Finding the first step takes reading most of the board, so the pulse gives time for all of it.
    leadMs: 3000 + readingMs(nodes.map(node => node.text).join(" "), READING_PACE[level]),
    hopMs: HOP_MS[level] + Math.round(letters / nodes.length) * 15,
  };
}

const nodeAt = (circuit: TraceCircuit, step: number) => circuit.nodes.find(node => node.step === step)!;

const fresh = (circuit: TraceCircuit) => ({
  circuit, phase: "play" as const, lamp: "off" as const, wired: Array.from({ length: circuit.given }, (_, step) => nodeAt(circuit, step).id),
  tried: [], hint: null, slip: null, missedHops: 0, hopFresh: true,
  waitMs: circuit.leadMs, pulse: 0, warned: false, fuses: TRACE_FUSES,
});

export function createTrace(content: GameContent, options: { seed: number; level?: number; timed?: boolean }): TraceState {
  const difficulty = startDifficulty(options.level);
  const plan = { content, seed: options.seed, timed: options.timed ?? true, runs: planRuns(content, options.seed) };
  if (!plan.runs.length) throw new Error("Trace needs a sequence to play.");
  return {
    ...plan, ...fresh(deal(plan, 0, 0, difficulty.level)), index: 0, again: null, dealt: 1, totalMs: 0, outcomes: [], answers: { right: 0, of: 0 },
    score: 0, combo: 0, bestCombo: 0, difficulty, checks: [], won: false, events: [{ type: "start" }],
  };
}

/** How long until the pulse meets the loose end, as the wire stands. */
export function traceTimeLeft(state: TraceState): number {
  return state.waitMs + Math.max(0, state.wired.length - state.pulse) * state.circuit.hopMs;
}

function checkFor(state: TraceState): GameCheck {
  const { circuit, slip } = state;
  const { item, back } = circuit;
  const hops = circuit.steps.length - circuit.given;
  const place = (hop: number) => back ? circuit.offset + circuit.steps.length - 1 - hop : circuit.offset + hop;
  const base = { itemId: circuit.offset ? `${item.id}@${circuit.offset}` : item.id, skill: "ordering" as const, kind: "order", format: item.format };
  // What the steps are the order of may be a sentence of its own.
  const about = item.prompt.replace(/[\s.:?]+$/, "");
  if (!slip) {
    const order = (back ? [...circuit.steps].reverse() : circuit.steps).join(" → ");
    return { ...base, prompt: `${about}: put the steps in order.`, right: order, picked: order, ok: true, credit: 1, source: item.source };
  }
  const from = circuit.steps[slip.hop - 1];
  return {
    ...base, prompt: slip.hop === 0 ? `${about}: what comes first?` : `${about}: what comes right ${back ? "before" : "after"} ${quoted(from)}?`,
    right: circuit.steps[slip.hop], picked: slip.text, ok: false, credit: Math.max(0, hops - state.missedHops) / hops,
    source: item.stepSources?.[place(slip.hop)] ?? item.source,
  };
}

/**
 * One check for each stretch of a sequence, whichever way it was wired: both ways round it is the same thing
 * to know. The first go is the one that counts; missing it later still shows.
 */
function withCheck(checks: readonly GameCheck[], check: GameCheck): readonly GameCheck[] {
  const old = checks.find(item => item.itemId === check.itemId);
  if (!old) return [...checks, check];
  return check.ok || !old.ok ? checks : checks.map(item => item === old ? { ...check, credit: (old.credit + check.credit) / 2 } : item);
}

/** A circuit is over. Only the first go at it is judged; a second can still light a lamp that went dark. */
function finish(state: TraceState, lamp: "lit" | "dark"): TraceState {
  const { circuit, missedHops, outcomes, answers } = state;
  if (state.again) {
    const late = lamp === "lit" && outcomes[state.index] === "dark";
    return { ...state, phase: lamp, lamp, outcomes: late ? outcomes.map((old, index) => index === state.index ? "late" : old) : outcomes };
  }
  const hops = circuit.steps.length - circuit.given;
  return {
    ...state, phase: lamp, lamp, outcomes: [...outcomes, lamp === "dark" ? "dark" : missedHops ? "lit" : "clean"],
    answers: { right: answers.right + hops - missedHops, of: answers.of + hops }, checks: withCheck(state.checks, checkFor(state)),
  };
}

/**
 * One fuse gone, by a wrong pick or by the pulse. A second miss at the same hop points at the step; the
 * third fuse ends the circuit with its path laid out to read.
 */
function blow(state: TraceState, text: string | null, events: TraceEvent[]): TraceState {
  const hop = state.wired.length;
  const next: TraceState = {
    ...state, fuses: state.fuses - 1, combo: 0, slip: state.slip ?? { hop, text },
    missedHops: state.missedHops + (state.hopFresh ? 1 : 0), hopFresh: false,
    difficulty: state.hopFresh ? adaptDifficulty(state.difficulty, false) : state.difficulty, events,
  };
  if (next.fuses > 0) {
    if (state.hopFresh) return next;
    const hint = nodeAt(state.circuit, hop).id;
    return { ...next, hint, events: [...events, { type: "hint", node: hint }] };
  }
  return {
    ...finish({ ...next, missedHops: next.missedHops + next.circuit.steps.length - hop - 1 }, "dark"), hint: null, tried: [],
    wired: state.circuit.steps.map((_, step) => nodeAt(state.circuit, step).id), events: [...events, { type: "dark" }],
  };
}

/** The learner chose a node as the next step. */
export function tracePick(state: TraceState, nodeId: number): TraceState {
  if (state.phase !== "play") return state;
  const node = state.circuit.nodes.find(item => item.id === nodeId);
  if (!node || state.wired.includes(nodeId) || state.tried.includes(nodeId)) return state;
  const hop = state.wired.length;
  if (node.step !== hop) {
    return blow({ ...state, tried: [...state.tried, nodeId] }, node.text, [{ type: "short", cause: "pick", node: nodeId, fuses: state.fuses - 1 }]);
  }
  // Only a step right first time, on the first go at its circuit, pays in full: a miss never leads to more points.
  const counts = state.hopFresh && !state.again;
  const combo = counts ? state.combo + 1 : 0;
  // Two hops in hand is as quick as it pays to be.
  const quickness = state.timed ? traceTimeLeft(state) / (state.circuit.hopMs * 2) : 0;
  const points = counts ? answerPoints({ combo, level: state.difficulty.level, quickness }) : 25;
  const wired = [...state.wired, nodeId];
  const next: TraceState = {
    ...state, wired, tried: [], hint: null, hopFresh: true, warned: false, combo, bestCombo: Math.max(state.bestCombo, combo),
    score: state.score + points, difficulty: state.hopFresh ? adaptDifficulty(state.difficulty, true) : state.difficulty,
    events: [{ type: "wire", node: nodeId, combo, points }],
  };
  if (wired.length < state.circuit.steps.length) return next;
  const clean = state.missedHops === 0;
  const bonus = state.again ? 50 : state.fuses * 50 + (clean ? 100 : 0);
  return { ...finish(next, "lit"), score: next.score + bonus, events: [...next.events, { type: "lit", clean, bonus }] };
}

/** The session clock moved on by `ms` of play. Paused time is never passed in. */
export function traceAdvance(state: TraceState, ms: number): TraceState {
  if (state.phase !== "play" || !(ms > 0)) return state;
  if (!state.timed) return { ...state, totalMs: state.totalMs + ms, events: [] };
  const waited = Math.min(ms, state.waitMs);
  const next: TraceState = {
    ...state, waitMs: state.waitMs - waited, pulse: state.pulse + (ms - waited) / state.circuit.hopMs,
    totalMs: state.totalMs + ms, events: [],
  };
  if (next.waitMs <= 0 && next.pulse >= state.wired.length) {
    // The wire laid so far stays; the pulse has to come all the way from the battery again.
    return blow({ ...next, pulse: 0, waitMs: RECHARGE_MS, warned: false }, null, [{ type: "short", cause: "pulse", fuses: state.fuses - 1 }]);
  }
  if (!state.warned && traceTimeLeft(next) <= WARN_MS) return { ...next, warned: true, events: [{ type: "warning" }] };
  return next;
}

/** Circuits worth a second go: each path whose last go was missed, the lamps still dark before the ones that cost a fuse. */
function secondGoes({ runs, outcomes }: Pick<TraceState, "runs" | "outcomes">): readonly number[] {
  const last = runs.map((_, index) => index).filter(index => !runs.some((other, at) =>
    at > index && other.item === runs[index].item && other.offset === runs[index].offset && other.back === runs[index].back));
  return (["dark", "lit"] as const).flatMap(outcome => last.filter(index => outcomes[index] === outcome)).slice(0, SECOND_GOES);
}

/** What follows the circuit on the board: another, one that was missed, or the results. */
export function traceFollows(state: TraceState): "next" | "again" | "end" {
  if (!state.again && state.index + 1 < state.runs.length) return "next";
  return (state.again ?? secondGoes(state)).length ? "again" : "end";
}

/** Leave a finished circuit: deal the next one, or end the session. */
export function traceNext(state: TraceState): TraceState {
  if (state.phase !== "lit" && state.phase !== "dark") return state;
  const follows = traceFollows(state);
  if (follows === "end") {
    const dark = state.outcomes.filter(outcome => outcome === "dark").length;
    const won = state.outcomes.length - dark > dark;
    return { ...state, phase: "done", won, events: [{ type: won ? "won" : "lost" }] };
  }
  const [index, ...again] = follows === "next" ? [state.index + 1] : state.again ?? secondGoes(state);
  const circuit = deal(state, index, state.dealt, state.difficulty.level);
  return {
    ...state, ...fresh(circuit), index, again: follows === "next" ? null : again, dealt: state.dealt + 1,
    events: [{ type: "deal", back: circuit.back, again: follows === "again" }],
  };
}

export function traceHud(state: TraceState): GameHud {
  return {
    score: state.score, combo: state.combo, lives: Math.max(0, state.fuses), maxLives: TRACE_FUSES,
    round: state.index + 1, rounds: state.runs.length, urgent: state.phase === "play" && state.warned, level: state.difficulty.level,
    pips: state.runs.map((_, index): RoundPip => index === state.index && state.phase === "play" ? "now"
      : !state.outcomes[index] ? "next" : state.outcomes[index] === "dark" ? "lost" : "won"),
  };
}

/** The record of the session. `quit` is for a learner who left before the last circuit ended. */
export function traceSummary(state: TraceState, quit = false): GameSummary {
  const lamps = state.outcomes.length, count = (outcome: TraceOutcome) => state.outcomes.filter(item => item === outcome).length;
  return {
    game: "trace", contentId: state.content.id, topic: state.content.topic, seed: state.seed,
    won: state.phase === "done" && state.won, quit: quit && state.phase !== "done",
    score: state.score, bestCombo: state.bestCombo, level: state.difficulty.level, durationMs: Math.round(state.totalMs), checks: state.checks, answers: state.answers,
    notes: [`${lamps - count("dark")} of ${lamps || state.runs.length} lamps lit`, ...(count("late") ? [`${count("late")} on the second go`] : [])],
  };
}
