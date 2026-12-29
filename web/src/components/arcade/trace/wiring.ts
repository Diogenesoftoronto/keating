/* Where Trace's wires run. The cards sit in a grid, and wire keeps to the lanes between them: out of the
 * right of one card, along the lanes, into the left of the next. Every hop has its own track in a lane, so
 * two wires never lie on top of each other. Pure geometry; the board measures the cards and draws. */

export interface Box { x: number; y: number; w: number; h: number }
export interface Point { x: number; y: number }

export interface Lanes {
  /** Centres of the vertical lanes: one before each column, and one after the last. */
  xs: readonly number[];
  /** Centres of the horizontal lanes: one above each row, and one below the last. */
  ys: readonly number[];
  /** How far a track can sit from the centre of its lane, each way: `x` in the vertical lanes, `y` in the horizontal ones. */
  reach: Point;
}

interface Span { from: number; to: number }

/** Rows can stand far apart on a tall board, but the lanes round the outside keep this close to the cards. */
const OUTER = 56;
/** The widest two wires in one lane are ever set apart. */
const STEP = 9;
/** The nearest a wire comes to a card or to the edge of the board. */
const CLEAR = 7;

/** Boxes that share a start, within a pixel or two of rounding, are one column (or row). */
function spans(starts: readonly { from: number; to: number }[]): Span[] {
  const out: Span[] = [];
  for (const { from, to } of [...starts].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && from - last.from < 3) last.to = Math.max(last.to, to);
    else out.push({ from, to });
  }
  return out;
}

function centres(items: readonly Span[], length: number): { at: number[]; gap: number } {
  const edge = Math.min(items[0].from, Math.max(0, length - items.at(-1)!.to), OUTER);
  const inner = items.slice(1).map((item, index) => item.from - items[index].to);
  const outer = inner.length ? Math.min(inner[0], items[0].from, OUTER) : edge;
  return {
    at: [items[0].from - outer / 2, ...items.slice(1).map((item, index) => (items[index].to + item.from) / 2), items.at(-1)!.to + outer / 2],
    gap: Math.min(outer, ...inner),
  };
}

export function lanesBetween(boxes: readonly Box[], field: { w: number; h: number }): Lanes {
  const columns = centres(spans(boxes.map(box => ({ from: box.x, to: box.x + box.w }))), field.w);
  const rows = centres(spans(boxes.map(box => ({ from: box.y, to: box.y + box.h }))), field.h);
  return { xs: columns.at, ys: rows.at, reach: { x: Math.max(0, columns.gap / 2 - CLEAR), y: Math.max(0, rows.gap / 2 - CLEAR) } };
}

/** A track for each of `count` hops, spread evenly about the centre of a lane. */
export function track(hop: number, count: number, reach: Point): Point {
  const at = (room: number) => count > 1 ? (hop - (count - 1) / 2) * Math.min(STEP, room * 2 / (count - 1)) : 0;
  return { x: at(reach.x), y: at(reach.y) };
}

/** The lane just left of a box, and the one just right of it. */
const before = (box: Box, xs: readonly number[]) => xs.findLastIndex(x => x < box.x + 1);
const after = (box: Box, xs: readonly number[]) => xs.findIndex(x => x > box.x + box.w - 1);
const middle = (box: Box) => box.y + box.h / 2;

/** From the right of one card to the left of another. */
export function between(from: Box, to: Box, lanes: Lanes, offset: Point): Point[] {
  const { xs, ys } = lanes;
  const start = { x: from.x + from.w, y: middle(from) }, end = { x: to.x, y: middle(to) };
  const leave = after(from, xs), arrive = before(to, xs);
  if (leave === arrive) return tidy([start, { x: xs[leave] + offset.x, y: start.y }, { x: xs[leave] + offset.x, y: end.y }, end]);
  // The lane on the near side of the row it is going to; to its own row, the one below.
  const near = to.y > from.y + 1 ? ys.findLastIndex(y => y < to.y + 1) : to.y < from.y - 1 ? ys.findIndex(y => y > to.y + to.h - 1) : ys.findIndex(y => y > from.y + from.h - 1);
  const y = ys[near] + offset.y;
  return tidy([start, { x: xs[leave] + offset.x, y: start.y }, { x: xs[leave] + offset.x, y }, { x: xs[arrive] + offset.x, y }, { x: xs[arrive] + offset.x, y: end.y }, end]);
}

/** From the battery, above the cards, to the first card. */
export function fromBattery(battery: Point, to: Box, lanes: Lanes, offset: Point): Point[] {
  const x = lanes.xs[before(to, lanes.xs)] + offset.x, y = lanes.ys[0] + offset.y;
  return tidy([battery, { x: battery.x, y }, { x, y }, { x, y: middle(to) }, { x: to.x, y: middle(to) }]);
}

/** From the last card to the lamp, below the cards. */
export function toLamp(from: Box, lamp: Point, lanes: Lanes, offset: Point): Point[] {
  const x = lanes.xs[after(from, lanes.xs)] + offset.x, y = lanes.ys.at(-1)! + offset.y;
  return tidy([{ x: from.x + from.w, y: middle(from) }, { x, y: middle(from) }, { x, y }, { x: lamp.x, y }, lamp]);
}

/** Drops a point that repeats the last one, or that lies on the line between its neighbours. */
function tidy(points: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (const point of points) {
    const last = out.at(-1), prior = out.at(-2);
    if (last && Math.abs(last.x - point.x) < 0.5 && Math.abs(last.y - point.y) < 0.5) continue;
    const straight = last && prior && ((Math.abs(prior.x - last.x) < 0.5 && Math.abs(last.x - point.x) < 0.5) || (Math.abs(prior.y - last.y) < 0.5 && Math.abs(last.y - point.y) < 0.5));
    if (straight) out.pop();
    out.push(point);
  }
  return out;
}

const round = (value: number) => Math.round(value * 10) / 10;

/** The points as an SVG path with rounded corners. */
export function wirePath(points: readonly Point[], radius = 8): string {
  if (points.length < 2) return "";
  const [first] = points;
  let path = `M${round(first.x)} ${round(first.y)}`;
  for (let index = 1; index < points.length; index++) {
    const at = points[index], next = points[index + 1];
    if (!next) { path += `L${round(at.x)} ${round(at.y)}`; break; }
    const prior = points[index - 1];
    const into = Math.hypot(at.x - prior.x, at.y - prior.y), out = Math.hypot(next.x - at.x, next.y - at.y);
    const r = Math.min(radius, into / 2, out / 2);
    const start = { x: at.x - (at.x - prior.x) / into * r, y: at.y - (at.y - prior.y) / into * r };
    const end = { x: at.x + (next.x - at.x) / out * r, y: at.y + (next.y - at.y) / out * r };
    path += `L${round(start.x)} ${round(start.y)}Q${round(at.x)} ${round(at.y)} ${round(end.x)} ${round(end.y)}`;
  }
  return path;
}

/** Columns that leave no card alone on a row, for the width there is. */
export function columnsFor(count: number, width: number, longest: number): number {
  if (width < 330 && longest > 70) return 1;
  if (width < 600) return 2;
  if (count <= 4) return longest > 90 && width < 760 ? 2 : count === 4 ? 2 : count;
  return count >= 7 && width >= 820 && longest <= 90 ? 4 : 3;
}
