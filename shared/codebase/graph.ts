/** Order and weight in the file graph: ranks, layers, cycles, and the paths worth following through it. */

/** The part of a file edge these functions read. */
export interface GraphEdge {
  to: number;
  reference?: true;
  /** Says nothing about which side comes first, so only `rankFiles` follows it. */
  loose?: true;
  /** Loose because the import waits until a function runs. */
  late?: true;
}

const isFirm = (edge: GraphEdge) => !edge.loose;
/** Whether the program goes along it that starts in `start`. What this file brings in only when it runs counts too, because it does run. */
const isTaken = (edge: GraphEdge, from: number, start: number) => !edge.loose || (from === start && edge.late === true);

export type Graph = ReadonlyArray<ReadonlyArray<GraphEdge>>;

const DAMPING = 0.85;
const ROUNDS = 50;

/**
 * PageRank in parts per million. `weights` says how likely a reader is to start
 * at each file, so that tests and examples say little about what matters. Only
 * sums, products and quotients are used, which every engine rounds alike.
 */
export function rankFiles(graph: Graph, weights: readonly number[]): number[] {
  const count = graph.length;
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!count || !total) return graph.map(() => 0);
  const start = weights.map((weight) => weight / total);
  let rank = start;
  for (let round = 0; round < ROUNDS; round += 1) {
    const next = new Array<number>(count).fill(0);
    let loose = 0;
    for (let from = 0; from < count; from += 1) {
      const targets = graph[from]!;
      if (!targets.length) { loose += rank[from]!; continue; }
      const share = rank[from]! / targets.length;
      for (const { to } of targets) next[to]! += share;
    }
    for (let at = 0; at < count; at += 1) next[at] = (1 - DAMPING) * start[at]! + DAMPING * (next[at]! + loose * start[at]!);
    rank = next;
  }
  return rank.map((value) => Math.round(value * 1_000_000));
}

/** Strongly connected groups (Tarjan), dependencies before dependants; each group is sorted. */
export function components(graph: Graph, follows: (edge: GraphEdge) => boolean = isFirm): number[][] {
  const count = graph.length;
  const found = new Int32Array(count).fill(-1);
  const low = new Int32Array(count);
  const isOpen = new Uint8Array(count);
  const open: number[] = [];
  const groups: number[][] = [];
  let clock = 0;
  for (let root = 0; root < count; root += 1) {
    if (found[root] !== -1) continue;
    const calls = [{ at: root, next: 0 }];
    while (calls.length) {
      const call = calls.at(-1)!;
      const { at } = call;
      if (call.next === 0) { found[at] = low[at] = clock; clock += 1; open.push(at); isOpen[at] = 1; }
      const edges = graph[at]!;
      let entered = false;
      while (call.next < edges.length) {
        const edge = edges[call.next]!;
        call.next += 1;
        if (!follows(edge)) continue;
        if (found[edge.to] === -1) { calls.push({ at: edge.to, next: 0 }); entered = true; break; }
        if (isOpen[edge.to]) low[at] = Math.min(low[at]!, found[edge.to]!);
      }
      if (entered) continue;
      if (call.next === 0) call.next = 1;
      calls.pop();
      const parent = calls.at(-1);
      if (parent) low[parent.at] = Math.min(low[parent.at]!, low[at]!);
      if (low[at] !== found[at]) continue;
      const group: number[] = [];
      for (let member = -1; member !== at;) { member = open.pop()!; isOpen[member] = 0; group.push(member); }
      groups.push(group.sort((a, b) => a - b));
    }
  }
  return groups;
}

/** 0 for what depends on nothing; everything else sits one above the highest thing it uses. A cycle shares one layer. */
export function layersOf(graph: Graph): number[] {
  const layers = new Array<number>(graph.length).fill(0);
  const group = new Int32Array(graph.length);
  const groups = components(graph);
  groups.forEach((members, at) => { for (const member of members) group[member] = at; });
  // Tarjan finishes a group only after everything it reaches.
  for (const members of groups) {
    let layer = 0;
    for (const member of members) for (const { to, loose } of graph[member]!) if (!loose && group[to] !== group[member]) layer = Math.max(layer, layers[to]! + 1);
    for (const member of members) layers[member] = layer;
  }
  return layers;
}

/** Groups of files that import each other in a circle, largest first. Uses without an import statement do not count. */
export function cyclesOf(graph: Graph): number[][] {
  return components(graph, (edge) => !edge.reference && !edge.loose).filter((group) => group.length > 1).sort((a, b) => b.length - a.length || a[0]! - b[0]!);
}

/** Every file reachable from `from`, with its distance. */
export function distancesFrom(graph: Graph, from: number): Map<number, number> {
  const distance = new Map([[from, 0]]);
  for (const at of distance.keys()) for (const edge of graph[at]!) if (isTaken(edge, at, from) && !distance.has(edge.to)) distance.set(edge.to, distance.get(at)! + 1);
  return distance;
}

/**
 * For every file reachable from `from`: its own weight and that of everything
 * reachable only through it. Summed up the dominator tree, which is found the
 * way Cooper, Harvey and Kennedy describe.
 */
export function carriedFrom(graph: Graph, from: number, weights: readonly number[]): Map<number, number> {
  const onwards = (at: number): number[] => graph[at]!.filter((edge) => isTaken(edge, at, from)).map(({ to }) => to);
  const finished: number[] = [];
  const seen = new Set([from]);
  const open = [{ at: from, ways: onwards(from), next: 0 }];
  while (open.length) {
    const top = open.at(-1)!;
    const to = top.ways[top.next];
    top.next += 1;
    if (to === undefined) { finished.push(top.at); open.pop(); } else if (!seen.has(to)) { seen.add(to); open.push({ at: to, ways: onwards(to), next: 0 }); }
  }
  const order = finished.reverse();
  const place = new Map(order.map((at, position) => [at, position]));
  const sources = order.map((): number[] => []);
  for (const at of order) for (const to of onwards(at)) sources[place.get(to)!]!.push(place.get(at)!);
  // Positions instead of files from here on: what passes on to a file always has the lower one.
  const through = new Int32Array(order.length).fill(-1);
  through[0] = 0;
  for (let changed = true; changed;) {
    changed = false;
    for (let at = 1; at < order.length; at += 1) {
      let common = -1;
      for (const source of sources[at]!) {
        if (through[source] === -1) continue;
        if (common === -1) { common = source; continue; }
        let other = source;
        while (common !== other) { while (common > other) common = through[common]!; while (other > common) other = through[other]!; }
      }
      if (through[at] !== common) { through[at] = common; changed = true; }
    }
  }
  const carried = order.map((at) => weights[at]!);
  for (let at = order.length - 1; at > 0; at -= 1) carried[through[at]!]! += carried[at]!;
  return new Map(order.map((at, position) => [at, carried[position]!]));
}

export interface WeighedPath {
  files: number[];
  score: number;
}

/** Walks kept at each step, and ways on from the start, when looking for the best path. */
const WIDTH = 60;
const WAYS = 12;

/**
 * The chains from `from` that pass through the most worthwhile files, at most
 * `limit` of them and `longest` files each, best first. `worth` may be negative
 * for files that would only stretch a path. A path never visits a file twice.
 */
export function pathsFrom(graph: Graph, from: number, worth: readonly number[], limit: number, longest: number): WeighedPath[] {
  const onwards = (at: number): number[] => [...new Set(graph[at]!.filter((edge) => isTaken(edge, at, from)).map(({ to }) => to))].filter((to) => Number.isFinite(worth[to]!));
  const inOrder = (a: WeighedPath, b: WeighedPath): number => {
    if (a.score !== b.score) return b.score - a.score;
    const at = a.files.findIndex((file, step) => file !== b.files[step]);
    return at < 0 ? a.files.length - b.files.length : a.files[at]! - (b.files[at] ?? -1);
  };
  const ways = onwards(from).filter((to) => to !== from).sort((a, b) => worth[b]! - worth[a]! || a - b).slice(0, WAYS).map((first) => {
    let best: WeighedPath = { files: [from, first], score: worth[first]! };
    let front = [best];
    for (let length = 3; length <= longest && front.length; length += 1) {
      front = front.flatMap(({ files, score }) => onwards(files.at(-1)!).filter((to) => !files.includes(to)).map((to) => ({ files: [...files, to], score: score + worth[to]! }))).sort(inOrder).slice(0, WIDTH);
      if (front[0] && front[0].score > best.score) best = front[0];
    }
    return best;
  }).sort(inOrder);
  const chosen: WeighedPath[] = [];
  for (const way of ways) {
    if (chosen.length >= limit || (chosen.length > 0 && way.score <= 0)) break;
    // A second path should show a reader something the first did not.
    if (chosen.every(({ files }) => way.files.slice(1).filter((file) => files.includes(file)).length * 2 < way.files.length)) chosen.push(way);
  }
  return chosen;
}
