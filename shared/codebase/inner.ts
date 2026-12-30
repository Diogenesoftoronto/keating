/** Functions written inside a function: what they do happens when somebody calls them, not when the function around them runs. */
import { closing } from "./project.js";

export interface Inner {
  /** Offsets in the code of the function around it, from where its own code starts. */
  start: number;
  end: number;
  /** Set when it has no name and goes straight to another function, as in `rows.map((row) => …)`. */
  isHanded?: true;
}

const NO_CALL = /^(?:if|for|while|switch|catch|try|with|return|synchronized|using|lock|fixed|foreach|when)$/;
/** Openers by language; each match ends where the function's own head or body starts. */
const OPENERS: Readonly<Record<string, RegExp>> = {
  script: /\bfunction\b\s*\*?\s*[\w$]*\s*(?=\()|=>|(?<![\w$])[\w$]+\s*(?=\()/g,
  php: /\bfunction\b\s*&?\s*\w*\s*(?=\()|\bfn\s*\([^()]*\)\s*(?::\s*[?\w\\|]+\s*)?=>/g,
  classes: /->|=>|(?<![\w$])[\w$]+\s*(?=\()/g,
  kotlin: /\bfun\b[^({\n]*(?=\()|\{/g,
  swift: /\bfunc\b[^({\n]*(?=\()|\{/g,
  go: /\bfunc\s*(?=\()/g,
  rust: /\bfn\s+\w+\s*(?:<[^{;]*?>)?\s*(?=\()|(?<=[(,=]\s*|\b(?:move|return)\s+)\|[^|\n]*\||\basync\s+(?:move\s+)?(?=\{)/g,
  cpp: /\[[^[\]\n]*\]\s*(?=\()|\[[&=\w, ]*\]\s*(?=\{)/g,
  ruby: /->\s*(?:\([^()]*\)\s*)?(?=\{|do\b)|\b(?:lambda|proc|Proc\.new)\s*(?=\{|do\b)/g,
};
const FAMILY: Readonly<Record<string, string>> = { typescript: "script", javascript: "script", vue: "script", svelte: "script", astro: "script", java: "classes", csharp: "classes" };
/** Between the parameters and the body: a type, `throws`, what is captured. */
const TAIL = /^\s*(?:(?::|->|throws\b|use\b|mutable\b|noexcept\b|where\b)\s*[^\s{};=)][^{};=]*|\([^()]*\)|[\w*.[\] ]+)?\s*(?=\{)/;
const CONTROL = /\b(?:if|else|for|while|when|try|catch|finally|do|guard|switch|repeat|defer|init|class|struct|enum|extension|object|interface|fun|func|get|set)\b/;

/** Offset just past the brace that closes the one at `open`. */
function pastBrace(code: string, open: number): number {
  let depth = 0;
  for (let at = open; at < code.length; at += 1) if (code[at] === "{") depth += 1; else if (code[at] === "}" && (depth -= 1) === 0) return at + 1;
  return code.length;
}

/** Offset where an expression ends: at a comma, a closing bracket, a semicolon or a line that does not go on. */
function pastExpression(code: string, from: number): number {
  let depth = 0;
  for (let at = from; at < code.length; at += 1) {
    const char = code[at]!;
    if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) { if (!depth) return at; depth -= 1; } else if (!depth && (char === "," || char === ";")) return at;
    else if (!depth && char === "\n" && code.slice(from, at).trim() && !/[-+*/%=&|?:<>(,.]\s*$/.test(code.slice(Math.max(from, at - 40), at)) && !/^\s*(?:[-+*/%=&|?:<>.]|(?:and|or|if|else)\b)/.test(code.slice(at, at + 200))) return at;
  }
  return code.length;
}

/** The functions inside a declaration, by its masked code from its first line on; none of them lies in another. */
export function innerFunctions(code: string, name: string, language: string | null): Inner[] {
  const own = bodyOf(code, name, language);
  if (language === "python") return innerDefs(code, own);
  const before = (at: number) => code.slice(Math.max(0, at - 60), at);
  const pattern = OPENERS[FAMILY[language ?? ""] ?? language ?? ""];
  if (!pattern) return [];
  const found: Inner[] = [];
  let done = own;
  for (const match of code.matchAll(pattern)) {
    if (match.index < done) continue;
    const span = spanAt(code, match.index, match[0], language);
    if (!span) continue;
    const isNamed = /\w\s*$/.test(match[0]) && !/^(?:function|func|async|async move|lambda|proc)$/.test(match[0].trim());
    // `rows.each { … }` hands a block over without a bracket.
    const isHanded = match[0] === "{" ? /[\w)]\s*$/.test(before(match.index)) : !isNamed && /[(,]\s*(?:(?:async|move|static)\s+)*$/.test(before(headStart(code, match.index, match[0])));
    found.push({ ...span, ...(isHanded ? { isHanded } : {}) });
    done = span.end;
  }
  return found;
}

/** Where the parameters before an arrow start. */
function headStart(code: string, at: number, opener: string): number {
  if (opener !== "=>" && opener !== "->") return at;
  let from = at;
  while (/\s/.test(code[from - 1] ?? "")) from -= 1;
  if (code[from - 1] !== ")") { while (/[\w$]/.test(code[from - 1] ?? "")) from -= 1; return from; }
  for (let depth = 0; from > 0; from -= 1) if (code[from - 1] === ")") depth += 1; else if (code[from - 1] === "(" && (depth -= 1) === 0) return from - 1;
  return from;
}

/** What belongs to the function that an opener begins; null when it begins none. */
function spanAt(code: string, at: number, opener: string, language: string | null): { start: number; end: number } | null {
  const after = at + opener.length;
  const line = code.slice(code.lastIndexOf("\n", at) + 1, at);
  if (opener === "{") return CONTROL.test(line) || !/[\w)=(,]\s*$/.test(line) ? null : { start: at, end: pastBrace(code, at) };
  if (/(?:=>|->)$/.test(opener) || opener.endsWith("|")) {
    // `case 1 -> …` chooses, and does not make a function.
    if (language !== "php" && /\b(?:case|default)\b/.test(line)) return null;
    const start = after + /^\s*/.exec(code.slice(after))![0].length;
    return { start, end: code[start] === "{" ? pastBrace(code, start) : pastExpression(code, start) };
  }
  if (language === "ruby" && code.startsWith("do", after)) {
    const indent = /^\s*/.exec(line)![0];
    const end = code.slice(after).search(new RegExp(`\\n${indent}end\\b`));
    return { start: after, end: end < 0 ? code.length : after + end + indent.length + 4 };
  }
  if (code[after] === "{") return { start: after, end: pastBrace(code, after) };
  if (NO_CALL.test(opener.trim())) return null;
  const head = closing(code, after);
  const tail = TAIL.exec(code.slice(head, head + 400));
  // `load(rows) {` declares a method, `load(rows) as Row {` nothing.
  if (!tail || (/^[\w$]+\s*$/.test(opener) && !/^(?:function|func)\b/.test(opener) && !/^\s*(?:$|:|throws\b|where\b)/.test(tail[0]))) return null;
  const start = head + tail[0].length;
  return { start, end: pastBrace(code, start) };
}

/** Where the declaration's own code starts, after its head. */
function bodyOf(code: string, name: string, language: string | null): number {
  const plain = name.replace(/^#/, "");
  const at = Math.max(0, code.search(new RegExp(`(?<![\\w$])${plain.replace(/[^\w]/g, "\\$&")}(?![\\w$])`))) + plain.length;
  const [next] = /[^\s]/.exec(code.slice(at)) ?? [""];
  if (next !== "=" && next !== ":") { const open = code.indexOf("(", at); return open < 0 ? at : closing(code, open); }
  if (language === "python") return at;
  // `const price = memo((kind) => { … });` is the function in it, and not something around that function.
  for (const match of code.slice(at).matchAll(/=>|\bfunction\b\s*\*?\s*[\w$]*\s*(?=\()/g)) {
    const span = spanAt(code, at + match.index, match[0], language);
    if (span && !/[\w$]/.test(code.slice(span.end))) return span.start;
  }
  return at;
}

/** `def`, `class` and `lambda` below a head. */
function innerDefs(code: string, own: number): Inner[] {
  const found: Inner[] = [];
  let done = own;
  for (const match of code.matchAll(/(?<=^([ \t]*))(?:async\s+)?(?:def|class)\s+\w+|\blambda\b[^:\n]*:/gm)) {
    if (match.index < done) continue;
    const isBlock = match[1] !== undefined;
    let end = pastExpression(code, match.index + match[0].length);
    if (isBlock) {
      const [head] = /^[^(\n]*(?=\()/.exec(code.slice(match.index)) ?? [];
      const body = head === undefined ? match.index : closing(code, match.index + head.length);
      const next = new RegExp(`\\n(?!${match[1]}[ \\t])[ \\t]*\\S`).exec(code.slice(body));
      end = next ? body + next.index : code.length;
    }
    found.push({ start: match.index, end, ...(!isBlock && /[(,=]\s*$/.test(code.slice(Math.max(0, match.index - 60), match.index)) ? { isHanded: true } : {}) });
    done = end;
  }
  return found;
}
