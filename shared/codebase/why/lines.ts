/**
 * Which change wrote a line. No forge says so to a visitor who has not signed
 * in, but each of them serves a file as any commit left it, so earlier versions
 * are compared with the one being read, halving the distance each time.
 */
import { atMost } from "../servers.js";

export interface LineRange {
  startLine: number;
  endLine: number;
}

/** As much of a commit as finding a line's origin needs. */
export interface Step {
  sha: string;
  /** Id of its first parent; null for the first commit of a repository. */
  parent: string | null;
  /** How many parents it has. */
  parents: number;
}

export interface TracedChange {
  commit: string;
  /** The lines it wrote, numbered as they are now. */
  lines: LineRange[];
  /** The file came with this change, under this name. The lines can be older than that under another. */
  began?: true;
}

export interface LineTrace {
  /** The changes that made the lines what they are, newest first. */
  changes: TracedChange[];
  /** Lines that were there before the oldest change in the list. */
  older: LineRange[];
  /** Lines whose change could not be told. */
  unsure: LineRange[];
  /** The change that the declaration came with, or null when it was there before the oldest one in the list. Absent when it was not asked for or could not be told. */
  came?: Pick<TracedChange, "commit" | "began"> | null;
}

export interface TraceOptions {
  /** The file as it is being read. */
  text: string;
  /** Null when only the declaration matters. */
  range: LineRange | null;
  /** Something the file declares. All of its lines may be younger than it is, so it is looked for by itself. */
  declaration?: { isIn(earlier: string): boolean } | undefined;
  /** The commits that changed the file, newest first. */
  commits: readonly Step[];
  /** The file as one commit left it; null when it was not there. */
  read: (sha: string) => Promise<string | null>;
  /** How many of those to read at most, and up to a third more for the declaration alone. */
  most?: number | undefined;
  signal?: AbortSignal;
}

/** Whole files, so there is an end to it: enough for a function that fifteen changes wrote together. */
const MAX_READS = 60;
const MAX_CHARACTERS = 8_000_000;
/** What may be read on top of that for the declaration alone: its beginning matters most, and many lines can use up the rest. */
const MORE_FOR_ITSELF = 1 / 3;
const READS_AT_ONCE = 6;
/** Where to look first, counted in changes back from now. */
const LEAPS = [1, 2, 4, 8, 16, 32, 64];
/** Stands for the declaration among the numbers of the lines that are looked for. */
const ITSELF = 0;
/** How many more changes to try when the likeliest one turns out not to be it, as happens where branches ran side by side. */
const MORE_TRIES = 25;

/** Spacing, the kind of quote mark and a last comma are what formatting tools change. They say nothing about who wrote a line, so lines are compared without them. */
const linesOf = (text: string) => text.split(/\r\n|\r|\n/).map((line) => line.replace(/\s+/g, "").replace(/["`]/g, "'").replace(/[,;]+$/, ""));

/** Lines such as `}` and `else:` stand in every file many times over, so nobody can say which one is which. */
export function isTelling(line: string): boolean {
  return (line.match(/[\p{L}\p{N}_]/gu)?.length ?? 0) >= 3 && !/^\W*(?:else|end|endif|then|done|do|try|begin|break|continue|return|pass|finally|default|null|none|true|false)\W*$/i.test(line);
}

/** For each line of a file, the line of an earlier version that it was, or -1. Lines are compared as they stand here. */
export function matchLines(newer: readonly string[], older: readonly string[]): Int32Array {
  const found = new Int32Array(newer.length).fill(-1);
  const gaps: Array<[number, number, number, number]> = [[0, newer.length, 0, older.length]];
  while (gaps.length) {
    let [from, to, start, end] = gaps.pop()!;
    while (from < to && start < end && newer[from] === older[start]) found[from++] = start++;
    while (from < to && start < end && newer[to - 1] === older[end - 1]) found[--to] = --end;
    if (from === to || start === end) continue;
    const anchors = uniqueInOrder(newer, from, to, older, start, end);
    if (!anchors.length) {
      if ((to - from) * (end - start) <= 40_000) longestCommon(newer, from, to, older, start, end, found);
      continue;
    }
    for (const [line, was] of anchors) {
      found[line] = was;
      gaps.push([from, line, start, was]);
      [from, start] = [line + 1, was + 1];
    }
    gaps.push([from, to, start, end]);
  }
  followMoves(newer, older, found);
  return found;
}

/** Lines that occur once on each side of a gap and keep their order: the pairs that cannot be a coincidence. */
function uniqueInOrder(newer: readonly string[], from: number, to: number, older: readonly string[], start: number, end: number): Array<[number, number]> {
  const places = onlyPlaces(older, start, end);
  const pairs = [...onlyPlaces(newer, from, to)].flatMap(([text, line]): Array<[number, number]> => { const was = places.get(text); return line < 0 || was === undefined || was < 0 || !text ? [] : [[line, was]]; });
  // The longest run of pairs whose older lines also rise.
  const ends: number[] = [];
  const before = new Int32Array(pairs.length).fill(-1);
  pairs.forEach(([, was], at) => {
    let [low, high] = [0, ends.length];
    while (low < high) { const middle = (low + high) >> 1; if (pairs[ends[middle]!]![1] < was) low = middle + 1; else high = middle; }
    if (low) before[at] = ends[low - 1]!;
    ends[low] = at;
  });
  const run: Array<[number, number]> = [];
  for (let at = ends.at(-1) ?? -1; at >= 0; at = before[at]!) run.push(pairs[at]!);
  return run.reverse();
}

/** Where each text stands in a part of a file, or -1 when it stands there more than once. In the order of the file. */
function onlyPlaces(lines: readonly string[], from: number, to: number): Map<string, number> {
  const places = new Map<string, number>();
  for (let line = from; line < to; line += 1) places.set(lines[line]!, places.has(lines[line]!) ? -1 : line);
  return places;
}

function longestCommon(newer: readonly string[], from: number, to: number, older: readonly string[], start: number, end: number, found: Int32Array): void {
  const width = end - start + 1;
  const lengths = new Uint16Array((to - from + 1) * width);
  for (let line = to - from - 1; line >= 0; line -= 1) for (let was = width - 2; was >= 0; was -= 1) {
    lengths[line * width + was] = newer[from + line] === older[start + was] ? lengths[(line + 1) * width + was + 1]! + 1 : Math.max(lengths[(line + 1) * width + was]!, lengths[line * width + was + 1]!);
  }
  for (let line = 0, was = 0; line < to - from && was < width - 1;) {
    if (newer[from + line] === older[start + was]) found[from + line++] = start + was++;
    else if (lengths[(line + 1) * width + was]! >= lengths[line * width + was + 1]!) line += 1;
    else was += 1;
  }
}

/** A function that was moved keeps its lines, although they no longer stand in the same order as the rest. */
function followMoves(newer: readonly string[], older: readonly string[], found: Int32Array): void {
  const taken = new Set(found);
  const places = onlyPlaces(older, 0, older.length);
  for (const [text, line] of onlyPlaces(newer, 0, newer.length)) {
    const was = places.get(text);
    if (line < 0 || found[line]! >= 0 || was === undefined || was < 0 || taken.has(was) || !isTelling(text)) continue;
    for (const step of [1, -1]) {
      for (let [at, old] = [step > 0 ? line : line - 1, step > 0 ? was : was - 1]; newer[at] !== undefined && newer[at] === older[old] && found[at]! < 0 && !taken.has(old); at += step, old += step) { found[at] = old; taken.add(old); }
    }
  }
}

/** Finds the changes that made some lines of a file what they are now. */
export async function traceLines({ text, range, declaration, commits, read, most = MAX_READS, signal }: TraceOptions): Promise<LineTrace> {
  const now = range ? linesOf(text) : [];
  const lines: number[] = [];
  if (range) for (let line = Math.max(range.startLine, 1); line <= Math.min(range.endLine, now.length); line += 1) if (isTelling(now[line - 1]!)) lines.push(line);
  const wanted = declaration ? [...lines, ITSELF] : lines;

  const oneOfFew = atMost(READS_AT_ONCE);
  const versions = new Map<string, Promise<{ held: Pick<ReadonlySet<number>, "has">; exists: boolean } | null>>();
  let characters = 0;
  /** Which of them a commit's version of the file holds. Null once enough has been read for those that are asked about. */
  const holds = (sha: string, lines: readonly number[]) => {
    let version = versions.get(sha);
    if (!version) {
      const isEnough = versions.size >= most || characters > MAX_CHARACTERS;
      if (isEnough && (!lines.includes(ITSELF) || versions.size >= most * (1 + MORE_FOR_ITSELF))) return Promise.resolve(null);
      version = oneOfFew(async () => {
        signal?.throwIfAborted();
        const earlier = await read(sha);
        if (earlier === null) return { held: new Set<number>(), exists: false };
        characters += earlier.length;
        const match = matchLines(now, linesOf(earlier));
        // Reading the code takes longer than comparing lines, and most versions are never asked.
        let isDeclared: boolean | undefined;
        return { held: { has: (line) => line === ITSELF ? isDeclared ??= declaration!.isIn(earlier) : match[line - 1]! >= 0 }, exists: true };
      });
      versions.set(sha, version);
    }
    return version;
  };

  const origin = new Map<number, number>();
  const older: number[] = [];
  const began = new Set<number>();

  /** The change that wrote each of these lines, all of which the version after change `at` holds. */
  const settle = async (lines: readonly number[], at: number, tries: number): Promise<void> => {
    if (!lines.length || tries < 0) return;
    const { parent, parents } = commits[at]!;
    const before = parent === null ? { held: new Set<number>(), exists: false } : await holds(parent, lines);
    if (!before) return;
    const kept = lines.filter((line) => before.held.has(line));
    // A merge only brings together what others wrote.
    if (parents < 2) for (const line of lines) if (!before.held.has(line)) origin.set(line, at);
    if (!before.exists) began.add(at);
    if (at + 1 === commits.length) { older.push(...kept); return; }
    const left = parents < 2 ? kept : lines;
    if (!left.length) return;
    const next = await holds(commits[at + 1]!.sha, left);
    if (next) await Promise.all([settle(left.filter((line) => next.held.has(line)), at + 1, tries - 1), skip(left.filter((line) => !next.held.has(line)), at + 1, tries - 1)]);
  };
  /** Passes over changes that were made on another branch, where these lines were not yet. */
  const skip = async (lines: readonly number[], at: number, tries: number): Promise<void> => {
    if (!lines.length || tries < 0 || at + 1 >= commits.length) return;
    const next = await holds(commits[at + 1]!.sha, lines);
    if (next) await Promise.all([settle(lines.filter((line) => next.held.has(line)), at + 1, tries - 1), skip(lines.filter((line) => !next.held.has(line)), at + 1, tries - 1)]);
  };
  /** Halves the distance between a version that holds the lines and a later look back that does not. */
  const narrow = async (lines: readonly number[], held: number, gone: number): Promise<void> => {
    if (!lines.length) return;
    if (gone - held <= 1) return settle(lines, held, MORE_TRIES);
    const middle = (held + gone) >> 1;
    const version = await holds(commits[middle]!.sha, lines);
    if (version) await Promise.all([narrow(lines.filter((line) => version.held.has(line)), middle, gone), narrow(lines.filter((line) => !version.held.has(line)), held, middle)]);
  };

  if (commits.length && wanted.length) {
    const last = commits.length - 1;
    const looks = [...new Set([...LEAPS.filter((leap) => leap < last), last])].filter((at) => at > 0);
    const seen = await Promise.all(looks.map((at) => holds(commits[at]!.sha, wanted)));
    const starts = new Map<string, { lines: number[]; held: number; gone: number }>();
    for (const line of wanted) {
      const miss = seen.findIndex((version) => version !== null && !version.held.has(line));
      const [held, gone] = miss < 0 ? [last, last + 1] : [miss ? looks[miss - 1]! : 0, looks[miss]!];
      const start = starts.get(`${held}-${gone}`) ?? { lines: [], held, gone };
      start.lines.push(line);
      starts.set(`${held}-${gone}`, start);
    }
    await Promise.all([...starts.values()].map(({ lines, held, gone }) => narrow(lines, held, gone)));
  }
  signal?.throwIfAborted();

  const byChange = new Map<number, number[]>();
  for (const line of lines) { const at = origin.get(line); if (at === undefined) continue; const known = byChange.get(at); if (known) known.push(line); else byChange.set(at, [line]); }
  const isOlder = new Set(older);
  const spans = (some: readonly number[]) => rangesOf(some, lines);
  const named = (at: number) => ({ commit: commits[at]!.sha, ...(began.has(at) ? { began: true as const } : {}) });
  const came = origin.get(ITSELF);
  return {
    changes: [...byChange].sort((a, b) => a[0] - b[0]).map(([at, some]) => ({ ...named(at), lines: spans(some) })),
    older: spans(lines.filter((line) => isOlder.has(line))),
    unsure: spans(lines.filter((line) => !origin.has(line) && !isOlder.has(line))),
    ...(came !== undefined ? { came: named(came) } : isOlder.has(ITSELF) ? { came: null } : {}),
  };
}

/** Joins lines into ranges. Lines between two of them that tell nothing, such as a closing bracket, are taken along. */
function rangesOf(lines: readonly number[], wanted: readonly number[]): LineRange[] {
  const position = new Map(wanted.map((line, at) => [line, at]));
  const ranges: LineRange[] = [];
  let last = -2;
  for (const line of [...lines].sort((a, b) => a - b)) {
    const at = position.get(line)!;
    if (at === last + 1 && ranges.length) ranges.at(-1)!.endLine = line;
    else ranges.push({ startLine: line, endLine: line });
    last = at;
  }
  return ranges;
}
