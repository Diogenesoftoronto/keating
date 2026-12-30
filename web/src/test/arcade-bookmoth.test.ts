import { describe, expect, test } from "bun:test";
import {
  DAZE_STREAK, MOTH_CHARGE, MOTH_PAGES, TOOL_COST, bookmothHud, bookmothReady, bookmothSummary, createBookmoth, mothCards, mothPlay, mothSure, mothTool,
  toolReady, type Bite, type BookmothState,
} from "../keating/arcade/bookmoth";
import { textKey, type GameContent, type GameItem } from "../keating/arcade/content";
import { ARCADE_DEMOS } from "../keating/arcade/demo-content";
import { createRng } from "../keating/arcade/rng";

const leaf = ARCADE_DEMOS[0];
const content = (items: GameItem[]): GameContent => ({ id: "t", title: "t", topic: "t", origin: "demo", items });
const next = (state: BookmothState): Bite => [...state.bites].sort((a, b) => a.lands - b.lands || b.size - a.size)[0];
const rightSlip = (state: BookmothState, bite = next(state)) => state.hand.find(slip => textKey(slip.text) === textKey(bite.card.answer))!;
const wrongSlip = (state: BookmothState, bite = next(state)) => state.hand.find(slip => textKey(slip.text) !== textKey(bite.card.answer) && !bite.tried.includes(textKey(slip.text)))!;
const mend = (state: BookmothState) => mothPlay(state, rightSlip(state).key, next(state).key);
const miss = (state: BookmothState) => mothPlay(state, wrongSlip(state).key, next(state).key);
const types = (state: BookmothState) => state.events.map(event => event.type);

describe("What the moth can eat", () => {
  test("a claim that turns on one word becomes a line with a hole, with the wrong words as decoys", () => {
    const [card] = mothCards(content([{
      type: "claim", id: "c", skill: "discrimination", truth: "Metaphase lines the chromosomes up in the middle.",
      falsehoods: ["Prophase lines the chromosomes up in the middle.", "Anaphase lines the chromosomes up in the middle."],
    }]));
    expect(card).toMatchObject({ cue: "____ lines the chromosomes up in the middle.", answer: "Metaphase", decoys: ["Prophase", "Anaphase"], kind: "cloze", weight: 2 });
  });

  test("a claim that changes in two places, or is all one formula, has no hole to make", () => {
    expect(mothCards(content([
      { type: "claim", id: "two", skill: "discrimination", truth: "Adding in series raises it, in parallel lowers it.", falsehoods: ["Adding in parallel raises it, in series lowers it."] },
      { type: "claim", id: "formula", skill: "discrimination", truth: "$\\sin(2x)' = 2\\cos(2x)$", falsehoods: ["$\\sin(2x)' = \\cos(2x)$"] },
    ]))).toEqual([]);
  });

  test("a long meaning is the cue and its term the slip; two short sides keep their direction", () => {
    const cards = mothCards(content([
      { type: "pair", id: "a", skill: "recall", cue: "Stroma", answer: "The fluid around the thylakoids of a leaf" },
      { type: "pair", id: "b", skill: "recall", cue: "hola", answer: "hello" },
    ]));
    expect(cards.map(card => [card.cue, card.answer])).toEqual([["The fluid around the thylakoids of a leaf", "Stroma"], ["hola", "hello"]]);
  });

  test("a fill-in question loses its wrapping, and one that repeats a claim is not dealt as well", () => {
    const cards = mothCards(content([
      { type: "choice", id: "q", skill: "recall", kind: "cloze", prompt: "Fill in: “____ pulls the chromatids apart.”", answer: "Anaphase", distractors: ["Prophase"] },
      { type: "claim", id: "c", skill: "discrimination", truth: "**Anaphase** pulls the chromatids apart.", falsehoods: ["**Prophase** pulls the chromatids apart."] },
    ]));
    expect(cards.map(card => card.itemId)).toEqual(["q"]);
    expect(cards[0].cue).toBe("____ pulls the chromatids apart.");
  });

  test("a word and its meaning are not dealt again when a question has asked them either way round", () => {
    const cards = mothCards(content([
      { type: "choice", id: "q", skill: "recall", kind: "meaning", prompt: "What does *hola* mean?", answer: "hello", distractors: ["goodbye"] },
      { type: "choice", id: "r", skill: "recall", kind: "meaning", prompt: "How do you say “please”?", answer: "*por favor*", distractors: ["*hola*"] },
      { type: "pair", id: "a", skill: "recall", cue: "*hola*", answer: "hello" },
      { type: "pair", id: "b", skill: "recall", cue: "*por favor*", answer: "please" },
      { type: "pair", id: "c", skill: "recall", cue: "*gracias*", answer: "thank you" },
    ]));
    expect(cards.map(card => card.itemId)).toEqual(["q", "r", "c"]);
  });

  test("a slip does not show by its capital or its bold that it opens a line, and a name keeps its capital", () => {
    const cloze = (id: string, prompt: string, answer: string, distractors: string[]): GameItem => ({ type: "choice", id, skill: "recall", kind: "cloze", prompt: `Fill in: “${prompt}”`, answer, distractors });
    const lesson = content([
      cloze("a", "____ lines the chromosomes up in the middle.", "**Metaphase**", ["**Prophase**", "Interphase"]),
      cloze("b", "After ____ the nuclei form.", "metaphase", ["prophase"]),
      cloze("c", "____ blamed German ambition.", "Fritz Fischer", ["Nationalism"]),
      cloze("d", "It was ____ that grew in the Balkans.", "nationalism", ["militarism"]),
    ]);
    const cards = mothCards(lesson);
    expect(cards[0]).toMatchObject({ answer: "**Metaphase**", slip: "metaphase", decoys: ["prophase", "interphase"] });
    expect(cards[2].slip).toBeUndefined();
    expect(cards[2]).toMatchObject({ answer: "Fritz Fischer", decoys: ["nationalism"] });
  });

  test("using an idea somewhere new weighs three times a word recalled", () => {
    const weights = new Map(mothCards(leaf).map(card => [card.skill, card.weight]));
    expect(weights.get("recall")).toBe(1);
    expect(weights.get("transfer")).toBe(3);
  });

  test("needs five cards with different answers", () => {
    const pair = (id: string, answer: string): GameItem => ({ type: "pair", id, skill: "recall", cue: `cue ${id}`, answer });
    expect(bookmothReady(content(["a", "b", "c", "d"].map(id => pair(id, id))))).toBe(false);
    expect(bookmothReady(content(["a", "b", "c", "d", "e"].map(id => pair(id, id))))).toBe(true);
    expect(bookmothReady(content(["a", "b", "c", "d", "e"].map(id => pair(id, "same"))))).toBe(false);
    for (const demo of ARCADE_DEMOS) expect(bookmothReady(demo)).toBe(true);
    expect(() => createBookmoth(content([pair("a", "a")]), { seed: 1 })).toThrow("Bookmoth needs five cards");
  });
});

describe("Bookmoth", () => {
  test("the same seed deals the same table", () => {
    expect(createBookmoth(leaf, { seed: 9 })).toEqual(createBookmoth(leaf, { seed: 9 }));
    expect(createBookmoth(leaf, { seed: 9 }).hand).not.toEqual(createBookmoth(leaf, { seed: 10 }).hand);
  });

  test("the hand always holds the answer to every hole, never the same words twice, and slips keep their places", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const rng = createRng(seed);
      let state = createBookmoth(leaf, { seed, level: 1 + seed % 5 });
      for (let turn = 0; turn < 40 && state.phase === "play"; turn++) {
        for (const bite of state.bites) expect(rightSlip(state, bite)).toBeDefined();
        const words = state.hand.map(slip => textKey(slip.text));
        expect(new Set(words).size).toBe(words.length);
        const bite = next(state);
        const played = rng() < 0.7 ? rightSlip(state) : wrongSlip(state) ?? rightSlip(state);
        const after = mothPlay(state, played.key, bite.key);
        expect(after.turn).toBe(state.turn + 1);
        state = after;
      }
    }
  });

  test("a slip that has just arrived rarely answers the hole that has just opened", () => {
    let arrived = 0, tells = 0;
    for (let seed = 1; seed <= 60; seed++) {
      let state = createBookmoth(leaf, { seed, level: 3 });
      while (state.phase === "play") {
        const held = new Set(state.hand.map(slip => slip.key)), open = new Set(state.bites.map(bite => bite.key));
        state = mend(state);
        const bite = state.bites.find(item => !open.has(item.key));
        if (!bite || state.phase !== "play") continue;
        arrived++;
        if (!held.has(rightSlip(state, bite).key)) tells++;
      }
    }
    expect(tells / arrived).toBeLessThan(0.2);
  });

  test("mending a hole shakes off its size in dust, and twice that when sure", () => {
    const state = createBookmoth(leaf, { seed: 2 });
    const bite = next(state);
    const plain = mend(state);
    expect(plain.dust).toBe(state.dust - bite.size);
    expect(plain.sparks).toBe(1);
    expect(plain.checks).toEqual([expect.objectContaining({ itemId: bite.card.itemId, ok: true, credit: 1, right: bite.card.answer })]);
    expect(types(plain)[0]).toBe("mend");
    const sure = mend(mothSure(state));
    expect(sure.dust).toBe(state.dust - bite.size * 2);
    expect(sure.score).toBeGreaterThan(plain.score);
    expect(sure).toMatchObject({ sure: false, sureCalls: 1, sureRight: 1 });
  });

  test("a wrong slip brings its hole two turns nearer, and costs a page when the learner was sure", () => {
    let state = createBookmoth(leaf, { seed: 2, level: 1 });
    const bite = next(state);
    expect(bite.lands).toBeGreaterThan(2);
    const wrong = miss(state);
    expect(wrong.events[0]).toMatchObject({ type: "chew", bite: bite.key, sure: false });
    expect(wrong.pages).toBe(MOTH_PAGES);
    expect(wrong.bites.find(item => item.key === bite.key)).toMatchObject({ lands: bite.lands - 2 });
    expect(wrong.checks.at(-1)).toMatchObject({ ok: false, credit: 0 });
    // The same slip cannot be tried there again, and mending it now is a repair, not a first answer.
    const tried = wrong.hand.find(slip => textKey(slip.text) === wrong.bites.find(item => item.key === bite.key)!.tried[0]);
    if (tried) expect(mothPlay(wrong, tried.key, bite.key)).toBe(wrong);
    const repaired = mothPlay(wrong, rightSlip(wrong, wrong.bites.find(item => item.key === bite.key)!).key, bite.key);
    expect(repaired.combo).toBe(0);
    expect(repaired.checks.find(check => check.itemId === bite.card.itemId)).toMatchObject({ ok: false });
    expect(miss(mothSure(state)).pages).toBe(MOTH_PAGES - 1);
  });

  test("a hole left open lands: its pages go, the moth wears the word, and the card comes round again", () => {
    let state = createBookmoth(leaf, { seed: 2, level: 2 });
    const bite = next(state);
    while (!state.events.some(event => event.type === "land")) state = miss(state);
    const landed = state.events.find(event => event.type === "land");
    expect(landed).toMatchObject({ type: "land", pages: MOTH_PAGES - bite.size });
    expect(state.eaten).toEqual([bite.card.answer]);
    expect(state.queue.slice(0, 4).some(entry => state.cards[entry.card] === bite.card && entry.again)).toBe(true);
  });

  test("three right in a row daze the moth: its other holes come no nearer", () => {
    for (let seed = 1; seed < 40; seed++) {
      let state = createBookmoth(leaf, { seed, level: 3 });
      while (state.phase === "play" && (state.combo + 1) % DAZE_STREAK) state = mend(state);
      const waiting = state.bites.filter(bite => bite !== next(state));
      const dazed = mend(state);
      if (dazed.phase !== "play") continue;
      expect(types(dazed)).toContain("daze");
      for (const bite of waiting) expect(dazed.bites.find(item => item.key === bite.key)!.lands).toBe(bite.lands);
    }
  });

  test("at every level a learner who mends the nearest hole each turn can keep up, but the top level needs smoke", () => {
    const quick = [1, 2, 3, 4, 5].map(level => {
      let landings = 0;
      for (let seed = 1; seed <= 40; seed++) {
        let state = createBookmoth(leaf, { seed, level });
        // Held at one level, whatever the answers do.
        while (state.phase === "play") {
          state = mend({ ...state, combo: 0, difficulty: { level, recent: [] } });
          landings += state.events.filter(event => event.type === "land").length;
        }
      }
      return landings;
    });
    expect(quick.slice(0, 4)).toEqual([0, 0, 0, 0]);
    expect(quick[4]).toBeGreaterThan(0);
  });

  test("tools cost sparks and not the turn", () => {
    const state: BookmothState = { ...createBookmoth(leaf, { seed: 5, level: 3 }), sparks: MOTH_CHARGE, pages: 4 };
    const lamp = mothTool(state, "lamp");
    expect(lamp.sparks).toBe(MOTH_CHARGE - TOOL_COST.lamp);
    expect(lamp.hand).toHaveLength(state.hand.length - 2);
    for (const bite of lamp.bites) expect(rightSlip(lamp, bite)).toBeDefined();
    expect(mothTool(state, "smoke").bites.map(bite => bite.lands)).toEqual(state.bites.map(bite => bite.lands + 1));
    expect(mothTool(state, "tape").pages).toBe(6);
    for (const tool of ["lamp", "smoke", "tape"] as const) {
      expect(mothTool(state, tool).turn).toBe(state.turn);
      expect(toolReady({ ...state, sparks: 1 }, tool)).toBe(false);
      expect(mothTool({ ...state, sparks: 1 }, tool).sparks).toBe(1);
    }
    expect(toolReady({ ...state, pages: MOTH_PAGES }, "tape")).toBe(false);
  });

  test("the moth gets hungrier as its dust goes, and the round pips follow", () => {
    let state = createBookmoth(leaf, { seed: 3, level: 3 });
    const moods = [0], bites = [state.bites.length];
    while (state.phase === "play") {
      state = mend(state);
      if (state.mood !== moods.at(-1)) { moods.push(state.mood); bites.push(state.bites.length); }
    }
    expect(moods).toEqual([0, 1, 2]);
    expect(Math.max(...bites)).toBe(3);
    expect(bookmothHud(state)).toMatchObject({ rounds: 3, pips: ["won", "won", "won"] });
  });

  test("a won session and a lost one, each with its record", () => {
    let won = createBookmoth(leaf, { seed: 3 });
    while (won.phase === "play") won = mend(mothSure(won));
    expect(won).toMatchObject({ won: true, dust: 0 });
    const summary = bookmothSummary(won, 90_000);
    expect(summary).toMatchObject({ game: "bookmoth", won: true, quit: false, durationMs: 90_000 });
    expect(summary.notes[1]).toBe(`sure ${won.sureCalls} times, right ${won.sureCalls}`);
    let lost = createBookmoth(leaf, { seed: 3 });
    for (let turn = 0; turn < 60 && lost.phase === "play"; turn++) lost = wrongSlip(lost) ? miss(lost) : mend(lost);
    expect(lost).toMatchObject({ phase: "done", won: false, pages: 0 });
    expect(types(lost).at(-1)).toBe("lost");
    expect(mothPlay(lost, 0, 0)).toBe(lost);
    // Each card is in the record once, however often it came round.
    const ids = lost.checks.map(check => check.itemId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(bookmothSummary(createBookmoth(leaf, { seed: 3 }), 1000, true)).toMatchObject({ quit: true, checks: [] });
  });

  test("someone who knows most of it wins in about a dozen turns; someone guessing loses", () => {
    const play = (seed: number, skill: number) => {
      const rng = createRng(seed * 7919 + 13);
      let state = createBookmoth(leaf, { seed });
      while (state.phase === "play") {
        if (toolReady(state, "tape") && state.pages <= 4) { state = mothTool(state, "tape"); continue; }
        const bite = next(state), open = state.hand.filter(slip => !bite.tried.includes(textKey(slip.text)));
        state = mothPlay(state, (rng() < skill ? rightSlip(state) : open[Math.floor(rng() * open.length)]).key, bite.key);
      }
      return state;
    };
    const runs = (skill: number) => Array.from({ length: 80 }, (_, seed) => play(seed + 1, skill));
    const wins = (list: BookmothState[]) => list.filter(state => state.won).length / list.length;
    const good = runs(0.75);
    expect(wins(good)).toBeGreaterThan(0.85);
    expect(wins(runs(0))).toBeLessThan(0.2);
    const turns = good.reduce((sum, state) => sum + state.turn, 0) / good.length;
    expect(turns).toBeGreaterThan(9);
    expect(turns).toBeLessThan(24);
  });
});
