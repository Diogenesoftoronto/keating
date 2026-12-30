import { afterEach, describe, expect, test } from "bun:test";

import { actionCelebration, gradedQuizCelebration, roundCelebration, studyDaysCelebration, type Celebration } from "../src/tui/celebration.js";
import { dayKey } from "../src/tui/home.js";
import type { UiAction, UiDocument, UiDocumentNode } from "../src/tui/learner-contracts.js";
import { frameLines, sameFrame } from "../src/tui/motion/frame.js";
import { MotionScheduler } from "../src/tui/motion/scheduler.js";
import {
  celebrationDuration, celebrationEdge, celebrationSky, finaleBox, finaleShade, hasFinale, within, type SparkField,
} from "../src/tui/motion/sparks.js";
import { PAGE_WORDS } from "../src/tui/page.js";
import type { TranscriptEntry } from "../src/tui/view-model.js";
import { HandClock } from "./tui-hand-clock.js";
import { createFlowHarness, type FlowHarness } from "./tui-host-harness.js";

const NOW = new Date(2026, 6, 15, 9, 30);
const day = (daysAgo: number) => dayKey(new Date(2026, 6, 15 - daysAgo, 20));
const lit = (celebration: Celebration) => celebration.marks.map((mark) => (mark.lit ? mark.old ? "o" : "x" : ".")).join("");

describe("what is worth a moment", () => {
  test("a round that went well, by the share mastery counts as proficient", () => {
    const round = (right: number, of: number) => roundCelebration("Review done", Array.from({ length: of }, (_, index) => index < right), " came back");
    expect(round(7, 10)).toMatchObject({ label: "Review done", note: "7 of 10 came back" });
    expect(lit(round(7, 10)!)).toBe("xxxxxxx...");
    expect(round(6, 10)).toBeNull();
    expect(round(0, 0)).toBeNull();
  });

  test("a day that carries on from the one before, once, and never a word about days without", () => {
    expect(studyDaysCelebration(new Set(), NOW)).toBeNull();
    expect(studyDaysCelebration(new Set([day(2)]), NOW)).toBeNull();
    expect(studyDaysCelebration(new Set([day(0), day(1)]), NOW)).toBeNull();
    const third = studyDaysCelebration(new Set([day(1), day(2), day(5)]), NOW)!;
    expect(third).toMatchObject({ label: "3 days running" });
    expect(third.note).toBeUndefined();
    // Wednesday the fifteenth of July 2026 closes the row.
    expect(third.marks.map((mark) => mark.glyph).join("")).toBe("TFSSMTW");
    expect(lit(third)).toBe(".o..oox");
  });

  const document = (node: UiDocumentNode): UiDocument => ({
    schemaVersion: 1, id: "doc", revision: 0, lifecycle: "ready", supportedSurfaces: ["terminal"], title: "Doc", nodes: [node],
    createdAt: "2026-07-15T00:00:00.000Z", updatedAt: "2026-07-15T00:00:00.000Z",
  });
  const action = (fields: Record<string, unknown>) => ({ schemaVersion: 1, documentId: "doc", documentRevision: 0, idempotencyKey: "key", ...fields }) as unknown as UiAction;

  test("a quiz is judged once nothing in it is waiting for a grade", () => {
    const quiz = document({ type: "quiz", id: "quiz", title: "Quiz", questions: ["a", "b", "c", "d"].map((id) => ({ id, prompt: id })) });
    const complete = (partialCredits: Record<string, number>, pendingGradeQuestionIds: string[] = []) => (
      actionCelebration(action({ type: "complete-quiz", nodeId: "quiz", partialCredits, pendingGradeQuestionIds }), quiz)
    );
    expect(complete({ a: 1, b: 1, c: 0.5, d: 1 })).toMatchObject({ label: "Quiz done", note: "3 of 4" });
    expect(complete({ a: 1, b: 1, c: 1, d: 1 })).toMatchObject({ label: "Every one right", note: "4 of 4" });
    expect(complete({ a: 1, b: 1 })).toBeNull();
    expect(complete({ a: 1, b: 1, c: 1 }, ["d"])).toBeNull();
  });

  test("the last step of a goal or a plan is a finish; one before it is a step", () => {
    const step = (id: string, status: "not_started" | "in_progress" | "done") => ({ id, title: id, status });
    const goal = document({ type: "goal", id: "goal", title: "Goal", status: "active", steps: [step("one", "done"), step("two", "in_progress"), step("three", "not_started")] });
    const next = actionCelebration(action({ type: "complete-goal-step", nodeId: "goal", stepId: "two" }), goal)!;
    expect(next).toMatchObject({ label: "Step done", note: "2 of 3" });
    expect(next.finale).toBeUndefined();
    expect(lit(next)).toBe("ox.");

    const plan = document({ type: "study-plan", id: "plan", title: "Plan", items: [{ ...step("whole", "done"), children: [step("part", "done")] }, step("last", "not_started")] });
    const finish = (completed: boolean) => actionCelebration(action({ type: "complete-plan-item", nodeId: "plan", itemId: "last", completed }), plan);
    expect(finish(true)).toMatchObject({ label: "Plan finished", note: "3 of 3", finale: true });
    // Opening an item again is not an achievement.
    expect(finish(false)).toBeNull();
    expect(actionCelebration(action({ type: "update-notes", nodeId: "plan", value: "x" }), plan)).toBeNull();
  });

  test("a deck counts what came back, whatever the interval", () => {
    const deck = document({ type: "deck", id: "deck", title: "Deck", topic: "t", cards: [{ id: "c", front: "f", back: "b" }] });
    const rated = (...ratings: number[]) => actionCelebration(action({ type: "complete-deck", nodeId: "deck", ratings: ratings.map((rating) => ({ cardId: "c", rating })) }), deck);
    expect(rated(3, 1, 0, 2)).toMatchObject({ label: "Deck done", note: "3 of 4 came back" });
    expect(rated(0, 0, 3)).toBeNull();
  });

  test("the tutor's own quizzes count when their last grade is in", () => {
    const result = (openEndedGrades?: Record<string, { verdict: string }>) => ({ details: {
      quiz: { topic: "t", questions: [{ id: "q1" }, { id: "q2" }, { id: "q3" }, { id: "q4" }], answerKey: {} },
      answers: { q1: "a", q2: "b", q3: "c", q4: "d" }, objectiveResults: { q1: true, q2: true }, openEndedGrades,
    } });
    expect(gradedQuizCelebration("quiz", result())).toBeNull();
    expect(gradedQuizCelebration("grade_quiz", result({ q3: { verdict: "correct" } }))).toBeNull();
    expect(gradedQuizCelebration("grade_quiz", result({ q3: { verdict: "correct" }, q4: { verdict: "partial" } }))).toMatchObject({ label: "Quiz done", note: "3 of 4" });
    expect(gradedQuizCelebration("plan", result({ q3: { verdict: "correct" }, q4: { verdict: "correct" } }))).toBeNull();
    // Without answers this is only a list of questions; and a tool may return anything at all.
    expect(gradedQuizCelebration("quiz", { details: { quiz: { questions: [{ id: "q1" }] }, objectiveResults: { q1: true } } })).toBeNull();
    for (const junk of [undefined, null, "text", { details: null }, { details: { quiz: 4, answers: {} } }]) expect(gradedQuizCelebration("quiz", junk)).toBeNull();
  });
});

const PASSED = roundCelebration("Quiz done", [true, true, false, true, true])!;
const DAYS = studyDaysCelebration(new Set([day(1), day(2)]), NOW)!;
const STEP: Celebration = { label: "Step done", note: "3 of 5", marks: [{ lit: true, old: true }, { lit: true, old: true }, { lit: true }, { lit: false }, { lit: false }] };
const FINISHED: Celebration = { label: "Plan finished", note: "5 of 5", marks: Array.from({ length: 5 }, () => ({ lit: true })), finale: true };
const ALL = [PASSED, DAYS, STEP, FINISHED];
const FIELD: SparkField = { width: 76, sky: 18, encoding: "braille", colorMode: "truecolor" };
const blank = (frame: ReturnType<typeof celebrationSky>) => frameLines(frame).join("").trim() === "";

describe("sparks", () => {
  test("are over in under two seconds and leave nothing behind", () => {
    for (const celebration of ALL) {
      const end = celebrationDuration(celebration);
      expect(end).toBeLessThan(2_000);
      expect(blank(celebrationSky(FIELD, celebration, 0))).toBe(true);
      expect(blank(celebrationSky(FIELD, celebration, 500))).toBe(false);
      expect(blank(celebrationSky(FIELD, celebration, end))).toBe(true);
      expect(finaleShade(FIELD, celebration, 0)).toBe(0);
      expect(finaleShade(FIELD, celebration, end)).toBe(0);
    }
  });

  test("the same moment is always the same picture", () => {
    for (const celebration of ALL) {
      expect(sameFrame(celebrationSky(FIELD, celebration, 640), celebrationSky(FIELD, celebration, 640))).toBe(true);
      expect(sameFrame(celebrationSky(FIELD, celebration, 640), celebrationSky(FIELD, celebration, 700))).toBe(false);
    }
  });

  test("fit every frame they are drawn on, with the words where the page's words are", () => {
    for (const encoding of ["braille", "half", "ascii"] as const) {
      for (const celebration of ALL) {
        for (const width of [12, 20, 38, 58, 76, 100, 180]) {
          for (const sky of [0, 1, 7, 18, 40]) {
            const field: SparkField = { width, sky, encoding, colorMode: "truecolor" };
            for (const elapsed of [0, 90, 330, 800, 1_500, null]) {
              const edge = frameLines(celebrationEdge(field, celebration, elapsed));
              const above = frameLines(celebrationSky(field, celebration, elapsed));
              expect(edge).toHaveLength(1);
              expect(above).toHaveLength(sky);
              for (const line of [...edge, ...above]) expect(line).toHaveLength(width);
              if (encoding === "ascii") expect([...edge, ...above].join("")).toMatch(/^[\x20-\x7e]*$/);
              if (width >= 38) expect(edge[0]!.slice(PAGE_WORDS)).toStartWith(celebration.label);
            }
            const still = frameLines(celebrationEdge(field, celebration, null))[0]!;
            // Light that has run its course has drawn the corner.
            expect(still.at(-1)).toBe(encoding === "ascii" ? "+" : "╮");
          }
        }
      }
    }
  });

  test("without motion the marks are simply there", () => {
    const [edge] = frameLines(celebrationEdge(FIELD, PASSED, null));
    expect(edge).toStartWith("╭── Quiz done · 4 of 5 ");
    expect([...edge!].filter((glyph) => glyph === "✓")).toHaveLength(4);
    expect(blank(celebrationSky(FIELD, PASSED, null))).toBe(true);
    expect(finaleShade(FIELD, FINISHED, null)).toBe(0);
  });

  test("come only from what was earned just now", () => {
    expect(blank(celebrationSky(FIELD, { ...STEP, marks: STEP.marks.map((mark) => ({ ...mark, old: true })) }, 500))).toBe(true);
    expect(blank(celebrationSky(FIELD, { ...STEP, marks: STEP.marks.map(() => ({ lit: false })) }, 500))).toBe(true);
    // The one new tick is the third; its sparks rise from there.
    const tick = frameLines(celebrationEdge(FIELD, STEP, null))[0]!.split("✓").slice(0, 3).join("✓").length;
    const foot = frameLines(celebrationSky(FIELD, STEP, 330)).at(-1)!;
    expect(foot.trim()).not.toBe("");
    expect(Math.abs(foot.search(/\S/) - tick)).toBeLessThan(6);
  });

  test("in ASCII they are points, never letters", () => {
    for (const elapsed of [250, 500, 800, 1_100]) {
      expect(frameLines(celebrationSky({ ...FIELD, encoding: "ascii" }, PASSED, elapsed)).join("")).toMatch(/^[ .':*]*$/);
    }
  });

  test("gather into the mark where there is room and colour for it", () => {
    expect(hasFinale(FIELD, FINISHED)).toBe(true);
    expect(hasFinale(FIELD, PASSED)).toBe(false);
    expect(hasFinale({ ...FIELD, sky: 7 }, FINISHED)).toBe(false);
    for (const colorMode of ["ansi256", "ansi16", "none"] as const) expect(hasFinale({ ...FIELD, colorMode }, FINISHED)).toBe(false);
    for (const sky of [9, 12, 18, 40]) {
      const field = { ...FIELD, sky };
      const box = finaleBox(field);
      expect(box.y + box.height).toBeLessThan(sky);
      // Once gathered, every ember is in its place.
      const held = frameLines(celebrationSky(field, FINISHED, 1_150));
      held.forEach((line, row) => [...line].forEach((glyph, column) => {
        if (glyph !== " ") expect(within(box, column, row)).toBe(true);
      }));
      expect(held.join("").trim()).not.toBe("");
      expect(finaleShade(field, FINISHED, 1_150)).toBe(1);
    }
  });
});

let harness: FlowHarness | undefined;
afterEach(async () => { await harness?.destroy(); harness = undefined; });

const TRUECOLOR = { TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "C.UTF-8" };
const asked = (id: string, body: string): TranscriptEntry => ({ id, kind: "user", title: "You", body });
const answer = (id: string): TranscriptEntry => ({ id, kind: "assistant", title: "Keating", body: "Because." });

async function mount(moving = true) {
  const clock = new HandClock();
  harness = await createFlowHarness({ width: 80, height: 24, env: TRUECOLOR, motion: new MotionScheduler({ moving, clock }) });
  const { ctx: { view, surface }, state, parts, setup } = harness;
  const screen = async () => {
    await setup.renderOnce();
    return setup.captureCharFrame().split("\n");
  };
  const edge = async () => (await screen()).find((line) => /Quiz done|Step done|Plan finished|days running/.test(line))?.trim();
  return { clock, view, surface, state, parts, setup, screen, edge };
}

describe("a celebration on the page", () => {
  test("plays on the composer's frame, passes behind the words, and goes without a trace", async () => {
    const { clock, view, parts, screen, edge } = await mount();
    for (let index = 0; index < 5; index += 1) view.appendEntry(asked(`q${index}`, "Why does doubling the speed make the stopping distance four times longer? ".repeat(2)));
    // The scroll bar takes its place once the first frame has measured the conversation.
    await screen();
    const before = await screen();
    view.celebrate(PASSED);
    expect(parts.celebration.playing).toBe(true);
    for (const step of [200, 250, 250, 300]) {
      clock.advance(step);
      const during = await screen();
      const composer = during.findIndex((line) => line.includes("Quiz done"));
      expect(during[composer]).toContain("Quiz done · 4 of 5");
      before.forEach((line, row) => {
        if (row !== composer) [...line].forEach((glyph, column) => { if (glyph !== " ") expect(during[row]![column]).toBe(glyph); });
      });
    }
    clock.advance(1_000);
    expect(parts.celebration.playing).toBe(false);
    expect(await edge()).toBeUndefined();
    expect(await screen()).toEqual(before);
    expect(clock.timers).toBe(0);
  });

  test("one follows another, and the activity signal has the frame back afterwards", async () => {
    const { clock, view, state, parts, edge } = await mount();
    view.appendEntry(asked("q", "Why?"));
    state.busy = true;
    view.renderActivity();
    view.celebrate(PASSED);
    view.celebrate(STEP);
    clock.advance(700);
    expect(await edge()).toContain("Quiz done");
    expect(parts.signal.visible).toBe(false);
    clock.advance(1_200);
    expect(await edge()).toContain("Step done");
    clock.advance(2_000);
    expect(await edge()).toBeUndefined();
    expect(parts.signal.visible).toBe(true);
  });

  test("waits for an answer that is arriving and for a dialog to close", async () => {
    const { clock, view, surface, state, parts, edge } = await mount();
    view.appendEntry(asked("q", "Why?"));
    surface.setStreaming({ ...answer("assistant-streaming") });
    view.celebrate(PASSED);
    clock.advance(500);
    expect(parts.celebration.playing).toBe(false);
    state.interaction = { ...state.interaction, modal: { scrollable: false } };
    surface.setStreaming(null);
    expect(parts.celebration.playing).toBe(false);
    state.interaction = { ...state.interaction, modal: null };
    view.modalChanged();
    clock.advance(500);
    expect(await edge()).toContain("Quiz done");
  });

  test("ends the moment the learner types, and what was still to come is dropped", async () => {
    const { clock, view, parts, setup, edge } = await mount();
    view.celebrate(PASSED);
    view.celebrate(STEP);
    clock.advance(300);
    await setup.mockInput.typeText("w");
    await setup.flush();
    expect(parts.input.value).toBe("w");
    expect(parts.celebration.playing).toBe(false);
    clock.advance(4_000);
    expect(await edge()).toBeUndefined();
  });

  test("the mark gives the page back when an answer arrives; sparks behind the words need not", async () => {
    const { clock, view, surface, parts } = await mount();
    view.appendEntry(asked("q", "Why?"));
    view.celebrate(FINISHED);
    clock.advance(900);
    expect(parts.celebration.inTheWay).toBe(true);
    surface.setStreaming({ ...answer("assistant-streaming") });
    expect(parts.celebration.playing).toBe(false);
    surface.setStreaming(null);
    view.celebrate(PASSED);
    clock.advance(300);
    surface.setStreaming({ ...answer("assistant-streaming") });
    expect(parts.celebration.playing).toBe(true);
  });

  test("with motion off its words stand on the frame for a moment", async () => {
    const { clock, view, parts, edge } = await mount(false);
    view.appendEntry(asked("q", "Why?"));
    view.celebrate(FINISHED);
    expect(await edge()).toContain("Plan finished · 5 of 5");
    expect(parts.celebration.inTheWay).toBe(false);
    clock.advance(1_900);
    expect(await edge()).toContain("Plan finished");
    clock.advance(100);
    expect(await edge()).toBeUndefined();
    expect(clock.timers).toBe(0);
  });

  test("the mouse reaches what lies underneath", async () => {
    const { clock, view, state, parts, setup } = await mount();
    for (let index = 0; index < 5; index += 1) view.appendEntry(asked(`q${index}`, "Why? ".repeat(60)));
    view.setFocusArea("transcript");
    // The activity signal lies over the composer all the time, a celebration over all of the page.
    for (const over of [() => { state.busy = true; view.renderActivity(); }, () => view.celebrate(FINISHED)]) {
      view.setFocusArea("transcript");
      over();
      clock.advance(400);
      await setup.renderOnce();
      expect(parts.input.focused).toBe(false);
      await setup.mockMouse.click(parts.input.x + 3, parts.input.y);
      expect(parts.input.focused).toBe(true);
    }
  });
});

describe("study days on the page", () => {
  async function answerOnce(id: string, how: "answered" | "stopped" = "answered") {
    const { surface, view } = harness!.ctx;
    surface.appendEntry(asked(`ask-${id}`, "Why?"));
    surface.setHeaderState({ busy: true });
    if (how === "answered") surface.appendEntry(answer(`answer-${id}`));
    surface.setHeaderState({ busy: false });
    return view;
  }
  const yesterday = () => { const now = new Date(); return dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12)); };

  test("the first answer of a day is the one that counts", async () => {
    const { state, parts, clock, edge } = await mount();
    state.studied = new Set([yesterday()]);
    await answerOnce("nothing", "stopped");
    expect(parts.celebration.playing).toBe(false);
    await answerOnce("first");
    clock.advance(600);
    expect(await edge()).toContain("2 days running");
    expect(state.studied.has(dayKey(new Date()))).toBe(true);
    clock.advance(2_000);
    await answerOnce("second");
    expect(parts.celebration.playing).toBe(false);
  });

  test("nothing is said before the disk has been read, or on a first day", async () => {
    const { state, parts } = await mount();
    await answerOnce("early");
    expect(state.studied).toBeNull();
    state.studied = new Set();
    await answerOnce("first");
    expect(parts.celebration.playing).toBe(false);
    expect(state.studied.size).toBe(1);
  });
});
