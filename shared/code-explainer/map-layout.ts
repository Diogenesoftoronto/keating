/**
 * Where everything on a map goes, and the way a camera takes across it. A level
 * is laid out by the code that draws the map of a codebase in the app, so a film
 * opens on a picture its viewer knows.
 */
import type { CodeExplainerMapBox, CodeExplainerMapLevel } from "../../packages/learner-contracts/src/code-explainer.js";
import type { AtlasNode, AtlasPlate } from "../codebase/atlas.js";
import { layoutPlate, type PlateLayout, type PlateSpace, type Rect } from "../codebase/atlas-layout.js";
import { balanceText, plainText, splitCharacters, textWidth, wrapText } from "./text.js";

export interface MapView { width: number; height: number }

/** Where one drawing lies in another, and how much smaller it is there. */
export interface MapPicture { x: number; y: number; scale: number }

export interface PlacedMapBox extends Rect {
  id: string;
  name: string[];
  purpose: string[];
  /** Where the words start. */
  words: { x: number; y: number };
}

export interface MapLine { from: string; to: string; d: string; /** Which of its ends have a head. */ heads: { from: boolean; to: boolean } }

/** One level, drawn to fill the view. */
export interface MapPlan {
  /** The box it is the inside of; "" for the whole. */
  id: string;
  /** The level that box is on, and where this one is drawn small in it when that one fills the view. */
  outer?: { id: string; picture: MapPicture };
  /** Names on the way here, starting with the whole. */
  trail: string[];
  /** Turns the drawing's own measures into the view's. */
  place: MapPicture;
  /** Type size and distance of lines, in the drawing's own measures. */
  type: { name: number; nameLine: number; purpose: number; purposeLine: number };
  boxes: PlacedMapBox[];
  lines: MapLine[];
  /** The levels inside its boxes, where they are drawn small, in the drawing's own measures. */
  inside: Array<{ id: string; picture: MapPicture }>;
}

/** Type sizes: of a name, which shrinks before it is cut, and of what a box is for. */
const NAME_SIZES = [30, 27, 24] as const;
const PURPOSE = 21;
/** How much larger a level is drawn when it holds little. */
const UNITS = [1.6, 1.4, 1.2, 1.1, 1] as const;

/** The largest size at which a drawing fits a frame, in the middle of it. */
function fit(frame: Rect, drawing: MapView): MapPicture {
  const scale = Math.min(frame.width / drawing.width, frame.height / drawing.height);
  return { x: frame.x + (frame.width - drawing.width * scale) / 2, y: frame.y + (frame.height - drawing.height * scale) / 2, scale };
}

const within = (outer: MapPicture, inner: MapPicture): MapPicture => ({ x: outer.x + inner.x * outer.scale, y: outer.y + inner.y * outer.scale, scale: outer.scale * inner.scale });

/** What the atlas knows about a level, as far as laying it out goes. */
function plateOf({ rows, links = [] }: CodeExplainerMapLevel): AtlasPlate {
  const nodeOf = ({ id, label, lines = 0 }: Pick<CodeExplainerMapBox, "id" | "label" | "lines">): AtlasNode =>
    ({ id, name: label, lines, kind: "folder", path: id, purpose: "", parent: null, children: [], role: "code", files: [], rank: 0 });
  return {
    node: nodeOf({ id: "", label: "" }), rows: rows.map((row) => row.map(nodeOf)), links: links.map((link) => ({ ...link, count: 1, names: [], proofs: [] })),
    implied: new Set(), upward: new Set(), trail: [], rest: null, around: [], asides: [], usedBy: [], uses: [], libraries: [], doors: [],
  };
}

/** Lays a level out as large as its boxes allow. */
function arrange(level: CodeExplainerMapLevel, view: MapView): { layout: PlateLayout; unit: number; pad: number } {
  const plate = plateOf(level);
  // Without pictures in the boxes, a row is as high as its words.
  const pictures = level.rows.some((row) => row.some((box) => box.inside));
  const tries = UNITS.map((unit) => {
    const pad = 15 * unit;
    const space: PlateSpace = {
      ...view, boxMin: 300 * unit, boxMax: 860, head: 98 * unit, pad, gapX: 30 * unit, gapY: 54 * unit, innerMin: pictures ? 56 * unit : 0, innerMax: pictures ? view.height : 0,
    };
    return { layout: layoutPlate(plate, space), unit, pad };
  });
  return tries.find(({ layout }) => layout.height <= view.height) ?? tries.at(-1)!;
}

/**
 * How far down a level is drawn. A line between two boxes of one row bends below
 * them, and under the last row the layout has too little room for that. The points
 * that pull a bend lie past it, which leaves some space under the line.
 */
const depthOf = ({ height, lines }: PlateLayout): number =>
  Math.max(height, ...lines.flatMap(({ d }) => [...d.matchAll(/[\d.]+ ([\d.]+)/g)].map(([, y]) => Number(y))));

/** The first lines of a text, with a sign when there was more. */
function firstLines(text: string, size: number, width: number, most: number): string[] {
  const lines = wrapText(text, "code", size, width);
  if (most < 1) return [];
  if (lines.length <= most) return lines;
  const last = splitCharacters(lines[most - 1]!);
  while (last.length && textWidth(`${last.join("")}…`, "code", size) > width) last.pop();
  return [...lines.slice(0, most - 1), `${last.join("").replace(/[\s,;:.–—-]+$/, "")}…`];
}

/** Every level of a map by the box it is the inside of, with the whole under "". */
export function planMap(whole: CodeExplainerMapLevel, name: string, view: MapView): ReadonlyMap<string, MapPlan> {
  const plans = new Map<string, MapPlan>();
  const plan = (level: CodeExplainerMapLevel, id: string, trail: string[], outer?: MapPlan["outer"]): void => {
    const { layout, unit, pad } = arrange(level, view);
    const place = fit({ x: 0, y: 0, ...view }, { width: layout.width, height: depthOf(layout) });
    const given = new Map(level.rows.flat().map((box) => [box.id, box]));
    const placed = layout.boxes.map(({ id: own, x, y, width, height, words, inner }) => {
      const box = given.get(own)!;
      // A box with nothing drawn in it has all of its room for words.
      const room = box.inside ? words : { x: x + pad, y: y + pad, width: width - pad * 2, height: height - pad * 2 };
      return { box, label: plainText(box.label), room, inner, rect: { x, y, width, height } };
    });
    // All names on a level have one size: the largest at which none needs more than two lines.
    const sizes = NAME_SIZES.map((size) => size * unit);
    const size = sizes.find((candidate) => placed.every(({ label, room }) => wrapText(label, "code", candidate, room.width).length <= 2)) ?? sizes.at(-1)!;
    const type = { name: size, nameLine: size * 1.22, purpose: PURPOSE * unit, purposeLine: PURPOSE * unit * 1.36 };
    const own: MapPlan = {
      id, ...(outer ? { outer } : {}), trail, place, type, inside: [],
      boxes: placed.map(({ box, label, room, rect }) => {
        const most = Math.max(1, Math.floor(room.height / type.nameLine));
        const even = balanceText(label, "code", size, room.width);
        const lines = even.length <= most ? even : firstLines(label, size, room.width, most);
        const left = Math.floor((room.height - lines.length * type.nameLine) / type.purposeLine);
        return { id: box.id, ...rect, words: { x: room.x, y: room.y }, name: lines, purpose: box.purpose ? firstLines(plainText(box.purpose), type.purpose, room.width, left) : [] };
      }),
      lines: layout.lines.map(({ above, below, down, up, d }) => ({ from: above, to: below, d, heads: { from: up !== undefined, to: down !== undefined } })),
    };
    plans.set(id, own);
    for (const { box, label, inner } of placed) {
      if (!box.inside) continue;
      const picture = fit(inner, view);
      own.inside.push({ id: box.id, picture });
      plan(box.inside, box.id, [...trail, label], { id, picture: within(place, picture) });
    }
  };
  plan(whole, "", [name]);
  return plans;
}

/** How a stretch of a flight speeds up or slows down, by the name GSAP has for it, and when it is a given part of the way. */
export const PACES = {
  "power1.inOut": (part: number) => part < 0.5 ? Math.sqrt(part / 2) : 1 - Math.sqrt((1 - part) / 2),
  "power1.in": (part: number) => Math.sqrt(part),
  "power1.out": (part: number) => 1 - Math.sqrt(1 - part),
  none: (part: number) => part,
} as const;

/** The camera on its way into a box, or out of one. */
export interface MapHop {
  outer: string;
  inner: string;
  inward: boolean;
  picture: MapPicture;
  /** Seconds after the flight starts. */
  at: number;
  duration: number;
  pace: keyof typeof PACES;
}

/** A calm zoom into one box, and what every further box adds: they are passed in one movement. */
const FLIGHT = { first: 1.2, more: 0.6 };

/** The way from one level to another, no longer than `room` seconds: out of the boxes that only the first is in, then into those of the second. */
export function flightBetween(plans: ReadonlyMap<string, MapPlan>, from: string, to: string, room: number): MapHop[] {
  const chain = (id: string): MapPlan[] => { const plan = plans.get(id)!; return plan.outer ? [plan, ...chain(plan.outer.id)] : [plan]; };
  const [out, into] = [chain(from), chain(to)];
  const runs = [out.filter((plan) => !into.includes(plan)), into.filter((plan) => !out.includes(plan)).reverse()];
  // A run gathers speed on its first stretch and loses it on the last, with nothing to notice where they meet.
  const hops = runs.flatMap((run, side) => run.map(({ id, outer }, index) => ({
    inner: id, outer: outer!.id, picture: outer!.picture, inward: side === 1,
    pace: run.length === 1 ? "power1.inOut" as const : index === 0 ? "power1.in" as const : index === run.length - 1 ? "power1.out" as const : "none" as const,
  })));
  const lengths = hops.map(({ picture, pace }) => -Math.log(picture.scale) * (pace === "none" ? 1 : 2));
  const seconds = Math.min(FLIGHT.first + FLIGHT.more * (hops.length - 1), room) / lengths.reduce((sum, length) => sum + length, 0);
  return hops.map((hop, index) => ({ ...hop, at: lengths.slice(0, index).reduce((sum, length) => sum + length, 0) * seconds, duration: lengths[index]! * seconds }));
}
