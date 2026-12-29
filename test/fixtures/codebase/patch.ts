import { diffLines } from "../../../shared/codebase/lines.js";

/** The lines of a text, each with its line break. */
export const withBreaks = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** A unified diff of two texts, as git writes one. */
export function patchOf(before: string, after: string, context = 3): string {
  const [old, fresh] = [withBreaks(before), withBreaks(after)];
  const hunks = diffLines(old, fresh);
  const rows: string[] = [];
  const put = (sign: string, line: string) => { rows.push(`${sign}${line.replace(/\n$/, "")}`); if (!line.endsWith("\n")) rows.push("\\ No newline at end of file"); };
  for (let at = 0; at < hunks.length;) {
    let end = at;
    while (end + 1 < hunks.length && hunks[end + 1]!.from - hunks[end]!.to <= 2 * context) end += 1;
    const [from, to] = [Math.max(0, hunks[at]!.from - context), Math.min(old.length, hunks[end]!.to + context)];
    const [newFrom, newTo] = [hunks[at]!.newFrom - (hunks[at]!.from - from), hunks[end]!.newTo + (to - hunks[end]!.to)];
    rows.push(`@@ -${to > from ? from + 1 : from},${to - from} +${newTo > newFrom ? newFrom + 1 : newFrom},${newTo - newFrom} @@ somewhere`);
    let line = from;
    for (const hunk of hunks.slice(at, end + 1)) {
      while (line < hunk.from) put(" ", old[line++]!);
      while (line < hunk.to) put("-", old[line++]!);
      for (let added = hunk.newFrom; added < hunk.newTo; added += 1) put("+", fresh[added]!);
    }
    while (line < to) put(" ", old[line++]!);
    at = end + 1;
  }
  return rows.join("\n");
}
