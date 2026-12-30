/** Python: definitions by indentation, docstrings, `__all__` and every form of import. */
import { lineAt } from "../lex.js";
import {
  afterPair, commentSentence, createOutline, docBefore, fileSummary, skipSpace,
  type FileFacts, type ImportedName, type ImportFact, type SourceText,
} from "./source-text.js";

/** A statement's own text: one line, or several joined by brackets, backslashes or triple quotes. */
interface LogicalLine {
  /** Offset of the first character after the indentation. */
  start: number;
  end: number;
  indent: number;
}

interface Block {
  indent: number;
  kind: "class" | "def" | "other";
  name: string;
  /** Completes the declaration once the block's last line is known. */
  close?: (end: number) => void;
}

function logicalLines(source: SourceText): LogicalLine[] {
  const { code } = source;
  const lines: LogicalLine[] = [];
  let at = 0;
  while (at < code.length) {
    const lineStart = at;
    let start = -1;
    while (at < code.length) {
      const char = code[at]!;
      if (char === "\n" && code[at - 1] !== "\\") break;
      if (start < 0 && char !== " " && char !== "\t" && char !== "\f" && char !== "\\") start = at;
      if (char === "(" || char === "[" || char === "{") at = afterPair(source, at);
      else if (char === '"' || char === "'") {
        const quote = code.startsWith(char.repeat(3), at) ? char.repeat(3) : char;
        const close = code.indexOf(quote, at + quote.length);
        at = close < 0 ? code.length : close + quote.length;
      } else at += 1;
    }
    if (start >= 0) lines.push({ start, end: at, indent: code.slice(lineStart, start).replace(/\t/g, "        ").length });
    at += 1;
  }
  return lines;
}

const TYPE_ALIAS = /^(?:\w+\.)*(?:TypeVar|ParamSpec|NewType|Union|Optional|Callable|Literal|Annotated)\b/;

export function analysePython(source: SourceText): FileFacts {
  const { code, text } = source;
  const outline = createOutline(source);
  const imports: ImportFact[] = [];
  const lines = logicalLines(source);
  const isPackage = source.path.endsWith("__init__.py");
  const assigned = new Set<string>();
  let listed: Set<string> | null = null;
  let mainLine = 0;

  const lineOf = (offset: number) => lineAt(source.lineStarts, offset);
  const isPublic = (name: string) => !name.startsWith("_");

  /** First sentence of the string literal that makes up a logical line, if that is what the line is. */
  const docstring = (line: LogicalLine | undefined): string => {
    const open = line && /^[rRuUbB]{0,2}("""|'''|"|')/.exec(code.slice(line.start, line.start + 6));
    if (!line || !open) return "";
    const from = line.start + open[0].length;
    const close = code.indexOf(open[1]!, from);
    if (close < 0 || skipSpace(code, close + open[1]!.length) < line.end) return "";
    // Sphinx titles repeat the module's name; the sentence after them is the useful one.
    return commentSentence(text.slice(from, close).replace(/^[ \t]*\S.*\n[ \t]*([=~^"'#*+-])\1{2,}[ \t]*$/gm, ""));
  };

  const stack: Block[] = [];
  const closeTo = (indent: number, end: number) => {
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop()!.close?.(end);
  };

  let decorated = -1;
  let decorators = "";
  let lastEnd = 0;
  for (let position = 0; position < lines.length; position += 1) {
    const line = lines[position]!;
    closeTo(line.indent, lastEnd);
    lastEnd = line.end;
    const code_ = code.slice(line.start, line.end);
    if (code_.startsWith("@")) {
      if (decorated < 0) decorated = line.start;
      decorators += `${code_}\n`;
      continue;
    }
    const docAt = decorated < 0 ? line.start : decorated;
    const marks = decorators;
    decorated = -1;
    decorators = "";

    const definition = /^(?:async\s+)?def\s+(\w+)|^class\s+(\w+)/.exec(code_);
    if (definition) {
      const isClass = definition[2] !== undefined;
      const name = definition[1] ?? definition[2]!;
      const owners = stack.filter((block) => block.kind !== "other");
      const owner = owners[owners.length - 1];
      let head = line.start + definition[0].length;
      while (head < line.end && code[head] !== ":") head = "([{".includes(code[head]!) ? afterPair(source, head) : head + 1;
      const oneLine = skipSpace(code, head + 1) < line.end;
      const next = lines[position + 1];
      const doc = !oneLine && next && next.indent > line.indent ? docstring(next) : "";
      const block: Block = { indent: line.indent, kind: isClass ? "class" : "def", name };
      const redefinition = /^@(?:[\w.]+\.)?overload\b|^@[\w.]+\.(?:setter|getter|deleter)\b/m.test(marks);
      // Functions inside functions are kept one level deep; anything deeper is detail.
      if (!redefinition && (owners.every((outer) => outer.kind === "class") || (owners.length === 1 && !isClass))) {
        const nested = owner?.kind === "def";
        const visible = isPublic(name) || (!isClass && owner?.kind === "class" && /^__\w+__$/.test(name));
        block.close = (end) => {
          if (nested && lineOf(end) - lineOf(line.start) < 2) return;
          outline.add({
            name, kind: isClass ? "class" : owner?.kind === "class" ? "method" : "function", at: line.start, end, head,
            doc: doc || docBefore(source, docAt), parent: owner?.name, exported: !nested && visible && owners.every((outer) => isPublic(outer.name)),
          });
        };
      }
      stack.push(block);
      continue;
    }
    if (/^(?:if|elif|else|for|while|try|except|finally|with|match|case|async\s+(?:for|with))\b/.test(code_)) {
      if (!mainLine && line.indent === 0 && /^if\s+__name__\s*==/.test(code_)) mainLine = lineOf(line.start);
      stack.push({ indent: line.indent, kind: "other", name: /^if\s+(?:\w+\.)?TYPE_CHECKING\s*:/.test(code_) ? "TYPE_CHECKING" : "" });
      // `try: import x` on one line still imports.
      if (!/:\s*(?:import|from)\s/.test(code_)) continue;
    }
    const importing = /(?:^|:\s*)(?:import\s+([\w.\s,\\]+)$|from\s+(\.*[\w.]*)\s*import\s+(\*|[\s\S]+)$)/.exec(code_.replace(/;.*$/s, ""));
    if (importing) {
      const names = (list: string): ImportedName[] => list.replace(/[()\\]/g, " ").split(",").flatMap((part) => {
        const match = /^\s*([\w.]+|\*)(?:\s+as\s+(\w+))?\s*$/.exec(part);
        return match ? [{ name: match[1]!, local: match[2] ?? match[1]! }] : [];
      });
      const at = lineOf(line.start);
      const when = stack.some((block) => block.kind === "other" && block.name === "TYPE_CHECKING") ? { typeOnly: true as const }
        : stack.some((block) => block.kind === "def") ? { deferred: true as const } : {};
      if (importing[1] !== undefined) {
        for (const { name, local } of names(importing[1])) {
          imports.push({ specifier: name, line: at, names: [{ name: "*", local: local === name ? name.split(".")[0]! : local }], ...when, form: "module" });
        }
      } else {
        imports.push({ specifier: importing[2]!, line: at, names: names(importing[3]!), ...(isPackage && line.indent === 0 ? { reexport: true as const } : {}), ...when, form: "module" });
      }
      continue;
    }
    if (stack.some((block) => block.kind !== "other")) continue;

    const assignment = /^(?:type\s+)?((?!lambda\b)[A-Za-z_]\w*)\s*(?:\[[^\]]*\]\s*)?(?::\s*([^=\n]+?)\s*)?(\+?=)(?!=)\s*/.exec(code_);
    if (!assignment) continue;
    const name = assignment[1]!;
    if (name === "__all__") {
      listed ??= new Set();
      for (const match of text.slice(line.start, line.end).matchAll(/["'](\w+)["']/g)) listed.add(match[1]!);
      continue;
    }
    if (/^__\w+__$/.test(name) || assigned.has(name) || assignment[3] !== "=") continue;
    assigned.add(name);
    const value = code_.slice(assignment[0].length);
    const isType = code_.startsWith("type ") || /\bTypeAlias\b/.test(assignment[2] ?? "") || TYPE_ALIAS.test(value);
    outline.add({
      name, kind: isType ? "type" : /^_*[A-Z][A-Z0-9_]*$/.test(name) ? "constant" : "variable", at: line.start, end: line.end,
      head: value.length <= 100 && !value.includes("\n") ? line.end : line.start + assignment[0].replace(/\s*=\s*$/, "").length,
      docAt, exported: isPublic(name),
    });
  }
  closeTo(0, lastEnd);

  const symbols = outline.symbols.sort((a, b) => a.line - b.line || b.endLine - a.endLine);
  if (listed) for (const symbol of symbols) {
    const outer = (symbol.parent ?? symbol.name).split(".")[0]!;
    if (!symbol.parent && listed.has(symbol.name)) symbol.exported = true;
    else if (!listed.has(outer)) delete symbol.exported;
  }
  const summary = docstring(lines[0]) || fileSummary(source, (at) => /^(?:def|class|async|@|[A-Za-z_]\w*\s*[:=])/.test(code.slice(at, at + 60)));
  return { symbols, imports, ...(summary ? { summary } : {}), ...(mainLine ? { mainLine } : {}) };
}
