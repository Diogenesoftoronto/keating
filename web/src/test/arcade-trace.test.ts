import { describe, expect, test } from "bun:test";
import type { GameContent } from "../keating/arcade/content";
import { ARCADE_DEMOS } from "../keating/arcade/demo-content";
import {
  TRACE_CIRCUITS, TRACE_FUSES, TRACE_MAX_STEPS, createTrace, traceAdvance, traceFollows, traceHud, traceNext, tracePick, traceReady, traceSummary, traceTimeLeft,
  type TraceState,
} from "../keating/arcade/trace";
import { createRng } from "../keating/arcade/rng";
import { readingMs } from "../keating/arcade/session";

const leaf = ARCADE_DEMOS[0];
const nextNode = (state: TraceState) => state.circuit.nodes.find(node => node.step === state.wired.length)!.id;
const wrongNode = (state: TraceState) => state.circuit.nodes.find(node => node.step !== state.wired.length && !state.wired.includes(node.id) && !state.tried.includes(node.id))!.id;
const texts = (state: TraceState) => state.wired.map(id => state.circuit.nodes.find(node => node.id === id)!.text);

function solve(state: TraceState): TraceState {
  while (state.phase === "play") state = tracePick(state, nextNode(state));
  return state;
}

function playClean(state: TraceState): TraceState {
  while (state.phase !== "done") state = state.phase === "play" ? solve(state) : traceNext(state);
  return state;
}

/** One wrong step, then the rest right. */
const slip = (state: TraceState) => solve(tracePick(state, wrongNode(state)));
/** Three wrong steps, which leaves the lamp dark. */
function fail(state: TraceState): TraceState {
  while (state.phase === "play") state = tracePick(state, wrongNode(state));
  return state;
}

/** Runs the pulse into the loose end. */
const letShort = (state: TraceState) => traceAdvance(state, traceTimeLeft(state) + 1);

const content = (items: GameContent["items"]): GameContent => ({ id: "t", title: "t", topic: "t", origin: "demo", items });
const steps = (count: number, id = "s") => ({
  type: "sequence" as const, id, skill: "ordering" as const, prompt: "Steps", steps: Array.from({ length: count }, (_, index) => `${id} step ${index + 1}`),
});

describe("Trace", () => {
  test("the same seed deals the same session, and another seed deals another board", () => {
    const a = createTrace(leaf, { seed: 7 }), b = createTrace(leaf, { seed: 7 }), c = createTrace(leaf, { seed: 8 });
    expect(a).toEqual(b);
    const boards = (state: TraceState) => JSON.stringify([state.runs.map(run => run.item.id), state.circuit.nodes.map(node => node.text)]);
    expect(boards(a)).not.toBe(boards(c));
  });

  test("with the clock off the pulse waits, and being quick pays nothing", () => {
    let state = createTrace(leaf, { seed: 5, level: 2, timed: false });
    state = traceAdvance(state, 600_000);
    expect(state.phase).toBe("play");
    expect(state.fuses).toBe(TRACE_FUSES);
    expect(state.totalMs).toBe(600_000);
    const slow = tracePick(state, nextNode(state)), quick = tracePick(createTrace(leaf, { seed: 5, level: 2 }), nextNode(state));
    expect(slow.score).toBeLessThan(quick.score);
    expect(tracePick(state, wrongNode(state)).fuses).toBe(TRACE_FUSES - 1);
  });

  test("a board never shows its steps in the right order, and every step is on it once", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const { circuit } = createTrace(leaf, { seed, level: 2 });
      expect(circuit.nodes.filter(node => node.step !== null).map(node => node.text).sort()).toEqual([...circuit.steps].sort());
      expect(circuit.nodes.map(node => node.step)).not.toEqual(circuit.steps.map((_, index) => index));
      expect(new Set(circuit.nodes.map(node => node.id)).size).toBe(circuit.nodes.length);
    }
  });

  test("the level sets the help, the clutter and the pulse's speed", () => {
    const easy = createTrace(leaf, { seed: 3, level: 1 }).circuit;
    const hard = createTrace(leaf, { seed: 3, level: 5 }).circuit;
    expect(easy.given).toBe(1);
    expect(easy.nodes.filter(node => node.step === null)).toHaveLength(0);
    expect(hard.given).toBe(0);
    const decoys = hard.nodes.filter(node => node.step === null);
    expect(decoys.length).toBeGreaterThanOrEqual(2);
    expect(hard.nodes.length).toBeLessThanOrEqual(8);
    expect(hard.hopMs).toBeLessThan(easy.hopMs * 0.7);
    for (const decoy of decoys) expect(hard.item.steps).not.toContain(decoy.text);
  });

  test("picking the next step lays a wire and builds a combo worth more each time", () => {
    let state = createTrace(leaf, { seed: 5, level: 2 });
    const points: number[] = [];
    while (state.phase === "play") {
      state = tracePick(state, nextNode(state));
      const wire = state.events.find(event => event.type === "wire");
      if (wire?.type === "wire") points.push(wire.points);
    }
    expect(state.phase).toBe("lit");
    expect(points).toHaveLength(state.circuit.steps.length);
    expect(points.at(-1)!).toBeGreaterThan(points[0]);
    expect(state.combo).toBe(state.circuit.steps.length);
    expect(state.events.at(-1)).toMatchObject({ type: "lit", clean: true });
    expect(state.checks.at(-1)).toMatchObject({ ok: true, credit: 1, skill: "ordering" });
  });

  test("a wrong pick blows a fuse, resets the combo and is not offered again; a second miss points at the step", () => {
    let state = createTrace(leaf, { seed: 5, level: 2 });
    state = tracePick(state, nextNode(state));
    const first = wrongNode(state);
    state = tracePick(state, first);
    expect(state.fuses).toBe(TRACE_FUSES - 1);
    expect(state.combo).toBe(0);
    expect(state.tried).toEqual([first]);
    expect(state.hint).toBeNull();
    expect(tracePick(state, first)).toBe(state);
    const right = nextNode(state);
    state = tracePick(state, wrongNode(state));
    expect(state.hint).toBe(right);
    expect(state.events.map(event => event.type)).toEqual(["short", "hint"]);
    // The hop was missed once however many tries it took.
    expect(state.missedHops).toBe(1);
  });

  test("the pulse waits, runs along the wire and shorts at a loose end; the wire already laid stays", () => {
    let state = createTrace(leaf, { seed: 2, level: 2 });
    state = traceAdvance(state, state.circuit.leadMs * 0.5);
    expect(state.pulse).toBe(0);
    state = tracePick(tracePick(state, nextNode(state)), nextNode(tracePick(state, nextNode(state))));
    const laid = state.wired;
    expect(laid).toHaveLength(2);
    // Two hops of wire: a warning comes first, then the short.
    state = traceAdvance(state, traceTimeLeft(state) - 1000);
    expect(state.pulse).toBeGreaterThan(1);
    expect(state.events).toEqual([{ type: "warning" }]);
    expect(traceHud(state).urgent).toBe(true);
    state = letShort(state);
    expect(state.events).toEqual([{ type: "short", cause: "pulse", fuses: TRACE_FUSES - 1 }]);
    expect(state.wired).toEqual(laid);
    expect(state.pulse).toBe(0);
    expect(state.waitMs).toBeGreaterThan(0);
    expect(traceHud(state).urgent).toBe(false);
    // Meeting the same loose end again points at the step.
    state = letShort(state);
    expect(state.hint).toBe(nextNode(state));
  });

  test("staying ahead of the pulse pays more than being caught by it", () => {
    const opened = createTrace(leaf, { seed: 2, level: 2 });
    const early = tracePick(opened, nextNode(opened));
    const late = traceAdvance(opened, traceTimeLeft(opened) - 50);
    expect(tracePick(late, nextNode(late)).score).toBeLessThan(early.score);
  });

  test("a circuit with a slip records the hop it slipped at, in the learner's words", () => {
    let state = createTrace(leaf, { seed: 5, level: 2 });
    state = tracePick(state, nextNode(state));
    const slipText = state.circuit.nodes.find(node => node.id === wrongNode(state))!.text;
    state = solve(tracePick(state, wrongNode(state)));
    const check = state.checks.at(-1)!;
    expect(check).toMatchObject({ ok: false, picked: slipText, right: state.circuit.steps[1] });
    expect(check.prompt).toContain(`what comes right after “${state.circuit.steps[0]}”?`);
    const hops = state.circuit.steps.length - state.circuit.given;
    expect(check.credit).toBeCloseTo((hops - 1) / hops);
    expect(state.events.at(-1)).toMatchObject({ type: "lit", clean: false });
  });

  test("the third fuse ends the circuit and lays the right path for the learner to read", () => {
    let state = createTrace(leaf, { seed: 9, level: 3 });
    state = letShort(state);
    state = tracePick(tracePick(state, wrongNode(state)), wrongNode(tracePick(state, wrongNode(state))));
    expect(state.phase).toBe("dark");
    expect(state.outcomes).toEqual(["dark"]);
    expect(texts(state)).toEqual([...state.circuit.steps]);
    expect(state.events.at(-1)).toEqual({ type: "dark" });
    // The pulse was the first miss, so there is no wrong answer to quote.
    expect(state.checks.at(-1)).toMatchObject({ ok: false, credit: 0, picked: null });
    expect(state.checks.at(-1)!.prompt).toContain("what comes first?");
    // A finished circuit ignores the clock and further picks; the next one starts with every fuse back.
    expect(traceAdvance(state, 5000)).toBe(state);
    expect(tracePick(state, 0)).toBe(state);
    state = traceNext(state);
    expect(state.phase).toBe("play");
    expect(state.fuses).toBe(TRACE_FUSES);
  });

  test("clean play steps the level up; misses step it back down", () => {
    let state = createTrace(leaf, { seed: 11, level: 2 });
    for (let pick = 0; pick < 3; pick++) state = tracePick(state, nextNode(state));
    expect(state.difficulty.level).toBe(3);
    state = createTrace(leaf, { seed: 11, level: 3 });
    for (let hop = 0; hop < 2; hop++) {
      state = tracePick(state, wrongNode(state));
      state = tracePick(state, nextNode(state));
    }
    // Each hop is judged once, on its first try: two hops missed in a row is one step down.
    expect(state.difficulty.level).toBe(2);
  });

  test("the pulse leaves time to read the whole board, and less of it at each level", () => {
    for (const demo of ARCADE_DEMOS) for (let seed = 1; seed <= 10; seed++) {
      const leads = [1, 2, 3, 4, 5].map(level => {
        const { circuit } = createTrace(demo, { seed, level });
        return circuit.leadMs / readingMs(circuit.nodes.map(node => node.text).join(" "));
      });
      expect(leads[1]).toBeGreaterThan(1.3);
      expect(leads).toEqual([...leads].sort((a, b) => b - a));
    }
  });

  test("a lesson with one sequence is wired forwards, back from its last step, and forwards again", () => {
    let state = createTrace(content([steps(4)]), { seed: 1, level: 3 });
    expect(state.runs.map(run => run.back)).toEqual([false, true, false]);
    expect(state.circuit.given).toBe(0);
    state = traceNext(solve(state));
    expect(state.events[0]).toMatchObject({ type: "deal", back: true });
    expect(texts(state)).toEqual(["s step 4"]);
    expect(state.circuit.steps).toEqual(["s step 4", "s step 3", "s step 2", "s step 1"]);
    state = slip(state);
    expect(state.checks.at(-1)!.prompt).toContain("what comes right before “s step 4”?");
    expect(state.checks.at(-1)!.right).toBe("s step 3");
  });

  test("a stretch leaves one check whichever way it is wired: the first go counts, and a later miss still shows", () => {
    // Forwards clean, then a slip on the way back: two of three steps right there, so five sixths of it held.
    let state = slip(traceNext(solve(createTrace(content([steps(4)]), { seed: 1, level: 3 }))));
    expect(state.checks).toHaveLength(1);
    expect(state.checks[0]).toMatchObject({ itemId: "s", ok: false });
    expect(state.checks[0].credit).toBeCloseTo(5 / 6);
    // A miss forwards stays the evidence, however well the way back goes.
    state = solve(traceNext(slip(createTrace(content([steps(4)]), { seed: 1, level: 3 }))));
    expect(state.checks).toHaveLength(1);
    expect(state.checks[0].prompt).toContain("what comes first?");
    expect(state.checks[0].credit).toBeCloseTo(3 / 4);
    expect(state.answers).toEqual({ right: 6, of: 7 });
    // What the steps are the order of may be a sentence of its own.
    state = slip(createTrace(content([{ ...steps(4), prompt: "Put the calls in the order they run." }]), { seed: 1, level: 3 }));
    expect(state.checks[0].prompt).toBe("Put the calls in the order they run: what comes first?");
    // Two stretches of one long sequence are two different things to know.
    expect(new Set(playClean(createTrace(content([steps(11)]), { seed: 4 })).checks.map(check => check.itemId))).toEqual(new Set(["s", "s@5"]));
  });

  test("what was missed comes round once more, dark lamps first, on a new board", () => {
    let state = createTrace(content([steps(4, "a"), steps(4, "b")]), { seed: 3, level: 2 });
    expect(state.runs).toHaveLength(TRACE_CIRCUITS);
    state = traceNext(slip(state));
    const board = state.circuit.nodes.map(node => node.text);
    state = fail(state);
    expect(traceFollows(state)).toBe("next");
    state = solve(traceNext(solve(traceNext(state))));
    expect(state.outcomes).toEqual(["lit", "dark", "clean", "clean"]);
    const { checks, answers } = state;
    expect(traceFollows(state)).toBe("again");
    state = traceNext(state);
    expect(state.events).toEqual([{ type: "deal", back: false, again: true }]);
    expect(state.index).toBe(1);
    expect(state.circuit.nodes.map(node => node.text)).not.toEqual(board);
    expect(traceHud(state).pips).toEqual(["won", "now", "won", "won"]);
    // The lamp can still be lit. The record keeps the first go.
    state = solve(state);
    expect(state.outcomes).toEqual(["lit", "late", "clean", "clean"]);
    state = traceNext(state);
    expect([state.index, traceHud(state).round]).toEqual([0, 1]);
    state = fail(state);
    expect(state.phase).toBe("dark");
    expect(state.outcomes[0]).toBe("lit");
    expect(state.checks).toBe(checks);
    expect(state.answers).toBe(answers);
    expect(traceFollows(state)).toBe("end");
    state = traceNext(state);
    expect(state).toMatchObject({ phase: "done", won: true });
    expect(traceSummary(state).notes).toEqual(["4 of 4 lamps lit", "1 on the second go"]);
  });

  test("a path missed first and right on its last go does not come round again", () => {
    let state = createTrace(content([steps(4)]), { seed: 1, level: 2 });
    state = solve(traceNext(solve(traceNext(slip(state)))));
    expect(state.outcomes).toEqual(["lit", "clean", "clean"]);
    expect(traceFollows(state)).toBe("end");
  });

  test("a miss never leads to more points", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const start = createTrace(leaf, { seed, level: 2, timed: false }), clean = playClean(start).score;
      for (const miss of [slip, fail]) expect(playClean(miss(start)).score).toBeLessThan(clean);
    }
  });

  test("a long sequence is played as overlapping stretches, each opening on a wired step", () => {
    const long = content([steps(11)]);
    let state = createTrace(long, { seed: 4, level: 3 });
    const forward = state.runs.filter(run => !run.back);
    expect(forward.map(run => run.offset)).toEqual([0, 5]);
    expect(state.runs.length).toBeLessThanOrEqual(TRACE_CIRCUITS);
    for (const run of state.runs) expect(run.length).toBeLessThanOrEqual(TRACE_MAX_STEPS);
    state = traceNext(solve(state));
    expect(state.circuit.given).toBe(1);
    expect(texts(state)).toEqual(["s step 6"]);
  });

  test("each step's own place in a file is cited where the slip happened, in both directions", () => {
    const calls = content([{
      ...steps(4, "c"), stepSources: [1, 2, 3, 4].map(line => ({ path: "src/a.ts", lines: [line, line] as const })),
    }]);
    const start = createTrace(calls, { seed: 6, level: 3 });
    expect(slip(tracePick(start, nextNode(start))).checks[0].source).toEqual({ path: "src/a.ts", lines: [2, 2] });
    expect(slip(traceNext(solve(start))).checks[0].source).toEqual({ path: "src/a.ts", lines: [3, 3] });
  });

  test("code steps never take prose from another sequence as decoys", () => {
    const search = ARCADE_DEMOS[2];
    for (let seed = 1; seed < 30; seed++) {
      let state = createTrace(search, { seed, level: 5 });
      while (state.phase !== "done") {
        if (state.phase === "play") {
          const own = new Set([...state.circuit.item.steps, ...(state.circuit.item.decoys ?? []),
            ...search.items.flatMap(item => item.type === "sequence" && item.format === state.circuit.item.format ? item.steps : [])]);
          for (const node of state.circuit.nodes) expect(own.has(node.text)).toBe(true);
          state = solve(state);
        } else state = traceNext(state);
      }
    }
  });

  test("a session ends won when more lamps are lit than dark, and the summary carries its checks", () => {
    const won = playClean(createTrace(leaf, { seed: 1, level: 2 }));
    expect(won).toMatchObject({ phase: "done", won: true, events: [{ type: "won" }] });
    const summary = traceSummary(won);
    expect(summary).toMatchObject({ game: "trace", won: true, quit: false, topic: "Photosynthesis" });
    expect(summary.checks).toHaveLength(leaf.items.filter(item => item.type === "sequence").length);
    expect(summary.answers!.right).toBe(summary.answers!.of);
    expect(summary.notes).toEqual([`${won.runs.length} of ${won.runs.length} lamps lit`]);
    let lost = createTrace(leaf, { seed: 1, level: 2 });
    while (lost.phase !== "done") lost = lost.phase === "play" ? letShort(lost) : traceNext(lost);
    expect(lost.won).toBe(false);
    expect(lost.events).toEqual([{ type: "lost" }]);
    const left = traceSummary(createTrace(leaf, { seed: 1 }), true);
    expect(left).toMatchObject({ quit: true, won: false, checks: [] });
  });

  test("needs a sequence and says so", () => {
    const none = content([{ type: "pair", id: "p", skill: "recall", cue: "a", answer: "b" }]);
    expect(traceReady(none)).toBe(false);
    expect(traceReady(leaf)).toBe(true);
    expect(() => createTrace(none, { seed: 1 })).toThrow("Trace needs a sequence");
  });

  test("a steady player lights most lamps in one to four minutes; a guesser mostly does not", () => {
    // The player reads, then picks: right with probability `skill`, otherwise any step left on the board.
    const play = (seed: number, skill: number, pickMs: number) => {
      const rng = createRng(seed * 977);
      let state = createTrace(leaf, { seed, level: 2 }), wall = 0;
      while (state.phase !== "done") {
        if (state.phase !== "play") { state = traceNext(state); wall += 3000; continue; }
        const think = pickMs * (0.6 + rng() * 0.8);
        for (let spent = 0; spent < think && state.phase === "play"; spent += 100) state = traceAdvance(state, 100);
        wall += think;
        if (state.phase !== "play") continue;
        const open = state.circuit.nodes.filter(node => !state.wired.includes(node.id) && !state.tried.includes(node.id));
        state = tracePick(state, rng() < skill ? nextNode(state) : open[Math.floor(rng() * open.length)].id);
      }
      return { won: state.won, wall };
    };
    const runs = (skill: number, pickMs: number) => Array.from({ length: 60 }, (_, seed) => play(seed + 1, skill, pickMs));
    const steady = runs(0.85, 3500), guessing = runs(0, 2500);
    expect(steady.filter(run => run.won).length).toBeGreaterThanOrEqual(48);
    expect(guessing.filter(run => run.won).length).toBeLessThan(30);
    const mean = steady.reduce((sum, run) => sum + run.wall, 0) / steady.length;
    expect(mean).toBeGreaterThan(45_000);
    expect(mean).toBeLessThan(240_000);
  });
});
