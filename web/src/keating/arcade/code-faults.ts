import { LISTING_LINES, gameItemId, listingStart, outdent, type GameFault, type GameSource } from "./content";

/* "Which line is wrong" items from code the tutor wrote. One line of a listing is changed the way real
 * bugs change it (an off-by-one bound, a flipped test, a missing await), so finding it means reading the
 * code and not spotting a typo. Strings and comments are never touched. */

const LINE_LIMIT = 90;

/** Strings and comments, which a change must leave alone. */
const QUIET = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\/\/.*$|\/\*.*?\*\/|(?<=^|\s)#.*$|--\s.*$/g;

const swaps: readonly (readonly [RegExp, string])[] = [
  [/ <= /, " < "], [/ >= /, " > "], [/ < /, " <= "], [/ > /, " >= "],
  [/ === /, " !== "], [/ !== /, " === "], [/ == /, " != "], [/ != /, " == "],
  [/\bawait (?=\w)/, ""], [/\bif \(!/, "if ("], [/\bif not /, "if "], [/\bnot (?=\w)/, ""],
  [/ \+ 1\b/, ""], [/ - 1\b/, ""], [/ \+= /, " -= "], [/ -= /, " += "], [/ \*= /, " += "],
  [/ && /, " || "], [/ \|\| /, " && "], [/ and /, " or "], [/ or /, " and "],
  [/\btrue\b/, "false"], [/\bfalse\b/, "true"], [/\bTrue\b/, "False"], [/\bFalse\b/, "True"],
  [/\+\+/, "--"], [/(?<=\w)--/, "++"], [/ % /, " / "], [/ \*\* /, " * "], [/ \* /, " + "], [/ \+ /, " - "], [/ - /, " + "], [/ \/ /, " * "],
  [/\.push\(/, ".pop("], [/\.append\(/, ".remove("], [/\bmin\(/, "max("], [/\bmax\(/, "min("], [/\bfloor\(/, "ceil("], [/\bceil\(/, "floor("],
  [/\bbreak\b/, "continue"], [/\bcontinue\b/, "break"], [/\bASC\b/, "DESC"], [/\bDESC\b/, "ASC"], [/\bLEFT JOIN\b/, "INNER JOIN"],
  [/(= )0\b/, "$11"], [/(= )1\b/, "$10"], [/\[0\]/, "[1]"], [/\breturn (?=[\w[({])/, ""],
];

/** The ways this one line could plausibly have been written wrong, the most telling first. */
export function lineFaults(line: string): string[] {
  const quiet: string[] = [];
  const bare = line.replace(QUIET, span => { quiet.push(span); return `\u0001${quiet.length - 1}\u0001`; });
  const restore = (text: string) => text.replace(/\u0001(\d+)\u0001/g, (_, index: string) => quiet[Number(index)]);
  const out = new Set<string>();
  for (const [from, to] of swaps) {
    const changed = bare.replace(from, to);
    // A line left with nothing but a bracket or a name reads as cut short, not as wrong.
    if (changed !== bare && changed.trim().length >= 4) out.add(restore(changed));
  }
  out.delete(line);
  return [...out];
}

const isCode = (line: string) => line.replace(QUIET, "").trim().length > 2;

/** "`loadUser`, as Keating wrote it": the first thing the listing defines, or its first line. */
function listingName(lines: readonly string[]): string {
  const name = lines.map(line => /\b(?:function|def|class|func|fn|const|let)\s+([A-Za-z_]\w*)/.exec(line)?.[1]).find(Boolean);
  return name ? `\`${name}\`, from the lesson` : "Code from the lesson";
}

/** Up to `limit` faults from one listing, each on a different line. */
export function codeFaults(code: string, source?: GameSource, limit = 3): GameFault[] {
  const lines = code.replace(/\t/g, "  ").split("\n").map(line => line.trimEnd()).filter(Boolean);
  if (lines.length < 3 || lines.length > 60 || lines.some(line => line.length > LINE_LIMIT + 40)) return [];
  const prompt = listingName(lines);
  const found = lines.flatMap((line, at) => {
    const wrong = isCode(line) && line.length <= LINE_LIMIT ? lineFaults(line) : [];
    return wrong.length ? [{ at, wrong }] : [];
  });
  // The lines that can go wrong in the most ways carry the most meaning; a listing gives each one item at most.
  return found.sort((a, b) => b.wrong.length - a.wrong.length || a.at - b.at).slice(0, limit).map(({ at, wrong: [wrong, ...others] }) => {
    const id = gameItemId("code", code, String(at)), from = listingStart(id, at, lines.length);
    const shown = lines.slice(from, from + LISTING_LINES), cut = outdent(shown);
    return {
      type: "fault", id, skill: "discrimination", format: "code", prompt,
      lines: shown.map((line, index) => cut(from + index === at ? wrong : line)), wrong: at - from, fix: cut(lines[at]),
      ...(others.length ? { decoys: others.slice(0, 2).map(cut) } : {}), ...(source ? { source } : {}),
    } satisfies GameFault;
  });
}
