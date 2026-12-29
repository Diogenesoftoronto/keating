import { describe, expect, test } from "bun:test";
import { BoxRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

import { SPEAKING, THINKING, activityNote, formatElapsed, toolActivity, type Activity, type ActivityPhase } from "../src/tui/activity.js";
import { ActivitySignalRenderable } from "../src/tui/activity-signal.js";
import { activityCaption, spansWidth, type ChromeSpan } from "../src/tui/chrome.js";
import { createTuiTheme } from "../src/tui/host/theme.js";
import { frameLight, frameLines, sameFrame } from "../src/tui/motion/frame.js";
import { MotionScheduler } from "../src/tui/motion/scheduler.js";
import { signalDuration, signalFrame } from "../src/tui/motion/signal.js";
import { createTuiPresentationProfile } from "../src/tui/terminal-profile.js";
import { HandClock } from "./tui-hand-clock.js";

const PHASES: readonly ActivityPhase[] = ["thinking", "reading", "tool", "grading", "speaking", "waiting", "error"];
const FIELD = { width: 60, height: 3, glyphMode: "unicode" } as const;
const words = (spans: readonly ChromeSpan[]) => spans.map((span) => span.text).join("");

describe("activity in words", () => {
  test("describes a tool by what it is for, with its subject when it has one", () => {
    expect(toolActivity("read", { path: "notes/limits.md" })).toEqual({ phase: "reading", label: "Reading", note: "notes/limits.md" });
    expect(toolActivity("plan", { topic: "entropy" })).toEqual({ phase: "tool", label: "Drafting", note: "a lesson plan" });
    expect(toolActivity("grade_quiz")).toMatchObject({ phase: "grading" });
    expect(toolActivity("some_extension_tool")).toEqual({ phase: "tool", label: "Running", note: "some_extension_tool" });
    expect(toolActivity("read", { path: "a\nb" }).note).toBe("a b");
  });

  test("changes its musings at reading speed and keeps a stated note", () => {
    expect(activityNote(THINKING, 0)).toBe("turning the question over");
    expect(activityNote(THINKING, 4_499)).toBe("turning the question over");
    expect(activityNote(THINKING, 4_500)).not.toBe("turning the question over");
    expect(activityNote({ phase: "thinking", label: "Thinking", note: "about limits" }, 9_000)).toBe("about limits");
    expect(activityNote({ phase: "tool", label: "Running" }, 0)).toBe("");
  });

  test("counts whole seconds, then minutes", () => {
    expect([0, 999, 1_000, 59_999, 61_000, 3_599_000].map(formatElapsed)).toEqual(["0s", "0s", "1s", "59s", "1m01s", "59m59s"]);
  });
});

describe("activity caption", () => {
  test("starts at the page's words and gives up the note, the clock and the end of the label in that order", () => {
    const caption = (columns: number) => activityCaption(THINKING, 12_000, columns, "unicode");
    expect(words(caption(76).state)).toBe(" Thinking · testing the first answer ");
    expect(words(caption(76).clock)).toBe(" 12s ");
    expect(words(caption(24).state)).toBe(" Thinking ");
    expect(words(caption(24).clock)).toBe(" 12s ");
    expect(words(caption(20).clock)).toBe("");
    expect(words(caption(14).state)).toBe(" Think… ");
  });

  test("never outgrows the frame it is written on", () => {
    const long: Activity = { phase: "reading", label: "Looking through", note: "a/very/long/path/that/keeps/going/知識/until-it-does-not-fit.md" };
    for (const activity of [THINKING, SPEAKING, long]) {
      for (let columns = 12; columns <= 120; columns += 1) {
        for (const glyphMode of ["unicode", "ascii"] as const) {
          const { state, clock } = activityCaption(activity, 754_000, columns, glyphMode);
          // Corner and a cell of line on the right, corner and two on the left.
          expect(3 + spansWidth(state) + spansWidth(clock) + 2).toBeLessThanOrEqual(columns);
        }
      }
    }
  });

  test("shows no clock while nothing is being worked on", () => {
    expect(activityCaption({ phase: "waiting", label: "Quiz ready", note: "^U opens it" }, 5_000, 76, "unicode").clock).toEqual([]);
    expect(activityCaption({ phase: "error", label: "Not sent" }, 5_000, 76, "unicode").state[0]).toMatchObject({ ink: "danger", bold: true });
  });
});

describe("activity signal", () => {
  test("draws only on the frame, at every size and in both glyph sets", () => {
    for (const phase of PHASES) {
      for (const glyphMode of ["unicode", "ascii"] as const) {
        for (const width of [4, 12, 13, 38, 58, 100]) {
          for (const elapsed of [0, 40, 333, 900, 2_600, 61_000]) {
            const lines = frameLines(signalFrame({ width, height: 3, glyphMode }, phase, elapsed));
            expect(lines).toHaveLength(3);
            expect(lines[1]!.slice(1, -1).trim()).toBe("");
            if (glyphMode === "ascii") expect(lines.join("")).toMatch(/^[\x20-\x7e]*$/);
          }
        }
      }
    }
  });

  test("gives every phase a motion of its own", () => {
    const at = (phase: ActivityPhase) => [300, 700, 1_300].map((elapsed) => frameLines(signalFrame(FIELD, phase, elapsed)).join("\n")).join("\n\n");
    expect(new Set(PHASES.map(at)).size).toBe(PHASES.length);
    for (const phase of PHASES) {
      expect(sameFrame(signalFrame(FIELD, phase, 700), signalFrame(FIELD, phase, 700))).toBe(true);
      expect(sameFrame(signalFrame(FIELD, phase, 100), signalFrame(FIELD, phase, 260))).toBe(false);
    }
  });

  test("the comets circle from opposite sides and leave the rest of the frame alone", () => {
    const frame = signalFrame(FIELD, "thinking", 1_000);
    const lit = [0, 2].map((y) => Array.from({ length: FIELD.width }, (_, x) => frameLight(frame, x, y)));
    const heads = lit.map((row) => row.indexOf(Math.max(...row)));
    expect(Math.max(...lit[0]!)).toBeGreaterThan(0.9);
    expect(Math.max(...lit[1]!)).toBeGreaterThan(0.9);
    expect(heads[0]! + heads[1]!).toBeGreaterThan(FIELD.width - 6);
    expect(lit.flat().filter((light) => light > 0).length).toBeLessThan(FIELD.width);
  });

  test("states that wait for the learner come to rest where they are shown without motion", () => {
    for (const phase of ["waiting", "error"] as const) {
      const end = signalDuration(phase)!;
      expect(sameFrame(signalFrame(FIELD, phase, end), signalFrame(FIELD, phase, null))).toBe(true);
      expect(sameFrame(signalFrame(FIELD, phase, end), signalFrame(FIELD, phase, end + 5_000))).toBe(true);
    }
    // A break in the line tells an error apart where there is no colour.
    expect(frameLines(signalFrame(FIELD, "error", null))[0]).toMatch(/^╭─+╴ {2}╶─+╮$/);
    // The others leave the plain frame: the caption says what is happening.
    expect(frameLines(signalFrame(FIELD, "thinking", null)).join("").trim()).toBe("");
  });
});

describe("activity signal on screen", () => {
  async function mount(moving: boolean, env: Record<string, string> = { COLORTERM: "truecolor" }) {
    const setup = await createTestRenderer({ width: 60, height: 5 });
    const clock = new HandClock();
    const profile = createTuiPresentationProfile({ TERM: "xterm-256color", LANG: "C.UTF-8", ...env });
    const theme = createTuiTheme(profile);
    const motion = new MotionScheduler({ moving, clock });
    const box = new BoxRenderable(setup.renderer, { width: 60, height: 3, border: true, ...theme.frame });
    const signal = new ActivitySignalRenderable(setup.renderer, { theme, motion, position: "absolute", top: 0, left: 0, width: 60, height: 3 });
    setup.renderer.root.add(box);
    setup.renderer.root.add(signal);
    return { ...setup, clock, motion, signal };
  }

  test("writes the state and its clock on the frame's upper edge", async () => {
    const { signal, clock, renderer, renderOnce, captureCharFrame } = await mount(true);
    try {
      signal.activity = THINKING;
      clock.advance(3_100);
      await renderOnce();
      const top = captureCharFrame().split("\n")[0]!;
      expect(top.slice(3, 41)).toBe(" Thinking · turning the question over ");
      expect(top.slice(-6)).toBe(" 3s ─╮");
      // The next phase carries on the same clock.
      signal.activity = toolActivity("plan");
      clock.advance(1_000);
      await renderOnce();
      expect(captureCharFrame().split("\n")[0]).toMatch(/^.{3} Drafting · a lesson plan .* 4s .{2}$/);
    } finally { renderer.destroy(); }
  });

  test("holds the clock only while something moves", async () => {
    const { signal, clock, motion, renderer, renderOnce, captureCharFrame } = await mount(true);
    try {
      signal.activity = THINKING;
      expect(clock.timers).toBe(1);
      signal.activity = { phase: "waiting", label: "Quiz ready", note: "^U opens it" };
      clock.advance(signalDuration("waiting")! + 50);
      expect(motion.activeTracks).toBe(0);
      expect(clock.timers).toBe(0);
      await renderOnce();
      expect(captureCharFrame()).toContain("Quiz ready · ^U opens it");
      signal.activity = null;
      await renderOnce();
      expect(captureCharFrame().split("\n")[0]).toBe(`╭${"─".repeat(58)}╮`);
    } finally { renderer.destroy(); }
  });

  test("without motion the frame holds still and only the seconds change", async () => {
    const { signal, clock, renderer, renderOnce, captureCharFrame } = await mount(false, { NO_COLOR: "1", KEATING_ASCII: "1" });
    try {
      signal.activity = THINKING;
      await renderOnce();
      const before = captureCharFrame();
      expect(before).toContain("+-- Thinking - turning the question over ");
      clock.advance(2_000);
      await renderOnce();
      expect(captureCharFrame()).toBe(before.replace(" 0s ", " 2s "));
      expect(clock.timers).toBe(1);
      signal.activity = null;
      expect(clock.timers).toBe(0);
    } finally { renderer.destroy(); }
  });

  test("lets go of the clock when it is destroyed mid-motion", async () => {
    const { signal, clock, renderer } = await mount(true);
    signal.activity = SPEAKING;
    expect(clock.timers).toBe(1);
    renderer.destroy();
    expect(clock.timers).toBe(0);
  });
});
