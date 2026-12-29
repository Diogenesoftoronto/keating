/**
 * Places a flow diagram. Nodes sit in layers that follow the arrows; a chain too
 * long for one row folds back under itself. The same graph always lands in the
 * same places, and every node and edge keeps its id, so motion can find it.
 */
import type { CodeExplainerEdge, CodeExplainerGraph, CodeExplainerNode } from "../../packages/learner-contracts/src/code-explainer.js";
import { textWidth, wordParts, wrapText } from "./text.js";

export interface FlowPoint { x: number; y: number }
export interface FlowRect { x: number; y: number; width: number; height: number }

export interface PlacedNode extends FlowRect {
  id: string;
  label: string[];
  /** The symbol or file a node stands for, cut to fit on one line. */
  detail: string;
}

export interface PlacedEdge {
  id: string;
  from: string;
  to: string;
  /** SVG path from the source to the base of the arrowhead. */
  path: string;
  /** Points along the path, close enough together to test for collisions. */
  trace: FlowPoint[];
  tip: FlowPoint;
  /** Direction of travel at the tip, in degrees clockwise from the right. */
  angle: number;
  label?: FlowRect & { lines: string[] };
}

export interface FlowPlan {
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  /** Type size of the node labels. */
  size: number;
  /** Draw every coordinate at this scale to fit the area. Below 1 only for a crowded diagram. */
  scale: number;
  /** The part of the area the diagram fills. */
  bounds: FlowRect;
}

/** A diagram on a sheet of some size, with the area its labels cover that they should not. */
type Drawing = Omit<FlowPlan, "bounds"> & { hidden: number };

export const EDGE_LABEL_SIZE = 20;
export const NODE_PADDING = 24;
export const DETAIL_RATIO = 0.7;
const HEAD = 16;
const LABEL_LINE = 26;
const TURN = 72;
/** Widest a label may be where it sits between two columns, and the arrow that must stay visible around it. */
const LABEL_ROOM = 140;
const LABEL_MARGIN = 44;
/** How much larger each sheet is than the last, for a diagram that does not fit. */
const SHRINK = 1.15;
/** What a cut name costs next to the choices below: one is better than a fold, and several are not. */
const CUT = 0.7;
/** How many nodes may share a layer. The natural layers come first; narrower ones trade height for width. */
const LAYER_CAPS = [Infinity, 4, 3, 2, 1];

/** One way to set a diagram, with how much is given up by choosing it. */
interface Choice { along: boolean; bands: number; cap: number; size: number; lines: number; breaks: Breaks; cost: number }

/** Where a label may start a new line: between words, inside a name where its parts join, or anywhere. */
type Breaks = "words" | "parts" | "anywhere";
const BREAKS: ReadonlyArray<readonly [Breaks, number]> = [["words", 0], ["parts", 3], ["anywhere", 9]];

/**
 * Every way worth trying, the best first: large type, natural layers, few rows, whole names, arrows that run
 * along the longer side of the area. Type smaller than the last size is reached by scaling the whole diagram.
 */
const CHOICES: readonly Choice[] = BREAKS.flatMap(([breaks, broken]) => [[32, 0], [30, 1], [28, 2], [26, 3.5], [24, 5.5], [22, 8]].flatMap(([size, small]) =>
  [[2, 0], [3, 2], [5, 5]].flatMap(([lines, tall]) => [0, 4, 4.5, 5, 6].flatMap((narrow, cap) => [1, 2, 3].flatMap((bands) => [true, false].map((along): Choice =>
    ({ along, bands, cap, size: size!, lines: lines!, breaks, cost: broken + small! + tall! + narrow + (bands - 1) * 0.8 + (along ? 0 : 2.2) }))))))).sort((left, right) => left.cost - right.cost);

/** A node, or the room an edge needs to pass a layer it only crosses. */
interface Item { node?: CodeExplainerNode; layer: number; order: number; cross: number; above: Item[]; below: Item[] }
interface Route { edge: CodeExplainerEdge; items: Item[]; backward: boolean }

/** Where a row folds, an arrow drops straight down when nothing sits between its ends. */
const dropsStraight = (layers: readonly Item[][], from: Item, to: Item): boolean =>
  Boolean(from.node && to.node) && layers[from.layer]!.at(-1) === from && layers[to.layer]![0] === to;

function assignLayers(graph: CodeExplainerGraph, cap: number): { layers: Map<string, number>; backward: Set<string> } {
  const layers = new Map(graph.nodes.map((node) => [node.id, 0]));
  const backward = new Set<string>();
  if (!graph.edges.length) {
    graph.nodes.forEach((node, index) => layers.set(node.id, index));
    return { layers, backward };
  }
  const state = new Map<string, "open" | "done">();
  const ordered: string[] = [];
  const visit = (id: string) => {
    state.set(id, "open");
    for (const edge of graph.edges) {
      if (edge.from !== id) continue;
      if (state.get(edge.to) === "open") backward.add(edge.id);
      else if (!state.has(edge.to)) visit(edge.to);
    }
    state.set(id, "done");
    ordered.unshift(id);
  };
  // Start from the nodes nothing points at, so an arrow is only called backward when it closes a loop.
  const targets = new Set(graph.edges.map((edge) => edge.to));
  for (const node of [...graph.nodes.filter((entry) => !targets.has(entry.id)), ...graph.nodes]) if (!state.has(node.id)) visit(node.id);
  const forward = graph.edges.map((edge) => backward.has(edge.id) ? { from: edge.to, to: edge.from } : edge);
  const sharing = (layer: number) => [...layers.values()].filter((other) => other === layer).length;
  for (const id of ordered) layers.set(id, -1);
  for (const id of ordered) {
    let layer = Math.max(0, ...forward.filter((edge) => edge.to === id).map((edge) => layers.get(edge.from)! + 1));
    while (sharing(layer) >= cap) layer++;
    layers.set(id, layer);
  }
  // A start that only feeds a later layer sits right before it instead of at the far end.
  for (const id of [...ordered].reverse()) {
    if (forward.some((edge) => edge.to === id)) continue;
    const next = Math.min(...forward.filter((edge) => edge.from === id).map((edge) => layers.get(edge.to)!)) - 1;
    if (Number.isFinite(next) && sharing(next) < cap) layers.set(id, next);
  }
  const used = [...new Set(layers.values())].sort((left, right) => left - right);
  for (const [id, layer] of layers) layers.set(id, used.indexOf(layer));
  return { layers, backward };
}

function crossings(layers: readonly Item[][]): number {
  let count = 0;
  for (const layer of layers) {
    const links = layer.flatMap((item) => item.below.map((below) => [item.order, below.order] as const));
    links.forEach(([from, to], index) => {
      for (const [otherFrom, otherTo] of links.slice(index + 1)) if ((from - otherFrom) * (to - otherTo) < 0) count++;
    });
  }
  return count;
}

/** Orders each layer so arrows cross as little as a few sweeps can manage. */
function orderLayers(layers: Item[][]): void {
  const number = (layer: Item[]) => layer.forEach((item, order) => { item.order = order; });
  layers.forEach(number);
  let best = layers.map((layer) => [...layer]);
  let fewest = crossings(layers);
  for (let sweep = 0; sweep < 8 && fewest > 0; sweep++) {
    const down = sweep % 2 === 0;
    for (const index of down ? layers.keys() : [...layers.keys()].reverse()) {
      const weight = new Map(layers[index]!.map((item) => {
        const near = down ? item.above : item.below;
        return [item, near.length ? near.reduce((sum, other) => sum + other.order, 0) / near.length : item.order];
      }));
      layers[index]!.sort((left, right) => weight.get(left)! - weight.get(right)! || left.order - right.order);
      number(layers[index]!);
    }
    const count = crossings(layers);
    if (count < fewest) {
      fewest = count;
      best = layers.map((layer) => [...layer]);
    }
  }
  best.forEach((layer, index) => {
    layers[index] = layer;
    number(layer);
  });
}

/** The closest positions to `wanted` that keep their order and spacing and stay between the bounds. */
function spread(wanted: readonly number[], halves: readonly number[], gap: number, extent: number): number[] {
  const offsets = halves.map((_, index) => halves.slice(0, index).reduce((sum, half, position) => sum + half + gap + halves[position + 1]!, 0));
  const blocks: Array<{ sum: number; count: number }> = [];
  wanted.forEach((position, index) => {
    blocks.push({ sum: position - offsets[index]!, count: 1 });
    while (blocks.length > 1) {
      const last = blocks.at(-1)!;
      const before = blocks.at(-2)!;
      if (before.sum / before.count <= last.sum / last.count) break;
      blocks.splice(-2, 2, { sum: before.sum + last.sum, count: before.count + last.count });
    }
  });
  const lowest = halves[0]!;
  const highest = extent - offsets.at(-1)! - halves.at(-1)!;
  const settled = blocks.flatMap((block) => Array.from({ length: block.count }, () => Math.max(lowest, Math.min(highest, block.sum / block.count))));
  return settled.map((position, index) => position + offsets[index]!);
}

/** What a node stands for, and the least of it that is worth a wider box: a path may lose its folders, a symbol nothing. */
function detailOf({ label, path = "", symbol }: CodeExplainerNode): { text: string; least: string; symbol: boolean } {
  // A symbol the label already names would only repeat it.
  if (symbol && symbol !== label.replace(/\(\)$/, "")) return { text: symbol, least: symbol, symbol: true };
  const folder = path.lastIndexOf("/");
  return { text: path, least: path.endsWith(`/${label}`) ? "" : folder > 0 ? `…${path.slice(folder)}` : path, symbol: false };
}

function detailText(node: CodeExplainerNode, size: number, width: number): string {
  const { text, symbol } = detailOf(node);
  const fits = (part: string) => textWidth(part, "code", size) <= width;
  if (fits(text)) return text;
  const keep = Math.max(1, Math.floor(width / textWidth("m", "code", size)) - 1);
  if (symbol) return `${text.slice(0, keep)}…`;
  // Under the name of a file, its folders say more than the name again.
  const shown = text.endsWith(`/${node.label}`) ? text.slice(0, -node.label.length) : text;
  if (fits(shown)) return shown;
  const folder = shown.slice(0, -1).indexOf("/", shown.length - keep);
  return `…${shown.slice(folder < 0 ? -keep : folder)}`;
}

interface Shape { horizontal: boolean; perBand: number; size: number; width: number; height: number; gaps: number[]; crossGap: number; bandGap: number; extents: number[]; /** Names that are not whole. */ cut: number }

const nodeHeight = (lines: number, size: number, hasDetail: boolean): number =>
  Math.round(NODE_PADDING * 2 + lines * size * 1.25 + (hasDetail ? size * DETAIL_RATIO * 1.25 + 8 : 0));

const total = (numbers: readonly number[]): number => numbers.reduce((sum, value) => sum + value, 0);

/**
 * Space between neighbouring columns (or rows, when arrows run down): enough for
 * the labels that sit there. `wanted` is what rows would take if they could, so
 * that an arrow shows on both sides of its label, and labels which share a gap
 * can sit one above the other.
 */
function columnGaps({ layers, routes }: Arrangement, horizontal: boolean, perBand: number): { gaps: number[]; wanted: number[] } {
  const columns = Math.min(perBand, layers.length);
  const gaps = new Array<number>(columns - 1).fill(horizontal ? 104 : 60);
  const labels = new Array<number>(columns - 1).fill(0);
  for (const { edge, items } of routes) {
    if (!edge.label) continue;
    const room = horizontal ? Math.min(LABEL_ROOM, textWidth(edge.label, "code", EDGE_LABEL_SIZE) + 20) + LABEL_MARGIN : 78;
    for (const { layer } of items.slice(0, -1)) {
      const column = layer % perBand;
      if (column === perBand - 1) continue;
      const place = Math.floor(layer / perBand) % 2 ? columns - 2 - column : column;
      gaps[place] = Math.max(gaps[place]!, Math.ceil(room));
      labels[place]!++;
    }
  }
  return { gaps, wanted: gaps.map((gap, place) => horizontal || !labels[place] ? gap : gap + LABEL_LINE * 1.5 * Math.min(4, labels[place]!)) };
}

/** How the node labels break, worked out once per size: the search asks thousands of times. */
interface Labels {
  /** What has to fit on one line. A name too long for any box may break, or the search would never end. */
  longest: (breaks: Breaks, size: number) => number;
  /** Lines the tallest label takes at a width. */
  lines: (size: number, width: number) => number;
  /** How many names do not fit on a line of their own at a width. */
  cut: (size: number, width: number) => number;
}

function measureLabels(graph: CodeExplainerGraph): Labels {
  const known = new Map<string, number>();
  const once = (key: string, measure: () => number): number => {
    if (!known.has(key)) known.set(key, measure());
    return known.get(key)!;
  };
  const words = graph.nodes.flatMap((node) => node.label.trim().split(/\s+/));
  const pieces = { words, parts: words.flatMap(wordParts), anywhere: [] };
  const details = graph.nodes.map((node) => detailOf(node).least);
  return {
    longest: (breaks, size) => once(`${breaks} ${size}`, () => Math.max(0, ...pieces[breaks].map((piece) => textWidth(piece, "code", size)))),
    lines: (size, width) => once(`${size} ${width}`, () => Math.max(...graph.nodes.map((node) => wrapText(node.label, "code", size, width).length))),
    cut: (size, width) => once(`cut ${size} ${width}`, () => words.filter((word) => textWidth(word, "code", size) > width).length
      + details.filter((detail) => textWidth(detail, "code", size * DETAIL_RATIO) > width).length),
  };
}

/**
 * Node size and spacing for one way of arranging the layers, or null when it does not fit the area.
 * Nodes are as narrow as they can be with the fewest names cut.
 */
function shapeFor(graph: CodeExplainerGraph, labels: Labels, arrangement: Arrangement, area: { width: number; height: number }, horizontal: boolean, { bands, size, lines: maximumLines, breaks }: Choice): Shape | null {
  const { layers } = arrangement;
  const labelled = graph.edges.some((edge) => edge.label);
  const perBand = Math.ceil(layers.length / bands);
  const { gaps, wanted } = columnGaps(arrangement, horizontal, perBand);
  const crossGap = horizontal ? 40 : 44;
  const bandGap = labelled ? 104 : 84;
  const folds = Array.from({ length: bands - 1 }, (_, band) => layers[(band + 1) * perBand - 1] ?? []).flat();
  const loops = !horizontal || folds.some((item) => item.below.some((next) => !dropsStraight(layers, item, next)));
  const turns = bands > 1 && loops ? TURN * 2 : 0;
  const main = (horizontal ? area.width : area.height) - turns;
  const cross = horizontal ? area.height : area.width;
  const counts = Array.from({ length: bands }, (_, band) => Math.max(1, ...layers.slice(band * perBand, (band + 1) * perBand).map((layer) => layer.length)));
  const hasDetail = graph.nodes.some((node) => node.symbol || node.path);
  const widest = Math.min(440, horizontal ? (main - total(gaps)) / perBand
    : (cross - (bands - 1) * bandGap - total(counts.map((count) => (count - 1) * crossGap))) / total(counts));
  let best: Shape | null = null;
  for (let width = 200; width <= widest && best?.cut !== 0; width += 20) {
    const inner = width - NODE_PADDING * 2;
    const cut = labels.cut(size, inner);
    if (labels.longest(breaks, size) > inner || (best && cut >= best.cut)) continue;
    const lines = labels.lines(size, inner);
    if (lines > maximumLines) continue;
    const height = nodeHeight(lines, size, hasDetail);
    const crossSize = horizontal ? height : width;
    const extents = counts.map((count) => count * crossSize + (count - 1) * crossGap);
    if (total(extents) + (bands - 1) * bandGap > cross) continue;
    const spare = main - perBand * (horizontal ? width : height) - total(gaps);
    if (spare < 0) continue;
    const granted = Math.min(1, spare / Math.max(1, total(wanted) - total(gaps)));
    best = { horizontal, perBand, size, width, height, gaps: gaps.map((gap, place) => gap + (wanted[place]! - gap) * granted), crossGap, bandGap, extents, cut };
  }
  return best;
}

/** The items of a graph in ordered layers, with the way each edge runs through them. */
interface Arrangement { layers: Item[][]; items: Map<string, Item>; routes: Route[] }

function arrange(graph: CodeExplainerGraph, cap: number): Arrangement {
  const { layers: layerOf, backward } = assignLayers(graph, cap);
  const layers: Item[][] = Array.from({ length: Math.max(...layerOf.values()) + 1 }, () => []);
  const add = (layer: number, node?: CodeExplainerNode): Item => {
    const item: Item = { node, layer, order: 0, cross: 0, above: [], below: [] };
    layers[layer]!.push(item);
    return item;
  };
  const items = new Map(graph.nodes.map((node) => [node.id, add(layerOf.get(node.id)!, node)]));
  const routes = graph.edges.map((edge): Route => {
    const isBackward = backward.has(edge.id);
    const [start, end] = (isBackward ? [edge.to, edge.from] : [edge.from, edge.to]).map((id) => items.get(id)!);
    const path = [start!];
    for (let layer = start!.layer + 1; layer < end!.layer; layer++) path.push(add(layer));
    path.push(end!);
    path.slice(1).forEach((item, index) => {
      path[index]!.below.push(item);
      item.above.push(path[index]!);
    });
    return { edge, items: path, backward: isBackward };
  });
  orderLayers(layers);
  return { layers, items, routes };
}

/** The best choice that fits the area. */
function chooseShape(graph: CodeExplainerGraph, labels: Labels, arrangements: readonly Arrangement[], area: { width: number; height: number }): { arrangement: Arrangement; shape: Shape } | null {
  const landscape = area.width >= area.height;
  let best: { arrangement: Arrangement; shape: Shape; cost: number } | null = null;
  for (const choice of CHOICES) {
    if (best && choice.cost >= best.cost) break;
    const arrangement = arrangements[choice.cap]!;
    if (choice.bands > arrangement.layers.length) continue;
    const shape = shapeFor(graph, labels, arrangement, area, choice.along === landscape, choice);
    const cost = choice.cost + (shape?.cut ?? 0) * CUT;
    if (shape && (!best || cost < best.cost)) best = { arrangement, shape, cost };
  }
  return best;
}

const distance = (left: FlowPoint, right: FlowPoint): number => Math.sqrt((left.x - right.x) ** 2 + (left.y - right.y) ** 2);
const overlaps = (left: FlowRect, right: FlowRect, margin: number): boolean =>
  left.x < right.x + right.width + margin && right.x < left.x + left.width + margin && left.y < right.y + right.height + margin && right.y < left.y + left.height + margin;

export function layoutFlow(graph: CodeExplainerGraph, area: { width: number; height: number }): FlowPlan {
  // A crowded diagram is laid out on a larger sheet and shown smaller.
  const arrangements = LAYER_CAPS.map((cap) => arrange(graph, cap));
  const labels = measureLabels(graph);
  const draw = (scale: number): Drawing | null => {
    const sheet = { width: area.width * scale, height: area.height * scale };
    const chosen = chooseShape(graph, labels, arrangements, sheet);
    return chosen && { ...placeFlow(graph, sheet, chosen), scale: 1 / scale };
  };
  let scale = 1;
  let plan = draw(scale);
  while (!plan) plan = draw(scale *= SHRINK);
  // Labels that still cover something may find room on a sheet that is a little larger again.
  for (let tries = 0; plan.hidden && tries < 3; tries++) {
    const roomier = draw(scale *= SHRINK);
    if (roomier && roomier.hidden < plan.hidden) plan = roomier;
  }
  const corners = [...plan.nodes, ...plan.edges.flatMap((edge) => edge.label ?? [])].flatMap((rect) => [{ x: rect.x, y: rect.y }, { x: rect.x + rect.width, y: rect.y + rect.height }]);
  const reached = [...corners, ...plan.edges.flatMap((edge) => edge.trace)];
  const [left, top] = [Math.min(...reached.map((point) => point.x)), Math.min(...reached.map((point) => point.y))];
  const bounds = { x: left, y: top, width: Math.max(...reached.map((point) => point.x)) - left, height: Math.max(...reached.map((point) => point.y)) - top };
  const { nodes, edges, size } = plan;
  return { nodes, edges, size, scale: plan.scale, bounds };
}

function placeFlow(graph: CodeExplainerGraph, area: { width: number; height: number }, { arrangement: { layers, items, routes }, shape }: { arrangement: Arrangement; shape: Shape }): Omit<Drawing, "scale"> {
  const { horizontal, perBand, width, height } = shape;
  const mainSize = horizontal ? width : height;
  const crossSize = horizontal ? height : width;
  const bandOf = (item: Item) => Math.floor(item.layer / perBand);
  const halfOf = (item: Item) => item.node ? crossSize / 2 : 18;

  // Settle positions across the layers: start centred, then let neighbours pull each other straight.
  const extents = shape.extents.map((extent, band) => Math.max(extent, ...layers.slice(band * perBand, (band + 1) * perBand).map((layer) =>
    layer.reduce((sum, item) => sum + halfOf(item) * 2, 0) + (layer.length - 1) * shape.crossGap)));
  const settle = (layer: Item[], wanted: (item: Item) => number) => {
    const positions = spread(layer.map(wanted), layer.map(halfOf), shape.crossGap, extents[bandOf(layer[0]!)]!);
    layer.forEach((item, index) => { item.cross = positions[index]!; });
  };
  for (const layer of layers) settle(layer, () => extents[bandOf(layer[0]!)]! / 2);
  for (let pass = 0; pass < 6; pass++) {
    const down = pass % 2 === 0;
    for (const layer of down ? layers : [...layers].reverse()) {
      settle(layer, (item) => {
        const near = (down ? item.above : item.below).filter((other) => bandOf(other) === bandOf(item));
        return near.length ? near.reduce((sum, other) => sum + other.cross, 0) / near.length : item.cross;
      });
    }
  }

  const columns = Math.min(perBand, layers.length);
  const mainLength = columns * mainSize + total(shape.gaps);
  const crossLength = total(extents) + (extents.length - 1) * shape.bandGap;
  const mainStart = ((horizontal ? area.width : area.height) - mainLength) / 2;
  const crossStart = ((horizontal ? area.height : area.width) - crossLength) / 2;
  const directionOf = (item: Item) => bandOf(item) % 2 ? -1 : 1;
  const mainOf = (item: Item) => {
    const column = item.layer % perBand;
    const place = directionOf(item) > 0 ? column : columns - 1 - column;
    return mainStart + place * mainSize + total(shape.gaps.slice(0, place));
  };
  const crossOf = (item: Item) => crossStart + extents.slice(0, bandOf(item)).reduce((sum, extent) => sum + extent + shape.bandGap, 0) + item.cross;
  const point = (main: number, cross: number): FlowPoint => horizontal ? { x: main, y: cross } : { x: cross, y: main };

  const nodes = graph.nodes.map((node): PlacedNode => {
    const item = items.get(node.id)!;
    const corner = point(mainOf(item), crossOf(item) - crossSize / 2);
    const inner = width - NODE_PADDING * 2;
    return {
      id: node.id, x: corner.x, y: corner.y, width, height,
      label: wrapText(node.label, "code", shape.size, inner), detail: detailText(node, shape.size * DETAIL_RATIO, inner),
    };
  });

  // Arrows that share a side of a node leave and arrive a little apart, in the order they will fan out.
  const drops = (from: Item, to: Item) => horizontal && bandOf(from) !== bandOf(to) && dropsStraight(layers, from, to);
  const ports = new Map<Item, { out: Route[]; in: Route[] }>([...items.values()].map((item) => [item, { out: [], in: [] }]));
  for (const route of routes) {
    if (!drops(route.items[0]!, route.items[1]!)) ports.get(route.items[0]!)!.out.push(route);
    if (!drops(route.items.at(-2)!, route.items.at(-1)!)) ports.get(route.items.at(-1)!)!.in.push(route);
  }
  const portOffset = (item: Item, side: "out" | "in", route: Route): number => {
    const shared = ports.get(item)![side].map((entry, index) => ({ entry, index, next: side === "out" ? entry.items[1]! : entry.items.at(-2)! }))
      .sort((left, right) => crossOf(left.next) - crossOf(right.next) || left.index - right.index);
    const step = Math.min(34, (crossSize - 40) / shared.length);
    return (shared.findIndex((entry) => entry.entry === route) - (shared.length - 1) / 2) * step;
  };

  const labelled: LabelRequest[] = [];
  const edges = routes.map((route): PlacedEdge => {
    // Each hop is a cubic from the far side of one item to the near side of the next.
    const hops: Array<[FlowPoint, FlowPoint, FlowPoint, FlowPoint]> = [];
    route.items.slice(1).forEach((item, index) => {
      const previous = route.items[index]!;
      if (drops(previous, item)) {
        const main = mainOf(item) + mainSize / 2;
        const [from, to] = [crossOf(previous) + crossSize / 2, crossOf(item) - crossSize / 2];
        hops.push([point(main, from), point(main, from + (to - from) / 3), point(main, to - (to - from) / 3), point(main, to)]);
        return;
      }
      const direction = directionOf(previous);
      const leaving = crossOf(previous) + (index === 0 ? portOffset(previous, "out", route) : 0);
      const arriving = crossOf(item) + (index === route.items.length - 2 ? portOffset(item, "in", route) : 0);
      const start = mainOf(previous) + (direction > 0 ? mainSize : 0);
      const end = mainOf(item) + (directionOf(item) > 0 ? 0 : mainSize);
      const reach = bandOf(previous) === bandOf(item) ? Math.abs(end - start) / 2 : TURN;
      if (index > 0) {
        const enter = mainOf(previous) + (direction > 0 ? 0 : mainSize);
        hops.push([point(enter, leaving), point(enter, leaving), point(start, leaving), point(start, leaving)]);
      }
      hops.push([point(start, leaving), point(start + direction * reach, leaving), point(end - directionOf(item) * reach, arriving), point(end, arriving)]);
    });
    if (route.backward) hops.reverse().forEach((hop) => hop.reverse());
    const last = hops.at(-1)!;
    const tip = last[3];
    // The last control point lies straight behind the tip, along the way the arrow arrives.
    const reach = distance(last[2], tip) || distance(last[0], tip);
    const from = distance(last[2], tip) ? last[2] : last[0];
    const along = { x: (tip.x - from.x) / reach, y: (tip.y - from.y) / reach };
    const base = { x: tip.x - along.x * HEAD, y: tip.y - along.y * HEAD };
    last[3] = base;
    const trace = hops.flatMap((hop) => Array.from({ length: 17 }, (_, index) => cubic(hop, index / 16)));
    const numbers = (value: FlowPoint) => `${Math.round(value.x * 10) / 10} ${Math.round(value.y * 10) / 10}`;
    const path = hops.map((hop, index) => `${index ? "" : `M${numbers(hop[0])}`}C${numbers(hop[1])} ${numbers(hop[2])} ${numbers(hop[3])}`).join("");
    const placed: PlacedEdge = {
      id: route.edge.id, from: route.edge.from, to: route.edge.to, path, trace, tip,
      angle: Math.abs(along.x) > Math.abs(along.y) ? along.x > 0 ? 0 : 180 : along.y > 0 ? 90 : 270,
    };
    if (route.edge.label) {
      const upright = !horizontal || (route.items.length === 2 && drops(route.items[0]!, route.items[1]!));
      labelled.push({ edge: placed, text: route.edge.label, limits: upright ? [220, LABEL_ROOM, 96] : [LABEL_ROOM, 96] });
    }
    return placed;
  });
  return { nodes, edges, size: shape.size, hidden: placeLabels(labelled, nodes, area) };
}

function cubic([start, first, second, end]: readonly [FlowPoint, FlowPoint, FlowPoint, FlowPoint], at: number): FlowPoint {
  const rest = 1 - at;
  const [a, b, c, d] = [rest * rest * rest, 3 * rest * rest * at, 3 * rest * at * at, at * at * at];
  return { x: a * start.x + b * first.x + c * second.x + d * end.x, y: a * start.y + b * first.y + c * second.y + d * end.y };
}

/** `limits` are the widths to try, widest first. */
interface LabelRequest { edge: PlacedEdge; text: string; limits: readonly number[] }
interface PlacedLabel extends FlowRect { lines: string[] }

const covered = (rect: FlowRect, taken: readonly FlowRect[]): number => taken.reduce((sum, other) => sum
  + Math.max(0, Math.min(rect.x + rect.width, other.x + other.width) - Math.max(rect.x, other.x)) * Math.max(0, Math.min(rect.y + rect.height, other.y + other.height) - Math.max(rect.y, other.y)), 0);

/** Gives every label a place of its own. One that finds none goes first on the next try, and those with room to spare make way. Returns how much is covered in the end. */
function placeLabels(requests: readonly LabelRequest[], nodes: readonly FlowRect[], area: { width: number; height: number }): number {
  let order = [...requests];
  let best = Infinity;
  for (let attempt = 0; attempt <= requests.length * 2 && best > 0; attempt++) {
    const taken = [...nodes];
    let stuck: LabelRequest | undefined;
    let hidden = 0;
    const labels = order.map((request) => {
      const label = placeLabel(request, taken, area);
      if (taken.some((other) => overlaps(label, other, 0))) stuck ??= request;
      hidden += covered(label, taken);
      taken.push(label);
      return label;
    });
    if (hidden < best) order.forEach((request, index) => { request.edge.label = labels[index]!; });
    best = Math.min(best, hidden);
    if (stuck) order = [stuck, ...order.filter((request) => request !== stuck)];
  }
  return requests.length ? best : 0;
}

/** Puts a label on its line, as near the middle as it can be without covering a node or another label. */
function placeLabel({ edge: { trace }, text, limits }: LabelRequest, taken: readonly FlowRect[], area: { width: number; height: number }): PlacedLabel {
  const spots = [...trace.keys()].sort((left, right) => Math.abs(left - trace.length / 2) - Math.abs(right - trace.length / 2) || left - right);
  let fallback: PlacedLabel | undefined;
  for (const limit of limits) {
    const lines = wrapText(text, "code", EDGE_LABEL_SIZE, limit);
    const width = Math.ceil(Math.max(...lines.map((line) => textWidth(line, "code", EDGE_LABEL_SIZE)))) + 20;
    const height = lines.length * LABEL_LINE + 10;
    // On the line first, then beside it.
    for (const [dx, dy] of [[0, 0], [0, -1], [0, 1], [-1, 0], [1, 0]] as const) {
      for (const index of spots) {
        const at = trace[index]!;
        const rect = {
          x: Math.max(0, Math.min(area.width - width, at.x - width / 2 + dx * (width / 2 + 14))),
          y: Math.max(0, Math.min(area.height - height, at.y - height / 2 + dy * (height / 2 + 14))), width, height, lines,
        };
        if (!taken.some((other) => overlaps(rect, other, 6))) return rect;
        if (!fallback || covered(rect, taken) < covered(fallback, taken)) fallback = rect;
      }
    }
  }
  return fallback!;
}
