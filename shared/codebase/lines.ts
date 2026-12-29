/** Which lines differ between two versions of a text, and how a text read before a change was made to it. */

/** Lines `from` to `to` of the older text became lines `newFrom` to `newTo` of the newer one. Counted from 0, ends left out. */
export interface Hunk {
  from: number;
  to: number;
  newFrom: number;
  newTo: number;
}

/** Up to this many pairs of lines the longest common run is worked out exactly. */
const MAX_CELLS = 400_000;

/** The changes that turn one text into the other, in order. */
export function diffLines(before: readonly string[], after: readonly string[]): Hunk[] {
  const same: Array<readonly [number, number]> = [];
  match(before, after, 0, before.length, 0, after.length, same);
  const hunks: Hunk[] = [];
  let [from, newFrom] = [0, 0];
  for (const [at, newAt] of [...same.sort((a, b) => a[0] - b[0]), [before.length, after.length] as const]) {
    if (at > from || newAt > newFrom) hunks.push({ from, to: at, newFrom, newTo: newAt });
    [from, newFrom] = [at + 1, newAt + 1];
  }
  return hunks;
}

/** Collects pairs of equal lines within two ranges: those at both ends, then the longest common run, or lines that occur only once when that takes too long. */
function match(before: readonly string[], after: readonly string[], a: number, aEnd: number, b: number, bEnd: number, same: Array<readonly [number, number]>): void {
  while (a < aEnd && b < bEnd && before[a] === after[b]) same.push([a++, b++]);
  while (a < aEnd && b < bEnd && before[aEnd - 1] === after[bEnd - 1]) same.push([--aEnd, --bEnd]);
  const [rows, columns] = [aEnd - a, bEnd - b];
  if (!rows || !columns) return;
  if (rows * columns <= MAX_CELLS) {
    const width = columns + 1;
    const longest = new Uint32Array((rows + 1) * width);
    for (let row = rows - 1; row >= 0; row -= 1) for (let column = columns - 1; column >= 0; column -= 1) {
      longest[row * width + column] = before[a + row] === after[b + column] ? longest[(row + 1) * width + column + 1]! + 1 : Math.max(longest[(row + 1) * width + column]!, longest[row * width + column + 1]!);
    }
    for (let row = 0, column = 0; row < rows && column < columns;) {
      if (before[a + row] === after[b + column]) same.push([a + row++, b + column++]);
      else if (longest[(row + 1) * width + column]! >= longest[row * width + column + 1]!) row += 1;
      else column += 1;
    }
    return;
  }
  let [last, newLast] = [a, b];
  for (const [at, newAt] of anchors(before, after, a, aEnd, b, bEnd)) {
    match(before, after, last, at, newLast, newAt, same);
    same.push([at, newAt]);
    [last, newLast] = [at + 1, newAt + 1];
  }
  if (last > a || newLast > b) match(before, after, last, aEnd, newLast, bEnd, same);
}

/** Lines found exactly once in each range, as many as keep their order. */
function anchors(before: readonly string[], after: readonly string[], a: number, aEnd: number, b: number, bEnd: number): Array<[number, number]> {
  const once = (lines: readonly string[], from: number, to: number) => {
    const found = new Map<string, number>();
    for (let at = from; at < to; at += 1) found.set(lines[at]!, found.has(lines[at]!) ? -1 : at);
    return found;
  };
  const right = once(after, b, bEnd);
  const pairs = [...once(before, a, aEnd)].flatMap(([line, at]): Array<[number, number]> => { const newAt = right.get(line) ?? -1; return at >= 0 && newAt >= 0 ? [[at, newAt]] : []; }).sort((x, y) => x[0] - y[0]);
  // The longest rising run: `ends[n]` is the pair that ends the best run of n + 1.
  const ends: number[] = [];
  const previous: number[] = [];
  pairs.forEach(([, newAt], pair) => {
    let [low, high] = [0, ends.length];
    while (low < high) { const middle = (low + high) >> 1; if (pairs[ends[middle]!]![1] < newAt) low = middle + 1; else high = middle; }
    previous[pair] = low ? ends[low - 1]! : -1;
    ends[low] = pair;
  });
  const run: Array<[number, number]> = [];
  for (let pair = ends.at(-1) ?? -1; pair >= 0; pair = previous[pair]!) run.unshift(pairs[pair]!);
  return run;
}

/**
 * A text as it was before a change, from the text after it and the change's
 * unified diff. Null when the diff was not made for this text.
 */
export function undoPatch(after: string, patch: string): string | null {
  const lines = after === "" ? [] : after.replace(/\n$/, "").split("\n");
  const isSame = (one: string | undefined, other: string) => one !== undefined && one.replace(/\r$/, "") === other.replace(/\r$/, "");
  const before: string[] = [];
  let at = 0;
  // Whether the older text ends without a line break. When the diff reaches the end of either text it says so.
  let isOpen: boolean | undefined;
  let [left, newLeft] = [0, 0];
  let last = "";
  for (const row of patch.replace(/\n$/, "").split("\n")) {
    if (!left && !newLeft) {
      const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
      if (head) {
        [left, newLeft] = [Number(head[2] ?? 1), Number(head[4] ?? 1)];
        // An empty range is said to start at the line before it.
        const start = Number(head[3]) - (newLeft ? 1 : 0);
        if (start < at || start > lines.length) return null;
        while (at < start) before.push(lines[at++]!);
        continue;
      }
    }
    if (row.startsWith("\\")) { isOpen = isOpen === true || last !== "+"; continue; }
    if (!left && !newLeft) continue;
    last = row[0] ?? " ";
    if (last === "-") { before.push(row.slice(1)); left -= 1; continue; }
    if ((last !== "+" && last !== " ") || !isSame(lines[at], row.slice(1))) return null;
    if (last === " ") { before.push(lines[at]!); left -= 1; }
    at += 1;
    newLeft -= 1;
  }
  if (left || newLeft) return null;
  before.push(...lines.slice(at));
  return before.length ? before.join("\n") + (isOpen ?? !/(?:^|\n)$/.test(after) ? "" : "\n") : "";
}
