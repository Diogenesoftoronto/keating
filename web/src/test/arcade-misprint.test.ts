import { describe, expect, test } from "bun:test";
import type { GameChoice, GameContent, GameFault, GameItem } from "../keating/arcade/content";
import { ARCADE_DEMOS } from "../keating/arcade/demo-content";
import { lineGap, proofMarks } from "../keating/arcade/marks";
import {
  MISPRINT_INK, MISPRINT_PAPER, createMisprint, misprintAdvance, misprintFeed, misprintHud, misprintMark, misprintNext, misprintReady,
  misprintStrike, misprintSummary, printFromChoice, printTexts, type MisprintState,
} from "../keating/arcade/misprint";
import { createRng } from "../keating/arcade/rng";

const leaf = ARCADE_DEMOS[0], search = ARCADE_DEMOS[2];
const content = (items: GameItem[]): GameContent => ({ id: "t", title: "t", topic: "t", origin: "demo", items });
const claim = (id: string): GameItem => ({ type: "claim", id, skill: "discrimination", truth: `${id} is true`, falsehoods: [`${id} is false`, `${id} is wrong`] });
const fault = (id: string): GameFault => ({ type: "fault", id, skill: "discrimination", format: "code", prompt: `Loop ${id}`, lines: ["a = 1", "b = 2", "return a"], wrong: 1, fix: "b = 3", firstLine: 10, source: { path: "src/x.ts", lines: [10, 12] } });

const openMisprint = (state: MisprintState) => state.paper.find(line => line.misprint && line.mark === "open");
const openTrue = (state: MisprintState) => state.paper.find(line => !line.misprint && line.mark === "open");

/** Strikes every misprint the moment it is printed. */
function playClean(state: MisprintState): MisprintState {
  while (state.phase !== "done") {
    if (state.phase === "rest" || state.phase === "proved") state = misprintNext(state);
    else if (state.phase === "proof") state = misprintMark(state, state.proof!.wrong);
    else {
      const line = openMisprint(state);
      state = line ? misprintStrike(state, line.key) : misprintFeed(state);
    }
  }
  return state;
}

describe("Proof marks", () => {
  test("mark whole words, phrases and formulas, and give back what was printed", () => {
    expect(proofMarks("**Prophase** pulls the chromatids apart.", "**Anaphase** pulls the chromatids apart.")).toEqual([
      { cut: "**Prophase**", add: "**Anaphase**" }, { same: " pulls the chromatids apart." },
    ]);
    const formula = proofMarks("The derivative is $2x$.", "The derivative is $3x^2$.");
    expect(formula).toContainEqual({ cut: "$2x$", add: "$3x^2$" });
    const printed = "A series circuit gives every lamp the full voltage", right = "A parallel circuit gives each lamp the full voltage";
    expect(proofMarks(printed, right).map(mark => mark.same ?? mark.cut ?? "").join("")).toBe(printed);
    expect(proofMarks(printed, right).map(mark => mark.same ?? mark.add ?? "").join("")).toBe(right);
  });

  test("a word added or left out is a mark with only one side", () => {
    expect(proofMarks("const a = load();", "const a = await load();")).toContainEqual({ add: "await " });
  });

  test("a single change leaves a line with a hole in it, spaced as it was", () => {
    expect(lineGap("Meiosis doubles the number", "Meiosis halves the number")).toEqual({ line: "Meiosis ____ the number", answer: "halves", wrong: "doubles" });
    expect(lineGap("The current is different everywhere", "The current is the same everywhere")).toMatchObject({ line: "The current is ____ everywhere", answer: "the same" });
    expect(lineGap("It pulls the chromatids together.", "It pulls the chromatids apart.")!.line).toBe("It pulls the chromatids ____.");
    // Two changes, a word left out, or nothing around the hole: there is no one gap to fill.
    expect(lineGap("less heat, more light", "more heat, less light")).toBeNull();
    expect(lineGap("const total = load();", "const total = await load();")).toBeNull();
    expect(lineGap("$2x = 4$", "$3x = 4$")).toBeNull();
  });
});

describe("What the press can print", () => {
  const question = (over: Partial<GameChoice>): GameChoice => ({ type: "choice", id: "q", skill: "recall", prompt: "?", answer: "a", distractors: ["b"], ...over });

  test("a fill-in question becomes its sentence, with a capital when the blank opens it", () => {
    const print = printFromChoice(question({ kind: "cloze", prompt: "Fill in: “____ made war wider, not certain.”", answer: "alliances", distractors: ["nationalism"] }))!;
    expect(print.right).toBe("Alliances made war wider, not certain.");
    expect(print.wrongs).toEqual(["Nationalism made war wider, not certain."]);
    expect(print.lead).toBeUndefined();
  });

  test("a wrong line is wrong in what it says and not in its grammar", () => {
    const article = printFromChoice(question({ kind: "cloze", prompt: "Fill in: “`user` is a ____ and not the data.”", answer: "promise", distractors: ["async function", "request"] }))!;
    expect(article.wrongs).toEqual(["`user` is an async function and not the data.", "`user` is a request and not the data."]);
    const formula = printFromChoice(question({ kind: "cloze", prompt: "Fill in: “This is an ____ law.”", answer: "$F = ma$", distractors: ["hour"] }))!;
    expect(formula.right).toBe("This is an $F = ma$ law.");
    const names = printFromChoice(question({ kind: "cloze", prompt: "Fill in: “The ____ was the spark.”", answer: "assassination", distractors: ["alliance system", "Fritz Fischer"] }))!;
    expect(names.wrongs).toEqual(["The alliance system was the spark."]);
  });

  test("other questions print their answer under them, and kinds with no true line are left out", () => {
    expect(printFromChoice(question({ kind: "example", prompt: "Which is an example of mitosis?", answer: "healing a cut", distractors: ["sperm"] })))
      .toMatchObject({ lead: "Which is an example of mitosis?", right: "healing a cut", wrongs: ["sperm"] });
    for (const kind of ["order", "oddone", "swap", "truefalse"] as const) expect(printFromChoice(question({ kind }))).toBeNull();
  });

  test("a question that says what a claim already said is not printed as well", () => {
    const prints = printTexts(content([
      { type: "claim", id: "c", skill: "discrimination", truth: "**Anaphase** pulls the chromatids apart.", falsehoods: ["x"] },
      question({ id: "same", kind: "cloze", prompt: "Fill in: “____ pulls the chromatids apart.”", answer: "Anaphase", distractors: ["Prophase"] }),
      question({ id: "cut", kind: "cloze", prompt: "Fill in: “…____ the chromatids apart.”", answer: "pulls", distractors: ["pushes"] }),
      question({ id: "new", kind: "cloze", prompt: "Fill in: “____ forms two nuclei.”", answer: "Telophase", distractors: ["Prophase"] }),
    ]));
    expect(prints.map(print => print.itemId)).toEqual(["c", "new"]);
  });

  test("needs four statements or three listings", () => {
    expect(misprintReady(content(["a", "b", "c"].map(claim)))).toBe(false);
    expect(misprintReady(content(["a", "b", "c", "d"].map(claim)))).toBe(true);
    expect(misprintReady(content([fault("a"), fault("b")]))).toBe(false);
    expect(misprintReady(content([fault("a"), fault("b"), fault("c")]))).toBe(true);
    for (const demo of ARCADE_DEMOS) expect(misprintReady(demo)).toBe(true);
    expect(() => createMisprint(content([claim("a")]), { seed: 1 })).toThrow("Misprint needs statements");
  });
});

describe("Misprint", () => {
  test("the same seed prints the same session", () => {
    expect(createMisprint(leaf, { seed: 4 })).toEqual(createMisprint(leaf, { seed: 4 }));
    const order = (seed: number) => createMisprint(leaf, { seed }).queue.map(line => line.print).join();
    expect(order(4)).not.toBe(order(5));
  });

  test("with the clock off the paper moves only when it is fed, and a proof waits", () => {
    let state = createMisprint(leaf, { seed: 3, timed: false });
    const [line] = state.paper;
    state = misprintAdvance(state, 600_000);
    expect(state.paper).toEqual([line]);
    expect(misprintFeed(state).paper).toHaveLength(2);
    while (state.phase !== "proof") state = state.phase === "rest" ? misprintNext(state) : misprintFeed(state);
    expect(misprintAdvance(state, 600_000).phase).toBe("proof");
  });

  test("two versions of a statement are never on the paper together, and right and wrong stay mixed", () => {
    for (let seed = 1; seed <= 60; seed++) {
      let state = createMisprint(leaf, { seed }), wrong = 0, lines = 0;
      while (state.phase !== "done") {
        expect(new Set(state.paper.map(line => line.print.itemId)).size).toBe(state.paper.length);
        for (const event of state.events) if (event.type === "print") {
          lines++;
          if (state.paper.find(line => line.key === event.key)!.misprint) wrong++;
        }
        const line = state.phase === "edition" ? openMisprint(state) : undefined;
        state = line ? misprintStrike(state, line.key) : state.phase === "edition" ? misprintFeed(state) : state.phase === "proof" ? misprintMark(state, state.proof!.wrong) : misprintNext(state);
      }
      expect(wrong / lines).toBeGreaterThan(0.25);
      expect(wrong / lines).toBeLessThan(0.75);
    }
  });

  test("the paper moves by itself, holds four lines, and a longer line is given longer", () => {
    let state = createMisprint(leaf, { seed: 3 });
    expect(state.paper).toHaveLength(1);
    const waits = [{ text: state.paper[0], wait: state.waitMs }];
    for (let line = 1; line < MISPRINT_PAPER; line++) {
      state = misprintAdvance(state, state.feedMs - 1);
      expect(state.paper).toHaveLength(line);
      state = misprintAdvance(state, 1);
      expect(state.paper).toHaveLength(line + 1);
      waits.push({ text: state.paper.at(-1)!, wait: state.waitMs });
    }
    const size = (line: { text: { print: { lead?: string }; text: string } }) => `${line.text.print.lead ?? ""} ${line.text.text}`.length;
    const [short, long] = [[...waits].sort((a, b) => size(a) - size(b))[0], [...waits].sort((a, b) => size(b) - size(a))[0]];
    if (size(long) > size(short) + 5) expect(long.wait).toBeGreaterThan(short.wait);
    state = misprintFeed(state);
    expect(state.paper.length).toBeLessThanOrEqual(MISPRINT_PAPER);
  });

  test("striking a misprint pays, more the sooner; leaving a true line alone pays a little", () => {
    let state = createMisprint(leaf, { seed: 3 });
    while (!openMisprint(state)) state = misprintFeed(state);
    const { key } = openMisprint(state)!;
    const early = misprintStrike(state, key);
    const late = misprintStrike(misprintAdvance(state, state.feedMs - 1), key);
    expect(early.events[0]).toMatchObject({ type: "strike", key, combo: 1 });
    expect(early.score - state.score).toBeGreaterThan(late.score - state.score);
    expect(early.paper.find(line => line.key === key)!.mark).toBe("struck");
    expect(early.checks.at(-1)).toMatchObject({ ok: true, credit: 1, picked: "Struck it out", skill: "discrimination" });
    expect(misprintStrike(early, key)).toBe(early);
  });

  test("striking a true line costs ink and the combo, and it is marked to stand", () => {
    let state = createMisprint(leaf, { seed: 3 });
    while (!openTrue(state)) state = misprintFeed(state);
    const line = openTrue(state)!;
    const next = misprintStrike(state, line.key);
    expect(next.ink).toBe(MISPRINT_INK - 1);
    expect(next.combo).toBe(0);
    expect(next.paper.find(item => item.key === line.key)!.mark).toBe("stet");
    expect(next.checks.at(-1)).toMatchObject({ ok: false, credit: 0, picked: "Struck it out", right: "It was right as printed." });
  });

  test("a misprint nobody strikes goes to print, costs ink, and comes round again in the late edition", () => {
    let state = createMisprint(leaf, { seed: 3 });
    let slipped: string | undefined;
    while (!slipped) {
      state = misprintFeed(state);
      const slip = state.events.find(event => event.type === "slip");
      if (slip?.type === "slip") slipped = slip.line.print.itemId;
    }
    expect(state.ink).toBe(MISPRINT_INK - 1);
    const check = state.checks.find(item => item.itemId === slipped)!;
    expect(check).toMatchObject({ ok: false, credit: 0, picked: "Let it through" });
    expect(check.right).toStartWith("A misprint. It should read: ");
    const again = state.queue.filter(line => state.prints[line.print].itemId === slipped);
    expect(again).toHaveLength(1);
    expect(again[0].again).toBe(true);
    // Played clean from here, the late edition prints it.
    let seen = false;
    while (state.phase !== "done") {
      if (state.sheets[state.index].type === "edition" && state.index === state.sheets.length - 1) seen ||= state.paper.some(line => line.print.itemId === slipped);
      const line = state.phase === "edition" ? openMisprint(state) : undefined;
      state = line ? misprintStrike(state, line.key) : state.phase === "edition" ? misprintFeed(state) : state.phase === "proof" ? misprintMark(state, state.proof!.wrong) : misprintNext(state);
    }
    expect(seen).toBe(true);
    // Catching it later does not rewrite the first look.
    expect(misprintSummary(state).checks.find(item => item.itemId === slipped)!.credit).toBeLessThan(1);
  });

  test("a page proof has one wrong line; two right lines struck show it", () => {
    let state = createMisprint(leaf, { seed: 8 });
    while (state.phase !== "proof") state = state.phase === "rest" ? misprintNext(state) : openMisprint(state) ? misprintStrike(state, openMisprint(state)!.key) : misprintFeed(state);
    const { proof } = state;
    expect(proof!.lines).toHaveLength(4);
    expect(proof!.lines[proof!.wrong].text).not.toBe(proof!.fix);
    const found = misprintMark(state, proof!.wrong);
    expect(found).toMatchObject({ phase: "proved" });
    expect(found.events[0]).toMatchObject({ type: "found" });
    const right = proof!.lines.map((_, index) => index).filter(index => index !== proof!.wrong);
    const once = misprintMark(state, right[0]);
    expect(once.phase).toBe("proof");
    expect(once.events).toEqual([{ type: "wrongline", line: right[0], ink: state.ink - 1 }]);
    expect(misprintMark(once, right[0])).toBe(once);
    const repaired = misprintMark(once, proof!.wrong);
    expect(repaired.phase).toBe("proved");
    expect(repaired.checks.at(-1)).toMatchObject({ ok: false });
    const twice = misprintMark(once, right[1]);
    expect(twice.phase).toBe("proved");
    expect(twice.events.map(event => event.type)).toEqual(["wrongline", "shown"]);
  });

  test("an empty line of a listing costs nothing, and the lines after it keep their numbers", () => {
    const spaced = [1, 2, 3].map(at => ({ ...fault(`f${at}`), lines: ["", "a = 1", "b = 2", "return a"], wrong: 2 }));
    let state = createMisprint(content(spaced), { seed: 5 });
    if (state.phase !== "proof") state = misprintNext(state);
    expect(misprintMark(state, 0)).toBe(state);
    expect(misprintMark(state, 1)).toMatchObject({ tried: [1], ink: state.ink - 1 });
    expect(misprintMark(state, 2).checks[0]).toMatchObject({ picked: "Line 12: b = 2", right: "Line 12: b = 3", ok: true });
  });

  test("a proof's clock warns, then shows the misprint", () => {
    let state = createMisprint(content([fault("a"), fault("b"), fault("c")]), { seed: 1 });
    expect(state.phase).toBe("proof");
    state = misprintAdvance(state, state.proof!.budgetMs * 0.8);
    expect(state.events).toEqual([{ type: "warning" }]);
    expect(misprintHud(state).urgent).toBe(true);
    state = misprintAdvance(state, state.proof!.budgetMs);
    expect(state).toMatchObject({ phase: "proved", ink: MISPRINT_INK - 1 });
    expect(state.events).toEqual([{ type: "shown", ink: MISPRINT_INK - 1 }]);
    expect(state.checks[0]).toMatchObject({ picked: null, ok: false, format: "code", right: "Line 11: b = 3", source: { path: "src/x.ts", lines: [10, 12] } });
    expect(state.checks[0].prompt).toContain("which line is wrong?");
  });

  test("a lesson about code is set as listings, with its own line numbers in the record", () => {
    let state = createMisprint(search, { seed: 2 });
    const proofs: string[] = [];
    while (state.phase !== "done") {
      if (state.phase === "proof") {
        proofs.push(state.proof!.itemId);
        state = misprintMark(state, state.proof!.wrong);
      } else if (state.phase === "edition") state = openMisprint(state) ? misprintStrike(state, openMisprint(state)!.key) : misprintFeed(state);
      else state = misprintNext(state);
    }
    expect(proofs.sort()).toEqual(["demo_bs_f1", "demo_bs_f2", "demo_bs_f3"]);
    expect(state.checks.find(check => check.itemId === "demo_bs_f1")).toMatchObject({ ok: true, right: "Line 4: while (low <= high) {" });
  });

  test("five in a row win back ink, and running out ends the session", () => {
    let state = createMisprint(leaf, { seed: 12 });
    while (!openTrue(state)) state = misprintFeed(state);
    state = misprintStrike(state, openTrue(state)!.key);
    expect(state.ink).toBe(MISPRINT_INK - 1);
    let refilled = false;
    const after = (() => { let next = state; while (next.phase !== "done" && !refilled) {
      const line = next.phase === "edition" ? openMisprint(next) : undefined;
      next = line ? misprintStrike(next, line.key) : next.phase === "edition" ? misprintFeed(next) : next.phase === "proof" ? misprintMark(next, next.proof!.wrong) : misprintNext(next);
      refilled ||= next.events.some(event => event.type === "ink");
    } return next; })();
    expect(refilled).toBe(true);
    expect(after.ink).toBe(MISPRINT_INK);
    let losing = createMisprint(leaf, { seed: 12 });
    while (losing.phase !== "done") {
      const line = losing.phase === "edition" ? openTrue(losing) : undefined;
      losing = line ? misprintStrike(losing, line.key) : losing.phase === "edition" ? misprintFeed(losing) : losing.phase === "proof" ? misprintMark(losing, (losing.proof!.wrong + 1 + losing.tried.length) % 4) : misprintNext(losing);
    }
    expect(losing).toMatchObject({ won: false, ink: 0 });
    expect(losing.events.at(-1)).toEqual({ type: "lost" });
    expect(misprintSummary(losing)).toMatchObject({ won: false, quit: false });
  });

  test("a clean session wins, visits every sheet and records each statement once", () => {
    const state = playClean(createMisprint(leaf, { seed: 21 }));
    expect(state).toMatchObject({ phase: "done", won: true, missed: 0 });
    expect(misprintHud(state).pips!.every(pip => pip === "won")).toBe(true);
    const ids = state.checks.map(check => check.itemId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(misprintSummary(state).checks.every(check => check.ok)).toBe(true);
  });

  test("a careful reader finishes in one to four minutes; someone striking at random runs out of ink", () => {
    const play = (seed: number, skill: number) => {
      const rng = createRng(seed * 31 + 7);
      let state = createMisprint(leaf, { seed }), wall = 0;
      const judged = new Set<number>();
      while (state.phase !== "done") {
        if (state.phase === "rest" || state.phase === "proved") { state = misprintNext(state); wall += 2500; continue; }
        state = misprintAdvance(state, 250);
        wall += 250;
        if (state.phase === "proof" && state.proofMs > state.proof!.budgetMs * 0.5) {
          const { wrong, lines } = state.proof!;
          state = misprintMark(state, rng() < skill ? wrong : Math.floor(rng() * lines.length));
        } else if (state.phase === "edition") {
          // Reads the newest line for most of its wait, then judges it once.
          const line = state.paper.at(-1);
          if (!line || judged.has(line.key) || state.feedMs > state.waitMs * 0.3) continue;
          judged.add(line.key);
          const strike = rng() < skill ? line.misprint : rng() < 0.5;
          if (strike) state = misprintStrike(state, line.key);
        }
      }
      return { won: state.won, wall };
    };
    const runs = (skill: number) => Array.from({ length: 60 }, (_, seed) => play(seed + 1, skill));
    const careful = runs(0.85), random = runs(0);
    expect(careful.filter(run => run.won).length).toBeGreaterThanOrEqual(48);
    expect(random.filter(run => run.won).length).toBeLessThanOrEqual(12);
    const mean = careful.reduce((sum, run) => sum + run.wall, 0) / careful.length;
    expect(mean).toBeGreaterThan(60_000);
    expect(mean).toBeLessThan(240_000);
  });
});
