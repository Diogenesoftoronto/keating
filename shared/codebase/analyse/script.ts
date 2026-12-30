/** TypeScript and JavaScript: ES modules, CommonJS, classes, JSX files and the scripts of single-file components. */
import type { SymbolKind } from "../types.js";
import {
  afterAngles, afterPair, createOutline, fileSummary, lastBefore, matchAt, nesting, skipSpace,
  type FileFacts, type ImportedName, type ImportFact, type SourceText,
} from "./source-text.js";
import { lineAt } from "../lex.js";

const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
/** Words after which a statement cannot end at the line break. */
const UNFINISHED = new Set(["extends", "implements", "new", "typeof", "instanceof", "in", "of", "await", "async", "import", "export", "from", "type", "as", "case", "delete", "satisfies", "keyof", "is"]);
/** Words that carry the previous line on. */
const CONTINUES = new Set(["in", "instanceof", "as", "satisfies", "extends", "implements", "of", "else", "catch", "finally", "from"]);
/** Type words that need another type after them. */
const TYPE_PREFIX = new Set(["keyof", "typeof", "readonly", "unique", "infer", "asserts", "is", "extends", "new", "abstract", "import"]);
/** Calls that return the function they are given, so `const A = memo(() => ...)` declares a function. */
const FUNCTION_WRAPPERS = /^(?:[\w$]+\.)?(?:memo|forwardRef|observer|cache|once|debounce|throttle|memoize|useCallback|with[A-Z]\w*|createSelector|asyncHandler|catchAsync)$/;
const MODIFIER = /(?:public|private|protected|static|readonly|abstract|override|async|declare|accessor|get|set)\b(?=\s*[\p{L}_$#["'*{0-9])\s*/uy;

interface FunctionValue {
  name: string;
  /** Where the signature ends. */
  head: number;
  /** Offset of the body's opening brace, or -1 for an expression body. */
  body: number;
  end: number;
}

interface Scope {
  parent?: string;
  /** Inside a function only its named inner functions are recorded. */
  nested?: boolean;
  exported?: boolean;
}

export function analyseScript(source: SourceText): FileFacts {
  const { code, text } = source;
  const outline = createOutline(source);
  const imports: ImportFact[] = [];
  /** Local name -> the name it is exported under. */
  const exportedAs = new Map<string, string>();
  const topLevel = new Set<string>();
  const ambient = /\.d\.[cm]?ts$/.test(source.path);
  let anyExport = false;

  const lineOf = (offset: number) => lineAt(source.lineStarts, offset);
  const wordAt = (at: number) => matchAt(WORD, code, at)?.[0] ?? "";
  /** The contents of the string literal whose opening quote is at `at`. */
  const stringAt = (at: number) => { const close = code.indexOf(code[at]!, at + 1); return close < 0 ? "" : text.slice(at + 1, close); };

  /** Whether a statement that may end at the line break at `at` does end there. */
  const breaksLine = (from: number, at: number): boolean => {
    const before = lastBefore(code, at);
    if (before < from) return false;
    const last = code[before]!;
    // Masking leaves a regular expression as two slashes with blanks between them.
    if (last === "/" && /\/ *\/$/.test(code.slice(from, before + 1))) return true;
    if (last === ">" ? code[before - 1] === "=" : last === "+" || last === "-" ? code[before - 1] !== last : ",([{=*/%&|^!~?:.<".includes(last)) return false;
    const word = /[\w$]+$/.exec(code.slice(Math.max(from, before - 12), before + 1))?.[0];
    if (word && UNFINISHED.has(word) && code[before - word.length] !== ".") return false;
    const next = skipSpace(code, at);
    const char = code[next] ?? ";";
    if (char === "+" || char === "-") return code[next + 1] === char;
    if (".,)]}?:=*/%&|^<>([`".includes(char)) return false;
    return !CONTINUES.has(wordAt(next));
  };

  /** Offset past the template literal that opens at `at`. */
  const afterTemplate = (at: number): number => {
    let next = at + 1;
    while (next < code.length && code[next] !== "`") next = code[next] === "{" ? afterPair(source, next) : next + 1;
    return next + 1;
  };

  /** Where the expression or statement at `from` ends: `;`, an unmatched closing bracket, or a line break. */
  const endOf = (from: number, stopAtComma = false): number => {
    let at = from;
    while (at < code.length) {
      const char = code[at]!;
      if (char === "(" || char === "[" || char === "{") { at = afterPair(source, at); continue; }
      if (char === ")" || char === "]" || char === "}" || char === ";" || (stopAtComma && char === ",")) return at;
      if (char === "`") { at = afterTemplate(at); continue; }
      if (char === "\n" && breaksLine(from, at)) return at;
      // Type arguments such as Map<K, V> hold commas and line breaks of their own.
      if (char === "<" && /[\w$]/.test(code[at - 1] ?? "")) { at = Math.max(at + 1, afterAngles(source, at)); continue; }
      at += 1;
    }
    return code.length;
  };

  /**
   * Offset just past the type that starts at `from`. In the return type of an
   * arrow function, an arrow after parentheses is ambiguous.
   */
  const skipType = (from: number, ofArrow = false): number => {
    let at = from;
    let operand = true;
    for (;;) {
      const next = skipSpace(code, at);
      const char = code[next];
      if (char === undefined) return at;
      if (!operand && !"|&.[<?:".includes(char) && code.slice(at, next).includes("\n") && char !== "{" && char !== "=" && !TYPE_PREFIX.has(wordAt(next))) return at;
      if (char === "{" || char === "(") { if (!operand) return next; at = afterPair(source, next); operand = false; }
      else if (char === "[") { at = afterPair(source, next); operand = false; }
      else if (char === "<") { const after = afterAngles(source, next); if (after === next) return next; at = after; }
      else if (char === "`") { at = afterTemplate(next); operand = false; }
      else if (char === '"' || char === "'") { at = code.indexOf(char, next + 1) + 1 || code.length; operand = false; }
      else if (char === "|" || char === "&" || char === "?" || char === ":") { at = next + 1; operand = true; }
      else if (char === "-") at = next + 1;
      else if (char === ".") { at = next + 1; operand = true; }
      else if (char === "=" && code[next + 1] === ">" && !operand && code[lastBefore(code, next)] === ")" && (!ofArrow || functionTypeFollows(next + 2))) { at = next + 2; operand = true; }
      else {
        const word = /[\w$]/.test(char) ? matchAt(/[\p{L}\p{N}_$]+/uy, code, next)?.[0] : undefined;
        if (!word) return next;
        if (TYPE_PREFIX.has(word)) operand = true;
        else if (!operand) return next;
        else operand = false;
        at = next + word.length;
      }
    }
  };
  /** In `(a): (b) => R => body` the first arrow belongs to the type; that is so when another arrow follows its result. */
  const functionTypeFollows = (at: number): boolean => {
    const result = matchAt(/\s*[\w$.]+(?:<[\w$., ]*>)?(?:\[\])*\s*=>/y, code, at);
    return result !== null;
  };

  /** The body of a function whose type parameters or parameter list start at `from`; `body` is -1 when it has none. */
  const bodyAfterParameters = (from: number): { head: number; body: number; end: number } | null => {
    let at = skipSpace(code, from);
    if (code[at] === "<") at = skipSpace(code, afterAngles(source, at));
    if (code[at] !== "(") return null;
    const closed = afterPair(source, at);
    let next = skipSpace(code, closed);
    if (code[next] === ":") next = skipSpace(code, skipType(next + 1));
    if (code[next] === "{") return { head: next, body: next, end: afterPair(source, next) };
    const end = endOf(closed);
    return { head: end, body: -1, end };
  };

  /** The function or arrow function that starts at `from`, if one does. */
  const functionAt = (from: number): FunctionValue | null => {
    let at = from;
    const isAsync = matchAt(/async\b(?=\s*[\w$(<])\s*/y, code, at);
    if (isAsync) at += isAsync[0].length;
    const named = matchAt(/function\b\s*\*?\s*([\w$]*)/y, code, at);
    if (named) {
      const rest = bodyAfterParameters(at + named[0].length);
      return rest && rest.body >= 0 ? { name: named[1]!, ...rest } : null;
    }
    if (code[at] === "<") at = skipSpace(code, afterAngles(source, at));
    let arrow: number;
    if (code[at] === "(") {
      arrow = skipSpace(code, afterPair(source, at));
      if (code[arrow] === ":") arrow = skipSpace(code, skipType(arrow + 1, true));
    } else {
      const parameter = wordAt(at);
      if (!parameter) return null;
      arrow = skipSpace(code, at + parameter.length);
    }
    if (!code.startsWith("=>", arrow)) return null;
    const body = skipSpace(code, arrow + 2);
    return code[body] === "{"
      ? { name: "", head: arrow + 2, body, end: afterPair(source, body) }
      : { name: "", head: arrow + 2, body: -1, end: endOf(body, true) };
  };

  /** A function value, looking through one call that returns the function it is given. */
  const functionValueAt = (from: number): FunctionValue | null => {
    const direct = functionAt(from);
    if (direct) return direct;
    const call = matchAt(/([\w$.]+)\s*/y, code, from);
    if (!call || !FUNCTION_WRAPPERS.test(call[1]!)) return null;
    let at = from + call[0].length;
    if (code[at] === "<") at = skipSpace(code, afterAngles(source, at));
    if (code[at] !== "(") return null;
    const inner = functionValueAt(skipSpace(code, at + 1));
    return inner && { ...inner, end: afterPair(source, at) };
  };

  const splitNames = (list: string): ImportedName[] => list.split(",").flatMap((part) => {
    const match = /^\s*(?:type\s+(?!as\b))?([\w$]+)(?:\s*(?:as|:)\s*([\w$]+))?/.exec(part);
    return match ? [{ name: match[1]!, local: match[2] ?? match[1]! }] : [];
  });

  const declare = (kind: SymbolKind, name: string, at: number, end: number, scope: Scope, more: { head?: number; docAt?: number; exported?: boolean } = {}) => {
    if (!scope.parent) topLevel.add(name);
    outline.add({ name, kind, at, end, parent: scope.parent, exported: more.exported || scope.exported || (ambient && !scope.nested), head: more.head, docAt: more.docAt });
  };

  /** Record the named functions directly inside a function's body, which is where closures keep their parts. */
  const scanInside = (fn: FunctionValue, name: string, scope: Scope) => {
    if (fn.body < 0 || scope.nested || scope.parent) return;
    if (lineOf(fn.end) - lineOf(fn.body) >= 6) scan(fn.body + 1, fn.end - 1, { parent: name, nested: true });
  };

  const scanMembers = (open: number, parent: string, exported: boolean) => {
    const close = afterPair(source, open) - 1;
    const seen = new Map<string, number>();
    let at = open + 1;
    while (at < close) {
      at = skipSpace(code, at);
      if (at >= close) break;
      if (code[at] === ";" || code[at] === ",") { at += 1; continue; }
      const docAt = at;
      while (code[at] === "@") at = skipSpace(code, afterDecorator(at));
      const start = at;
      let hidden = false;
      for (let modifier = matchAt(MODIFIER, code, at); modifier; modifier = matchAt(MODIFIER, code, at)) {
        if (/^(?:private|protected)/.test(modifier[0])) hidden = true;
        at += modifier[0].length;
      }
      if (code[at] === "{") { at = afterPair(source, at); continue; }
      if (code[at] === "*") at = skipSpace(code, at + 1);
      let name = "";
      const quote = code[at]!;
      if (quote === "#") { name = `#${wordAt(at + 1)}`; hidden = true; at += name.length; }
      else if (quote === '"' || quote === "'") { name = stringAt(at); at += name.length + 2; }
      else if (quote === "[") at = afterPair(source, at);
      else { name = matchAt(/[\p{L}\p{N}_$]+/uy, code, at)?.[0] ?? ""; at += name.length || 1; }
      at = skipSpace(code, at);
      if (code[at] === "?" || code[at] === "!") at = skipSpace(code, at + 1);
      if (code[at] === "(" || code[at] === "<") {
        const rest = bodyAfterParameters(at);
        if (!rest) { at = endOf(at + 1, true) + 1; continue; }
        at = rest.end;
        if (!name) continue;
        const earlier = seen.get(name);
        // Overloads and get/set pairs share a name: keep the first, or the one with a body.
        if (earlier !== undefined && (rest.body < 0 || earlier >= 0)) continue;
        if (earlier !== undefined) outline.symbols.splice(outline.symbols.findIndex((symbol) => symbol.parent === parent && symbol.name === name), 1);
        seen.set(name, rest.body);
        outline.add({ name, kind: "method", at: start, end: rest.end, head: rest.head, docAt, parent, exported: exported && !hidden });
        continue;
      }
      const end = endOf(at, true);
      let value = at;
      if (code[value] === ":") value = skipSpace(code, skipType(value + 1));
      const fn = code[value] === "=" && code[value + 1] !== ">" ? functionValueAt(skipSpace(code, value + 1)) : code[at] === ":" ? functionValueAt(skipSpace(code, at + 1)) : null;
      if (fn && name && !seen.has(name)) {
        seen.set(name, 0);
        outline.add({ name, kind: "method", at: start, end: Math.max(fn.end, at), head: fn.head, docAt, parent, exported: exported && !hidden });
      }
      at = Math.max(end, fn?.end ?? 0, start + 1);
    }
  };

  const afterDecorator = (at: number): number => {
    let next = skipSpace(code, at + 1);
    if (code[next] === "(") return afterPair(source, next);
    next += matchAt(/[\w$.]+/y, code, next)?.[0].length ?? 1;
    return code[next] === "(" ? afterPair(source, next) : next;
  };

  /** `const a = ..., b = ...` from the first name on; returns where the statement ends. */
  const scanVariables = (from: number, keyword: number, word: string, scope: Scope, docAt: number, exported: boolean): number => {
    let at = from;
    for (let first = true; ; first = false) {
      at = skipSpace(code, at);
      const start = first ? keyword : at;
      const pattern = code[at] === "{" || code[at] === "[";
      const name = pattern ? "" : wordAt(at);
      if (!pattern && !name) return endOf(at);
      const names = pattern ? splitNames(code.slice(at + 1, afterPair(source, at) - 1)).map((item) => item.local) : [name];
      at = skipSpace(code, pattern ? afterPair(source, at) : at + name.length);
      if (code[at] === "!") at = skipSpace(code, at + 1);
      if (code[at] === ":") at = skipSpace(code, skipType(at + 1));
      let end = at;
      let head = at;
      let kind: SymbolKind = word === "const" ? "constant" : "variable";
      let fn: FunctionValue | null = null;
      if (code[at] === "=" && code[at + 1] !== ">") {
        let value = skipSpace(code, at + 1);
        // `var app = exports = module.exports = {}`
        const assigned = matchAt(/(?:(?:module\s*\.\s*)?exports\s*=(?![=>])\s*)+/y, code, value);
        if (assigned && !scope.nested) {
          value += assigned[0].length;
          anyExport = true;
          if (name && assigned[0].includes("module")) exportedAs.set(name, "default");
        }
        fn = functionValueAt(value);
        if (fn) {
          kind = "function";
          ({ head, end } = fn);
          // `function () { ... }.bind(this)`
          if (code[end] === "." || code[end] === "(") end = endOf(end + 1, true);
        }
        else {
          end = endOf(value, true);
          const isClass = matchAt(/(?:abstract\s+)?class\b[^{(]*/y, code, value);
          if (isClass) { kind = "class"; head = value + isClass[0].length; scanMembers(head, name, exported); }
          else if (code[value] === "{" && !scope.nested && name) { scanMembers(value, name, exported); }
          // A short value is worth showing; a long one is cut to the declared name and type.
          if (kind !== "class") head = end - value <= 100 && !code.slice(value, end).includes("\n") ? end : at;
          if (/^(?:await\s+)?(?:require|import)\s*\(/.test(code.slice(value, value + 24))) { if (first && code[skipSpace(code, end)] !== ",") return end; at = skipSpace(code, end); if (code[at] === ",") { at += 1; continue; } return at; }
        }
      }
      if (!scope.nested || (fn && lineOf(end) - lineOf(start) >= 2)) {
        for (const local of names) {
          if (pattern && !exported) { topLevel.add(local); continue; }
          declare(kind, local, start, end, scope, { head, docAt: first ? docAt : undefined, exported });
        }
        if (fn && name) scanInside(fn, name, scope);
      }
      at = skipSpace(code, end);
      if (code[at] !== ",") return end;
      at += 1;
    }
  };

  const scanImport = (at: number): number => {
    const end = endOf(at + 6);
    const statement = code.slice(at, end);
    const bare = /^import\s*(["'])/.exec(statement);
    const named = bare ?? /^import\s+(?:(?:type|typeof|defer)\s+(?!from\b|,))?([\s\S]*?)\bfrom\s*(["'])/.exec(statement) ?? /^import\s+(?:type\s+)?([\w$]+)\s*=\s*require\s*\(\s*(["'])/.exec(statement);
    if (!named) return end;
    const names: ImportedName[] = [];
    let typeOnly = /^import\s+(?:type|typeof)\s+(?!from\b|,|=)/.test(statement);
    if (!bare) {
      const clause = named[1]!;
      const braces = /\{([\s\S]*?)\}/.exec(clause);
      typeOnly ||= braces !== null && !/[\w$]/.test(clause.slice(0, braces.index)) && /\w/.test(braces[1]!) && braces[1]!.split(",").every((part) => !part.trim() || /^\s*type\s+\w/.test(part));
      if (braces) names.push(...splitNames(braces[1]!));
      const outside = clause.replace(/\{[\s\S]*?\}/, "");
      const whole = /\*\s*as\s+([\w$]+)/.exec(outside);
      if (whole) names.push({ name: "*", local: whole[1]! });
      const byDefault = /^\s*([\w$]+)/.exec(outside);
      if (byDefault) names.unshift({ name: "default", local: byDefault[1]! });
    }
    const quote = at + named[0].length - 1;
    imports.push({ specifier: stringAt(quote), line: lineOf(at), names, ...(typeOnly ? { typeOnly } : {}), form: "module" });
    return Math.max(end, code.indexOf(code[quote]!, quote + 1) + 1);
  };

  /** `export` lists, stars and re-exports, or null when a declaration follows the keyword. */
  const scanExport = (at: number): number | null => {
    const after = skipSpace(code, at + 6);
    const typeOnly = matchAt(/type\s*[{*]/y, code, after) ? { typeOnly: true as const } : {};
    const star = matchAt(/(?:type\s+)?\*\s*(?:as\s+([\w$]+)\s*)?from\s*(["'])/y, code, after);
    if (star) {
      const quote = after + star[0].length - 1;
      imports.push({ specifier: stringAt(quote), line: lineOf(at), names: [{ name: "*", local: star[1] ?? "*" }], reexport: true, ...typeOnly, form: "module" });
      return endOf(quote);
    }
    const list = matchAt(/(?:type\s*)?\{/y, code, after);
    if (list) {
      const open = after + list[0].length - 1;
      const close = afterPair(source, open);
      const names = splitNames(code.slice(open + 1, close - 1));
      const from = matchAt(/\s*from\s*(["'])/y, code, close);
      if (from) {
        const quote = close + from[0].length - 1;
        imports.push({ specifier: stringAt(quote), line: lineOf(at), names, reexport: true, ...typeOnly, form: "module" });
        return endOf(quote);
      }
      for (const { name, local } of names) exportedAs.set(name, local);
      return close;
    }
    const assigned = matchAt(/=\s*([\w$]+)/y, code, after);
    if (assigned) { exportedAs.set(assigned[1]!, "default"); return endOf(after); }
    return null;
  };

  /** `module.exports = ...`, `exports.x = ...` and `thing.method = function` statements. */
  const scanAssignment = (at: number, scope: Scope): number => {
    const targets: string[] = [];
    let value = at;
    for (let target = matchAt(/([\w$]+(?:\s*\.\s*[\w$]+)*)\s*=(?![=>])\s*/y, code, value); target; target = matchAt(/([\w$]+(?:\s*\.\s*[\w$]+)*)\s*=(?![=>])\s*/y, code, value)) {
      targets.push(target[1]!.replace(/\s+/g, ""));
      value += target[0].length;
    }
    const end = endOf(value);
    if (!targets.length || scope.nested) return end;
    const fn = functionValueAt(value);
    const isClass = matchAt(/class\b\s*([\w$]*)[^{(]*/y, code, value);
    const single = matchAt(/[\w$]+(?=\s*(?:;|$|\n|\}))/y, code, value)?.[0];
    for (const target of targets) {
      const path = target.split(".");
      const isModule = target === "module.exports" || target === "exports";
      const named = /^(?:module\.)?exports\.([\w$]+)$/.exec(target)?.[1];
      if (isModule || named) {
        anyExport = true;
        const as = named ?? "default";
        if (single) { exportedAs.set(single, as); continue; }
        if (fn) { const name = named ?? (fn.name || "default"); declare("function", name, at, fn.end, scope, { head: fn.head, exported: true }); if (!named && fn.name) exportedAs.set(name, "default"); scanInside(fn, name, scope); }
        else if (isClass) { const name = named ?? (isClass[1] || "default"); const open = value + isClass[0].length; declare("class", name, at, end, scope, { head: open, exported: true }); if (!named && isClass[1]) exportedAs.set(name, "default"); scanMembers(open, name, true); }
        else if (isModule && code[value] === "{") {
          const close = afterPair(source, value);
          for (const part of splitTop(value + 1, close - 1)) {
            const entry = /^([\w$]+)\s*(?::\s*([\w$]+)\s*)?$/.exec(part);
            if (entry) exportedAs.set(entry[2] ?? entry[1]!, entry[1]!);
          }
          scanMembers(value, "", true);
        } else if (named && !/^require\s*\(/.test(code.slice(value, value + 10))) declare("constant", named, at, end, scope, { head: end - value <= 100 ? end : value, exported: true });
        continue;
      }
      const owner = path.length > 1 ? path[0]! : "";
      if (!owner || owner === "this" || owner === "window" || owner === "global" || owner === "globalThis") continue;
      if (path[path.length - 1] === "prototype" && code[value] === "{") { scanMembers(value, owner, false); continue; }
      if (fn && (path.length === 2 || path[1] === "prototype")) outline.add({ name: path[path.length - 1]!, kind: "method", at, end: fn.end, head: fn.head, parent: owner });
    }
    return end;
  };

  /** Split code between two offsets on the commas outside any bracket. */
  const splitTop = (from: number, to: number): string[] => {
    const parts: string[] = [];
    let start = from;
    for (let at = from; at < to; at += 1) {
      if ("([{".includes(code[at]!)) at = afterPair(source, at) - 1;
      else if (code[at] === ",") { parts.push(code.slice(start, at).trim()); start = at + 1; }
    }
    return [...parts, code.slice(start, to).trim()].filter(Boolean);
  };

  /** The methods an interface lists. A method that it lists in several forms is one. */
  const scanPromises = (open: number, parent: string, exported: boolean): void => {
    const close = afterPair(source, open) - 1;
    const known = new Set<string>();
    for (let at = skipSpace(code, open + 1); at < close; at = skipSpace(code, at)) {
      const start = at;
      const name = matchAt(/(?!new\b)([A-Za-z_$][\w$]*)\??\s*(?=[(<])/y, code, at)?.[1];
      for (; at < close; at += 1) {
        if (";,".includes(code[at]!)) break;
        if (code[at] === "\n" && !/[:|&=>(,]\s*$/.test(code.slice(Math.max(start, at - 40), at)) && !/^\s*(?:[|&:]|=>|extends\b|\?)/.test(code.slice(at, at + 200))) break;
        if ("([{".includes(code[at]!)) at = afterPair(source, at) - 1; else if (code[at] === "<") at = Math.max(at, afterAngles(source, at) - 1);
      }
      if (name && !known.has(name)) outline.add({ name, kind: "method", at: start, end: at, head: at, docAt: start, parent, exported });
      if (name) known.add(name);
      if (at < close) at += 1;
    }
  };

  const scanStatement = (from: number, end: number, scope: Scope): number => {
    let at = from;
    const docAt = at;
    while (code[at] === "@") at = skipSpace(code, afterDecorator(at));
    if (code[at] === "{") return afterPair(source, at);
    if (")]};,".includes(code[at]!)) return at + 1;
    let word = wordAt(at);
    let exported = false;
    let byDefault = false;

    if (word === "import" && !scope.nested && !/^import\s*[.(]/.test(code.slice(at, at + 12))) return scanImport(at);
    if (word === "export" && !scope.nested) {
      anyExport = true;
      const listed = scanExport(at);
      if (listed !== null) return listed;
      exported = true;
      at = skipSpace(code, at + 6);
      word = wordAt(at);
      if (word === "import") return scanImport(at);
      if (word === "default") {
        byDefault = true;
        at = skipSpace(code, at + 7);
        while (code[at] === "@") at = skipSpace(code, afterDecorator(at));
        word = wordAt(at);
      }
    }
    if (word === "declare" && /^declare\s+[a-z]/.test(code.slice(at, at + 20))) {
      at = skipSpace(code, at + 7);
      word = wordAt(at);
      if (word === "global") { const open = skipSpace(code, at + 6); if (code[open] === "{") { scan(open + 1, afterPair(source, open) - 1, { ...scope, exported: true }); return afterPair(source, open); } }
    }
    const start = at;
    if (word === "abstract" || word === "async") { const next = skipSpace(code, at + word.length); const following = wordAt(next); if (following === "class" || following === "function") { at = next; word = following; } }

    if (word === "function") {
      const head = matchAt(/function\s*\*?\s*([\w$]*)/y, code, at)!;
      const rest = bodyAfterParameters(at + head[0].length);
      if (!rest) return endOf(at + 8);
      const name = head[1] || "default";
      // An overload has no body; the implementation that follows stands for all of them.
      if (rest.body >= 0 || ambient || scope.exported) {
        if (!scope.nested || lineOf(rest.end) - lineOf(start) >= 2) declare("function", name, start, rest.end, scope, { head: rest.head, docAt, exported });
        scanInside({ name, ...rest }, name, scope);
      }
      if (byDefault) exportedAs.set(name, "default");
      return rest.end;
    }
    if (scope.nested && word !== "const" && word !== "let" && word !== "var") return skipOther(at, word, end);
    if (word === "class" || (word === "interface" && /^interface\s+[\w$]/.test(code.slice(at, at + 40)))) {
      const head = matchAt(/(?:class|interface)(?:\s+(?!extends\b|implements\b)([\w$]+))?/y, code, at)!;
      const name = head[1] || "default";
      let open = at + head[0].length;
      while (open < code.length && code[open] !== "{" && code[open] !== ";") open = code[open] === "<" ? Math.max(open + 1, afterAngles(source, open)) : code[open] === "(" || code[open] === "[" ? afterPair(source, open) : open + 1;
      const close = code[open] === "{" ? afterPair(source, open) : open;
      declare(word === "class" ? "class" : "interface", name, start, close, scope, { head: open, docAt, exported });
      if (code[open] === "{") { if (word === "class") scanMembers(open, name, exported || scope.exported === true || ambient); else scanPromises(open, name, exported); }
      if (byDefault) exportedAs.set(name, "default");
      return close;
    }
    const enumeration = matchAt(/(?:const\s+)?enum\s+([\w$]+)\s*/y, code, at);
    if (enumeration) {
      const open = at + enumeration[0].length;
      declare("enum", enumeration[1]!, start, afterPair(source, open), scope, { head: open, docAt, exported });
      return afterPair(source, open);
    }
    const space = matchAt(/(?:namespace|module)\s+(?:([\w$.]+)|(["'])\s*\2)\s*(?=\{)/y, code, at);
    if (space) {
      const open = at + space[0].length;
      const close = afterPair(source, open);
      const name = space[1] ?? stringAt(code.indexOf(space[2]!, at));
      declare("module", name, start, close, scope, { head: open, docAt, exported });
      scan(open + 1, close - 1, { parent: name, exported: ambient && !space[1] ? true : undefined });
      return close;
    }
    const alias = matchAt(/type\s+([\w$]+)\s*(?=[<=])/y, code, at);
    if (alias) {
      let after = at + alias[0].length;
      if (code[after] === "<") after = skipSpace(code, afterAngles(source, after));
      const stop = endOf(after);
      declare("type", alias[1]!, start, stop, scope, { head: stop - after <= 120 && !code.slice(after, stop).includes("\n") ? stop : after, docAt, exported });
      return stop;
    }
    if (word === "const" || word === "let" || word === "var") return scanVariables(at + word.length, start, word, scope, docAt, exported);

    if (byDefault) {
      const single = matchAt(/([\w$]+)\s*(?=;|\n|$)/y, code, at);
      const stop = endOf(at);
      if (single && stop <= at + single[0].length + 1) { exportedAs.set(single[1]!, "default"); return stop; }
      const fn = functionValueAt(at);
      declare(fn ? "function" : "constant", "default", from, stop, scope, { head: fn?.head ?? (stop - at <= 100 ? stop : at), docAt, exported: true });
      if (fn) scanInside(fn, "default", scope);
      else if (code[at] === "{") scanMembers(at, "default", true);
      return stop;
    }
    return skipOther(at, word, end, scope);
  };

  /** Statements that declare nothing themselves. Wrappers around a whole file are looked into. */
  const skipOther = (at: number, word: string, end: number, scope: Scope = { nested: true }): number => {
    if (/^(?:if|for|while|switch|with|catch|else|do|try|finally)$/.test(word)) {
      let next = skipSpace(code, at + word.length);
      if (word === "for") next = skipSpace(code, next + (/^await\b\s*/.exec(code.slice(next, next + 12))?.[0].length ?? 0));
      if (code[next] === "(") next = skipSpace(code, afterPair(source, next));
      return code[next] === "{" ? afterPair(source, next) : Math.max(next, at + word.length);
    }
    if (!scope.nested) {
      const wrapper = matchAt(/[;!+~\s]*\(?\s*\(?\s*(?:async\s+)?(?:function\b[^(){]*\([^()]*\)|\([^()]*\)\s*=>)\s*(?=\{)/y, code, at);
      if (wrapper) {
        const open = at + wrapper[0].length;
        if (afterPair(source, open) - open > (end - at) / 2) { scan(open + 1, afterPair(source, open) - 1, scope); return Math.max(endOf(at), afterPair(source, open)); }
      }
      if (matchAt(/[\w$]+(?:\s*\.\s*[\w$]+)*\s*=(?![=>])/y, code, at)) return Math.max(scanAssignment(at, scope), at + 1);
    }
    const stop = Math.max(endOf(at), at + 1);
    if (!scope.nested && code[lastBefore(code, stop)] === ")") {
      // register("name", function named() { ... }): the function is what the statement defines.
      const named = /\bfunction\s+([\w$]+)\s*\(/g;
      named.lastIndex = at;
      const match = named.exec(code);
      const fn = match && match.index < stop ? functionAt(match.index) : null;
      if (match && fn && fn.end <= stop) declare("function", match[1]!, match.index, fn.end, scope, { head: fn.head, docAt: at });
    }
    return stop;
  };

  const scan = nesting((from: number, to: number, scope: Scope): void => {
    let at = skipSpace(code, from);
    while (at < to) at = skipSpace(code, Math.max(at + 1, scanStatement(at, to, scope)));
  });

  scan(0, code.length, {});
  scanLooseImports();

  for (const symbol of outline.symbols) {
    if (symbol.parent ? exportedAs.has(symbol.parent) && symbol.kind === "method" && !symbol.name.startsWith("#") && !/^(?:private|protected)\b/.test(symbol.signature ?? "") : exportedAs.has(symbol.name)) symbol.exported = true;
  }
  const main = /\brequire\s*\.\s*main\s*===?\s*module\b|\bmodule\s*===?\s*require\s*\.\s*main\b|\bimport\s*\.\s*meta\s*\.\s*main\b/.exec(code);
  const summary = fileSummary(source, (at) => /^(?:export\b(?!\s*(?:\*|\{))|declare\b|abstract\b|async\b|function\b|class\b|interface\b|enum\b|const\b|let\b|var\b|type\b|namespace\b|@)/.test(code.slice(at, at + 40)) && !/^(?:const|let|var)\s[^=;]*=\s*(?:await\s+import|require)\b/.test(code.slice(at, at + 300)));
  return {
    symbols: outline.symbols, imports, aliases: exportedAs,
    ...(summary ? { summary } : {}),
    ...(main ? { mainLine: lineOf(main.index) } : text.startsWith("#!") && !anyExport ? { mainLine: 1 } : {}),
  };

  /** `require`, dynamic `import()` and `new URL("./worker", import.meta.url)`, wherever they are written. */
  function scanLooseImports(): void {
    const loose = /(?<![.\w$])(require\s*\(|import\s*\(\s*new\s+URL\s*\(|import\s*\(|new\s+URL\s*\()\s*(["'`])/g;
    for (let match = loose.exec(code); match; match = loose.exec(code)) {
      const quote = match.index + match[0].length - 1;
      const specifier = stringAt(quote);
      const isUrl = match[1]!.includes("URL");
      const isLoaded = !match[1]!.startsWith("new");
      const open = match.index + match[1]!.indexOf("(");
      const close = afterPair(source, open);
      if (!specifier || specifier.includes("${") || (isUrl && !(/^\.{1,2}\/.*[^./]$/.test(specifier) && /import\s*\.\s*meta\s*\.\s*url/.test(code.slice(quote, close))))) continue;
      const before = code.slice(Math.max(0, match.index - 400), match.index);
      const bound = !isLoaded ? null : /(?:\b(?:const|let|var)\s+|,\s*|^|[;\n{(]\s*)(?:([\w$]+)|\{([^{}]*)\})\s*(?::[^=;]+)?=\s*(?:\(\s*)?(?:await\s+)?$/.exec(before);
      const names: ImportedName[] = bound?.[2] !== undefined ? splitNames(bound[2]) : [];
      // `new URL("./worker.js", import.meta.url).href` is still only an address.
      const member = isLoaded ? matchAt(/\)?\s*\.\s*([\w$]+)/y, code, close) : null;
      if (member && member[1] !== "then" && member[1] !== "catch") names.push({ name: member[1]!, local: bound?.[1] ?? member[1]! });
      else if (bound?.[1]) names.push({ name: "default", local: bound[1] }, { name: "*", local: bound[1] });
      else if (member?.[1] === "then") {
        const callback = matchAt(/\)?\s*\.\s*then\s*\(\s*\(?\s*(?:\{([^{}]*)\}|([\w$]+))/y, code, close);
        if (callback?.[1] !== undefined) names.push(...splitNames(callback[1]));
        else if (callback?.[2]) {
          const from = close + callback[0].length;
          for (const use of code.slice(from, from + 600).matchAll(new RegExp(`\\b${callback[2].replace(/\$/g, "\\$")}\\s*\\.\\s*([\\w$]+)`, "g"))) names.push({ name: use[1]!, local: use[1]! });
        }
      } else if (match[1]!.startsWith("require") && code[skipSpace(code, close)] === "(") names.push({ name: "default", local: "default" });
      const reexport = /(?:\bmodule\s*\.\s*exports|\bexports\s*\.\s*([\w$]+))\s*=\s*$/.exec(before);
      imports.push({ specifier, line: lineOf(match.index), names: reexport && !names.length ? [{ name: reexport[1] ? "default" : "*", local: reexport[1] ?? "*" }] : names, ...(reexport ? { reexport: true as const } : {}), ...(match[1]!.startsWith("import") ? { deferred: true as const } : {}), form: "module" });
    }
  }
}

