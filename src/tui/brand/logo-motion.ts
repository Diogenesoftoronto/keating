/**
 * The mark in motion. Each function returns the picture `elapsed` milliseconds
 * into one sequence and ends on the frame `logoFrame` rests on, so sequences
 * can follow one another without a jump.
 *
 * startup: a beam traces the outline, and keeps running round it for as long
 *          as the tutor takes to start; when it is ready the forms are hatched
 *          in and the letters catch the light.
 * glint:   a band of light crosses the resting mark.
 * turn:    the mark makes one whole turn as a solid and stops square-on.
 */
import type { TerminalColorMode } from "../design-contract.js";
import { clamp01, decay, easeInOut, lerp, stage } from "../motion/curve.js";
import { FrameCanvas, LIGHT, type Frame } from "../motion/frame.js";
import { CELL_SAMPLES } from "./cells.js";
import {
  RESTING_SPILL, drawLight, drawType, lightLogo, logoFrame, planArtwork, planRaster, restingLight, type LogoPlan,
} from "./logo.js";
import { createGrid, fitContours, type SampleGrid } from "./raster.js";
import type { Contour } from "./shape.js";
import { renderSolid } from "./solid.js";

/** A plan, and the box of cells it is centred in. */
export interface LogoField {
  readonly plan: LogoPlan;
  readonly width: number;
  readonly height: number;
  readonly colorMode: TerminalColorMode;
}

const originX = ({ plan, width }: LogoField) => Math.floor((width - plan.width) / 2);
const originY = ({ plan, height }: LogoField) => Math.floor((height - plan.height) / 2);

/** How a band of light leans as it crosses the mark, in columns of samples per row. */
const GLINT_LEAN = 0.6;
/** Half-width of the band as a fraction of the mark. */
const GLINT_WIDTH = 0.07;

/** Light a glint adds at sample (`x`, `y`) when it has crossed `progress` of the mark. */
function glintAt(x: number, y: number, width: number, height: number, progress: number): number {
  if (progress <= 0 || progress >= 1) return 0;
  const centre = lerp(-0.3, 1.3, progress) * width;
  const lean = x + ((y - (height / 2)) * GLINT_LEAN);
  return Math.exp(-(((lean - centre) / (width * GLINT_WIDTH)) ** 2));
}

// --- startup ----------------------------------------------------------------

/** The outline is complete this long after the first frame. */
export const TRACE_MS = 820;
/** Hatching, letters and glint together. */
export const FILL_MS = 1_080;
const HATCH_MS = 520;
/** Lag between neighbouring hatch strokes, as if a hand returned for each. */
const HATCH_STAGGER_MS = 150;
const LETTERS_AT = 560;
const LETTER_STEP_MS = 46;
/** Light of an outline once the beam has passed. */
const OUTLINE = 0.5;
/** Samples the beam covers per second while it waits, and how far back its tail halves. */
const PATROL_SPEED = 190;
const TAIL = 11;

interface TracedPath {
  /** Samples along the path, half a sample apart, as grid indexes; -1 where it leaves the grid. */
  readonly cells: Int32Array;
}

function tracePath(contour: Contour, width: number, height: number): TracedPath {
  const cells: number[] = [];
  // The outer edges of the artwork lie exactly on the grid's boundary: pull them inside.
  const inside = (value: number, size: number) => (
    Math.floor(value > -0.5 && value < size + 0.5 ? Math.max(0, Math.min(size - 1, value)) : value)
  );
  contour.forEach(([x, y], index) => {
    const [nextX, nextY] = contour[(index + 1) % contour.length]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(nextX - x, nextY - y) * 2));
    for (let step = 0; step < steps; step += 1) {
      const column = inside(lerp(x, nextX, step / steps), width);
      const row = inside(lerp(y, nextY, step / steps), height);
      cells.push(column < 0 || row < 0 || column >= width || row >= height ? -1 : (row * width) + column);
    }
  });
  return { cells: Int32Array.from(cells) };
}

const pathCache = new Map<string, readonly TracedPath[]>();

/** Outlines of the forms a beam traces: the K's, or the letters' where they stand alone. */
function outlinePaths(plan: LogoPlan, width: number, height: number): readonly TracedPath[] {
  const key = `${plan.kind}:${width}x${height}`;
  const cached = pathCache.get(key);
  if (cached) return cached;
  const { forms, markForms, bounds } = planArtwork(plan);
  const paths = (markForms > 0 ? forms.slice(0, markForms) : forms)
    .flatMap((shape) => fitContours(shape, bounds, width, height))
    .map((contour) => tracePath(contour, width, height));
  pathCache.clear();
  pathCache.set(key, paths);
  return paths;
}

/** Lay the outlines down as far as the beam has come, brightest at its head. */
function traceOutlines(grid: SampleGrid, plan: LogoPlan, elapsed: number, fade: number): void {
  if (fade <= 0) return;
  const drawn = easeInOut(stage(elapsed, 0, TRACE_MS));
  const patrolling = elapsed > TRACE_MS;
  for (const { cells } of outlinePaths(plan, grid.width, grid.height)) {
    const head = patrolling
      ? Math.round(((elapsed - TRACE_MS) / 1_000) * PATROL_SPEED * 2) % cells.length
      : Math.round(drawn * cells.length);
    for (let step = 0; step < (patrolling ? cells.length : head); step += 1) {
      const cell = cells[step]!;
      if (cell < 0) continue;
      const behind = (head - step + cells.length) % cells.length;
      const light = Math.max(OUTLINE, LIGHT.hot * decay(behind / 2, TAIL)) * fade;
      grid.data[cell] = Math.max(grid.data[cell]!, light);
    }
  }
}

/**
 * The startup sequence. `filling` is how long ago the tutor became ready, or
 * null while it is still starting; the outline is always finished first, so
 * callers pass time since the later of the two.
 */
export function startupFrame(field: LogoField, elapsed: number, filling: number | null): Frame {
  const { plan, width, height, colorMode } = field;
  if (filling !== null && filling >= FILL_MS) return logoFrame(plan, colorMode, width, height);
  const canvas = new FrameCanvas(width, height);
  const fill = filling ?? -1;
  const letterLight = (letter: number, rest: number) => {
    const since = fill - LETTERS_AT - (letter * LETTER_STEP_MS);
    return since < 0 ? 0 : lerp(rest, LIGHT.hot, decay(since, 110));
  };
  if (plan.kind !== "label") {
    const { markForms } = planArtwork(plan);
    const raster = planRaster(plan);
    const span = raster.width + raster.height;
    const strokes = CELL_SAMPLES[plan.encoding].x * 3;
    const glint = easeInOut(stage(fill, LETTERS_AT - 60, FILL_MS - LETTERS_AT));
    const grid = fill < 0 ? createGrid(raster.width, raster.height) : lightLogo(plan, (x, y, form) => {
      const rest = restingLight(y, raster.height, colorMode);
      if (form > markForms && markForms > 0) return letterLight(form - markForms - 1, rest);
      const stroke = ((x + y) % strokes) / strokes;
      const since = fill - (((x + (y * 0.9)) / span) * HATCH_MS) - (stroke * HATCH_STAGGER_MS);
      if (since < 0) return 0;
      const struck = lerp(rest, LIGHT.hot, decay(since, 90) * 0.8);
      return lerp(struck, LIGHT.hot, glintAt(x, y, raster.width, raster.height, glint) * 0.8);
    });
    traceOutlines(grid, plan, elapsed, 1 - stage(fill, HATCH_MS, 220));
    drawLight(canvas, grid, plan.encoding, colorMode, originX(field), originY(field), lerp(0.9, RESTING_SPILL, stage(fill, 200, 800)));
  }
  // A label has no outline to wait on: its letters stand in for one, dimly.
  drawType(canvas, plan, originX(field), originY(field), (letter) => (
    Math.max(letterLight(letter, LIGHT.bright), plan.kind === "label" && fill < LETTERS_AT + (letter * LETTER_STEP_MS) ? OUTLINE : 0)
  ));
  return canvas;
}

// --- resting mark -----------------------------------------------------------

export const GLINT_MS = 1_100;

export function glintFrame(field: LogoField, elapsed: number): Frame {
  const { plan, width, height, colorMode } = field;
  if (elapsed >= GLINT_MS || plan.kind === "label") return logoFrame(plan, colorMode, width, height);
  const canvas = new FrameCanvas(width, height);
  const raster = planRaster(plan);
  const progress = easeInOut(elapsed / GLINT_MS);
  const grid = lightLogo(plan, (x, y) => (
    lerp(restingLight(y, raster.height, colorMode), LIGHT.hot, glintAt(x, y, raster.width, raster.height, progress) * 0.9)
  ));
  drawLight(canvas, grid, plan.encoding, colorMode, originX(field), originY(field), RESTING_SPILL);
  drawType(canvas, plan, originX(field), originY(field), () => LIGHT.bright);
  return canvas;
}

export const TURN_MS = 1_700;
/** The turn itself; the rest of the sequence is the letters coming back. */
const SPIN_MS = 1_300;

/**
 * One whole turn about the upright, decelerating like a flywheel. `from` is
 * the yaw it starts at, in radians; the default is a full circle away.
 */
export function turnFrame(field: LogoField, elapsed: number, from = -Math.PI * 2): Frame {
  const { plan, width, height, colorMode } = field;
  if (elapsed >= TURN_MS || plan.kind === "label" || plan.kind === "wordmark") return logoFrame(plan, colorMode, width, height);
  const canvas = new FrameCanvas(width, height);
  const { markForms } = planArtwork(plan);
  const raster = planRaster(plan);
  const spun = easeInOut(stage(elapsed, 0, SPIN_MS)) ** 0.8;
  const grid = renderSolid(plan.kind, raster.width, raster.height, { yaw: (1 - spun) * from });
  const lettersOut = 1 - stage(elapsed, 0, 160);
  for (let index = 0; index < grid.data.length; index += 1) {
    const form = raster.forms[index]!;
    const rest = restingLight(Math.floor(index / raster.width), raster.height, colorMode);
    const letter = form - markForms - 1;
    if (letter >= 0 && plan.wordmark === "raster") {
      const since = elapsed - SPIN_MS - (letter * 24);
      const light = since >= 0 ? lerp(rest, LIGHT.hot, decay(since, 90)) : rest * lettersOut;
      grid.data[index] = Math.max(grid.data[index]!, light);
    } else if (grid.data[index]! > 0) {
      // The gradient of the resting mark fades back in as the face comes square.
      grid.data[index] = clamp01(grid.data[index]! * lerp(1, rest / LIGHT.rest, spun));
    }
  }
  drawLight(canvas, grid, plan.encoding, colorMode, originX(field), originY(field), RESTING_SPILL);
  drawType(canvas, plan, originX(field), originY(field), (letter) => {
    const since = elapsed - SPIN_MS - (letter * 24);
    return since >= 0 ? lerp(LIGHT.bright, LIGHT.hot, decay(since, 90)) : LIGHT.bright * lettersOut;
  });
  return canvas;
}

/** The mark held at an angle: what the tour shows between turns. */
export function heldFrame(field: LogoField, yaw: number): Frame {
  const { plan, width, height, colorMode } = field;
  if (Math.abs(yaw) < 1e-6 || plan.kind === "label" || plan.kind === "wordmark") return logoFrame(plan, colorMode, width, height);
  const canvas = new FrameCanvas(width, height);
  const raster = planRaster(plan);
  const grid = renderSolid(plan.kind, raster.width, raster.height, { yaw });
  drawLight(canvas, grid, plan.encoding, colorMode, originX(field), originY(field), RESTING_SPILL);
  return canvas;
}
