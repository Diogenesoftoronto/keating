/** Shell scripts: functions, shared variables and sourced files. */
import { splitLines } from "../lex.js";
import { afterPair, createOutline, fileSummary, type FileFacts, type ImportFact, type SourceText } from "./source-text.js";

const FUNCTION = /^([ \t]*)(?:function[ \t]+([\w:.@-]+)(?:[ \t]*\([ \t]*\))?|([\w:.@-]+)[ \t]*\([ \t]*\))\s*(?=\{|\((?!\s*\)))/;
const CONSTANT = /^(?:readonly|export|declare\s+-\w*[rx]\w*|typeset\s+-\w*[rx]\w*)\s+([A-Za-z_]\w*)=/;
/** `source file`, `. file`, or the `load` of a Bats test. */
const SOURCED = /^\s*(?:(?:\[\[?[^\]]*\]\]?|\w+)\s*(?:&&|\|\|)\s*)?(source|\.|load|bats_load_library)\s+(\S.*)$/;

export function analyseShell(source: SourceText): FileFacts {
  const { code, text, lineStarts } = source;
  const lines = splitLines(code);
  const outline = createOutline(source);
  const imports: ImportFact[] = [];

  lines.forEach((line, row) => {
    const start = lineStarts[row]!;
    // The body may open on the next line.
    const found = FUNCTION.exec(line) ?? (/\)\s*$|^\s*function\s/.test(line) ? FUNCTION.exec(`${line}\n${lines[row + 1] ?? ""}`) : null);
    if (found) {
      const open = start + found[0].length;
      // `case` patterns leave unmatched parentheses, so the closing brace is found by its indentation first.
      let end = afterPair(source, open);
      if (code[open] === "{" && !(end <= start + line.length)) {
        const last = lines.findIndex((later, at) => at > row && later.startsWith(`${found[1]}}`));
        if (last > 0) end = lineStarts[last]! + found[1]!.length + 1;
      }
      const name = (found[2] ?? found[3])!;
      outline.add({ name, kind: "function", at: start + found[1]!.length, end, head: start, exported: !name.startsWith("_") });
      return;
    }
    const constant = CONSTANT.exec(line);
    if (constant) { outline.add({ name: constant[1]!, kind: "constant", at: start, end: start + line.length, exported: true }); return; }
    const sourced = SOURCED.exec(line);
    if (sourced) {
      const raw = text.slice(start + line.length - sourced[2]!.length, start + line.length).split(/\s+(?:[|&;]|\d?>)|;/)[0]!;
      const specifier = plainPath(raw);
      if (specifier) imports.push({ specifier, line: row + 1, names: [], form: "path" });
    }
  });
  const summary = fileSummary(source, (at) => FUNCTION.test(code.slice(at, at + 200)));
  return { symbols: outline.symbols, imports, ...(summary ? { summary } : {}) };
}

/** The fixed tail of a sourced path: `"$(dirname "$0")/lib/util.sh"` gives `lib/util.sh`. */
function plainPath(raw: string): string {
  const path = raw.trim().replace(/\$\((?:[^()]|\([^()]*\))*\)|\$\{[^}]*\}|\$\w+|`[^`]*`/g, "\0").replace(/["']/g, "");
  const tail = path.slice(path.lastIndexOf("\0") + 1).replace(/^[/\s]+/, "");
  return /^[\w@+./-]+$/.test(tail) && /\w/.test(tail) ? tail : "";
}
