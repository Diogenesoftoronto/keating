/** Shell scripts: functions, shared variables, sourced files and the scripts they start. */
import { lineAt, splitLines } from "../lex.js";
import { afterPair, createOutline, fileSummary, type FileFacts, type ImportFact, type SourceText } from "./source-text.js";

const FUNCTION = /^([ \t]*)(?:function[ \t]+([\w:.@-]+)(?:[ \t]*\([ \t]*\))?|([\w:.@-]+)[ \t]*\([ \t]*\))\s*(?=\{|\((?!\s*\)))/;
const CONSTANT = /^(?:readonly|export|declare\s+-\w*[rx]\w*|typeset\s+-\w*[rx]\w*)\s+([A-Za-z_]\w*)=/;
/** `source file`, `. file`, or the `load` of a Bats test. */
const SOURCED = /^\s*(?:(?:\[\[?[^\]]*\]\]?|\w+)\s*(?:&&|\|\|)\s*)?(source|\.|load|bats_load_library)\s+(\S.*)$/;

/** One word, in quotes or not. A substitution may hold spaces and one more substitution. The counts only keep a strange file from taking long. */
const WORD = String.raw`(?:"(?:[^"\n$]|\$\((?:[^()\n]|\([^()\n]{0,200}\)){0,200}\)|\$(?!\()){0,400}"|'[^'\n]{0,400}'|\$\((?:[^()\n]|\([^()\n]{0,200}\)){0,200}\)|[^\s"'\x60;|&()<>]){1,400}`;
/** What may come before the name of a command, and where one can stand: also behind the `start)` of a `case`. */
const BEFORE = "(?:then|do|else|elif|if|while|until|exec|time|command|sudo|env|nohup|eval)(?=[ \\t\"'])";
const COMMAND = String.raw`(?:^(?:[^\n()\x60$]{1,200}\))?|[;&|(!\x60]|(?<!\$)\{|\b${BEFORE})[ \t]*(?!${BEFORE}|[!{]\s)(?:[A-Za-z_]\w*=${WORD}[ \t]+){0,9}`;
/** `"$here/lib/build-one"` or `python3 "$here/count.py"`. */
const STARTED = new RegExp(`${COMMAND}((?:(?:ba|z|k|da)?sh|python[\\d.]*|node|bun|ruby|perl|php|lua)[ \\t]+(?:-\\w+[ \\t]+)*)?(${WORD})`, "gm");
/** A name that ends in a word given when it runs, as in `"tool-$command"`. */
const CHOSEN = /(?<![\w.$-])([\w.][\w.-]*[-_])\$(?:\w+|\{\w+[^}\n]*\})(?=["'\s);]|$)/g;
/** A variable that stands where a command does. */
const KEPT = new RegExp(`${COMMAND}["']?\\$\\{?(\\w+)`, "gm");
const ASKED_FOR = new RegExp(`(?:\\b(?:command\\s+-v|type\\s+-\\w+|which|hash)\\s+|${COMMAND})["']?(?:[^\\s"'=]*/)?$`, "m");

/** The scripts that a script starts: by their path, or one of several whose names begin alike. */
function startedBy({ text, code, comments, lineStarts }: SourceText): ImportFact[] {
  // A comment may show how a script is called. Nothing is started there.
  let read = 0;
  const parts = comments.flatMap(({ start, end }) => { const part = [text.slice(read, start), text.slice(start, end).replace(/[^\n]/g, " ")]; read = end; return part; });
  const said = [...parts, text.slice(read)].join("").replace(/\\\r?\n/g, (joined) => " ".repeat(joined.length));
  // Of what stands in quotes, only a substitution is run.
  const isRun = (at: number) => code[at] === text[at] || /(?:\$\(|`)\s*$/.test(said.slice(Math.max(0, at - 4), at));
  const found = new Map<string, ImportFact>();
  const add = (specifier: string, at: number) => { if (specifier && !found.has(specifier)) found.set(specifier, { specifier, line: lineAt(lineStarts, at), names: [], form: "path", runs: true }); };
  const started = new RegExp(STARTED);
  for (let match = started.exec(said); match; match = started.exec(said)) {
    const [whole, reader, raw = ""] = match;
    const at = match.index + whole.length - raw.length;
    // A word may hold another command, as in `dir="$("$here/where")"`.
    started.lastIndex = at + 1;
    const bare = raw.replace(/["']/g, "");
    // What starts at the root belongs to the system, and a name without a folder is looked up in many places.
    if (/^\/|^\w+=/.test(bare) || !(bare.includes("/") || (reader && /\.\w+$/.test(bare))) || !isRun(at)) continue;
    add(plainPath(raw), at);
  }
  const kept = new Set([...said.matchAll(KEPT)].map((match) => match[1]!));
  for (const match of said.matchAll(CHOSEN)) {
    const before = said.slice(Math.max(said.lastIndexOf("\n", match.index) + 1, match.index - 300), match.index);
    const name = /^\s*(?:local\s+|export\s+)?(\w+)=/.exec(before)?.[1];
    if (ASKED_FOR.test(before) || (name !== undefined && kept.has(name))) add(`${match[1]}*`, match.index);
  }
  return [...found.values()];
}

export function analyseShell(source: SourceText): FileFacts {
  const { code, text, lineStarts } = source;
  const lines = splitLines(code);
  const outline = createOutline(source);
  const imports: ImportFact[] = [];
  /** The rows that begin with a closing brace, by the space before it. */
  const closing = new Map<string, number[]>();
  lines.forEach((line, row) => { const indent = /^([ \t]*)\}/.exec(line)?.[1]; if (indent === undefined) return; const rows = closing.get(indent); if (rows) rows.push(row); else closing.set(indent, [row]); });

  lines.forEach((line, row) => {
    const start = lineStarts[row]!;
    // The body may open on the next line.
    const found = FUNCTION.exec(line) ?? (/\)\s*$|^\s*function\s/.test(line) ? FUNCTION.exec(`${line}\n${lines[row + 1] ?? ""}`) : null);
    if (found) {
      const open = start + found[0].length;
      // `case` patterns leave unmatched parentheses, so the closing brace is found by its indentation first.
      let end = afterPair(source, open);
      if (code[open] === "{" && !(end <= start + line.length)) {
        const rows = closing.get(found[1]!) ?? [];
        while (rows.length && rows[0]! <= row) rows.shift();
        if (rows.length) end = lineStarts[rows[0]!]! + found[1]!.length + 1;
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
  const known = new Set(imports.map(({ specifier }) => specifier));
  imports.push(...startedBy(source).filter(({ specifier }) => !known.has(specifier)));
  const summary = fileSummary(source, (at) => FUNCTION.test(code.slice(at, at + 200)));
  return { symbols: outline.symbols, imports, ...(summary ? { summary } : {}) };
}

/** The fixed tail of a sourced path: `"$(dirname "$0")/lib/util.sh"` gives `lib/util.sh`. */
function plainPath(raw: string): string {
  const path = raw.trim().replace(/\$\((?:[^()]|\([^()]*\))*\)|\$\{[^}]*\}|\$\w+|`[^`]*`/g, "\0").replace(/["']/g, "");
  const tail = path.slice(path.lastIndexOf("\0") + 1).replace(/^[/\s]+/, "");
  return /^[\w@+./-]+$/.test(tail) && /\w/.test(tail) ? tail : "";
}
