/**
 * One pass over a source file that blanks out comments, JSX text and the
 * contents of string literals, so the analysers can match declarations with
 * plain patterns without being fooled by keywords or brackets inside text.
 * Offsets and line numbers are preserved exactly: the masked code has the same
 * length as the input.
 */
import { normaliseNewlines } from "./hash.js";

export interface CommentSpan {
  /** Offsets into `Lexed.text`, end exclusive. */
  start: number;
  end: number;
  /** True when nothing but whitespace precedes the comment on its first line. */
  own: boolean;
}

export interface Lexed {
  /** The input with line endings normalised to "\n". */
  text: string;
  /** `text` with comments blanked entirely and string contents blanked between their delimiters. */
  code: string;
  /** Offset of the first character of each line; line n starts at `lineStarts[n - 1]`. */
  lineStarts: number[];
  comments: CommentSpan[];
}

interface Rules {
  /** Comment openers that run to the end of the line. */
  line: readonly string[];
  /** C-style block comments, and whether they nest. */
  block?: "flat" | "nested";
  /** What a single quote opens; "char" leaves lifetimes and apostrophes alone. */
  single?: "string" | "char";
  double?: boolean;
  backtick?: "template" | "raw";
  /** Triple-quoted strings, with either quote the language uses for strings. */
  triple?: boolean;
  /** What opens code inside a double-quoted string, where nested quotes may appear: `"${name("x")}"`. */
  interpolation?: "${" | "#{" | "\\(" | "$(" | "{$";
  /** Regular expression literals, and JSX where the file allows it. */
  regex?: boolean;
  /** Languages with literals of their own beyond the rules above. */
  dialect?: "shell" | "ruby" | "php" | "rust" | "cpp" | "csharp" | "swift";
}

const C_LIKE: Rules = { line: ["//"], block: "flat", single: "char", double: true };
const SCRIPT: Rules = { ...C_LIKE, single: "string", backtick: "template", regex: true };
const HASH: Rules = { line: ["#"], single: "string", double: true };
const PLAIN: Rules = { line: [] };

const RULES: Readonly<Record<string, Rules>> = {
  typescript: SCRIPT, javascript: SCRIPT, vue: SCRIPT, svelte: SCRIPT, astro: SCRIPT,
  python: { ...HASH, triple: true }, starlark: { ...HASH, triple: true },
  go: { ...C_LIKE, backtick: "raw" },
  rust: { ...C_LIKE, block: "nested", dialect: "rust" },
  java: { ...C_LIKE, triple: true },
  kotlin: { ...C_LIKE, block: "nested", triple: true, interpolation: "${" }, scala: { ...C_LIKE, block: "nested", triple: true, interpolation: "${" },
  c: C_LIKE, cpp: { ...C_LIKE, dialect: "cpp" }, "objective-c": C_LIKE, zig: C_LIKE,
  csharp: { ...C_LIKE, triple: true, dialect: "csharp" }, fsharp: { ...C_LIKE, triple: true },
  swift: { line: ["//"], block: "nested", double: true, triple: true, interpolation: "\\(", dialect: "swift" },
  php: { line: ["//", "#"], block: "flat", single: "string", double: true, interpolation: "{$", dialect: "php" },
  ruby: { ...HASH, interpolation: "#{", regex: true, dialect: "ruby" }, shell: { ...HASH, interpolation: "$(", dialect: "shell" },
  dart: { ...C_LIKE, single: "string", triple: true, interpolation: "${" }, groovy: { ...C_LIKE, single: "string", triple: true, interpolation: "${" },
  solidity: { ...C_LIKE, single: "string" }, protobuf: { ...C_LIKE, single: "string" }, prisma: { ...C_LIKE, single: "string" },
  css: { line: [], block: "flat", single: "string", double: true },
  scss: { line: ["//"], block: "flat", single: "string", double: true }, less: { line: ["//"], block: "flat", single: "string", double: true },
  verilog: { line: ["//"], block: "flat", double: true }, quint: { line: ["//"], block: "flat", double: true },
  yaml: { line: ["#"] }, dockerfile: { line: ["#"] }, makefile: { line: ["#"] }, ini: { line: ["#", ";"] }, gomod: { line: ["//"] },
  toml: { ...HASH, triple: true }, r: HASH, perl: HASH, powershell: HASH, fish: HASH,
  cmake: { line: ["#"], double: true }, nix: { line: ["#"], block: "flat", double: true }, terraform: { line: ["#", "//"], block: "flat", double: true },
  elixir: { ...HASH, triple: true }, julia: { line: ["#"], double: true, triple: true }, graphql: { line: ["#"], double: true, triple: true },
  sql: { line: ["--"], block: "flat", single: "string", double: true },
  lua: { line: ["--"], single: "string", double: true }, haskell: { line: ["--"], double: true },
  clojure: { line: [";"], double: true }, elisp: { line: [";"], double: true },
};

/** Keywords after which an expression starts, so `/` opens a regular expression and `<` opens JSX. */
const EXPRESSION_WORDS = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await", "default"]);
const RUBY_EXPRESSION_WORDS = new Set(["if", "unless", "while", "until", "when", "and", "or", "not", "return", "in", "then", "else", "elsif", "do", "case", "begin", "yield"]);
const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}", "<": ">" };

const NEWLINE = 10, SPACE = 32, TAB = 9, DOUBLE = 34, HASH_SIGN = 35, DOLLAR = 36, SINGLE = 39, STAR = 42, SLASH = 47;
const PERCENT = 37, OPEN_PAREN = 40, LESS = 60, GREATER = 62, QUESTION = 63, BACKSLASH = 92, BACKTICK = 96, OPEN_BRACE = 123, CLOSE_BRACE = 125;

function isWord(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === DOLLAR || code > 127;
}

/** 1-based line holding `offset`. */
export function lineAt(lineStarts: readonly number[], offset: number): number {
  let low = 0, high = lineStarts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (lineStarts[middle]! <= offset) low = middle; else high = middle - 1;
  }
  return low + 1;
}

/** Split text into lines the way the index counts them: a trailing newline does not open a last empty line. */
export function splitLines(text: string): string[] {
  const lines = normaliseNewlines(text).split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Interpolations nested deeper than this are read as plain text. */
const MAX_INTERPOLATION = 16;
/** Steps in search of brackets that never close, over and above twenty for each character of a file. */
const MOST_WASTED = 100_000;

/** Where the lexer is when it is not in plain code. `depth` counts open braces inside an interpolation. */
type Mode =
  | { in: "template" }
  | { in: "expression"; depth: number }
  | { in: "tag"; closing: boolean }
  | { in: "children" };

/** The script parts of single-file components. */
const SCRIPT_REGIONS: Readonly<Record<string, RegExp>> = {
  vue: /<script\b[^>]*>([\s\S]*?)<\/script>/dg,
  svelte: /<script\b[^>]*>([\s\S]*?)<\/script>/dg,
  astro: /^---\n([\s\S]*?)\n---(?=\n|$)/dg,
};

/** `text` with everything outside its script parts blanked, at the same offsets. */
function scriptsOnly(text: string, regions: RegExp): string {
  const blank = (span: string) => span.replace(/[^\n]/g, " ");
  let out = "";
  for (const match of text.matchAll(regions)) {
    const [from, to] = match.indices![1]!;
    out += blank(text.slice(out.length, from)) + text.slice(from, to);
  }
  return out + blank(text.slice(out.length));
}

/** Lex `input` by the rules of `language`. `jsx` allows JSX elements in script files. */
export function lex(input: string, language: string | null, jsx = false): Lexed {
  const text = normaliseNewlines(input);
  const lineStarts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) lineStarts.push(at + 1);
  const rules = (language !== null && Object.hasOwn(RULES, language) && RULES[language]) || PLAIN;
  const visible = language !== null && Object.hasOwn(SCRIPT_REGIONS, language) ? scriptsOnly(text, SCRIPT_REGIONS[language]!) : text;
  const pass = scan(visible, rules, jsx && rules.backtick === "template")
    // JSX that never closes was not JSX (a type parameter list, say): read the file again without it.
    ?? scan(visible, rules, false)!;
  return { text, code: pass.code, lineStarts, comments: pass.comments };
}

function scan(text: string, rules: Rules, jsx: boolean): { code: string; comments: CommentSpan[] } | null {
  const length = text.length;
  const at = (index: number) => text.charCodeAt(index);
  const comments: CommentSpan[] = [];
  const parts: string[] = [];
  let emitted = 0;
  const mask = (from: number, to: number) => {
    if (to <= from) return;
    const span = text.slice(from, to);
    parts.push(text.slice(emitted, from), span.includes("\n") ? span.replace(/[^\n]/g, " ") : " ".repeat(to - from));
    emitted = to;
  };
  const lineEnd = (from: number) => { const end = text.indexOf("\n", from); return end < 0 ? length : end; };
  const comment = (from: number, to: number) => {
    let before = from - 1;
    while (before >= 0 && (at(before) === SPACE || at(before) === TAB)) before -= 1;
    comments.push({ start: from, end: to, own: before < 0 || at(before) === NEWLINE });
    mask(from, to);
  };
  const { dialect, interpolation } = rules;
  const openers = new Set(rules.line.map((opener) => opener.charCodeAt(0)));
  /** Strings may span lines in these languages, so a quote with no partner on its line is not an apostrophe. */
  const spansLines = dialect === "shell" || dialect === "php" || dialect === "ruby";

  /** Offset after the quote that closes a literal, or -1. Outside `spansLines` only a backslash continues the line. */
  const closeQuote = (from: number, quote: number): number => {
    for (let index = from; index < length; index += 1) {
      const code = at(index);
      if (interpolation && quote === DOUBLE && text.startsWith(interpolation, index)) {
        const end = closeInterpolation(index + interpolation.length);
        if (end > 0) { index = end - 1; continue; }
      }
      if (code === BACKSLASH) index += 1;
      else if (code === quote) return index + 1;
      else if (code === NEWLINE && !spansLines) return -1;
    }
    return -1;
  };
  /** Answers by offset. Without them, code that never closes would be walked twice at every level it nests. */
  const closings = new Map<number, number>();
  let nested = 0;
  /** Steps taken in search of brackets that never close. After too many, what looks like interpolated code is read as plain text, so that no file can keep the reader busy for minutes. */
  let wasted = 0;
  /** Offset after the bracket that ends interpolated code, or -1. */
  const closeInterpolation = (from: number): number => {
    const known = closings.get(from);
    if (known !== undefined) return known;
    if (nested >= MAX_INTERPOLATION || wasted > MOST_WASTED + 20 * length) return -1;
    nested += 1;
    const end = findInterpolationEnd(from);
    nested -= 1;
    closings.set(from, end);
    return end;
  };
  const findInterpolationEnd = (from: number): number => {
    const round = interpolation!.endsWith("(");
    let depth = 1;
    let index = from;
    for (; index < length; index += 1) {
      const code = at(index);
      if (code === (round ? OPEN_PAREN : OPEN_BRACE)) depth += 1;
      else if (code === (round ? 41 : CLOSE_BRACE)) { depth -= 1; if (depth === 0) return index + 1; }
      else if (code === DOUBLE || (code === SINGLE && rules.single === "string")) {
        const end = closeQuote(index + 1, code);
        if (end < 0) break;
        index = end - 1;
      } else if (code === NEWLINE && !spansLines) break;
    }
    wasted += index - from;
    return -1;
  };

  /** Blank the text outside PHP tags, from `from` through the next opening tag; returns where code resumes. */
  const skipTemplateText = (from: number): number => {
    const open = /<\?(?:php\b|=)/g;
    open.lastIndex = from;
    const end = open.exec(text) ? open.lastIndex : length;
    mask(from, end);
    return end;
  };

  const modes: Mode[] = [];
  const heredocs: Array<{ tag: string; indented: boolean }> = [];
  let index = dialect === "php" ? skipTemplateText(0) : 0;
  /** The last significant character, and the last word when that is what came last. */
  let previous = 0;
  let previousWord = "";
  const literal = (from: number, to: number, next: number) => { mask(from, to); index = next; previous = DOUBLE; previousWord = ""; };
  const expressionPosition = () => previous === 0
    || (previousWord ? (dialect === "ruby" ? RUBY_EXPRESSION_WORDS : EXPRESSION_WORDS).has(previousWord) : "(,=:[!&|?{};+-*%<>~^".includes(String.fromCharCode(previous)));

  /** True when `<` at `index` opens a JSX element rather than comparing or starting type parameters. */
  const opensElement = (): boolean => {
    if (!jsx || !expressionPosition()) return false;
    const next = at(index + 1);
    if (next === GREATER) return true;
    if (!isWord(next) || (next >= 48 && next <= 57)) return false;
    const head = /^<([\w$.:-]+)(\s*,|\s+extends\s|\s*=[^=]|>\s*\()?/.exec(text.slice(index, index + 160));
    return head !== null && (!head[2] || (head[2].startsWith(">") && text.includes(`</${head[1]}`)));
  };

  while (index < length) {
    const mode = modes[modes.length - 1];
    const code = at(index);
    const next = at(index + 1);

    if (mode?.in === "template") {
      const from = index;
      while (index < length && at(index) !== BACKTICK && !(at(index) === DOLLAR && at(index + 1) === OPEN_BRACE)) index += at(index) === BACKSLASH ? 2 : 1;
      if (index >= length) { mask(from, length); index = length; break; }
      if (at(index) === BACKTICK) { modes.pop(); literal(from, index, index + 1); continue; }
      mask(from, index + 1);
      index += 2;
      modes.push({ in: "expression", depth: 0 });
      previous = OPEN_BRACE; previousWord = "";
      continue;
    }
    if (mode?.in === "children") {
      const from = index;
      while (index < length && at(index) !== LESS && at(index) !== OPEN_BRACE) index += 1;
      if (index >= length) return null;
      mask(from, index);
      if (at(index) === OPEN_BRACE) { modes.push({ in: "expression", depth: 0 }); previous = OPEN_BRACE; previousWord = ""; index += 1; continue; }
      const closing = at(index + 1) === SLASH;
      modes.push({ in: "tag", closing });
      index += closing ? 2 : 1;
      continue;
    }
    if (mode?.in === "tag") {
      if (code === SLASH && (next === SLASH || next === STAR)) {
        const close = next === SLASH ? lineEnd(index) : text.indexOf("*/", index + 2) + 2;
        if (close < index) return null;
        comment(index, close);
        index = close;
      } else if (code === DOUBLE || code === SINGLE) {
        // Attribute strings take no escapes and may span lines.
        const close = text.indexOf(String.fromCharCode(code), index + 1);
        if (close < 0) return null;
        mask(index + 1, close);
        index = close + 1;
      } else if (code === OPEN_BRACE) {
        modes.push({ in: "expression", depth: 0 });
        previous = OPEN_BRACE; previousWord = "";
        index += 1;
      } else if (code === LESS) {
        // Type arguments on a component: <Select<Option> ...>.
        let depth = 0;
        do { if (at(index) === LESS) depth += 1; else if (at(index) === GREATER) depth -= 1; index += 1; } while (index < length && depth > 0);
      } else if (code === SLASH && next === GREATER || code === GREATER) {
        modes.pop();
        index += code === SLASH ? 2 : 1;
        if (code === GREATER && !mode.closing) modes.push({ in: "children" });
        else if (mode.closing && modes.pop()?.in !== "children") return null;
        if (code === SLASH || mode.closing) { previous = 41; previousWord = ""; }
      } else index += 1;
      continue;
    }

    if (code === NEWLINE) {
      index += 1;
      // Bodies of the heredocs opened on the line just ended follow in order.
      for (const doc of heredocs.splice(0)) {
        const from = index;
        let end = length;
        while (index < length) {
          end = lineEnd(index);
          const line = doc.indented ? text.slice(index, end).trim() : text.slice(index, end);
          if (line === doc.tag || (dialect === "php" && new RegExp(`^${doc.tag}\\b`).test(line))) break;
          index = Math.min(length, end + 1);
        }
        mask(from, index);
        index = Math.max(index, Math.min(length, end));
      }
      continue;
    }
    if (code === SPACE || code === TAB) { index += 1; continue; }
    if (code === QUESTION && next === GREATER && dialect === "php") { index = skipTemplateText(index); continue; }

    if (openers.has(code) && rules.line.some((opener) => text.startsWith(opener, index))) {
      // `#` starts a comment in shell only at the start of a word, and `#[` is a PHP attribute.
      const skip = code === HASH_SIGN && ((dialect === "php" && next === 91)
        || (dialect === "shell" && index > 0 && !" \t\n;(|&`".includes(text[index - 1]!)));
      if (!skip) {
        const close = dialect === "php" ? text.indexOf("?>", index) : -1;
        const end = close >= 0 ? Math.min(close, lineEnd(index)) : lineEnd(index);
        comment(index, end);
        index = end;
        continue;
      }
    }
    if (rules.block && code === SLASH && next === STAR) {
      let depth = 1;
      let end = index + 2;
      while (end < length && depth > 0) {
        if (at(end) === STAR && at(end + 1) === SLASH) { depth -= 1; end += 2; }
        else if (rules.block === "nested" && at(end) === SLASH && at(end + 1) === STAR) { depth += 1; end += 2; }
        else end += 1;
      }
      comment(index, Math.min(end, length));
      index = end;
      continue;
    }
    if (dialect === "ruby" && (index === 0 || at(index - 1) === NEWLINE)) {
      if (text.startsWith("=begin", index)) {
        const close = text.indexOf("\n=end", index);
        const end = close < 0 ? length : lineEnd(close + 1);
        comment(index, end);
        index = end;
        continue;
      }
      // What follows __END__ is data.
      if (text.startsWith("__END__\n", index)) { mask(index, length); break; }
    }

    // Raw strings and other literals that ordinary quote scanning would misread.
    const wordBefore = index > 0 && isWord(at(index - 1));
    if (dialect === "rust" && !wordBefore && (code === 114 || (code === 98 && next === 114))) {
      const open = /^b?r(#*)"/.exec(text.slice(index, index + 24));
      if (open) {
        const closer = `"${open[1]}`;
        const from = index + open[0].length;
        const close = text.indexOf(closer, from);
        literal(from, close < 0 ? length : close, close < 0 ? length : close + closer.length);
        continue;
      }
    }
    if (dialect === "cpp" && !wordBefore && code === 82 && next === DOUBLE) {
      const open = /^R"([^()\\\s]{0,16})\(/.exec(text.slice(index, index + 24));
      if (open) {
        const closer = `)${open[1]}"`;
        const from = index + open[0].length;
        const close = text.indexOf(closer, from);
        literal(from, close < 0 ? length : close, close < 0 ? length : close + closer.length);
        continue;
      }
    }
    if (dialect === "swift" && code === HASH_SIGN && (next === HASH_SIGN || next === DOUBLE)) {
      const open = /^(#+)("(?:"")?)/.exec(text.slice(index, index + 24));
      if (open) {
        const closer = `${open[2]}${open[1]}`;
        const from = index + open[0].length;
        const close = text.indexOf(closer, from);
        literal(from, close < 0 ? length : close, close < 0 ? length : close + closer.length);
        continue;
      }
    }
    // Ruby allows `match /x/`; a space before the sign and none after tells it from a division.
    const commandArgument = dialect === "ruby" && previousWord !== "" && at(index - 1) === SPACE && next !== SPACE && next !== 61;
    if (dialect === "ruby" && code === PERCENT) {
      const open = /^%([rwWiIqQxs]?)([^\w\s=])/.exec(text.slice(index, index + 3));
      if (open && (open[1] ? !wordBefore : expressionPosition() || commandArgument)) {
        const opener = open[2]!;
        const closer = CLOSERS[opener] ?? opener;
        let depth = 1;
        let end = index + open[0].length;
        for (; end < length; end += 1) {
          const char = text[end];
          if (char === "\\") end += 1;
          else if (char === closer) { depth -= 1; if (depth === 0) break; }
          else if (char === opener) depth += 1;
        }
        literal(index + open[0].length, Math.min(end, length), Math.min(length, end + 1));
        continue;
      }
    }
    // `$'` and `$"` are variables of the language, not the start of a string.
    if (dialect === "ruby" && code === DOLLAR && /[^\w\s]/.test(text[index + 1] ?? " ")) { previous = DOLLAR; previousWord = ""; index += 2; continue; }
    if (dialect === "ruby" && code === QUESTION && expressionPosition() && /^\?(?:\\.|\S)(?!\w)/.test(text.slice(index, index + 4))) {
      literal(index + 1, index + (next === BACKSLASH ? 3 : 2), index + (next === BACKSLASH ? 3 : 2));
      continue;
    }
    if (dialect === "csharp" && code === 64 && (next === DOUBLE || (next === DOLLAR && at(index + 2) === DOUBLE))) {
      const from = index + (next === DOUBLE ? 2 : 3);
      let end = from;
      while (end < length && (at(end) !== DOUBLE || at(end + 1) === DOUBLE)) end += at(end) === DOUBLE ? 2 : 1;
      literal(from, Math.min(end, length), Math.min(length, end + 1));
      continue;
    }

    const isString = (code === DOUBLE && rules.double) || (code === SINGLE && rules.single === "string");
    if (rules.triple && isString && next === code && at(index + 2) === code) {
      const from = index + 3;
      let end = from;
      while (end < length && !(at(end) === code && at(end + 1) === code && at(end + 2) === code)) end += at(end) === BACKSLASH ? 2 : 1;
      literal(from, Math.min(end, length), Math.min(length, end + 3));
      continue;
    }
    if (code === SINGLE && dialect === "shell" && at(index - 1) !== DOLLAR) {
      // Shell single quotes take no escapes, unless written $'...'.
      const close = text.indexOf("'", index + 1);
      if (close > 0) { literal(index + 1, close, close + 1); continue; }
    } else if (isString) {
      const end = closeQuote(index + 1, code);
      if (end > 0) { literal(index + 1, end - 1, end); continue; }
    } else if (code === SINGLE && rules.single === "char") {
      const match = /^'(?:\\(?:u\{[0-9a-fA-F]{1,6}\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{1,2}|[0-7]{1,3}|[^\n])|[^'\\\n])'/u.exec(text.slice(index, index + 12));
      if (match) { literal(index + 1, index + match[0].length - 1, index + match[0].length); continue; }
    } else if (code === BACKTICK && rules.backtick === "raw") {
      const close = text.indexOf("`", index + 1);
      literal(index + 1, close < 0 ? length : close, close < 0 ? length : close + 1);
      continue;
    } else if (code === BACKTICK && rules.backtick === "template") {
      index += 1;
      modes.push({ in: "template" });
      continue;
    }

    if (rules.regex && code === SLASH && (expressionPosition() || commandArgument)) {
      let end = index + 1;
      let inClass = false;
      while (end < length && at(end) !== NEWLINE && (inClass || at(end) !== SLASH)) {
        if (at(end) === BACKSLASH) end += 1;
        else if (at(end) === 91) inClass = true;
        else if (at(end) === 93) inClass = false;
        end += 1;
      }
      if (at(end) === SLASH && end > index + 1) {
        const from = index + 1;
        let after = end + 1;
        while (after < length && isWord(at(after))) after += 1;
        literal(from, end, after);
        continue;
      }
    }
    if (code === LESS && opensElement()) {
      modes.push({ in: "tag", closing: false });
      index += 1;
      continue;
    }
    if (mode?.in === "expression") {
      if (code === OPEN_BRACE) mode.depth += 1;
      else if (code === CLOSE_BRACE) {
        if (mode.depth === 0) { modes.pop(); index += 1; continue; }
        mode.depth -= 1;
      }
    }
    if (code === LESS && next === LESS && (dialect === "shell" || dialect === "ruby" || dialect === "php")) {
      const pattern = dialect === "php" ? /^<<<[ \t]*(['"]?)([A-Za-z_]\w*)\1/
        : dialect === "ruby" ? /^<<[~-]?(['"`]?)([A-Za-z_]\w*)\1/ : /^<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1/;
      const match = pattern.exec(text.slice(index, index + 80));
      // Without "~" or "-", Ruby's `<<` is a heredoc only when its closing line exists; otherwise it appends.
      if (match && (dialect !== "ruby" || /^<<[~-]/.test(match[0]) || text.includes(`\n${match[2]}\n`, index))) {
        heredocs.push({ tag: match[2]!, indented: dialect !== "shell" || match[0].startsWith("<<-") });
        index += match[0].length;
        previous = DOUBLE; previousWord = "";
        continue;
      }
    }

    const from = index;
    index += 1;
    if (isWord(code)) {
      while (index < length && isWord(at(index))) index += 1;
      // After a property access even a keyword is just a name: `x.in / 2`.
      previousWord = previous === 46 ? "." : text.slice(from, index);
      previous = at(index - 1);
    } else { previous = code; previousWord = ""; }
  }

  if (modes.some((mode) => mode.in !== "template")) return jsx ? null : { code: finish(), comments };
  return { code: finish(), comments };

  function finish(): string {
    parts.push(text.slice(emitted));
    return parts.join("");
  }
}

/** For every bracket in masked code, the offset of its partner; -1 elsewhere and for unmatched brackets. */
export function matchBrackets(code: string): Int32Array {
  const partner = new Int32Array(code.length).fill(-1);
  const stack: number[] = [];
  const openers: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };
  const bracket = /[()[\]{}]/g;
  for (let match = bracket.exec(code); match; match = bracket.exec(code)) {
    const opener = openers[match[0]];
    if (!opener) { stack.push(match.index); continue; }
    // Drop unclosed inner brackets when an outer one closes, so one stray bracket cannot shift the rest.
    let depth = stack.length - 1;
    while (depth >= 0 && code[stack[depth]!] !== opener) depth -= 1;
    if (depth < 0 || (match[0] !== "}" && stack.slice(depth).some((open) => code[open] === "{"))) continue;
    const open = stack[depth]!;
    stack.length = depth;
    partner[open] = match.index;
    partner[match.index] = open;
  }
  return partner;
}
