/**
 * Where everything on one level of the atlas goes. Sizes are in pixels and the
 * caller says how much room there is, so a page, a film and a test lay a level
 * out the same way. A level fills its space when it can, which is what lets the
 * picture inside a box be the next level itself, only smaller.
 */
import { linkKey, type AtlasLink, type AtlasNode, type AtlasPlate } from "./atlas.js";

export interface PlateSpace {
  width: number;
  /** Height to fill when that is enough; a crowded level grows past it. */
  height: number;
  boxMin: number;
  boxMax: number;
  /** Height of a box's words when they stand above the picture of its inside. */
  head: number;
  /** Least and most height for that picture. */
  innerMin: number;
  innerMax: number;
  /** Space around that picture. */
  pad: number;
  gapX: number;
  gapY: number;
}

/** Room for a page of ordinary width. */
export const PLATE_SPACE: PlateSpace = { width: 960, height: 640, boxMin: 176, boxMax: 560, head: 74, innerMin: 44, innerMax: 260, pad: 10, gapX: 18, gapY: 46 };

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedBox extends Rect {
  id: string;
  /** Room for the box's words, in the level's own coordinates. */
  words: Rect;
  /** Room for the picture of what is inside. */
  inner: Rect;
  /** The words stand beside the picture instead of above it. */
  beside: boolean;
}

export interface PlacedLine {
  /** The box higher up and the one lower down. */
  above: string;
  below: string;
  /** Links in the usual direction and against it. At least one is set. */
  down?: AtlasLink;
  up?: AtlasLink;
  /** Left out of the resting picture: a path through other boxes says the same. */
  implied: boolean;
  /** SVG path from `above` to `below`. */
  d: string;
}

export interface PlateRow {
  top: number;
  bottom: number;
  /** Free columns, between the boxes and beside them. */
  lanes: number[];
}

export interface PlateLayout {
  width: number;
  height: number;
  rows: PlateRow[];
  boxes: PlacedBox[];
  lines: PlacedLine[];
}

export interface Point {
  x: number;
  y: number;
}

/** Space kept free at both sides, so that a line can pass beside a full row. */
const MARGIN = 16;
/** Rows drift apart at most this many times their usual distance to fill a tall space. */
const WIDEST_GAP = 1.8;
/** Room between two boxes of one row when an arrow joins them. */
const ARROW_GAP = 40;
/** Share of a wide box its words get when they stand beside the picture. */
const WORDS_SHARE = 0.4;
/** From this many times the least width, a box can hold its picture beside its words and needs no height for it. */
const WIDE_ENOUGH = 1.4;
/** A picture beside the words has to be at least this wide to show anything. */
const LEAST_BESIDE = 90;
/** More boxes than this in a level without rows make a list, which needs no room for arrows. */
const LIST = 14;
/** The largest box in a row gets at most this many times the room of the smallest. */
const MOST_UNEVEN = 2.4;

/** Splits a row that is too long for the width into even ones. */
function wrap<T>(row: readonly T[], most: number): T[][] {
  const parts = Math.ceil(row.length / Math.max(1, most));
  return Array.from({ length: parts }, (_, part) => row.slice(Math.round(part * row.length / parts), Math.round((part + 1) * row.length / parts)));
}

/**
 * Puts short neighbouring rows side by side until the level fits its height.
 * Each time it joins the two rows with the fewest links between them, because
 * those links then point sideways instead of down.
 */
function fold(rows: readonly AtlasNode[][], most: number, limit: number, links: readonly AtlasLink[]): AtlasNode[][] {
  const folded = rows.map((row) => [...row]);
  const ties = (upper: readonly AtlasNode[], lower: readonly AtlasNode[]) => {
    const [above, below] = [new Set(upper.map((node) => node.id)), new Set(lower.map((node) => node.id))];
    return links.filter((link) => (above.has(link.from) && below.has(link.to)) || (above.has(link.to) && below.has(link.from)));
  };
  while (folded.length > limit) {
    let best: { at: number; cost: number } | undefined;
    for (let at = 0; at + 1 < folded.length; at += 1) {
      const size = folded[at]!.length + folded[at + 1]!.length;
      if (size > most) continue;
      const cost = ties(folded[at]!, folded[at + 1]!).length * 100 + size;
      if (!best || cost < best.cost) best = { at, cost };
    }
    if (!best) break;
    const [upper, lower] = [folded[best.at]!, folded[best.at + 1]!];
    const across = ties(upper, lower);
    const count = (node: AtlasNode) => across.filter((link) => link.from === node.id || link.to === node.id).length;
    // Linked boxes meet in the middle, users on the left and what they use on the right.
    folded.splice(best.at, 2, [...upper.sort((a, b) => count(a) - count(b)), ...lower.sort((a, b) => count(b) - count(a))]);
  }
  return folded;
}

/** Widths in proportion to how much code each box holds, within limits, filling `room` when the limits allow. */
function widths(row: readonly AtlasNode[], room: number, space: PlateSpace): number[] {
  const sizes = row.map((node) => Math.sqrt(Math.max(1, node.lines)));
  const least = Math.max(...sizes) / MOST_UNEVEN;
  const weights = sizes.map((size) => Math.max(size, least));
  const narrowest = Math.min(space.boxMin, room / row.length);
  const result = row.map(() => narrowest);
  let spare = Math.min(room, space.boxMax * row.length) - narrowest * row.length;
  for (let open = row.map((_, at) => at); spare > 0.5 && open.length;) {
    const total = open.reduce((sum, at) => sum + weights[at]!, 0);
    let used = 0;
    for (const at of open) {
      const more = Math.min(spare * weights[at]! / total, space.boxMax - result[at]!);
      result[at]! += more;
      used += more;
    }
    spare -= used;
    open = open.filter((at) => space.boxMax - result[at]! > 0.5);
  }
  return result;
}

const round = (value: number) => Math.round(value * 10) / 10;
const rounded = ({ x, y, width, height }: Rect): Rect => ({ x: round(x), y: round(y), width: round(width), height: round(height) });

/** Splits a box between words and picture, whichever way leaves the larger picture. */
function furnish(box: Rect, space: PlateSpace): Pick<PlacedBox, "words" | "inner" | "beside"> {
  const { x, y, width, height } = box;
  const { pad, head } = space;
  const shape = space.width / space.height;
  const above = { width: width - pad * 2, height: height - head - pad * 2 };
  const words = Math.max(space.boxMin - pad * 2, width * WORDS_SHARE - pad);
  const next = { width: width - words - pad * 3, height: height - pad * 2 };
  const seen = (room: { width: number; height: number }) => Math.min(room.width, room.height * shape);
  return next.width >= LEAST_BESIDE && seen(next) > seen(above)
    ? { beside: true, words: rounded({ x: x + pad, y: y + pad, width: words, height: next.height }), inner: rounded({ x: x + words + pad * 2, y: y + pad, ...next }) }
    : { beside: false, words: rounded({ x: x + pad, y: y + pad, width: above.width, height: head }), inner: rounded({ x: x + pad, y: y + head + pad, ...above }) };
}

export function layoutPlate(plate: AtlasPlate, room: PlateSpace = PLATE_SPACE): PlateLayout {
  const list = plate.rows.length === 1 && plate.rows[0]!.length > LIST;
  return place(plate, list ? { ...room, gapY: room.gapX + 8 } : room);
}

function place(plate: AtlasPlate, space: PlateSpace): PlateLayout {
  const room = Math.max(space.boxMin, space.width - MARGIN * 2);
  const most = Math.floor((room + space.gapX) / (space.boxMin + space.gapX));
  const words = space.head + space.pad * 2;
  const fit = Math.floor((space.height - MARGIN * 2 + space.gapY) / (words + space.innerMin + space.gapY));
  const rows = fold(plate.rows.flatMap((row) => wrap(row, most)), most, Math.max(2, fit), plate.links);
  const linked = new Set(plate.links.flatMap((link) => [linkKey(link), linkKey({ from: link.to, to: link.from })]));
  /** Space after each box of a row but the last: more where an arrow has to pass. */
  const gaps = rows.map((row) => row.slice(1).map((node, at) => linked.has(linkKey({ from: row[at]!.id, to: node.id })) ? Math.max(space.gapX, ARROW_GAP) : space.gapX));
  const wide = rows.map((row, at) => widths(row, room - gaps[at]!.reduce((sum, gap) => sum + gap, 0), space));

  const free = space.height - MARGIN * 2 - rows.length * words - (rows.length - 1) * space.gapY;
  const share = Math.min(space.innerMax, free / Math.max(1, rows.length));
  // The next level has the shape of this one, so its picture never needs more height than that shape gives it.
  const shape = space.height / space.width;
  const inner = wide.map((row) => Math.max(Math.min(...row) >= space.boxMin * WIDE_ENOUGH ? 0 : space.innerMin, Math.min(share, (Math.max(...row) - space.pad * 2) * shape)));
  const used = rows.length * words + inner.reduce((sum, height) => sum + height, 0);
  const gap = rows.length > 1 ? Math.max(space.gapY, Math.min(WIDEST_GAP * space.gapY, (space.height - MARGIN * 2 - used) / (rows.length - 1))) : 0;
  const tall = used + gap * (rows.length - 1) + MARGIN * 2;
  const height = Math.max(space.height, tall);

  const boxes: PlacedBox[] = [];
  const rowOf = new Map<string, number>();
  const placed = new Map<string, PlacedBox>();
  const levels: PlateRow[] = [];
  let y = MARGIN + (height - tall) / 2;
  rows.forEach((row, at) => {
    const boxHeight = words + inner[at]!;
    let x = (space.width - [...wide[at]!, ...gaps[at]!].reduce((sum, width) => sum + width, 0)) / 2;
    row.forEach((node, position) => {
      const width = wide[at]![position]!;
      const own = { x, y, width, height: boxHeight };
      const box = { id: node.id, ...rounded(own), ...furnish(own, space) };
      boxes.push(box);
      placed.set(node.id, box);
      rowOf.set(node.id, at);
      x += width + (gaps[at]![position] ?? 0);
    });
    const own = boxes.slice(-row.length);
    const beside = Math.min(space.gapX, MARGIN) / 2;
    levels.push({
      top: round(y), bottom: round(y + boxHeight),
      lanes: [own[0]!.x - beside, ...own.slice(1).map((box, position) => (own[position]!.x + own[position]!.width + box.x) / 2), own.at(-1)!.x + own.at(-1)!.width + beside].map(round),
    });
    y += boxHeight + gap;
  });
  return { width: space.width, height: round(height), rows: levels, boxes, lines: route(plate, boxes, placed, rowOf, levels, space) };
}

function route(plate: AtlasPlate, boxes: readonly PlacedBox[], placed: ReadonlyMap<string, PlacedBox>, rowOf: ReadonlyMap<string, number>, levels: readonly PlateRow[], space: PlateSpace): PlacedLine[] {
  const pairs = new Map<string, { above: string; below: string; down?: AtlasLink; up?: AtlasLink }>();
  for (const link of plate.links) {
    const [from, to] = [placed.get(link.from), placed.get(link.to)];
    if (!from || !to) continue;
    const falls = rowOf.get(link.from)! < rowOf.get(link.to)! || (rowOf.get(link.from) === rowOf.get(link.to) && from.x < to.x);
    const [above, below] = falls ? [link.from, link.to] : [link.to, link.from];
    const key = linkKey({ from: above, to: below });
    pairs.set(key, { ...pairs.get(key) ?? { above, below }, [falls ? "down" : "up"]: link });
  }
  const lines = [...pairs.values()];
  const middle = (id: string) => { const box = placed.get(id)!; return box.x + box.width / 2; };

  const level = (line: { above: string; below: string }) => rowOf.get(line.above) === rowOf.get(line.below);
  /** Side by side, so a short arrow joins them. */
  const beside = (line: { above: string; below: string }) => {
    if (!level(line)) return false;
    const own = boxes.filter((box) => rowOf.get(box.id) === rowOf.get(line.above));
    return Math.abs(own.findIndex((box) => box.id === line.above) - own.findIndex((box) => box.id === line.below)) === 1;
  };
  /** Spreads the lines that meet one edge of a box along it, in the order of where they come from. */
  const ports = new Map<string, number>();
  for (const box of boxes) {
    const spread = (touching: typeof lines, other: (line: typeof lines[number]) => string, side: string) => {
      const ordered = [...touching].sort((a, b) => middle(other(a)) - middle(other(b)));
      ordered.forEach((line, at) => ports.set(`${side}\n${linkKey({ from: line.above, to: line.below })}`, box.x + box.width * (0.18 + 0.64 * (at + 0.5) / ordered.length)));
    };
    spread(lines.filter((line) => !beside(line) && (line.above === box.id || (line.below === box.id && level(line)))), (line) => line.above === box.id ? line.below : line.above, `out:${box.id}`);
    spread(lines.filter((line) => line.below === box.id && !level(line)), (line) => line.above, `in:${box.id}`);
  }

  const taken = new Map<string, number>();

  return lines.map((line) => {
    const key = linkKey({ from: line.above, to: line.below });
    const [first, last] = [rowOf.get(line.above)!, rowOf.get(line.below)!];
    const start = ports.get(`out:${line.above}\n${key}`) ?? 0;
    const implied = (!line.down || plate.implied.has(linkKey(line.down))) && (!line.up || plate.implied.has(linkKey(line.up)));
    if (beside(line)) {
      const [left, right] = [placed.get(line.above)!, placed.get(line.below)!];
      const at = round(left.y + space.head / 2);
      return { ...line, implied, d: `M${round(left.x + left.width)} ${at}H${right.x}` };
    }
    if (first === last) {
      const end = ports.get(`out:${line.below}\n${key}`)!;
      const { bottom } = levels[first]!;
      const deep = bottom + space.gapY * 0.55;
      return { ...line, implied, d: `M${round(start)} ${bottom}C${round(start)} ${round(deep)} ${round(end)} ${round(deep)} ${round(end)} ${bottom}` };
    }
    const end = ports.get(`in:${line.below}\n${key}`)!;
    let [x, y] = [start, levels[first]!.bottom];
    let d = `M${round(x)} ${round(y)}`;
    const to = (nextX: number, nextY: number) => {
      const bend = (nextY - y) / 2;
      d += `C${round(x)} ${round(y + bend)} ${round(nextX)} ${round(nextY - bend)} ${round(nextX)} ${round(nextY)}`;
      [x, y] = [nextX, nextY];
    };
    for (let row = first + 1; row < last; row += 1) {
      const { top, bottom, lanes } = levels[row]!;
      const ideal = x + (end - x) * (top - y) / (levels[last]!.top - y);
      const lane = nearest(lanes, ideal);
      const slot = `${row}:${lane}`;
      const count = taken.get(slot) ?? 0;
      taken.set(slot, count + 1);
      // Lines that share a gap run side by side instead of on top of each other.
      const shifted = lane + ((count % 2 ? 1 : -1) * Math.ceil(count / 2) * 3) % Math.max(4, space.gapX / 2);
      to(shifted, top - 2);
      d += `V${round(bottom + 2)}`;
      y = bottom + 2;
    }
    to(end, levels[last]!.top);
    return { ...line, implied, d };
  });
}

const nearest = (lanes: readonly number[], x: number) => lanes.reduce((best, lane) => Math.abs(lane - x) < Math.abs(best - x) ? lane : best);

/** Tracks that share a gap run beside each other: how far above a row, and how far to the side of a lane. */
const TRACKS = [[9, 0], [13, 4], [5, -4]] as const;

/**
 * A way between two points on the top edges of boxes that stays in the gaps, so
 * it crosses no words. `slot` picks one of three tracks through a shared gap.
 */
export function trackBetween(layout: PlateLayout, from: Point, to: Point, slot = 0): string {
  const [lift, shift] = TRACKS[slot % TRACKS.length]!;
  const [upper, lower] = from.y <= to.y ? [from, to] : [to, from];
  const rowOf = (point: Point) => layout.rows.reduce((best, row, at) => Math.abs(row.top - point.y) < Math.abs(layout.rows[best]!.top - point.y) ? at : best, 0);
  const [first, last] = [rowOf(upper), rowOf(lower)];
  const points: Point[] = [upper, { x: upper.x, y: upper.y - lift }];
  let x = upper.x;
  for (let row = first; row < last; row += 1) {
    const lane = nearest(layout.rows[row]!.lanes, (x + lower.x) / 2) + shift;
    points.push({ x: lane, y: layout.rows[row]!.top - lift }, { x: lane, y: layout.rows[row + 1]!.top - lift });
    x = lane;
  }
  points.push({ x: lower.x, y: lower.y - lift }, lower);
  return softened(from === upper ? points : points.reverse());
}

/** Straight stretches with their corners taken off. */
function softened(points: readonly Point[], radius = 7): string {
  const path = points.filter((point, at) => at === 0 || Math.hypot(point.x - points[at - 1]!.x, point.y - points[at - 1]!.y) > 0.5);
  const towards = (from: Point, to: Point, distance: number): Point => {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    return { x: from.x + (to.x - from.x) * distance / length, y: from.y + (to.y - from.y) * distance / length };
  };
  const write = ({ x, y }: Point) => `${round(x)} ${round(y)}`;
  let d = `M${write(path[0]!)}`;
  for (let at = 1; at < path.length - 1; at += 1) {
    const [before, here, after] = [path[at - 1]!, path[at]!, path[at + 1]!];
    const cut = Math.min(radius, Math.hypot(before.x - here.x, before.y - here.y) / 2, Math.hypot(after.x - here.x, after.y - here.y) / 2);
    d += `L${write(towards(here, before, cut))}Q${write(here)} ${write(towards(here, after, cut))}`;
  }
  return path.length > 1 ? `${d}L${write(path.at(-1)!)}` : d;
}
