/** Rust: items at any module depth, impl and trait members, `mod` files and `use` trees. */
import { lineAt } from "../lex.js";
import type { SymbolKind } from "../types.js";
import { afterAngles, afterPair, commentSentence, createOutline, matchAt, nesting, skipSpace, type FileFacts, type ImportFact, type SourceText } from "./source-text.js";

const ITEM = /(?:(pub)\b(?:\s*\([^)]*\))?\s*)?(?:default\s+)?(?:(?:async|unsafe|extern(?:\s*"[^"]*")?|const(?=\s+(?:fn|async|unsafe|extern)\b))\s+)*(fn|struct|enum|union|trait|impl|mod|type|const|static|use|extern\s+crate|macro_rules!)(?![\w$])\s*/y;
const KINDS: Readonly<Record<string, SymbolKind>> = { fn: "function", struct: "struct", enum: "enum", union: "struct", trait: "trait", type: "type", const: "constant", static: "variable" };

interface Scope { parent?: string; exported?: boolean; member?: boolean }

export function analyseRust(source: SourceText): FileFacts {
  const { code, text, comments } = source;
  const outline = createOutline(source);
  const imports: ImportFact[] = [];
  let mainLine = 0;
  const lineOf = (offset: number) => lineAt(source.lineStarts, offset);

  /** The first `{` or `;` outside parentheses, square brackets and type parameters. */
  const bodyOrEnd = (from: number, limit: number): number => {
    let at = from;
    while (at < limit) {
      const char = code[at]!;
      if (char === "{" || char === ";" || char === "}") return at;
      at = char === "(" || char === "[" ? afterPair(source, at) : char === "<" ? Math.max(at + 1, afterAngles(source, at)) : at + 1;
    }
    return limit;
  };
  const semicolon = (from: number, limit: number): number => {
    let at = from;
    while (at < limit && code[at] !== ";") at = "([{".includes(code[at]!) ? afterPair(source, at) : at + 1;
    return at;
  };

  /** Flatten `a::{b, c::{self, D as E}}` into one import per module path. */
  const useTree = (tree: string, prefix: string[], line: number, reexport: boolean) => {
    const byPath = new Map<string, ImportFact>();
    const take = (path: string[], name: string, local: string) => {
      const specifier = path.join("::");
      let fact = byPath.get(specifier);
      if (!fact) byPath.set(specifier, fact = { specifier, line, names: [], ...(reexport ? { reexport: true as const } : {}), form: "name" });
      fact.names.push({ name, local });
    };
    const walk = nesting((part: string, path: string[]): void => {
      const trimmed = part.trim().replace(/^::/, "");
      const brace = trimmed.indexOf("{");
      if (brace >= 0) {
        const outer = [...path, ...trimmed.slice(0, brace).split("::").map((segment) => segment.trim()).filter(Boolean)];
        const inner = trimmed.slice(brace + 1, trimmed.lastIndexOf("}"));
        let depth = 0, start = 0;
        for (let at = 0; at <= inner.length; at += 1) {
          if (inner[at] === "{") depth += 1;
          else if (inner[at] === "}") depth -= 1;
          else if ((inner[at] === "," && depth === 0) || at === inner.length) { if (inner.slice(start, at).trim()) walk(inner.slice(start, at), outer); start = at + 1; }
        }
        return;
      }
      const [target, alias] = trimmed.split(/\s+as\s+/);
      const segments = [...path, ...target!.split("::").map((segment) => segment.trim()).filter(Boolean)];
      const last = segments.pop();
      if (!last) return;
      if (last === "self") take(segments.slice(0, -1), segments[segments.length - 1] ?? "self", alias ?? segments[segments.length - 1] ?? "self");
      else take(segments, last, alias ?? last);
    });
    walk(tree, prefix);
    imports.push(...byPath.values());
  };

  const scan = nesting((from: number, to: number, scope: Scope): void => {
    let at = skipSpace(code, from);
    while (at < to) {
      const docAt = at;
      let attributes = "";
      while (code[at] === "#") {
        const open = code[at + 1] === "!" ? at + 2 : at + 1;
        if (code[open] !== "[") break;
        attributes += text.slice(open, afterPair(source, open));
        at = skipSpace(code, afterPair(source, open));
      }
      const item = matchAt(ITEM, code, at);
      if (!item) {
        const macro = matchAt(/(?:[\w:]+)!\s*(?:\w+\s*)?(?=[({[])/y, code, at);
        if (macro) {
          const open = at + macro[0].length;
          // Macros such as pin_project! and cfg_if! wrap ordinary items.
          if (code[open] === "{" && !scope.member) scan(open + 1, afterPair(source, open) - 1, scope);
          at = skipSpace(code, afterPair(source, open));
        } else at = skipSpace(code, "([{".includes(code[at] ?? " ") ? afterPair(source, at) : at + (matchAt(/\w+/y, code, at)?.[0].length ?? 1));
        continue;
      }
      const start = at;
      const isPublic = item[1] !== undefined;
      const word = item[2]!.replace(/\s+/g, " ");
      at += item[0].length;
      const isTest = /\bcfg\s*\([^\]]*\btest\b/.test(attributes);

      if (word === "use" || word === "extern crate") {
        const end = semicolon(at, to);
        if (!isTest) useTree(code.slice(at, end), [], lineOf(start), isPublic);
        at = skipSpace(code, end + 1);
        continue;
      }
      if (word === "impl") {
        if (code[at] === "<") at = skipSpace(code, afterAngles(source, at));
        const open = bodyOrEnd(at, to);
        const head = code.slice(at, open).replace(/\bwhere\b[\s\S]*$/, "");
        const target = (/\bfor\s+(?!<)([\s\S]+)$/.exec(head)?.[1] ?? head).trim();
        const parent = /(?:^|::|[&*(]|\bdyn\s+|\bmut\s+)(\w+)\s*(?:<[\s\S]*)?[)\s]*$/.exec(target.replace(/'\w+\s*/g, ""))?.[1];
        const end = code[open] === "{" ? afterPair(source, open) : open + 1;
        if (code[open] === "{" && parent && !isTest) scan(open + 1, end - 1, { parent, member: true });
        at = skipSpace(code, end);
        continue;
      }
      const name = matchAt(/\w+/y, code, at)?.[0] ?? "";
      at += name.length;
      if (word === "mod") {
        const open = skipSpace(code, at);
        if (code[open] === ";") {
          if (!isTest) imports.push({ specifier: name, line: lineOf(start), names: [], ...(isPublic ? { reexport: true as const } : {}), form: "path" });
          at = skipSpace(code, open + 1);
          continue;
        }
        const end = afterPair(source, open);
        if (!isTest) { outline.add({ name, kind: "module", at: start, end, head: open, docAt, parent: scope.parent, exported: isPublic }); scan(open + 1, end - 1, { parent: name }); }
        at = skipSpace(code, end);
        continue;
      }
      let kind: SymbolKind;
      let head: number;
      let end: number;
      if (word === "macro_rules!") {
        kind = "macro";
        head = skipSpace(code, at);
        end = afterPair(source, head);
      } else if (word === "const" || word === "static") {
        if (name === "mut") { at = skipSpace(code, at); const real = matchAt(/\w+/y, code, at)?.[0] ?? ""; end = semicolon(at, to); if (real && !scope.member) outline.add({ name: real, kind: "variable", at: start, end: end + 1, docAt, parent: scope.parent, exported: isPublic }); at = skipSpace(code, end + 1); continue; }
        kind = KINDS[word]!;
        end = semicolon(at, to);
        head = end - at <= 100 && !code.slice(at, end).includes("\n") ? end : code.indexOf("=", at) > 0 && code.indexOf("=", at) < end ? code.indexOf("=", at) : end;
        end += 1;
      } else {
        kind = word === "fn" && scope.member ? "method" : KINDS[word]!;
        head = word === "type" ? semicolon(at, to) : bodyOrEnd(at, to);
        end = code[head] === "{" ? afterPair(source, head) : head + 1;
      }
      const isTestFunction = /^\s*\[\s*(?:\w+::)*test\b/.test(attributes);
      // `type Item = ...` in an impl fills in a trait's blank; it is not a definition to look up.
      if (name && name !== "_" && !isTest && !isTestFunction && !(word === "type" && scope.member)) {
        const exported = isPublic || scope.exported === true || (kind === "macro" && attributes.includes("macro_export"));
        outline.add({ name, kind, at: start, end, head, docAt, parent: scope.parent, exported });
        if (kind === "trait" && code[head] === "{") scan(head + 1, end - 1, { parent: name, exported, member: true });
        if (word === "fn" && name === "main" && !scope.parent) mainLine = lineOf(start);
      }
      at = skipSpace(code, end);
    }
  });
  scan(0, code.length, {});

  // Paths written out in full, `crate::config::load()`, use a file without a `use` line.
  const inline = /(?<![\w:$])((?:crate|super|self)(?:::\w+)*)::(\w+)/g;
  for (let match = inline.exec(code); match; match = inline.exec(code)) {
    const statement = code.slice(Math.max(0, code.lastIndexOf(";", match.index) + 1), match.index);
    if (/^\s*(?:pub(?:\([^)]*\))?\s+)?use\b/.test(statement.slice(statement.lastIndexOf("}") + 1))) continue;
    imports.push({ specifier: match[1]!, line: lineOf(match.index), names: [{ name: match[2]!, local: `${match[1]}::${match[2]}` }], form: "wildcard" });
  }

  // The file's own docs: a run of //! lines, or a /*! block.
  let summary = "";
  const inner = comments.findIndex((comment) => comment.own && /^(?:\/\/!|\/\*!)/.test(text.slice(comment.start, comment.start + 3)));
  if (inner >= 0 && comments[inner]!.start < (outline.symbols.length ? source.lineStarts[outline.symbols[0]!.line - 1]! : code.length)) {
    let last = inner;
    while (comments[last + 1] && text.startsWith("//!", comments[last + 1]!.start) && /^\n[ \t]*$/.test(text.slice(comments[last]!.end, comments[last + 1]!.start))) last += 1;
    summary = commentSentence(text.slice(comments[inner]!.start, comments[last]!.end).replace(/^\s*\/\/!\s*#+ .*$/gm, "//!"));
  }
  return { symbols: outline.symbols, imports, ...(summary ? { summary } : {}), ...(mainLine ? { mainLine } : {}) };
}
