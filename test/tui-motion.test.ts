import { describe, expect, test } from "bun:test";
import { RGBA, TextAttributes, TextRenderable, type OptimizedBuffer } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

import { decay, easeInOut, easeOut, speckle, stage } from "../src/tui/motion/curve.js";
import { FrameCanvas, LIGHT, frameLight, frameLines, sameFrame } from "../src/tui/motion/frame.js";
import { FrameRenderable, LayerRenderable, createFramePainter } from "../src/tui/motion/paint.js";
import { motionAllowed } from "../src/tui/motion/policy.js";
import { FRAME_MS, MotionScheduler } from "../src/tui/motion/scheduler.js";
import { createTuiPresentationProfile } from "../src/tui/terminal-profile.js";
import { HandClock } from "./tui-hand-clock.js";

describe("motion scheduler", () => {
  test("plays from the first frame to the last, then holds no timer", () => {
    const clock = new HandClock();
    const motion = new MotionScheduler({ moving: true, clock });
    const seen: number[] = [];
    let done = 0;
    motion.play({ duration: 200, draw: (elapsed) => seen.push(elapsed), done: () => { done += 1; } });
    expect(seen).toEqual([0]);
    expect(clock.timers).toBe(1);
    clock.advance(1_000);
    expect(seen.at(-1)).toBe(200);
    expect(seen.length).toBeLessThanOrEqual(Math.ceil(200 / FRAME_MS) + 1);
    expect(done).toBe(1);
    expect(motion.activeTracks).toBe(0);
    expect(clock.timers).toBe(0);
  });

  test("shares one timer between tracks and honours a slower rate", () => {
    const clock = new HandClock();
    const motion = new MotionScheduler({ moving: true, clock });
    let fast = 0;
    let slow = 0;
    const first = motion.play({ draw: () => { fast += 1; } });
    const second = motion.play({ every: 500, draw: () => { slow += 1; } });
    expect(clock.timers).toBe(1);
    clock.advance(1_000);
    expect(fast).toBeGreaterThan(25);
    expect(fast).toBeLessThanOrEqual(1 + (1_000 / FRAME_MS));
    expect(slow).toBe(3);
    first.stop();
    expect(clock.timers).toBe(1);
    second.stop();
    expect(clock.timers).toBe(0);
    expect(first.active).toBe(false);
  });

  test("stop leaves the picture alone; finish draws the ending once", () => {
    const clock = new HandClock();
    const motion = new MotionScheduler({ moving: true, clock });
    const seen: string[] = [];
    const stopped = motion.play({ duration: 300, draw: (elapsed) => seen.push(`a${elapsed}`), done: () => seen.push("a!") });
    stopped.stop();
    const finished = motion.play({ duration: 300, draw: (elapsed) => seen.push(`b${elapsed}`), done: () => seen.push("b!") });
    finished.finish();
    finished.finish();
    clock.advance(1_000);
    expect(seen).toEqual(["a0", "b0", "b300", "b!"]);
  });

  test("a track may start the next one as it ends", () => {
    const clock = new HandClock();
    const motion = new MotionScheduler({ moving: true, clock });
    const order: string[] = [];
    motion.play({ duration: 100, draw() {}, done: () => {
      order.push("first");
      motion.play({ duration: 100, draw() {}, done: () => { order.push("second"); } });
    } });
    clock.advance(1_000);
    expect(order).toEqual(["first", "second"]);
    expect(clock.timers).toBe(0);
  });

  test("with motion off, shows the last frame at once and never sets a timer", () => {
    const clock = new HandClock();
    const motion = new MotionScheduler({ moving: false, clock });
    const seen: number[] = [];
    let done = 0;
    let later = 0;
    motion.play({ duration: 400, draw: (elapsed) => seen.push(elapsed), done: () => { done += 1; } });
    motion.play({ draw: (elapsed) => seen.push(elapsed) });
    motion.after(100, () => { later += 1; });
    expect(seen).toEqual([400, 0]);
    expect(done).toBe(1);
    expect(clock.timers).toBe(0);
    clock.advance(1_000);
    expect(later).toBe(0);
    // A clock face is information, not decoration.
    let ticks = 0;
    const elapsed = motion.play({ every: 1_000, informs: true, draw: () => { ticks += 1; } });
    clock.advance(3_000);
    expect(ticks).toBe(4);
    elapsed.stop();
    expect(clock.timers).toBe(0);
  });

  test("destroy drops every track and takes nothing new", () => {
    const clock = new HandClock();
    const motion = new MotionScheduler({ moving: true, clock });
    let draws = 0;
    motion.play({ draw: () => { draws += 1; } });
    motion.destroy();
    expect(motion.play({ draw: () => { draws += 1; }, informs: true }).active).toBe(false);
    clock.advance(1_000);
    expect(draws).toBe(1);
    expect(clock.timers).toBe(0);
  });
});

describe("motion policy", () => {
  test("honours the learner's switches and stays still where nobody is watching", () => {
    const env = { TERM: "xterm-256color" };
    expect(motionAllowed(env, true)).toBe(true);
    expect(motionAllowed(env, false)).toBe(false);
    for (const off of [{ KEATING_NO_MOTION: "1" }, { REDUCE_MOTION: "true" }, { CI: "true" }, { TERM: "dumb" }]) {
      expect(motionAllowed({ ...env, ...off }, true)).toBe(false);
    }
    expect(motionAllowed({ ...env, KEATING_NO_MOTION: "0", REDUCE_MOTION: "false", CI: "" }, true)).toBe(true);
  });
});

describe("curves", () => {
  test("stay inside their range and meet at both ends", () => {
    for (const curve of [easeOut, easeInOut]) {
      expect([curve(-1), curve(0), curve(1), curve(2)]).toEqual([0, 0, 1, 1]);
      expect(curve(0.4)).toBeLessThan(curve(0.6));
    }
    expect([stage(50, 100, 100), stage(150, 100, 100), stage(900, 100, 100), stage(100, 100, 0)]).toEqual([0, 0.5, 1, 1]);
    expect([decay(-1, 50), decay(0, 50), decay(50, 50)]).toEqual([0, 1, 0.5]);
  });

  test("noise repeats for the same cell and spreads over the range", () => {
    expect(speckle(3, 4, 5)).toBe(speckle(3, 4, 5));
    const values = Array.from({ length: 400 }, (_, index) => speckle(index % 20, Math.floor(index / 20)));
    expect(Math.min(...values)).toBeLessThan(0.05);
    expect(Math.max(...values)).toBeGreaterThan(0.95);
    expect(values.reduce((sum, value) => sum + value) / values.length).toBeCloseTo(0.5, 1);
  });
});

describe("frames", () => {
  test("drop writes outside their edges and read back as text", () => {
    const canvas = new FrameCanvas(6, 2);
    canvas.text(-1, 0, "abc");
    canvas.text(4, 1, "xyz", LIGHT.dim, "muted", true);
    canvas.set(2, 9, "!");
    expect(frameLines(canvas)).toEqual(["bc    ", "    xy"]);
    expect(frameLight(canvas, 0, 0)).toBeCloseTo(LIGHT.rest, 2);
    expect(frameLight(canvas, 3, 0)).toBe(0);
    const same = new FrameCanvas(6, 2);
    same.text(-1, 0, "abc");
    expect(sameFrame(canvas, same)).toBe(false);
    same.text(4, 1, "xyz", LIGHT.dim, "muted", true);
    expect(sameFrame(canvas, same)).toBe(true);
  });
});

describe("painting", () => {
  const profile = (env: Record<string, string>) => createTuiPresentationProfile({ LANG: "en_US.UTF-8", ...env });

  test("runs from the page through the ink to a hotter ink, the right way round for each theme", () => {
    const luminance = (color: RGBA) => (0.2126 * color.r) + (0.7152 * color.g) + (0.0722 * color.b);
    for (const [theme, direction] of [["dark", 1], ["light", -1]] as const) {
      const painter = createFramePainter(profile({ COLORTERM: "truecolor", KEATING_THEME: theme }));
      const steps = [0, LIGHT.ghost, LIGHT.dim, LIGHT.rest, LIGHT.hot].map((light) => luminance(painter.ink("accent", light).color) * direction);
      expect([...steps].sort((left, right) => left - right)).toEqual(steps);
    }
  });

  test("falls back to palette indexes, then to weight alone", () => {
    const indexed = createFramePainter(profile({ TERM: "xterm-256color" }));
    expect(indexed.ink("accent", LIGHT.dim).color.slot).not.toBe(indexed.ink("accent", LIGHT.hot).color.slot);
    const sixteen = createFramePainter(profile({ TERM: "xterm" }));
    expect(sixteen.ink("danger", LIGHT.dim).attributes).toBe(TextAttributes.DIM);
    expect(sixteen.ink("danger", LIGHT.hot).attributes).toBe(TextAttributes.BOLD);
    const plain = createFramePainter(profile({ TERM: "xterm-256color", NO_COLOR: "1" }));
    expect(plain.ink("accent", LIGHT.rest).color.equals(RGBA.defaultForeground())).toBe(true);
    expect(plain.ink("accent", LIGHT.hot).attributes).toBe(TextAttributes.BOLD);
  });

  test("a picture that stays behind the words keeps a cell clear of them", async () => {
    const setup = await createTestRenderer({ width: 20, height: 2 });
    try {
      const painter = createFramePainter(profile({ COLORTERM: "truecolor" }));
      const dots = new FrameCanvas(20, 2);
      for (const row of [0, 1]) dots.text(0, row, "*".repeat(20));
      class Layer extends LayerRenderable {
        protected override renderSelf(buffer: OptimizedBuffer): void {
          painter.paint(buffer, dots, this.x, this.y, (column) => column < 10);
        }
      }
      setup.renderer.root.add(new TextRenderable(setup.renderer, { content: "   word   word" }));
      setup.renderer.root.add(new Layer(setup.renderer, { position: "absolute", left: 0, top: 0, width: 20, height: 2 }));
      await setup.renderOnce();
      const [first, second] = setup.captureCharFrame().split("\n");
      // From the eleventh column on it is told to stand in front.
      expect(first).toBe("** word * **********");
      expect(second).toBe("*".repeat(20));
    } finally {
      setup.renderer.destroy();
    }
  });

  test("the veil takes the page towards its ground, further in the middle of a spot and less around it", async () => {
    const setup = await createTestRenderer({ width: 60, height: 12 });
    try {
      const dark = profile({ COLORTERM: "truecolor", KEATING_THEME: "dark" });
      const painter = createFramePainter(dark);
      const ground = RGBA.fromHex(dark.palette.surface as string);
      class Veil extends LayerRenderable {
        spot = false;
        protected override renderSelf(buffer: OptimizedBuffer): void {
          painter.veil!(buffer, 0.5, this.spot ? { x: 25, y: 5, width: 10, height: 2, amount: 1 } : undefined);
        }
      }
      setup.renderer.root.add(new TextRenderable(setup.renderer, { content: Array(12).fill("#".repeat(60)).join("\n"), fg: "#ffffff" }));
      const veil = new Veil(setup.renderer, { position: "absolute", left: 0, top: 0, width: 60, height: 12 });
      setup.renderer.root.add(veil);
      const greens = async () => {
        await setup.renderOnce();
        const { fg } = setup.renderer.currentRenderBuffer.buffers;
        return (x: number, y: number) => fg[(((y * 60) + x) * 4) + 1]!;
      };
      const even = await greens();
      const half = 255 * ((1 + ground.g) / 2);
      expect(Math.abs(even(0, 0) - half)).toBeLessThanOrEqual(2);
      expect(even(30, 5)).toBe(even(0, 0));
      veil.spot = true;
      veil.requestRender();
      const spotted = await greens();
      expect(Math.abs(spotted(30, 5) - (255 * ground.g))).toBeLessThanOrEqual(2);
      expect(Math.abs(spotted(0, 0) - half)).toBeLessThanOrEqual(2);
      const across = [30, 22, 19, 16].map((x) => spotted(x, 5));
      expect([...across].sort((left, right) => left - right)).toEqual(across);
      expect(new Set(across).size).toBe(across.length);
    } finally {
      setup.renderer.destroy();
    }
    // Colours that belong to the terminal cannot be mixed.
    const own: Record<string, string>[] = [{ TERM: "xterm-256color" }, { TERM: "xterm" }, { TERM: "xterm-256color", NO_COLOR: "1" }];
    for (const env of own) {
      expect(createFramePainter(profile(env)).veil).toBeNull();
    }
  });

  test("the veil leaves the ground alone and takes the hue of an accent before its strength", async () => {
    for (const theme of ["dark", "light"]) {
      const setup = await createTestRenderer({ width: 4, height: 1 });
      try {
        const { palette, ...rest } = profile({ COLORTERM: "truecolor", KEATING_THEME: theme });
        const painter = createFramePainter({ palette, ...rest });
        class Veil extends LayerRenderable {
          protected override renderSelf(buffer: OptimizedBuffer): void {
            painter.veil!(buffer, 0.6);
          }
        }
        setup.renderer.root.add(new TextRenderable(setup.renderer, { content: "####", fg: palette.accent as string, bg: palette.surface as string }));
        setup.renderer.root.add(new Veil(setup.renderer, { position: "absolute", left: 0, top: 0, width: 4, height: 1 }));
        await setup.renderOnce();
        const { fg, bg } = setup.renderer.currentRenderBuffer.buffers;
        const [ground, accent] = [palette.surface, palette.accent].map((hex) => RGBA.fromHex(hex as string).toInts());
        const from = [0, 1, 2].map((channel) => accent![channel]! - ground![channel]!);
        const veiled = [0, 1, 2].map((channel) => fg[channel]! - ground![channel]!);
        const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
        const size = (values: number[]) => Math.hypot(...values);
        for (const channel of [0, 1, 2]) expect(Math.abs(bg[channel]! - ground![channel]!)).toBeLessThanOrEqual(1);
        expect(size(veiled) / size(from)).toBeWithin(0.2, 0.45);
        expect(spread(veiled) / spread(from)).toBeLessThan(0.2);
      } finally {
        setup.renderer.destroy();
      }
    }
  });

  test("puts a frame on screen, leaves its empty cells to what is underneath, and clips to its box", async () => {
    const setup = await createTestRenderer({ width: 20, height: 4 });
    try {
      const painter = createFramePainter(profile({ COLORTERM: "truecolor" }));
      const canvas = new FrameCanvas(8, 2);
      canvas.text(0, 0, "K");
      canvas.text(4, 1, "tune");
      const view = new FrameRenderable(setup.renderer, { id: "frame", painter, frame: canvas, position: "absolute", left: 2, top: 1 });
      setup.renderer.root.add(view);
      await setup.renderOnce();
      expect(setup.captureCharFrame().split("\n").slice(0, 4).map((line) => line.trimEnd())).toEqual(["", "  K", "      tune", ""]);
      const wide = new FrameCanvas(30, 6);
      for (let row = 0; row < 6; row += 1) wide.text(0, row, "#".repeat(30));
      view.frame = wide;
      await setup.renderOnce();
      expect(setup.captureCharFrame().split("\n")[1]!.trimEnd()).toBe(`  ${"#".repeat(18)}`);
    } finally {
      setup.renderer.destroy();
    }
  });
});
