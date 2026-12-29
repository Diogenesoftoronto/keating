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

/** Where the words were. */
export const GAP = "____";

export interface LineGap {
  /** The right line with `____` in place of the words that were changed. */
  line: string;
  answer: string;
  wrong: string;
}

/**
 * The right line with a hole where a wrong version differs from it. Null when the two differ in several
 * places or by a word left out, and when so little is left around the hole that it asks nothing.
 */
export function lineGap(printed: string, right: string): LineGap | null {
  const marks = proofMarks(printed, right);
  const changes = marks.filter(mark => mark.same === undefined);
  const [change] = changes;
  if (changes.length !== 1 || !change.cut?.trim() || !change.add?.trim()) return null;
  const line = marks.map(mark => mark.same ?? change.add!.replace(/\S(?:[\s\S]*\S)?/, GAP)).join("");
  if (line.replace(GAP, "").replace(/[^\p{L}\p{N}]/gu, "").length < 10) return null;
  return { line, answer: change.add.trim(), wrong: change.cut.trim() };
}
