import { gameItemsOf, quoted, type GameContent, type GameSequence } from "./content";
import { roundRng, scrambled, shuffled } from "./rng";
import {
  adaptDifficulty, answerPoints, plainLength, startDifficulty,
  type Difficulty, type GameCheck, type GameHud, type GameSummary, type RoundPip,
} from "./session";

/* Trace: a pulse leaves the battery and has to find wire all the way to the lamp. The wire can only run
 * through the lesson's steps in the order they happen, so laying it means knowing what comes next. The
 * learner works ahead of the pulse; a wrong step, or a pulse that meets a loose end, blows one of the
 * circuit's three fuses. When a circuit is finished, lit or dark, its whole path is on the board to read.
 * These are the rules only: no clock is read and nothing is drawn here. */

export const TRACE_FUSES = 3;
export const TRACE_CIRCUITS = 4;
/** A board holds this many steps; a longer sequence is played as overlapping stretches. */
export const TRACE_MAX_STEPS = 6;
const MAX_NODES = 8;
/** By level: how long the pulse takes over one hop before its words are counted, and the steps that do not belong. */
const HOP_MS = [0, 6800, 5600, 4600, 3800, 3100];
const DECOYS = [0, 0, 1, 2, 2, 3];
/** The pulse this close to a loose end is worth a warning. */
const WARN_MS = 2600;
/** After a short the battery needs this long before it sends another pulse. */
const RECHARGE_MS = 2200;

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
  | { type: "deal"; back: boolean }
  | { type: "won" }
  | { type: "lost" };

export interface TraceState {
  content: GameContent;
  seed: number;
  /** With the clock off the pulse waits in the battery, and only a wrong step blows a fuse. */
  timed: boolean;
  /** The circuits this session plays, fixed at the start. */
  runs: readonly TraceRun[];
  index: number;
  circuit: TraceCircuit;
  /** `lit` and `dark` hold a finished circuit on the board until `traceNext`. */
  phase: "play" | "lit" | "dark" | "done";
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
  /** How each finished circuit ended, in order. */
  outcomes: readonly ("lit" | "dark")[];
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

/** Every stretch once forwards, then again backwards until the session is full. */
function planRuns(content: GameContent, seed: number): TraceRun[] {
  const forward: TraceRun[] = [];
  for (const item of shuffled(gameItemsOf(content, "sequence"), roundRng(seed, -1))) {
    const hops = item.steps.length - 1;
    const stretches = Math.ceil(hops / (TRACE_MAX_STEPS - 1));
    const each = Math.ceil(hops / stretches);
    for (let offset = 0; offset < hops; offset += each) forward.push({ item, offset, length: Math.min(each, hops - offset) + 1, back: false });
  }
  return [...forward, ...forward.map(run => ({ ...run, back: true }))].slice(0, TRACE_CIRCUITS);
}

function deal(state: Pick<TraceState, "content" | "seed" | "runs">, index: number, level: number): TraceCircuit {
  const { item, offset, length, back } = state.runs[index];
  const rng = roundRng(state.seed, index);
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
    leadMs: 2600 + letters * 14,
    hopMs: HOP_MS[level] + Math.round(letters / nodes.length) * 15,
  };
}

const nodeAt = (circuit: TraceCircuit, step: number) => circuit.nodes.find(node => node.step === step)!;

const fresh = (circuit: TraceCircuit) => ({
  circuit, phase: "play" as const, wired: Array.from({ length: circuit.given }, (_, step) => nodeAt(circuit, step).id),
  tried: [], hint: null, slip: null, missedHops: 0, hopFresh: true,
  waitMs: circuit.leadMs, pulse: 0, warned: false, fuses: TRACE_FUSES,
});

export function createTrace(content: GameContent, options: { seed: number; level?: number; timed?: boolean }): TraceState {
  const difficulty = startDifficulty(options.level);
  const plan = { content, seed: options.seed, timed: options.timed ?? true, runs: planRuns(content, options.seed) };
  if (!plan.runs.length) throw new Error("Trace needs a sequence to play.");
  return {
    ...plan, ...fresh(deal(plan, 0, difficulty.level)), index: 0, totalMs: 0, outcomes: [], score: 0, combo: 0, bestCombo: 0,
    difficulty, checks: [], won: false, events: [{ type: "start" }],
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
  const base = { itemId: item.id, skill: "ordering" as const, kind: "order", format: item.format };
  if (!slip) {
    const order = (back ? [...circuit.steps].reverse() : circuit.steps).join(" → ");
    return { ...base, prompt: `${item.prompt}: put the steps in order.`, right: order, picked: order, ok: true, credit: 1, source: item.source };
  }
  const from = circuit.steps[slip.hop - 1];
  return {
    ...base, prompt: slip.hop === 0 ? `${item.prompt}: what comes first?` : `${item.prompt}: what comes right ${back ? "before" : "after"} ${quoted(from)}?`,
    right: circuit.steps[slip.hop], picked: slip.text, ok: false, credit: Math.max(0, hops - state.missedHops) / hops,
    source: item.stepSources?.[place(slip.hop)] ?? item.source,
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
  const missedHops = next.missedHops + next.circuit.steps.length - hop - 1;
  const closed = { ...next, missedHops };
  return {
    ...closed, phase: "dark", hint: null, tried: [], outcomes: [...state.outcomes, "dark"], checks: [...state.checks, checkFor(closed)],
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
  const combo = state.hopFresh ? state.combo + 1 : 0;
  // Two hops in hand is as quick as it pays to be.
  const quickness = state.timed ? traceTimeLeft(state) / (state.circuit.hopMs * 2) : 0;
  const points = state.hopFresh ? answerPoints({ combo, level: state.difficulty.level, quickness }) : 25;
  const wired = [...state.wired, nodeId];
  const next: TraceState = {
    ...state, wired, tried: [], hint: null, hopFresh: true, warned: false, combo, bestCombo: Math.max(state.bestCombo, combo),
    score: state.score + points, difficulty: state.hopFresh ? adaptDifficulty(state.difficulty, true) : state.difficulty,
    events: [{ type: "wire", node: nodeId, combo, points }],
  };
  if (wired.length < state.circuit.steps.length) return next;
  const clean = state.missedHops === 0;
  const bonus = state.fuses * 50 + (clean ? 100 : 0);
  return {
    ...next, phase: "lit", score: next.score + bonus, outcomes: [...state.outcomes, "lit"], checks: [...state.checks, checkFor(next)],
    events: [...next.events, { type: "lit", clean, bonus }],
  };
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

/** Leave a finished circuit: deal the next one, or end the session. */
export function traceNext(state: TraceState): TraceState {
  if (state.phase !== "lit" && state.phase !== "dark") return state;
  const index = state.index + 1;
  if (index >= state.runs.length) {
    const lit = state.outcomes.filter(outcome => outcome === "lit").length;
    const won = lit > state.outcomes.length - lit;
    return { ...state, phase: "done", won, events: [{ type: won ? "won" : "lost" }] };
  }
  const circuit = deal(state, index, state.difficulty.level);
  return { ...state, ...fresh(circuit), index, events: [{ type: "deal", back: circuit.back }] };
}

export function traceHud(state: TraceState): GameHud {
  return {
    score: state.score, combo: state.combo, lives: Math.max(0, state.fuses), maxLives: TRACE_FUSES,
    round: state.index + 1, rounds: state.runs.length, urgent: state.phase === "play" && state.warned, level: state.difficulty.level,
    pips: state.runs.map((_, index): RoundPip => state.outcomes[index] === "lit" ? "won" : state.outcomes[index] === "dark" ? "lost" : index === state.index ? "now" : "next"),
  };
}

/** The record of the session. `quit` is for a learner who left before the last circuit ended. */
export function traceSummary(state: TraceState, quit = false): GameSummary {
  return {
    game: "trace", contentId: state.content.id, topic: state.content.topic, seed: state.seed,
    won: state.phase === "done" && state.won, quit: quit && state.phase !== "done",
    score: state.score, bestCombo: state.bestCombo, level: state.difficulty.level, durationMs: Math.round(state.totalMs), checks: state.checks,
    notes: [`${state.outcomes.filter(outcome => outcome === "lit").length} of ${state.outcomes.length || state.runs.length} lamps lit`],
  };
}
