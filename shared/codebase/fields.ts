/**
 * What a class says about its fields, and a function about its variables, in
 * the languages where that takes more than reading one line. All of it works
 * on code with comments and strings blanked, and answers only what the code
 * settles: a name that could hold two things gets no answer.
 */

/** Words that can stand before a name without being its type. */
export const NOT_A_TYPE = "return|new|throw|delete|else|case|goto|await|yield|in|of|not|and|or|is|do|typeof|instanceof|raise|assert|echo|print|defer|go|move|ref";

/** Languages in which a method may name a field of its class without saying `this`. */
export const BARE_FIELDS = new Set(["java", "kotlin", "csharp", "swift", "cpp"]);

/** Offset just past the bracket that closes the one at `open`. */
export function closing(code: string, open: number): number {
  const [opens, closes] = code[open] === "{" ? "{}" : "()";
  let depth = 0;
  for (let at = open; at < code.length; at += 1) {
    if (code[at] === opens) depth += 1;
    else if (code[at] === closes) { depth -= 1; if (!depth) return at + 1; }
  }
  return code.length;
}

/**
 * What a class declares at its first level, given its code and name: without
 * the bodies of its methods and what stands in their brackets, but with the
 * fields that a constructor declares, in the head as in Kotlin, C# and records,
 * or in its own brackets as in PHP.
 */
export function membersOf(code: string, name: string): string {
  const open = code.indexOf("{");
  const head = open < 0 ? code : code.slice(0, open);
  const bracket = head.indexOf("(", Math.max(0, head.indexOf(name)));
  const parts = bracket < 0 ? [] : head.slice(bracket + 1, closing(head, bracket) - 1).split(",").map((part) => part.trim());
  // Kotlin keeps only what it calls `val` or `var`; the others are gone once the object is made.
  const kept = parts.filter((part) => /\bva[lr]\s/.test(part) || !part.includes(":")).map((part) => `${part};\n`);
  for (const [part] of code.matchAll(/\b__construct\s*\([^)]*\)/g)) kept.push(`${part}\n`);
  if (open < 0) return kept.join("");
  let braces = 0;
  let brackets = 0;
  for (let at = open; at < code.length; at += 1) {
    const char = code[at]!;
    if (char === "}") braces -= 1;
    else if (char === ")") brackets -= 1;
    if (char === "\n" || (braces === 1 && !brackets)) kept.push(char === "}" || char === ")" ? `${char};` : char);
    if (char === "{") braces += 1;
    else if (char === "(") brackets += 1;
  }
  return kept.join("");
}

/** Whether a function gives a name a meaning of its own: as a variable with a type before it, a part of a pattern, or a parameter of a function inside it. */
export function isGiven(body: string, name: string, language: string | null): boolean {
  const word = `(?<![\\w$.])${name}(?![\\w$])`;
  return new RegExp([
    `(?<![\\w$.])(?!(?:${NOT_A_TYPE}|if|while|when|until|const|co_return|co_await|co_yield)\\b)[A-Za-z_][\\w:<>,\\[\\].?]*[*&]*\\s+[*&]*${name}(?![\\w$])`,
    `\\b(?:va[lr]|let)\\s*\\([^)]*${word}`, `${word}\\s*(?:,\\s*\\w+\\s*)*\\)?\\s*(?:=>|\\bin\\b)`,
    // In C++ the arrow leads to a member, not to the body of a function.
    ...(language === "cpp" ? [] : [`${word}\\s*(?:,\\s*\\w+\\s*)*\\)?\\s*->`]),
  ].join("|")).test(body);
}

/** The class that PHP declares for a field: `private ?Store $store;`, or the same in the brackets of a constructor. */
export function phpTypeOf(members: string, field: string): string | undefined {
  const all = [...members.matchAll(new RegExp(`\\b(?:public|private|protected|readonly|var)\\s+(?:(?:static|readonly)\\s+)*\\??(?:\\\\?\\w+\\\\)*([A-Z]\\w*)\\s+\\$${field}(?![\\w$])`, "g"))];
  return all.length === 1 ? all[0]![1] : undefined;
}

/**
 * The class of what a Ruby variable holds, where every line that gives it a
 * value makes an object of that one class. A value that comes in from outside
 * can be anything. `code` is the whole file for `@store`, the method for `store`.
 */
export function rubyClassOf(code: string, variable: string, isField: boolean): string | undefined {
  const name = variable.replace(/[!?]$/, "");
  const comesIn = isField ? `\\battr_(?:accessor|writer)\\b[^\\n]*:${name}\\b` : `\\|[^|\\n]*\\b${name}\\b[^|\\n]*\\||\\bdef\\s[^\\n]*[(,\\s]\\*{0,2}&?${name}\\s*(?:[,)=:]|$)|\\brescue\\b[^\\n]*=>\\s*${name}\\b|\\bfor\\b[^\\n]*\\b${name}\\b[^\\n]*\\bin\\b`;
  if (new RegExp(comesIn, "m").test(code)) return undefined;
  const word = `${isField ? "@" : "(?<![\\w$.@:])"}${name}(?!\\w)`;
  // `first, store = both` hands out the parts of something.
  if (new RegExp(`${word}\\s*,[^\\n=(]*=(?![=~>])|,\\s*${word}\\s*=(?![=~>])`).test(code)) return undefined;
  const classes = new Set([...code.matchAll(new RegExp(`${word}\\s*(?:\\|\\||&&|<<|>>|\\*\\*|[-+*/%|&^])?=(?![=~>])\\s*([^\\n]*)`, "g"))]
    // `Store.new(path).read` is no store any more.
    .map(([, value]) => /^(?:::)?(?:[A-Z]\w*::)*([A-Z]\w*)\.new(?![\w?!])\s*(?:\((?:[^()]|\([^()]*\))*\))?\s*(?:(?:if|unless)\b.*)?$/.exec(value!)?.[1] ?? ""));
  const [only] = classes;
  return classes.size === 1 && only ? only : undefined;
}

/** Methods that a `Box`, `Rc` or `Arc` answers itself, or may. */
const OF_THE_BOX = /^(?:clone|as_ref|as_mut|borrow|borrow_mut|get_mut|into_inner|downgrade|deref|deref_mut|eq|ne|cmp|partial_cmp|hash|fmt|to_string|into|try_into|drop|leak|new|from)$/;
/** Whether a call goes to the box that Rust holds a value in, rather than to the value. */
export const staysInBox = (code: string, variable: string, method: string): boolean => OF_THE_BOX.test(method) && new RegExp(`(?<![\\w.])${variable}\\s*:\\s*&?(?:mut\\s+)?(?:\\w+::)*(?:Box|Rc|Arc)\\s*<`).test(code);
