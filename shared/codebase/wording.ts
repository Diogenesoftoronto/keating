/** What code says, whatever its comments and layout: a declaration that is worded the same in two versions does the same. */
import { readCode } from "./analyse/index.js";
import type { Project } from "./project.js";
import type { IndexedSymbol } from "./types.js";

export interface Wording {
  /** Whether a line holds more than a comment. The middle of a long string does. */
  isCode(line: number): boolean;
  of(symbol: IndexedSymbol): string;
}

export function wordingOf(project: Project, file: number): Wording {
  const { path, language } = project.file(file);
  const isPython = language === "python";
  const { text, code, comments, lineStarts } = readCode(path, project.text(file), language ?? "text");
  const quiet = isPython ? [...comments, ...loneStrings(code)].sort((a, b) => a.start - b.start) : comments;
  const [said, masked] = [blank(text, quiet), blank(code, quiet)];
  return {
    isCode: (line) => /\S/.test(said.slice(lineStarts[line - 1], lineStarts[line])),
    of({ line, endLine }) {
      const from = lineStarts[line - 1] ?? text.length;
      const body = masked.slice(from, lineStarts[endLine]);
      const levels = [/^ */.exec(body)![0].length];
      let depth = 0;
      return [...body.matchAll(/\s+|\S+/g)].map(([part], at, all) => {
        if (part.trim()) { for (const char of part) if ("([{".includes(char)) depth += 1; else if (")]}".includes(char)) depth -= 1; return part; }
        const { index } = all[at]!;
        const [before, after] = [body[index - 1] ?? "", body[index + part.length] ?? ""];
        const inside = said.slice(from + index, from + index + part.length);
        // Text between quotes counts as it stands. Between two tags the page draws any space the same.
        if (inside.trim()) return before === ">" ? inside.trim().replace(/\s+/g, " ") : inside;
        if (/["'`]/.test(before) && before === after) return part;
        if (!after) return "";
        // In Python the space before a line says which block it belongs to; how wide the blocks are set in does not matter.
        if (isPython && depth <= 0 && part.includes("\n") && before !== "\\") {
          const indent = part.length - part.lastIndexOf("\n") - 1;
          while (levels.length > 1 && levels.at(-1)! > indent) levels.pop();
          if (levels.at(-1)! < indent) levels.push(indent);
          return `\n${">".repeat(levels.length - 1)}`;
        }
        return /[\w$]/.test(before) && /[\w$]/.test(after) ? " " : "";
      }).join("");
    },
  };
}

interface Span { start: number; end: number }

const blank = (text: string, spans: readonly Span[]): string => {
  let done = 0;
  return spans.map(({ start, end }) => { const part = text.slice(done, start) + text.slice(start, end).replace(/[^\n]/g, " "); done = end; return part; }).join("") + text.slice(done);
};

/** Strings that are a statement of their own, as Python has them for comments. */
function loneStrings(code: string): Span[] {
  const found: Span[] = [];
  let depth = 0;
  for (const match of code.matchAll(/[()[\]{}]|(?<=^[ \t]*)[rRbBuU]{0,2}("""|'''|"|')\s*\1(?=[ \t]*$)/gm)) {
    if (match[1] === undefined) depth += "([{".includes(match[0]) ? 1 : -1;
    else if (depth <= 0) found.push({ start: match.index, end: match.index + match[0].length });
  }
  return found;
}
