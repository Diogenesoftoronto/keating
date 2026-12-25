/* What changed between a printed line and the line it should have been, in the words a proofreader would
 * mark: strike these, write those in. Works on whole tokens, so a formula, a code span or an emphasised
 * phrase is marked as one thing and never cut in half. */

export interface ProofMark {
  /** The same in both. */
  same?: string;
  /** Printed, and to be struck out. */
  cut?: string;
  /** Missing, and to be written in. */
  add?: string;
}

const TOKENS = /\$\$[^$]+\$\$|\$[^$\n]+\$|`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*|[\p{L}\p{N}_]+(?:['’.-][\p{L}\p{N}_]+)*|\s+|[^\s]/gu;
const tokens = (text: string): string[] => text.match(TOKENS) ?? [];

/** The marks that turn `printed` into `right`, left to right. Joining `same` and `cut` gives back what was printed. */
export function proofMarks(printed: string, right: string): ProofMark[] {
  const a = tokens(printed), b = tokens(right);
  // Longest common subsequence: lines are a sentence long, so the full table stays small.
  const best = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    best[i][j] = a[i] === b[j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  }
  const marks: ProofMark[] = [];
  const push = (part: keyof ProofMark, text: string) => {
    const last = marks.at(-1);
    if (last && (part === "same") === (last.same !== undefined)) last[part] = (last[part] ?? "") + text;
    else marks.push({ [part]: text });
  };
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { push("same", a[i]); i++; j++; }
    else if (i < a.length && (j >= b.length || best[i + 1][j] >= best[i][j + 1])) push("cut", a[i++]);
    else push("add", b[j++]);
  }
  return joinNear(marks);
}

/** Two changes with only a space or a joining mark between them read as one change. */
function joinNear(marks: readonly ProofMark[]): ProofMark[] {
  const out: ProofMark[] = [];
  for (let index = 0; index < marks.length; index++) {
    const mark = marks[index], last = out.at(-1), next = marks[index + 1];
    if (mark.same !== undefined && last && last.same === undefined && next && !/[\p{L}\p{N}$`]/u.test(mark.same)) {
      last.cut = `${last.cut ?? ""}${mark.same}${next.cut ?? ""}`;
      last.add = `${last.add ?? ""}${mark.same}${next.add ?? ""}`;
      index++;
    } else out.push({ ...mark });
  }
  return out;
}

/** The one place two versions of a line differ, or null when they differ in several places or in length only. */
export function onlyChange(printed: string, right: string): { before: string; cut: string; add: string; after: string } | null {
  const marks = proofMarks(printed, right);
  const changes = marks.filter(mark => mark.same === undefined);
  if (changes.length !== 1 || !changes[0].cut?.trim() || !changes[0].add?.trim()) return null;
  const at = marks.indexOf(changes[0]);
  const same = (list: readonly ProofMark[]) => list.map(mark => mark.same).join("");
  return { before: same(marks.slice(0, at)), cut: changes[0].cut, add: changes[0].add, after: same(marks.slice(at + 1)) };
}
