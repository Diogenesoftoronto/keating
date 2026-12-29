/**
 * The activity signal: what Keating is doing, drawn on the edge of the
 * composer's frame, where it takes no row of its own and never touches the
 * words inside. Every phase moves in its own way:
 *
 * thinking: two comets go round and round the question.
 * reading:  a gaze hops along the lower edge and sweeps back for the next line.
 * tool:     dashes ratchet round in steps, like a paper feed.
 * grading:  notches are struck one by one along the lower edge.
 * speaking: the lower edge carries a voice.
 * waiting:  a pulse runs out from the caption, then everything holds still.
 * error:    the line breaks and stays broken.
 *
 * A signal only draws the cells it lights; the frame underneath shows through
 * the rest.
 */
import type { ActivityPhase } from "../activity.js";
import type { TerminalGlyphMode } from "../design-contract.js";
import type { TuiColorRole } from "../palette.js";
import { clamp01, decay, lerp, speckle, stage } from "./curve.js";
import { BLANK, FrameCanvas, LIGHT, type Frame, type Ink } from "./frame.js";

export interface SignalField {
  /** Size of the frame it runs on. */
  readonly width: number;
  readonly height: number;
  readonly glyphMode: TerminalGlyphMode;
}

const GLYPHS = {
  unicode: { across: "─", down: "│", corners: ["╭", "╮", "╯", "╰"], heavyAcross: "━", heavyDown: "┃", notch: "┴", endLeft: "╴", endRight: "╶" },
  ascii: { across: "-", down: "|", corners: ["+", "+", "+", "+"], heavyAcross: "=", heavyDown: "|", notch: "+", endLeft: "-", endRight: "-" },
} as const;

/** The colour that carries a phase: its line and its caption. */
export function signalInk(phase: ActivityPhase): Ink & TuiColorRole {
  return phase === "waiting" ? "focus" : phase === "error" ? "danger" : "accent";
}

/** How long a phase moves before it holds still; phases without an end move until they are replaced. */
export function signalDuration(phase: ActivityPhase): number | undefined {
  return phase === "waiting" ? 900 : phase === "error" ? 520 : undefined;
}

type Cell = readonly [x: number, y: number];

/** Cells of the edge, clockwise from the top-left corner. */
function edgeCells(width: number, height: number): Cell[] {
  return [
    ...Array.from({ length: width }, (_, x): Cell => [x, 0]),
    ...Array.from({ length: Math.max(0, height - 2) }, (_, y): Cell => [width - 1, y + 1]),
    ...Array.from({ length: width }, (_, x): Cell => [width - 1 - x, height - 1]),
    ...Array.from({ length: Math.max(0, height - 2) }, (_, y): Cell => [0, height - 2 - y]),
  ];
}

function edgeGlyph({ width, height, glyphMode }: SignalField, [x, y]: Cell, heavy: boolean): string {
  const glyphs = GLYPHS[glyphMode];
  const right = x === width - 1;
  const bottom = y === height - 1;
  if ((x === 0 || right) && (y === 0 || bottom)) return glyphs.corners[bottom ? (right ? 2 : 3) : right ? 1 : 0]!;
  if (y === 0 || bottom) return heavy ? glyphs.heavyAcross : glyphs.across;
  return heavy ? glyphs.heavyDown : glyphs.down;
}

const wrap = (value: number, length: number) => ((value % length) + length) % length;

/** Cells per second a comet covers, and how far back its tail has halved. */
const ORBIT_SPEED = 62;
const TAIL_HALF = 6;
/** Light below this is left to the frame underneath, so a tail thins into the line instead of cutting it. */
const FAINTEST = 0.24;
const TAIL = Math.ceil(TAIL_HALF * Math.log2(1 / FAINTEST));

function thinking(canvas: FrameCanvas, field: SignalField, elapsed: number): void {
  const edge = edgeCells(field.width, field.height);
  const travelled = Math.floor((elapsed / 1_000) * ORBIT_SPEED);
  // The comets arrive out of the dark instead of appearing at full length.
  const strength = stage(elapsed, 0, 260);
  for (const lead of [0, Math.floor(edge.length / 2)]) {
    for (let behind = Math.min(TAIL, Math.floor(edge.length / 2) - 1); behind >= 0; behind -= 1) {
      const cell = edge[wrap(travelled + lead - behind, edge.length)]!;
      const light = decay(behind, TAIL_HALF) * strength;
      if (light >= FAINTEST) canvas.set(...cell, edgeGlyph(field, cell, behind < TAIL_HALF), light, "accent");
    }
  }
}

const FIXATION_MS = 230;
const SWEEP_MS = 280;
/** Cells between one fixation and the next. */
const SACCADE = 11;

function reading(canvas: FrameCanvas, field: SignalField, elapsed: number): void {
  const start = 4;
  const end = field.width - 5;
  const stops = Math.max(2, Math.ceil((end - start) / SACCADE) + 1);
  const line = (stops * FIXATION_MS) + SWEEP_MS;
  const at = elapsed % line;
  const sweep = stage(at, stops * FIXATION_MS, SWEEP_MS);
  const stop = Math.min(stops - 1, Math.floor(at / FIXATION_MS));
  const place = (index: number) => lerp(start, end, index / (stops - 1));
  // A saccade is a jump: the eye covers most of the distance at once, then settles.
  const settled = clamp01((at - (stop * FIXATION_MS)) / 70);
  const gaze = sweep > 0 ? lerp(end, start, sweep) : lerp(place(Math.max(0, stop - 1)), place(stop), stop === 0 ? 1 : settled);
  for (let x = 1; x < field.width - 1; x += 1) {
    const focus = Math.exp(-(((x - gaze) / 3.6) ** 2));
    // What has been read stays lit until the sweep takes it back.
    const read = x < gaze ? LIGHT.dim * (1 - sweep) : 0;
    const light = Math.max(focus * (1 - (sweep * 0.4)), read);
    if (light >= FAINTEST) canvas.set(x, field.height - 1, edgeGlyph(field, [x, field.height - 1], focus > 0.45), light, "accent");
  }
}

const FEED_MS = 130;
const DASH = 4;
const PITCH = 10;

function tool(canvas: FrameCanvas, field: SignalField, elapsed: number): void {
  const step = Math.floor(elapsed / FEED_MS);
  // Each step lands with a small flash, the way a ratchet clicks.
  const click = decay(elapsed - (step * FEED_MS), 45);
  edgeCells(field.width, field.height).forEach((cell, index) => {
    if (wrap(index - (step * 2), PITCH) >= DASH) return;
    canvas.set(...cell, edgeGlyph(field, cell, true), lerp(0.62, LIGHT.hot, click), "accent");
  });
}

const STRIKE_MS = 210;
const NOTCH_PITCH = 8;
const SHEET_MS = 620;

function grading(canvas: FrameCanvas, field: SignalField, elapsed: number): void {
  const y = field.height - 1;
  const notches = Array.from({ length: Math.max(1, Math.floor((field.width - 10) / NOTCH_PITCH) + 1) }, (_, index) => 5 + (index * NOTCH_PITCH))
    .filter((x) => x < field.width - 3);
  const at = elapsed % ((notches.length * STRIKE_MS) + SHEET_MS);
  // Once the row is full the sheet is turned over and the next one begins.
  const turning = stage(at, (notches.length * STRIKE_MS) + (SHEET_MS * 0.35), SHEET_MS * 0.65);
  notches.forEach((x, index) => {
    const since = at - (index * STRIKE_MS);
    if (since < 0) return;
    const flash = decay(since, 110);
    canvas.set(x, y, GLYPHS[field.glyphMode].notch, lerp(LIGHT.rest, LIGHT.hot, flash) * (1 - turning), "accent", flash > 0.5);
    for (const side of [-2, -1, 1, 2]) {
      const spread = flash * (Math.abs(side) === 1 ? 0.9 : 0.5);
      if (spread >= FAINTEST) canvas.set(x + side, y, edgeGlyph(field, [x + side, y], spread > 0.6), spread, "accent");
    }
  });
}

/** Dots of a Braille cell by column and row, top to bottom. */
const DOTS = [[0x01, 0x02, 0x04, 0x40], [0x08, 0x10, 0x20, 0x80]] as const;

function speaking(canvas: FrameCanvas, field: SignalField, elapsed: number): void {
  const t = elapsed / 1_000;
  const y = field.height - 1;
  // Loudness wanders the way speech does: bursts, and breaths between them.
  const loudness = stage(elapsed, 0, 300) * (0.3 + (0.7 * Math.abs(Math.sin(t * 2.3) * Math.sin((t * 3.7) + 1))));
  const swing = (x: number) => {
    const envelope = Math.sin(Math.PI * clamp01(x / (field.width - 1))) ** 0.6;
    return ((Math.sin((x * 0.46) - (t * 9.5)) * 0.62) + (Math.sin((x * 0.19) + (t * 5.2)) * 0.38)) * envelope * loudness;
  };
  for (let x = 1; x < field.width - 1; x += 1) {
    const [left, right] = [swing(x), swing(x + 0.5)];
    const strength = Math.max(Math.abs(left), Math.abs(right));
    const light = lerp(LIGHT.dim, LIGHT.hot, clamp01(strength * 1.5));
    if (field.glyphMode === "ascii") {
      canvas.set(x, y, strength < 0.2 ? "-" : strength < 0.5 ? "~" : "=", light, "accent");
      continue;
    }
    const dot = (value: number) => Math.max(0, Math.min(3, Math.round(1.5 - (value * 2.2))));
    canvas.set(x, y, 0x2800 + DOTS[0][dot(left)]! + DOTS[1][dot(right)]!, light, "accent");
  }
}

function waiting(canvas: FrameCanvas, field: SignalField, elapsed: number): void {
  const edge = edgeCells(field.width, field.height);
  const source = Math.min(10, Math.floor(field.width / 4));
  const front = stage(elapsed, 0, signalDuration("waiting")!) * (edge.length / 2 + TAIL_HALF * 2);
  edge.forEach((cell, index) => {
    const distance = Math.min(wrap(index - source, edge.length), wrap(source - index, edge.length));
    if (distance > front) return;
    const flash = decay(front - distance, TAIL_HALF / 2);
    canvas.set(...cell, edgeGlyph(field, cell, flash > 0.3), lerp(LIGHT.rest, LIGHT.hot, flash), "focus");
  });
}

function error(canvas: FrameCanvas, field: SignalField, elapsed: number): void {
  const settling = 1 - stage(elapsed, 0, signalDuration("error")!);
  const flicker = Math.floor(elapsed / 55);
  const gap = Math.floor(field.width * 0.62);
  const glyphs = GLYPHS[field.glyphMode];
  for (const cell of edgeCells(field.width, field.height)) {
    const [x, y] = cell;
    if (settling > 0 && speckle(x >> 1, y, flicker) < settling * 0.55) {
      canvas.set(x, y, BLANK, 0, "danger");
      continue;
    }
    // The break in the line is what tells an error apart when there is no colour.
    const fromGap = y === 0 ? x - gap : Infinity;
    if (fromGap === 0 || fromGap === 1) canvas.set(x, y, BLANK, 0, "danger");
    else if (fromGap === -1) canvas.set(x, y, glyphs.endLeft, LIGHT.rest, "danger");
    else if (fromGap === 2) canvas.set(x, y, glyphs.endRight, LIGHT.rest, "danger");
    else canvas.set(x, y, edgeGlyph(field, cell, false), lerp(LIGHT.rest, LIGHT.hot, settling), "danger");
  }
}

const DRAW: Readonly<Record<ActivityPhase, (canvas: FrameCanvas, field: SignalField, elapsed: number) => void>> = {
  thinking, reading, tool, grading, speaking, waiting, error,
};

/**
 * The signal `elapsed` milliseconds into a phase. With motion off (`null`) a
 * phase that ends shows where it ends, and the others leave the frame alone:
 * the caption says the rest.
 */
export function signalFrame(field: SignalField, phase: ActivityPhase, elapsed: number | null): Frame {
  const canvas = new FrameCanvas(field.width, field.height);
  const at = elapsed ?? signalDuration(phase);
  if (at !== undefined && field.width >= 12 && field.height >= 2) DRAW[phase](canvas, field, at);
  return canvas;
}
