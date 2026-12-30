/** Java, Kotlin, C#, PHP and Swift: languages whose code lives in nested type declarations. */
import { lineAt } from "../lex.js";
import type { SymbolKind } from "../types.js";
import { afterAngles, afterPair, createOutline, fileSummary, lastBefore, matchAt, nesting, skipSpace, type FileFacts, type ImportedName, type ImportFact, type SourceText } from "./source-text.js";

interface Dialect {
  /** Matches a type declaration's keyword and name at the end of its modifiers. */
  type: RegExp;
  /** Matches a function's keyword and name; absent where a function has no keyword. */
  func?: RegExp;
  /** Matches a value's keyword and name. */
  value?: RegExp;
  /** Whether a line end can close a statement. */
  newlines?: boolean;
  /** Modifiers that keep a declaration inside its file or type. */
  hidden: RegExp;
  /** For languages where a member with no modifier is private. */
  shown?: RegExp;
  /** Annotations and attributes, skipped before a declaration. */
  annotation: RegExp;
}

const DIALECTS: Readonly<Record<string, Dialect>> = {
  java: {
    type: /\b(class|interface|enum|record|@interface)\s+(\w+)/, hidden: /\bprivate\b/, annotation: /@(?!interface\b)[\w.]+\s*/y,
  },
  kotlin: {
    type: /\b(?:(enum|annotation|data|sealed|value|inner|fun)\s+)*(class|interface|object)\b\s*(\w+)?/,
    func: /\bfun\s+(?:<[^()]*?>\s*)?(?:([\w.]+(?:<[^()]*>)?\??)\.)?(\w+|`[^`]+`)\s*(?=\()/, value: /\b(val|var)\s+(?:<[^()]*?>\s*)?(?:[\w.<>?, *]+\.)?(\w+)/,
    newlines: true, hidden: /\bprivate\b/, annotation: /@(?:\w+:)?[\w.]+\s*/y,
  },
  csharp: {
    type: /\b(class|interface|struct|enum|record(?:\s+(?:struct|class))?)\s+(\w+)/, hidden: /\bprivate\b/, shown: /\b(?:public|internal|protected)\b/, annotation: /\[(?=\s*[\w:]+)|#\w+[^\n]*/y,
  },
  php: {
    // `new class extends Migration { … }` has no name.
    type: /\b(class|interface|trait|enum)\b(?:\s+(?!(?:extends|implements)\b)(\w+))?/, func: /\bfunction\s*&?\s*(\w+)\s*(?=\()/, value: /\b(const)\s+(?:\w+\s+)?(\w+)\s*(?==)/, hidden: /\bprivate\b/, annotation: /#\[/y,
  },
  swift: {
    type: /\b(class|struct|enum|protocol|extension|actor)\s+(?!(?:func|var|let|subscript)\b)([\w.]+)/, func: /\b(?:func\s+(\w+|[^\w\s(<]+)|(init)[?!]?|(subscript))\s*(?=[(<])/, value: /\b(let|var)\s+(\w+)/,
    newlines: true, hidden: /\b(?:private|fileprivate)\b(?!\s*\()/, annotation: /@[\w.]+\s*|#(?:if|elseif|else|endif)\b[^\n]*/y,
  },
};

const TYPE_KINDS: Readonly<Record<string, SymbolKind>> = {
  class: "class", interface: "interface", enum: "enum", record: "class", "@interface": "interface", object: "class", struct: "struct",
  "record struct": "struct", "record class": "class", trait: "trait", protocol: "interface", extension: "class", actor: "class",
};

/** The word in front of a parameter list, past any type parameters. */
function nameBefore(head: string): { name: string; index: number } | null {
  let end = head.trimEnd().length;
  if (head[end - 1] === ">") {
    let depth = 0;
    do { end -= 1; if (head[end] === ">") depth += 1; else if (head[end] === "<") depth -= 1; } while (end > 0 && depth > 0);
  }
  const match = /([~\w]+)\s*$/.exec(head.slice(0, end));
  return match ? { name: match[1]!, index: match.index } : null;
}

export function analyseClasses(source: SourceText): FileFacts {
  const { code, text, language } = source;
  const dialect = DIALECTS[language]!;
  const outline = createOutline(source);
  const imports: ImportFact[] = [];
  const spaces: string[] = [];
  let mainLine = 0;
  const lineOf = (offset: number) => lineAt(source.lineStarts, offset);

  const semicolon = (from: number, limit: number): number => {
    let at = from;
    while (at < limit && code[at] !== ";") at = "([{".includes(code[at]!) ? afterPair(source, at) : at + 1;
    return at;
  };
  /** Whether the line end at `at` closes the statement begun at `from`: neither side of it holds an operator that carries on. */
  const closes = (from: number, at: number): boolean => {
    const last = lastBefore(code, at);
    if (last < from) return false;
    const next = skipSpace(code, at);
    return !/(?:[-+*/%=,&|:.(]|->|\s[<>?]|\b(?:in|is|as|else|return|where|by))$/.test(code.slice(Math.max(from, last - 8), last + 1))
      && !/^(?:[?.:)&|+*/=,]|->|else\b|where\b|by\b|throws\b|async\b)/.test(code.slice(next, next + 8));
  };
  /** Where an expression that a line end may close stops. */
  const lineStop = (from: number, limit: number): number => {
    let at = from;
    while (at < limit) {
      const char = code[at]!;
      if (char === ";" || char === "}" || (char === "\n" && closes(from, at))) return at;
      at = "([{".includes(char) ? afterPair(source, at) : at + 1;
    }
    return limit;
  };

  /** A declaration's head runs to `{`, `;`, `=` or, where line ends count, the end of its line. */
  const headEnd = (from: number, limit: number): number => {
    let at = from;
    while (at < limit) {
      const char = code[at]!;
      if (char === "{" || char === ";" || char === "}") return at;
      if (char === "=" && code[at + 1] !== "=" && !/[=!<>]/.test(code[at - 1]!)) return at;
      if (char === "(" || char === "[") { at = afterPair(source, at); continue; }
      if (char === "<" && /[\w\s>]/.test(code[at - 1] ?? "")) { at = Math.max(at + 1, afterAngles(source, at)); continue; }
      if (char === "\n" && dialect.newlines && closes(from, at)) {
        // A body, or a Kotlin class's constructor, may open on the next line.
        const next = skipSpace(code, at);
        if (/\bclass\s+\w+(?:\s*<[^()]*>)?\s*$/.test(code.slice(from, at)) && matchAt(/(?:\w+\s+)?constructor\b/y, code, next)) { at = next; continue; }
        return code[next] === "{" ? next : at;
      }
      at += 1;
    }
    return limit;
  };

  const importLine = (at: number): number | null => {
    const add = (specifier: string, names: ImportedName[], form: ImportFact["form"]) => imports.push({ specifier, line: lineOf(at), names, form });
    if (language === "java" || language === "kotlin") {
      const match = matchAt(/import\s+(?:static\s+)?([\w.]+?)(\.\*)?(?:\s+as\s+(\w+))?\s*(?:;|\n|$)/y, code, at);
      if (!match) return null;
      if (match[2]) add(match[1]!, [{ name: "*", local: "*" }], "wildcard");
      else { const name = match[1]!.split(".").pop()!; add(match[1]!, [{ name, local: match[3] ?? name }], "name"); }
      return at + match[0].length;
    }
    if (language === "csharp") {
      const match = matchAt(/(?:global\s+)?using\s+(?:static\s+)?(?:(\w+)\s*=\s*)?([\w.]+)\s*(?:<[^;]*>)?\s*;/y, code, at);
      if (!match) return null;
      add(match[2]!, [{ name: "*", local: match[1] ?? "*" }], "wildcard");
      return at + match[0].length;
    }
    if (language === "swift") {
      const match = matchAt(/import\s+(?:(?:struct|class|enum|protocol|func|var|let|typealias)\s+)?([\w.]+)/y, code, at);
      if (!match) return null;
      add(match[1]!, [], "module");
      return at + match[0].length;
    }
    const match = matchAt(/use\s+(?:function\s+|const\s+)?([\w\\]+)(?:\s*\{([^}]*)\}|((?:\s+as\s+\w+)?(?:\s*,\s*[\w\\]+(?:\s+as\s+\w+)?)*))\s*;/y, code, at);
    if (!match) return null;
    const list = match[2] !== undefined ? match[2].split(",").map((part) => `${match[1]!.replace(/\\$/, "")}\\${part.trim()}`) : `${match[1]}${match[3]}`.split(",");
    for (const part of list) {
      const [path, alias] = part.trim().split(/\s+as\s+/);
      const name = path!.split("\\").pop()!;
      // `use function strlen;` names a built-in.
      if (name && path!.includes("\\")) add(path!.replace(/^\\/, ""), [{ name, local: alias ?? name }], "name");
    }
    return at + match[0].length;
  };

  /** Add a declaration, unless an overload of the same name is already there and this one has no body. */
  const seen = new Set<string>();
  const add = (kind: SymbolKind, name: string, at: number, end: number, head: number, docAt: number, parent: string | undefined, exported: boolean, hasBody = true) => {
    const key = `${parent ?? ""}.${name}.${kind}`;
    if (!hasBody && seen.has(key)) return;
    seen.add(key);
    outline.add({ name, kind, at, end, head, docAt, parent, exported });
  };

  const scan = nesting((from: number, to: number, parent: string | undefined, shown: boolean): void => {
    let at = skipSpace(code, from);
    while (at < to) {
      const docAt = at;
      for (let mark = matchAt(dialect.annotation, code, at); mark; mark = matchAt(dialect.annotation, code, at)) {
        const last = at + mark[0].length - 1;
        at = skipSpace(code, code[last] === "[" ? afterPair(source, last) : code[last + 1] === "(" && mark[0].startsWith("@") ? afterPair(source, last + 1) : last + 1);
        if (at >= to) return;
      }
      if (";})],".includes(code[at]!)) { at = skipSpace(code, at + 1); continue; }
      const space = matchAt(/(?:package|namespace)\s+([\w.\\]+)\s*(;|\{|\n|$)/y, code, at);
      if (space && !parent) {
        spaces.push(space[1]!);
        if (space[2] === "{") { const open = at + space[0].length - 1; scan(open + 1, afterPair(source, open) - 1, undefined, shown); at = skipSpace(code, afterPair(source, open)); }
        else at = skipSpace(code, at + space[0].length);
        continue;
      }
      if (!parent || language === "php") {
        const after = /^(?:import|using|use|global)\b/.test(code.slice(at, at + 8)) ? importLine(at) : null;
        if (after !== null) { at = skipSpace(code, Math.max(after, at + 1)); continue; }
      }

      const start = at;
      const stop = headEnd(at, to);
      const head = code.slice(at, stop);
      const modifiers = head.split(/[({=]/)[0]!;
      // Interface members and enum constants are as visible as the type that holds them.
      const isVisible = (words: string) => shown && !dialect.hidden.test(words) && (!dialect.shown || !parent || dialect.shown.test(words) || interfaces.has(parent));
      const visible = isVisible(modifiers);

      const alias = /\btypealias\s+(\w+)/.exec(head)?.[1] ?? (language === "csharp" && /\bdelegate\b/.test(modifiers) ? nameBefore(modifiers)?.name : undefined);
      if (alias) {
        const end = dialect.newlines ? lineStop(Math.min(stop + 1, to), to) : semicolon(stop, to) + 1;
        add("type", alias, start, end, end, docAt, parent, visible);
        at = skipSpace(code, Math.max(end, start + 1));
        continue;
      }
      // PHP helper files wrap a function in `if (!function_exists(…)) { … }`.
      if (language === "php" && /^if\b/.test(head) && code[stop] === "{") {
        const end = afterPair(source, stop);
        scan(stop + 1, end - 1, parent, shown);
        at = skipSpace(code, end);
        continue;
      }

      const func = dialect.func?.exec(head);
      const type = dialect.type.exec(head);
      const parenAt = head.indexOf("(");
      if (type && (!func || type.index < func.index) && (parenAt < 0 || type.index < parenAt) && !/[=.]\s*$/.test(head.slice(0, type.index))) {
        const [, first, second, third] = type;
        const word = (language === "kotlin" ? (first === "enum" ? "enum" : second!) : first!).replace(/\s+/g, " ");
        const name = (language === "kotlin" ? third ?? (/\bcompanion\b/.test(head) ? "Companion" : "") : second!) || "";
        const hasBody = code[stop] === "{";
        const end = hasBody ? afterPair(source, stop) : dialect.newlines ? stop : semicolon(stop, to) + 1;
        const own = name.split(".").pop()!;
        if (word === "interface" || word === "@interface" || word === "protocol") interfaces.add(own);
        // What is in a class without a name belongs to the one it adds to.
        const inner = own === "Companion" ? parent ?? own : own || (language === "php" ? /\bextends\s+(?:\w*\\)*(\w+)/.exec(head)?.[1] ?? parent : own);
        // A private constructor after the name does not hide the type.
        const offered = isVisible(head.slice(0, type.index));
        if (own && own !== "Companion" && word !== "extension") add(TYPE_KINDS[word] ?? "class", own, start, end, stop, docAt, parent, offered);
        if (hasBody) scan(stop + 1, end - 1, inner, offered);
        at = skipSpace(code, Math.max(end, start + 1));
        continue;
      }

      if (func || (!dialect.func && parenAt > 0)) {
        const word = func ? null : nameBefore(head.slice(0, parenAt));
        const named = language === "kotlin" ? func?.[1]?.replace(/<.*|\?$/g, "").split(".").pop() : undefined;
        // `fun <T> T.use()` extends everything, so it belongs to no type.
        const receiver = named && !new RegExp(`\\bfun\\s*<[^()]*\\b${named}\\b`).test(head) ? named : undefined;
        const before = head.slice(0, func?.index ?? word?.index ?? 0).trim();
        // `implicit operator long(Id id)` turns one type into another.
        const turnsInto = word && /\boperator$/.test(before) ? `operator ${word.name}` : undefined;
        const name = (language === "kotlin" ? func?.[2] : func?.[1] ?? func?.[2] ?? func?.[3] ?? turnsInto ?? word?.name)?.replace(/`/g, "");
        const isCall = !dialect.func && !before && name !== parent;
        if (name && (func || (!isCall && !/^(?:if|for|while|switch|catch|return|new|throw|synchronized|using|lock|do|try|else)$/.test(name) && !/\b(?:return|new|throw|else)$/.test(before)))) {
          const hasBody = code[stop] === "{";
          let end = hasBody ? afterPair(source, stop) : code[stop] === "=" ? (dialect.newlines ? lineStop(stop + 1, to) : semicolon(stop, to) + 1) : dialect.newlines ? stop : stop + 1;
          if (hasBody && code[skipSpace(code, end)] === ";") end = skipSpace(code, end) + 1;
          const owner = parent ?? receiver;
          add(owner ? "method" : "function", name, start, end, stop, docAt, owner, visible, hasBody || code[stop] === "=");
          if (!mainLine && (language === "kotlin" ? name === "main" && !parent : /^main$/i.test(name) && /\bstatic\b/.test(before))) mainLine = lineOf(start);
          at = skipSpace(code, Math.max(end, start + 1));
          continue;
        }
      }

      const value = dialect.value?.exec(head);
      // Inside a type only constants that belong to the type itself are kept.
      const constant = !dialect.value ? /\b(?:static\s+final|final\s+static|const|static\s+readonly)\b[\s\S]*?(\w+)\s*$/.exec(head)?.[1] : undefined;
      const hasBody = code[stop] === "{";
      const end = code[stop] === "=" ? (dialect.newlines ? lineStop(stop + 1, to) : semicolon(stop, to) + 1) : hasBody ? afterPair(source, stop) : stop + (code[stop] === ";" ? 1 : 0);
      const name = constant ?? value?.[2];
      const shared = !parent || language === "php" || constant !== undefined || /\bconst\s+val\b|\bstatic\s+let\b/.test(modifiers);
      if (name && shared) {
        const fixed = constant !== undefined || value?.[1] === "val" || value?.[1] === "let" || value?.[1] === "const";
        add(fixed ? "constant" : "variable", name, start, end, end - start <= 120 && !code.slice(start, end).includes("\n") ? end : stop, docAt, parent, visible);
      }
      at = skipSpace(code, Math.max(end, start + 1));
    }
  });

  const interfaces = new Set<string>();
  scan(0, code.length, undefined, true);
  if (language === "php") {
    // require and include name files, not classes.
    for (const match of code.matchAll(/\b(?:require|include)(?:_once)?\s*\(?\s*(?:__DIR__\s*\.\s*)?(["'])/g)) {
      const open = match.index + match[0].length;
      const specifier = text.slice(open, code.indexOf(match[1]!, open));
      if (specifier) imports.push({ specifier: specifier.replace(/^\//, ""), line: lineOf(match.index), names: [], form: "path" });
    }
  }
  const summary = fileSummary(source, (at) => !/^(?:package|import|using|namespace|use|declare|global)\b/.test(code.slice(at, at + 12)));
  return { symbols: outline.symbols, imports, ...(spaces.length ? { package: spaces[0]! } : {}), ...(summary ? { summary } : {}), ...(mainLine ? { mainLine } : {}) };
}
