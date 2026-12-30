/** Go. gofmt puts every top-level declaration at the start of a line, which is what this relies on. */
import { lineAt } from "../lex.js";
import { afterPair, commentSentence, createOutline, docBefore, fileSummary, matchAt, skipSpace, type FileFacts, type ImportFact, type SourceText } from "./source-text.js";

const isExported = (name: string) => /^\p{Lu}/u.test(name);

/** The name a package is used under when its import gives none: the last path element, without a version. */
export function goPackageName(path: string): string {
  const parts = path.split("/");
  const last = /^v\d+$/.test(parts[parts.length - 1]!) && parts.length > 1 ? parts[parts.length - 2]! : parts[parts.length - 1]!;
  return last.replace(/\.v\d+$/, "").replace(/^go-|-go$/, "").replace(/\W/g, "");
}

export function analyseGo(source: SourceText): FileFacts {
  const { code, text } = source;
  const outline = createOutline(source);
  const imports: ImportFact[] = [];
  let packageName = "";
  let summary = "";
  let mainLine = 0;
  const lineOf = (offset: number) => lineAt(source.lineStarts, offset);
  const lineEnd = (at: number) => { const end = code.indexOf("\n", at); return end < 0 ? code.length : end; };

  /** The end of a declaration that has no block of its own: the first line outside brackets that does not end in an operator. */
  const statementEnd = (from: number, limit: number): number => {
    let at = from;
    while (at < limit) {
      const char = code[at]!;
      if (char === ";" || (char === "\n" && !/[-+*/%&|^=<>,.!]\s*$/.test(code.slice(Math.max(from, at - 200), at)))) break;
      at = "([{".includes(char) ? afterPair(source, at) : char === "`" ? code.indexOf("`", at + 1) + 1 || limit : at + 1;
    }
    return Math.min(at, limit);
  };

  const importSpec = (from: number, to: number) => {
    for (const match of code.slice(from, to).matchAll(/(?:([\w.]+)\s+)?(["`])\s*\2/g)) {
      const at = from + match.index;
      const open = at + match[0].indexOf(match[2]!) + 1;
      const specifier = text.slice(open, at + match[0].length - 1);
      const local = match[1] ?? goPackageName(specifier);
      imports.push({ specifier, line: lineOf(at), names: local === "_" ? [] : [{ name: "*", local: local === "." ? "*" : local }], form: "module" });
    }
  };

  const typeSpec = (at: number, start: number, limit: number): number => {
    const match = matchAt(/(\w+)\s*/y, code, at);
    if (!match) return lineEnd(at);
    const name = match[1]!;
    let after = at + match[0].length;
    if (code[after] === "[" && !/^\[\s*\]|^\[\s*[\d.\w]+\s*\]\s*\w/.test(code.slice(after, after + 40))) after = skipSpace(code, afterPair(source, after));
    const kind = code.startsWith("struct", after) ? "struct" : code.startsWith("interface", after) ? "interface" : "type";
    const end = statementEnd(after, limit);
    outline.add({ name, kind, at: start, end, head: kind === "type" ? end : code.indexOf("{", after), docAt: start, exported: isExported(name) });
    // The methods that an interface asks for, each on a line of its own.
    if (kind === "interface") for (let at = code.indexOf("{", after) + 1, depth = 0; at < end;) {
      const stop = Math.min(end, lineEnd(at));
      const method = depth ? null : matchAt(/[ \t]*(\w+)(?=\()/y, code, at);
      if (method) { const from = at + method[0].length - method[1]!.length; const to = Math.max(statementEnd(from, end - 1), from + 1); outline.add({ name: method[1]!, kind: "method", at: from, end: to, head: to, docAt: from, parent: name, exported: isExported(name) && isExported(method[1]!) }); at = Math.max(lineEnd(to - 1), stop) + 1; continue; }
      for (; at < stop; at += 1) { if ("([{".includes(code[at]!)) depth += 1; else if (")]}".includes(code[at]!)) depth -= 1; }
      at = stop + 1;
    }
    return end;
  };

  const valueSpec = (at: number, start: number, limit: number, constant: boolean): number => {
    const names = matchAt(/\w+(?:\s*,\s*\w+)*/y, code, at);
    const end = statementEnd(at, limit);
    if (!names) return Math.max(end, at + 1);
    for (const name of names[0].split(/\s*,\s*/)) {
      if (name !== "_") outline.add({ name, kind: constant ? "constant" : "variable", at: start, end, head: end - at <= 100 && !code.slice(at, end).includes("\n") ? end : at + names[0].length, exported: isExported(name) });
    }
    return end;
  };

  const top = /^(package|import|func|type|const|var)\b[ \t]*/gm;
  for (let match = top.exec(code); match; match = top.exec(code)) {
    const start = match.index;
    let at = start + match[0].length;
    const word = match[1]!;
    if (word === "package") {
      packageName = matchAt(/\w+/y, code, at)?.[0] ?? "";
      summary = docBefore(source, start);
      continue;
    }
    if (word === "func") {
      const receiver = code[at] === "(" ? /\*?\s*(\w+)\s*(?:\[[^\]]*\])?\s*$/.exec(code.slice(at + 1, afterPair(source, at) - 1))?.[1] : undefined;
      if (code[at] === "(") at = skipSpace(code, afterPair(source, at));
      const name = matchAt(/\w+/y, code, at)?.[0];
      if (!name) continue;
      at += name.length;
      if (code[at] === "[") at = afterPair(source, at);
      if (code[at] === "(") at = afterPair(source, at);
      // Results may hold braces of their own: `interface{}`, `chan struct{}`.
      while (at < code.length && code[at] !== "\n" && !(code[at] === "{" && !/\b(?:interface|struct)\s*$/.test(code.slice(start, at)))) at = "([{".includes(code[at]!) ? afterPair(source, at) : at + 1;
      const end = code[at] === "{" ? afterPair(source, at) : at;
      outline.add({ name, kind: receiver ? "method" : "function", at: start, end, head: at, parent: receiver, exported: isExported(name) && (!receiver || isExported(receiver)) });
      if (name === "main" && packageName === "main" && !receiver) mainLine = lineOf(start);
      top.lastIndex = end;
      continue;
    }
    const grouped = code[at] === "(";
    const limit = grouped ? afterPair(source, at) - 1 : code.length;
    if (word === "import") { importSpec(at, grouped ? limit : lineEnd(at)); top.lastIndex = grouped ? limit : lineEnd(at); continue; }
    const spec = (from: number, declared: number) => word === "type" ? typeSpec(from, declared, limit) : valueSpec(from, declared, limit, word === "const");
    if (!grouped) { top.lastIndex = spec(at, start); continue; }
    for (at = skipSpace(code, at + 1); at < limit; at = skipSpace(code, Math.max(at + 1, spec(at, at))));
    top.lastIndex = limit;
  }

  summary ||= fileSummary(source, () => false);
  return { symbols: outline.symbols, imports, ...(packageName ? { package: packageName } : {}), ...(summary && commentSentence(`// ${summary}`) ? { summary } : {}), ...(mainLine ? { mainLine } : {}) };
}
