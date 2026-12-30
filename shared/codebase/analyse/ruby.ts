/** Ruby: classes, modules, methods, constants and requires. A block ends at the `end` indented like its first line. */
import { lineAt, splitLines } from "../lex.js";
import { createOutline, fileSummary, type FileFacts, type ImportFact, type SourceText } from "./source-text.js";

interface Scope {
  name: string;
  indent: number;
  end: number;
  /** Set by a bare `private` or `protected`. */
  hidden: boolean;
}

const TYPE = /^(\s*)(class|module)\s+(?:<<\s*(self)|((?:::)?\w+(?:::\w+)*))/;
const METHOD = /^(\s*)(?:(private|protected|public|private_class_method|module_function|memoize|override)\s+)?def\s+(?:(?:self|[A-Z]\w*)\.)?([A-Za-z_]\w*[?!]?=?(?=[\s(;]|$)|[^\w\s(@$]+)/;
const CONSTANT = /^(\s*)([A-Z]\w*)\s*(?:\|\|)?=(?![=~])\s*(\w+(?:\.\w+)?)?/;
const REQUIRE = /^\s*(require|require_relative|load|autoload)\b\s*\(?\s*(?::(\w+)\s*,\s*)?(["'])/;

export function analyseRuby(source: SourceText): FileFacts {
  const { code, text, lineStarts } = source;
  const lines = splitLines(code);
  const outline = createOutline(source);
  const imports: ImportFact[] = [];
  const scopes: Scope[] = [];
  const hiddenNames = new Set<string>();

  const ends = lines.flatMap((line, row) => { const match = /^(\s*)end\b/.exec(line); return match ? [{ row, indent: match[1]!.length }] : []; });
  let nextEnd = 0;
  /** Offset past the block that opens on line `at`: on the same line, or at the matching `end`. */
  const blockEnd = (at: number, indent: number): number => {
    const line = lines[at]!;
    const close = (row: number) => lineStarts[row]! + lines[row]!.length;
    if (/[\s;)]end\s*;?\s*$/.test(line) || /^\s*(?:\w+\s+)?def\s+[\w.?!]+\s*(?:\([^()]*\))?\s+=\s/.test(line)) return close(at);
    while (nextEnd < ends.length && ends[nextEnd]!.row <= at) nextEnd += 1;
    for (let next = nextEnd; next < ends.length; next += 1) if (ends[next]!.indent <= indent) return close(ends[next]!.row);
    return code.length;
  };

  lines.forEach((line, row) => {
    if (!line.trim()) return;
    const start = lineStarts[row]!;
    while (scopes.length && start >= scopes.at(-1)!.end) scopes.pop();
    const scope = scopes.at(-1);

    const required = REQUIRE.exec(line);
    if (required) {
      const open = start + required[0].length;
      const specifier = text.slice(open, code.indexOf(required[3]!, open));
      if (specifier && !specifier.includes("#{")) {
        imports.push({ specifier, line: row + 1, names: required[2] ? [{ name: required[2], local: required[2] }] : [], ...(required[1] === "autoload" ? { deferred: true as const } : {}), form: required[1] === "require_relative" || required[1] === "load" ? "path" : "module" });
      }
      return;
    }

    const type = TYPE.exec(line);
    if (type) {
      const indent = type[1]!.length;
      const end = blockEnd(row, indent);
      if (type[3]) { scopes.push({ name: scope?.name ?? "self", indent, end, hidden: false }); return; }
      const name = type[4]!.split("::").pop()!;
      outline.add({ name, kind: type[2] as "class" | "module", at: start + indent, end, head: start + line.length, parent: scope?.name, exported: true });
      scopes.push({ name, indent, end, hidden: false });
      return;
    }

    const method = METHOD.exec(line);
    if (method) {
      const [, space, modifier, name] = method;
      const end = blockEnd(row, space!.length);
      // The signature is the head without the body of a one-line method.
      const head = /^.*?def\s+[^\s(;]+(?:\s*\([^()]*(?:\([^()]*\)[^()]*)*\))?/.exec(line)?.[0].length ?? line.length;
      const hidden = modifier ? modifier.startsWith("private") || modifier === "protected" : scope?.hidden ?? false;
      outline.add({ name: name!, kind: scope ? "method" : "function", at: start + space!.length, end, head: start + head, parent: scope?.name, exported: !hidden });
      return;
    }

    const constant = CONSTANT.exec(line);
    if (constant) {
      const indent = constant[1]!.length;
      const builds = /^(?:Struct|Class|Data)\.(?:new|define)$/.test(constant[3] ?? "");
      const end = /\bdo\b(?:\s*\|[^|]*\|)?\s*$/.test(line) ? blockEnd(row, indent) : start + line.length;
      outline.add({ name: constant[2]!, kind: builds ? "class" : "constant", at: start + indent, end: Math.max(end, valueEnd(source, start + constant[0].length)), head: start + line.replace(/\s+do\b.*$/, "").length, parent: scope?.name, exported: true });
      return;
    }

    if (scope) {
      const section = /^\s*(private|protected|public)\s*$/.exec(line);
      if (section) scope.hidden = section[1] !== "public";
    }
    const named = /^\s*private(?:_constant|_class_method)?\s+(:\w+[?!=]?(?:\s*,\s*:\w+[?!=]?)*)\s*$/.exec(line);
    if (named) for (const name of named[1]!.matchAll(/:(\w+[?!=]?)/g)) hiddenNames.add(`${scope?.name ?? ""}.${name[1]}`);
  });

  for (const symbol of outline.symbols) if (hiddenNames.has(`${symbol.parent ?? ""}.${symbol.name}`)) delete symbol.exported;
  const summary = fileSummary(source, (at) => !/^(?:require|load|autoload|begin)\b/.test(code.slice(at, at + 16)));
  return { symbols: outline.symbols, imports, ...(summary ? { summary } : {}) };
}

/** Where a constant's value closes: past a bracketed literal that spans lines. */
function valueEnd(source: SourceText, from: number): number {
  const { code, partner, lineStarts } = source;
  const lineEnd = lineStarts[lineAt(lineStarts, from)] ?? code.length + 1;
  let end = lineEnd - 1;
  for (let at = from; at < lineEnd - 1; at += 1) {
    const close = partner[at]!;
    if (close > at) { end = Math.max(end, close + 1); at = close; }
  }
  return end;
}
