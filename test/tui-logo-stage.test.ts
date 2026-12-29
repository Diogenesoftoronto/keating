import { afterEach, describe, expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";

import { FILL_MS, GLINT_MS, TRACE_MS, TURN_MS } from "../src/tui/brand/logo-motion.js";
import { logoFrame, planLogo } from "../src/tui/brand/logo.js";
import { LogoStage } from "../src/tui/brand/logo-stage.js";
import { frameLines, sameFrame } from "../src/tui/motion/frame.js";
import { FrameRenderable, createFramePainter } from "../src/tui/motion/paint.js";
import { MotionScheduler } from "../src/tui/motion/scheduler.js";
import { createTuiPresentationProfile } from "../src/tui/terminal-profile.js";
import { HandClock } from "./tui-hand-clock.js";

const PLAN = planLogo(70, 10, "braille")!;
const REST_MS = 9_000;

let destroy: (() => void) | undefined;
afterEach(() => { destroy?.(); destroy = undefined; });

async function mount(moving = true) {
  const { renderer } = await createTestRenderer({ width: 80, height: 24 });
  destroy = () => renderer.destroy();
  const clock = new HandClock();
  const motion = new MotionScheduler({ moving, clock });
  const painter = createFramePainter(createTuiPresentationProfile({ TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "C.UTF-8" }));
  const view = new FrameRenderable(renderer, { painter });
  const stage = new LogoStage(view, motion, PLAN, "truecolor");
  const resting = () => sameFrame(view.frame, logoFrame(PLAN, "truecolor", view.frame.width, view.frame.height));
  let opened = false;
  const open = () => {
    stage.open();
    void stage.opened().then(() => { opened = true; });
  };
  return { clock, motion, view, stage, resting, open, opened: async () => { await Promise.resolve(); await Promise.resolve(); return opened; } };
}

describe("logo stage", () => {
  test("the opening traces the outline until the tutor is up, then fills it in and rests", async () => {
    const { clock, stage, view, resting, open, opened } = await mount();
    open();
    expect(frameLines(view.frame).join("").trim()).toBe("");
    clock.advance(TRACE_MS * 3);
    // However long the tutor takes, something is still going on.
    const before = view.frame;
    clock.advance(200);
    expect(sameFrame(view.frame, before)).toBe(false);
    expect(await opened()).toBe(false);
    stage.ready();
    clock.advance(FILL_MS / 2);
    expect(resting()).toBe(false);
    expect(await opened()).toBe(false);
    clock.advance(FILL_MS);
    expect(resting()).toBe(true);
    expect(await opened()).toBe(true);
  });

  test("a tutor that is up at once does not cut the outline short; a learner who types does", async () => {
    const quick = await mount();
    quick.open();
    quick.stage.ready();
    quick.clock.advance(TRACE_MS - 100);
    expect(quick.resting()).toBe(false);
    quick.clock.advance(FILL_MS + 200);
    expect(quick.resting()).toBe(true);
    destroy?.();

    const hurried = await mount();
    hurried.open();
    hurried.clock.advance(300);
    hurried.stage.hurry();
    hurried.clock.advance(300);
    // Nothing to fill in yet: the outline goes on, and shows that the tutor is not up.
    expect(await hurried.opened()).toBe(false);
    hurried.stage.ready();
    hurried.clock.advance(TRACE_MS);
    expect(hurried.resting()).toBe(true);
    expect(await hurried.opened()).toBe(true);
  });

  test("a process that is held up delays the opening instead of skipping it", async () => {
    const { stage, view } = await mount();
    let time = 0;
    let run: (() => void) | null = null;
    // A clock that fires one timer late by as much as the test likes.
    const motion = new MotionScheduler({ moving: true, clock: { now: () => time, setTimeout: (next) => { run = next; return 1; }, clearTimeout: () => { run = null; } } });
    const held = new LogoStage(view, motion, PLAN, "truecolor");
    held.open();
    const tick = (ms: number) => { time += ms; const next = run!; run = null; next(); };
    tick(33);
    const early = view.frame;
    tick(5_000);
    held.ready();
    const lit = (frame: typeof early) => frameLines(frame).join("").replaceAll(" ", "").length;
    // Five seconds went by; the picture moved on by a couple of frames.
    expect(lit(view.frame)).toBeGreaterThanOrEqual(lit(early));
    expect(lit(view.frame)).toBeLessThan(lit(logoFrame(PLAN, "truecolor", view.frame.width, view.frame.height)) * 0.8);
    held.destroy();
    stage.destroy();
  });

  test("while somebody is there it stirs now and then, and turns every so often", async () => {
    const { clock, stage, resting } = await mount();
    stage.stir();
    const performed: number[] = [];
    for (let round = 0; round < 4; round += 1) {
      expect(resting()).toBe(true);
      clock.advance(REST_MS + 100);
      expect(resting()).toBe(false);
      let took = 100;
      while (!resting() && took < 10_000) { clock.advance(50); took += 50; }
      performed.push(took);
    }
    for (const [index, took] of performed.entries()) {
      const length = index === 3 ? TURN_MS : GLINT_MS;
      expect(Math.abs(took - length)).toBeLessThan(200);
    }
  });

  test("with nobody at the keyboard it holds still and holds no timer", async () => {
    const { clock, stage, resting } = await mount();
    stage.stir();
    clock.advance((REST_MS + TURN_MS) * 14);
    expect(resting()).toBe(true);
    expect(clock.timers).toBe(0);
    stage.stir();
    expect(clock.timers).toBe(1);
  });

  test("covered or in a window nobody looks at, it stops where it rests", async () => {
    const { clock, stage, resting } = await mount();
    stage.turn();
    clock.advance(TURN_MS / 3);
    expect(resting()).toBe(false);
    stage.watched = false;
    expect(resting()).toBe(true);
    expect(clock.timers).toBe(0);
    stage.turn();
    expect(resting()).toBe(true);
    stage.watched = true;
    expect(clock.timers).toBe(1);
  });

  test("a resize redraws the same moment in the new box", async () => {
    const { clock, stage, view } = await mount();
    stage.turn();
    clock.advance(TURN_MS / 3);
    const plan = planLogo(78, 14, "braille")!;
    expect(plan.kind).toBe("lockup");
    stage.fit(plan, 80, 18);
    expect([view.frame.width, view.frame.height]).toEqual([80, 18]);
    const rest = logoFrame(plan, "truecolor", 80, 18);
    expect(sameFrame(view.frame, rest)).toBe(false);
    clock.advance(TURN_MS);
    expect(sameFrame(view.frame, rest)).toBe(true);
  });

  test("letters by themselves catch the light where the mark would turn", async () => {
    const { clock, stage, view } = await mount();
    const plan = planLogo(50, 6, "braille")!;
    expect(plan.kind).toBe("wordmark");
    stage.fit(plan, 60, 8);
    const rest = logoFrame(plan, "truecolor", 60, 8);
    stage.turn();
    clock.advance(GLINT_MS / 2);
    expect(sameFrame(view.frame, rest)).toBe(false);
    expect(frameLines(view.frame)).toEqual(frameLines(rest));
    clock.advance(GLINT_MS);
    expect(sameFrame(view.frame, rest)).toBe(true);
  });

  test("with motion off the mark is there from the first frame and nothing ever runs", async () => {
    const { clock, stage, resting, open, opened } = await mount(false);
    open();
    expect(resting()).toBe(true);
    expect(await opened()).toBe(true);
    stage.turn();
    stage.stir();
    expect(resting()).toBe(true);
    expect(clock.timers).toBe(0);
  });
});
