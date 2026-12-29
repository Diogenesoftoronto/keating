import { describe, expect, test } from "bun:test";

import { CELL_SAMPLES, encodeCells, type CellEncoding } from "../src/tui/brand/cells.js";
import {
  FILL_MS,
  GLINT_MS,
  TRACE_MS,
  TURN_MS,
  glintFrame,
  startupFrame,
  turnFrame,
  type LogoField,
} from "../src/tui/brand/logo-motion.js";
import { headerMark, logoEncoding, logoFrame, planArtwork, planLogo, planMark, planRaster, typesetWordmark, type LogoPlan } from "../src/tui/brand/logo.js";
import { createGrid, fitForms, rasterizeLogo } from "../src/tui/brand/raster.js";
import { logoArtwork, logoAspect } from "../src/tui/brand/shape.js";
import { faceLight, renderSolid } from "../src/tui/brand/solid.js";
import type { TerminalColorMode } from "../src/tui/design-contract.js";
import { LIGHT, frameLines, sameFrame, type Frame } from "../src/tui/motion/frame.js";

const ENCODINGS: readonly CellEncoding[] = ["braille", "quadrant", "half", "ascii"];
const COLOR_MODES: readonly TerminalColorMode[] = ["truecolor", "ansi256", "ansi16", "none"];

const ALPHABET: Readonly<Record<CellEncoding, RegExp>> = {
  braille: /^[ ⠁-⣿]*$/u,
  quadrant: /^[ ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█]*$/u,
  half: /^[ ▀▄█]*$/u,
  ascii: /^[ -~]*$/u,
};

const inked = (frame: Frame) => frame.glyphs.reduce((count, glyph) => count + (glyph === 32 ? 0 : 1), 0);
const totalLight = (frame: Frame) => frame.light.reduce((sum, light, index) => sum + (frame.glyphs[index] === 32 ? 0 : light), 0);

const field = (plan: LogoPlan, colorMode: TerminalColorMode = "truecolor"): LogoField => ({
  plan, width: plan.width + 8, height: plan.height + 4, colorMode,
});

describe("brand mark geometry", () => {
  test("every size inks the same share of the lockup, so no size drifts from the source shape", () => {
    const share = (width: number, height: number) => {
      const { forms } = rasterizeLogo("lockup", width, height);
      const { markForms } = logoArtwork("lockup");
      return {
        mark: forms.filter((form) => form > 0 && form <= markForms).length / forms.length,
        letters: forms.filter((form) => form > markForms).length / forms.length,
      };
    };
    const reference = share(1638, 872);
    for (const encoding of ENCODINGS) {
      const samples = CELL_SAMPLES[encoding];
      for (const cells of [48, 60, 72, 80]) {
        const rows = Math.round(cells / (logoAspect("lockup") * 2));
        const drawn = share(cells * samples.x, rows * samples.y);
        expect(Math.abs(drawn.mark - reference.mark)).toBeLessThan(0.04);
        expect(Math.abs(drawn.letters - reference.letters)).toBeLessThan(0.01);
      }
    }
  });

  test("at every size they are drawn the letters stand clear of each other and of the K, and the G stays open", () => {
    const plans = new Map<string, LogoPlan>();
    for (const encoding of ENCODINGS) {
      for (let width = 30; width <= 90; width += 1) {
        for (let height = 3; height <= 24; height += 1) {
          const plan = planLogo(width, height, encoding);
          if (plan.wordmark === "raster") plans.set(`${plan.kind} ${encoding} ${plan.width}x${plan.height}`, plan);
        }
      }
    }
    expect(plans.size).toBeGreaterThan(100);
    for (const [size, plan] of plans) {
      const raster = planRaster(plan);
      const { forms, markForms } = planArtwork(plan);
      const at = (x: number, y: number) => raster.forms[(y * raster.width) + x]!;
      const touches = (one: number, other: number) => one !== other && one > 0 && other > 0 && Math.max(one, other) > markForms;
      let touching = 0;
      const reach: number[] = [];
      for (let y = 0; y < raster.height; y += 1) {
        const inG: number[] = [];
        for (let x = 0; x < raster.width; x += 1) {
          if (at(x, y) === forms.length) inG.push(x);
          if (x + 1 < raster.width && touches(at(x, y), at(x + 1, y))) touching += 1;
          if (y + 1 < raster.height && touches(at(x, y), at(x, y + 1))) touching += 1;
        }
        if (inG.length > 0) reach.push(inG.at(-1)! - inG[0]!);
      }
      const columns = fitForms(planArtwork(plan), raster.width, raster.height).slice(markForms).flat(2).map(([x]) => x);
      expect({
        size,
        touching,
        clipped: Math.min(...columns) < 0 || Math.max(...columns) > raster.width,
        // Between its arms the G is little more than its own stem.
        open: Math.min(...reach) < Math.max(...reach) / 2,
      }).toEqual({ size, touching: 0, clipped: false, open: true });
    }
  });

  test("keeps the K's two forms and the seven letters apart", () => {
    const { forms, markForms } = logoArtwork("lockup");
    expect(markForms).toBe(2);
    expect(forms.slice(markForms).map((form) => form.id).join("")).toBe("KEATING");
    const present = new Set(rasterizeLogo("lockup", 160, 84).forms);
    expect([...present].sort((left, right) => left - right)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  test("leaves the K itself as paper between the two forms", () => {
    const raster = rasterizeLogo("lockup", 164, 87);
    const at = (x: number, y: number) => raster.forms[(Math.round(y / 10) * raster.width) + Math.round(x / 10)];
    // Stem, joint and the opening between the arms, in design units.
    expect(at(180, 440)).toBe(0);
    expect(at(380, 440)).toBe(0);
    expect(at(840, 418)).toBe(0);
    expect(at(480, 200)).toBe(1);
    expect(at(1400, 700)).toBe(2);
  });
});

describe("cell encodings", () => {
  test("draw with their own alphabet and nothing else", () => {
    for (const encoding of ENCODINGS) {
      for (const colorMode of COLOR_MODES) {
        // Plans whose letters are drawn, not typed, contain only the encoding's glyphs.
        for (const plan of [planMark(9, encoding), planLogo(80, 24, encoding)]) {
          if (typesetWordmark(plan)) continue;
          for (const line of frameLines(logoFrame(plan, colorMode))) expect(line).toMatch(ALPHABET[encoding]);
        }
      }
    }
  });

  test("place each sample in the right corner of its cell", () => {
    const corner = (encoding: CellEncoding, x: number, y: number) => {
      const samples = CELL_SAMPLES[encoding];
      const grid = createGrid(samples.x, samples.y);
      grid.data[(y * samples.x) + x] = LIGHT.rest;
      return String.fromCodePoint(encodeCells(grid, encoding).glyphs[0]!);
    };
    expect([corner("braille", 0, 0), corner("braille", 1, 0), corner("braille", 0, 3), corner("braille", 1, 3)]).toEqual(["⠁", "⠈", "⡀", "⢀"]);
    expect([corner("quadrant", 0, 0), corner("quadrant", 1, 0), corner("quadrant", 0, 1), corner("quadrant", 1, 1)]).toEqual(["▘", "▝", "▖", "▗"]);
    expect([corner("half", 0, 0), corner("half", 0, 1)]).toEqual(["▀", "▄"]);
    expect([corner("ascii", 0, 0), corner("ascii", 1, 0), corner("ascii", 0, 1), corner("ascii", 1, 1)]).toEqual(["`", "'", ".", "."]);
  });

  test("without colour, dim ink is drawn as fewer dots rather than as light nobody can see", () => {
    const grid = createGrid(16, 16);
    grid.data.fill(0.3);
    const dots = (tonal: boolean) => encodeCells(grid, "braille", tonal).glyphs
      .reduce((sum, glyph) => sum + (glyph === 32 ? 0 : (glyph - 0x2800).toString(2).replaceAll("0", "").length), 0);
    expect(dots(true)).toBe(256);
    expect(dots(false)).toBeGreaterThan(64);
    expect(dots(false)).toBeLessThan(160);
    grid.data.fill(LIGHT.rest);
    expect(dots(false)).toBe(256);
  });

  test("picks what the terminal can draw", () => {
    expect(logoEncoding("unicode", { TERM: "xterm-256color" })).toBe("braille");
    expect(logoEncoding("unicode", { TERM: "linux" })).toBe("half");
    expect(logoEncoding("unicode", { TERM: "xterm-256color", KEATING_LOGO_STYLE: "quadrant" })).toBe("quadrant");
    expect(logoEncoding("ascii", { KEATING_LOGO_STYLE: "braille" })).toBe("ascii");
  });
});

describe("logo plans", () => {
  test("step from lockup to letters to monogram to a line of type as room runs out", () => {
    expect(planLogo(100, 24, "braille")).toMatchObject({ kind: "lockup", width: 80, wordmark: "raster" });
    expect(planLogo(40, 10, "braille")).toMatchObject({ kind: "lockup", wordmark: "type" });
    expect(planLogo(70, 5, "braille")).toMatchObject({ kind: "wordmark" });
    expect(planLogo(16, 10, "braille")).toMatchObject({ kind: "mark" });
    expect(planLogo(30, 2, "braille")).toMatchObject({ kind: "label", height: 1 });
  });

  test("never leave the box they were given", () => {
    for (const encoding of ENCODINGS) {
      for (let width = 0; width <= 130; width += 7) {
        for (let height = 0; height <= 40; height += 3) {
          const plan = planLogo(width, height, encoding);
          expect(plan.width).toBeLessThanOrEqual(width);
          expect(plan.height).toBeLessThanOrEqual(Math.max(1, height));
          const type = typesetWordmark(plan);
          if (type) {
            expect(type.x).toBeGreaterThanOrEqual(0);
            expect(type.x + type.text.length).toBeLessThanOrEqual(plan.width);
          }
        }
      }
    }
  });

  test("the header mark is a K in one row", () => {
    expect(headerMark("unicode")).toBe("⡇⢎");
    expect(headerMark("ascii")).toBe("K");
  });
});

describe("startup sequence", () => {
  const plans = [planLogo(80, 22, "braille"), planLogo(40, 10, "braille"), planLogo(80, 22, "ascii"), planLogo(70, 5, "braille"), planLogo(16, 9, "braille"), planLogo(20, 1, "braille")];

  test("holds an outline while the tutor starts, then fills it in and rests on the mark", () => {
    for (const plan of plans) {
      const stage = field(plan);
      const rest = logoFrame(plan, "truecolor", stage.width, stage.height);
      const traced = startupFrame(stage, TRACE_MS, null);
      const waiting = startupFrame(stage, TRACE_MS + 4_000, null);
      expect(inked(waiting)).toBe(inked(traced));
      if (plan.kind !== "label") {
        expect(totalLight(waiting)).toBeLessThan(totalLight(rest) * 0.8);
        // The beam is still running round the outline, so a slow start never looks frozen.
        expect(sameFrame(waiting, startupFrame(stage, TRACE_MS + 4_120, null))).toBe(false);
      }
      expect(sameFrame(startupFrame(stage, TRACE_MS + FILL_MS, FILL_MS), rest)).toBe(true);
    }
  });

  test("starts from an empty screen and never inks outside the resting mark's box", () => {
    for (const plan of plans) {
      const stage = field(plan);
      if (plan.kind !== "label") expect(inked(startupFrame(stage, 0, null))).toBe(0);
      for (let elapsed = 0; elapsed <= TRACE_MS + FILL_MS; elapsed += 90) {
        const frame = startupFrame(stage, elapsed, elapsed < TRACE_MS ? null : elapsed - TRACE_MS);
        const lines = frameLines(frame);
        for (const [row, line] of lines.entries()) {
          if (row < 2 || row >= 2 + plan.height) expect(line.trim()).toBe("");
          expect(line.slice(0, 4).trim()).toBe("");
          expect(line.slice(4 + plan.width).trim()).toBe("");
        }
      }
    }
  });

  test("reveals more of the mark with every stroke", () => {
    const stage = field(plans[0]!);
    const light = [100, 250, 400, 550].map((filling) => totalLight(startupFrame(stage, TRACE_MS + filling, filling)));
    expect([...light].sort((left, right) => left - right)).toEqual(light);
  });
});

describe("the mark as a solid", () => {
  test("square-on it inks exactly the samples of the flat mark, so a turn settles without a seam", () => {
    const raster = rasterizeLogo("mark", 48, 48);
    const solid = renderSolid("mark", 48, 48, { yaw: 0 });
    expect(Array.from(solid.data, (light) => light > 0)).toEqual(Array.from(raster.forms, (form) => form > 0));
    expect(new Set(solid.data)).toEqual(new Set([0, LIGHT.rest]));
  });

  test("shows walls dimmer than the face, and narrows as it turns", () => {
    const span = (yaw: number) => {
      const { data, width, height } = renderSolid("lockup", 140, 76, { yaw });
      const columns = Array.from({ length: width }, (_, x) => Array.from({ length: height }, (_, y) => data[(y * width) + x]!).some((light) => light > 0));
      return columns.lastIndexOf(true) - columns.indexOf(true);
    };
    expect(span(-1.3)).toBeLessThan(span(-0.7));
    expect(span(-0.7)).toBeLessThan(span(-0.2));
    const lights = Array.from(renderSolid("lockup", 140, 76, { yaw: -0.8 }).data).filter((light) => light > 0);
    const face = Math.fround(faceLight(-0.8));
    expect(lights).toContain(face);
    expect(Math.min(...lights)).toBeLessThan(face * 0.7);
  });

  test("one turn starts and ends on the resting mark", () => {
    for (const plan of [planLogo(80, 22, "braille"), planLogo(80, 22, "ascii"), planMark(6, "braille")]) {
      const stage = field(plan);
      const rest = logoFrame(plan, "truecolor", stage.width, stage.height);
      expect(frameLines(turnFrame(stage, 0))).toEqual(frameLines(rest));
      expect(sameFrame(turnFrame(stage, TURN_MS), rest)).toBe(true);
      expect(sameFrame(turnFrame(stage, TURN_MS / 2), rest)).toBe(false);
    }
  });
});

test("a glint changes the light on the mark and nothing else", () => {
  const stage = field(planLogo(80, 22, "braille"));
  const rest = logoFrame(stage.plan, "truecolor", stage.width, stage.height);
  const crossing = glintFrame(stage, GLINT_MS / 2);
  expect(frameLines(crossing)).toEqual(frameLines(rest));
  expect(totalLight(crossing)).toBeGreaterThan(totalLight(rest));
  expect(sameFrame(glintFrame(stage, GLINT_MS), rest)).toBe(true);
});
