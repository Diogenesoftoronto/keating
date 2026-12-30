/** Bug hunts: a real function with one line changed, so that it still parses and no longer does what it should. */
import { hasWord, isConstructor, isPlain, stems, type Candidate, type Examiner } from "./question-forms.js";
import { fullName, isCallable, parametersOf, spanOf, type Declared } from "./project.js";
import { tick } from "./modules.js";
import type { IndexedSymbol, MutationOperator } from "./types.js";
import { MAX_EXCERPT_LINES } from "./validate.js";

/** One change that could be made to one line. */
export interface Mutation {
  operator: MutationOperator;
  line: number;
  original: string;
  mutated: string;
  /** What was done, as a sentence. */
  told: string;
  /** How well the rest of the function shows that the line is wrong now. */
  value: number;
}

const FLIPPED: Readonly<Record<string, string>> = { "<": ">", ">": "<", "<=": ">=", ">=": "<=" };
const OPPOSITE: Readonly<Record<string, string>> = { "===": "!==", "!==": "===", "==": "!=", "!=": "==" };
const BOUND = /\b(?:\w*(?:length|size|count|len|limit|max|total|capacity|end|last|num\w*)|n)\b/i;
const LOOP = /^\s*(?:\}\s*)?(?:for|while|until|do)\b/;
const BRANCH = /^\s*(?:\}\s*)?(?:else\s+)?(?:if|elif|elsif|unless|while|until|guard)\b/;
const SETTLES = /\b(?:return|throw|raise|continue|break|next)\b/;

/** Changes worth hunting for in a function, line by line. */
export function mutationsOf(examiner: Examiner, { file, symbol }: Declared): Mutation[] {
  const { project } = examiner;
  const { language } = project.file(file);
  if (!isCallable(symbol) || !project.analysis(file)?.masked) return [];
  const lines = project.lines(file);
  const body = project.code(file, symbol.line, symbol.endLine);
  const masked = body.split("\n");
  const found: Mutation[] = [];
  const doc = project.doc(file, symbol);
  const word = (text: string) => text.replace(/\s+/g, " ").trim();

  masked.forEach((code, row) => {
    const line = symbol.line + row;
    const original = lines[line - 1];
    if (original === undefined || original.length > 200 || !code.trim() || line > symbol.endLine) return;
    // The head names types and defaults; only a function written on one line does its work there.
    const from = row > 0 ? 0 : Math.max(code.indexOf("{"), code.indexOf("=>")) + 1 || code.length;
    const isLoop = LOOP.test(code);
    const isBranch = BRANCH.test(code);
    const settles = SETTLES.test(code) || (isBranch && SETTLES.test(masked[row + 1] ?? ""));
    const put = (operator: MutationOperator, at: number, old: string, text: string, value: number, told: string) => {
      if (at < from || original.slice(at, at + old.length) !== old) return;
      const mutated = original.slice(0, at) + text + original.slice(at + old.length);
      if (mutated !== original) found.push({ operator, line, original, mutated, value, told });
    };

    for (const match of code.matchAll(/(?<=[\w)\]"'`$?!]) (<=|>=|<|>) (?=[\w(\-!&*"'`$:])/g)) {
      const [sign, at] = [match[1]!, match.index + 1];
      const right = code.slice(at + sign.length);
      const isBound = BOUND.test(right.split(/[;,)&|?]/)[0]!) || BOUND.test(code.slice(0, at).split(/[;,(&|?]/).pop()!);
      put("flipped-comparison", at, sign, FLIPPED[sign]!, isLoop ? 7.5 : settles || /\?/.test(right) ? 7 : 6, `the comparison was turned round, from ${tick(sign)} to ${tick(FLIPPED[sign]!)}`);
      const near = sign.length === 2 ? sign[0]! : `${sign}=`;
      // `if (size > limit) return limit;` gives the same with `>=`: when both are equal, either will do.
      const sides = [right.split(/[;,)&|?{:]| (?:and|or|then)\b/)[0]!, code.slice(0, at).split(/[;,(&|?{]|\b(?:if|elif|elsif|unless|while|return|and|or|not)\b/).pop()!].map((side) => side.trim());
      const isSame = !isLoop && sides.some((side) => /^[\w.$@]+$/.test(side) && hasWord(`${right.slice(sides[0]!.length + 1)}\n${masked[row + 1] ?? ""}`, side));
      // `names.length >= 0 && names.includes(name)`, and a loop over no names at all: the empty list comes out the same.
      const counted = isLoop || !/^0$/.test(sides[sign === ">" ? 0 : 1]!) || sign.length === 2 ? undefined : /^(?:len\(([\w.$]+)\)|([\w.$]+?)(?:\.|->)(?:length|size|count|len)(?:\(\))?)$/i.exec(sides[sign === ">" ? 1 : 0]!)?.slice(1).find((name) => name);
      const isEmptySame = counted !== undefined && hasWord([right, ...masked.slice(row + 1, row + 3)].join("\n"), counted);
      if ((isLoop || isBound) && !isSame && !isEmptySame) put("off-by-one", at, sign, near, isLoop ? 9 : isBound && settles ? 6 : 4, `the limit was moved by one, from ${tick(sign)} to ${tick(near)}`);
    }
    for (const match of code.matchAll(/(?<=[\w)\]"'`$?!]) (===|!==|==|!=) (?=[\w(\-!&*"'`$:])/g)) {
      const [sign, at] = [match[1]!, match.index + 1];
      const isUsual = /\berr\b\s*!=\s*nil/.test(code);
      put("negated-condition", at, sign, OPPOSITE[sign]!, isUsual ? 4 : settles ? 8 : isBranch || isLoop || / \? | if .* else /.test(code) ? 7 : 5.5, `the condition was turned into its opposite, from ${tick(sign)} to ${tick(OPPOSITE[sign]!)}`);
    }
    if (language === "shell") {
      for (const match of code.matchAll(/(?<=[\s"')\]]) -(eq|ne|lt|gt|le|ge) (?=[\w"'$])/g)) {
        const sign = match[1]!;
        const isEqual = sign === "eq" || sign === "ne";
        const other = { eq: "ne", ne: "eq", lt: "gt", gt: "lt", le: "ge", ge: "le" }[sign]!;
        put(isEqual ? "negated-condition" : "flipped-comparison", match.index + 1, `-${sign}`, `-${other}`, settles ? 8 : 7, isEqual ? `the condition was turned into its opposite, from ${tick(`-${sign}`)} to ${tick(`-${other}`)}` : `the comparison was turned round, from ${tick(`-${sign}`)} to ${tick(`-${other}`)}`);
      }
      const empty = /(?<=\[\s(?:!\s)?)-([zn])(?=\s)/.exec(code);
      if (empty) put("negated-condition", empty.index, empty[0], empty[1] === "z" ? "-n" : "-z", settles ? 8 : 7, `the condition was turned into its opposite, from ${tick(empty[0])} to ${tick(empty[1] === "z" ? "-n" : "-z")}`);
    }
    if (language === "python") {
      const member = /\bif (?:[\w.]+|\([^()]*\)) (not in|in) [\w.]+/.exec(code);
      if (member) put("negated-condition", member.index + member[0].indexOf(` ${member[1]} `) + 1, member[1]!, member[1] === "in" ? "not in" : "in", settles ? 8 : 7.5, `the condition was turned into its opposite, from ${tick(member[1]!)} to ${tick(member[1] === "in" ? "not in" : "in")}`);
      const inline = /[\w)\]] if ((?:not )?)([\w.]+(?:\([^()]*\))?) else /.exec(code);
      if (inline) { const at = inline.index + 5; if (inline[1]) put("negated-condition", at, "not ", "", 7.5, `the condition was turned into its opposite: the ${tick("not")} is gone`); else put("negated-condition", at, inline[2]!, `not ${original.slice(at, at + inline[2]!.length)}`, 7.5, `the condition was turned into its opposite: a ${tick("not")} was added`); }
      const none = /\bis (not )?None\b/.exec(code);
      if (none) put("negated-condition", none.index, none[0], none[1] ? "is None" : "is not None", settles ? 8 : 7, `the condition was turned into its opposite, from ${tick(none[0])} to ${tick(none[1] ? "is None" : "is not None")}`);
      const range = /\brange\((?=\w+\)|len\([\w.]+\)\))/.exec(code);
      if (range) put("off-by-one", range.index, range[0], "range(1, ", 7.5, "the count starts one too late");
    }
    // `if (holders)` and `if (!holders)`: a condition that is one plain value.
    const plain = language === "python" ? /^\s*(?:if|elif|while) (not )?([\w.]+(?:\([^()]*\))?):\s*$/.exec(code)
      : /^\s*(?:\}\s*)?(?:else\s+)?(?:if|while)\s*\(\s*(!)?([\w.$]+(?:(?:->|::)\w+)*(?:\([^()]*\))?)\s*\)/.exec(code) ?? (/^(?:go|rust|swift|ruby)$/.test(language ?? "") ? /^\s*(?:\}\s*)?(?:else\s+)?(?:if|while) (!)?([\w.?@]+(?:::\w+)*(?:\([^()]*\))?)\s*(?:\{\s*)?$/.exec(code) : null);
    if (plain && !/^(?:\d.*|let|err|ok|true|false|True|False)$/.test(plain[2]!)) {
      const at = plain[0].lastIndexOf(plain[2]!);
      const not = language === "python" ? "not " : "!";
      if (plain[1]) put("negated-condition", at - plain[1].length, plain[1], "", settles ? 8 : 7.5, `the condition was turned into its opposite: the ${tick(not.trim())} is gone`);
      else put("negated-condition", at, plain[2]!, `${not}${original.slice(at, at + plain[2]!.length)}`, settles ? 8 : 7.5, `the condition was turned into its opposite: a ${tick(not.trim())} was added`);
    }
    for (const match of code.matchAll(/(?<=[\w)\]]) ([+-]) 1(?![\w.])/g)) {
      const [sign, at] = [match[1]!, match.index + 1];
      const isEnd = sign === "-" && /(?:length|size|count|len\([\w.]*\)|size\(\)|\bn)$/i.test(code.slice(0, match.index));
      put("off-by-one", at, `${sign} 1`, sign === "-" ? "+ 1" : "- 1", isEnd ? 8.5 : 6.5, `${tick(`${sign} 1`)} became ${tick(sign === "-" ? "+ 1" : "- 1")}`);
    }
    const start = /\b([A-Za-z_]\w*)(\s*(?::\s*\w+\s*)?=\s*)(0)(?=\s*(?:;|,|$))/.exec(code);
    if (start && !isLoop && new RegExp(`\\b${start[1]}\\s*(?:\\+=|\\+\\+)|\\+\\+${start[1]}\\b`).test(masked.slice(row + 1).join("\n"))) put("wrong-constant", start.index + start[0].length - 1, "0", "1", 7, `the count starts at ${tick("1")} instead of ${tick("0")}`);
    else if (start && !isLoop && /(?:^|_)(?:zero|reset|clear|init)|(?:Zero|Reset|Clear)/i.test(symbol.name)) put("wrong-constant", start.index + start[0].length - 1, "0", "1", 7.5, `${tick("0")} was changed to ${tick("1")}`);
    else if (start && isLoop && /[<>]/.test(code)) put("off-by-one", start.index + start[0].length - 1, "0", "1", 7.5, `the loop starts at ${tick("1")} instead of ${tick("0")}, and so misses the first one`);
    const answer = /\breturn (true|false|True|False)\b/.exec(code);
    if (answer && symbol.endLine - symbol.line > 3) {
      const other = { true: "false", false: "true", True: "False", False: "True" }[answer[1]!]!;
      put("wrong-constant", answer.index + 7, answer[1]!, other, new Set(body.match(/\breturn (?:true|false)\b/gi)).size > 1 ? 6.5 : 5, `the answer was changed from ${tick(answer[1]!)} to ${tick(other)}`);
    }
    for (const match of code.matchAll(/(?<![\w.$])(\d{1,6})(?![\w.])/g)) {
      const [number, at] = [match[1]!, match.index];
      const isTold = Number(number) > 1 && new RegExp(`(?<![\\w.])${number}(?![\\w.])`).test(doc);
      const isTime = /\b(?:60|24|1000|3600|7)\b.*\*|\*.*\b(?:60|24|1000|3600|7)\b/.test(code) && /^(?:60|24|1000|3600|7)$/.test(number);
      if (isTold || isTime) { const other = number === "24" ? "12" : number === "7" ? "5" : `${Number(number) * 10}`; put("wrong-constant", at, number, other, 8.5, `${tick(number)} was changed to ${tick(other)}`); }
    }
  });

  // Arguments whose names say which parameter they are meant for.
  for (const { to, line, at, end } of examiner.steps({ file, symbol })) {
    const names = parametersOf(to.symbol, project.file(to.file).language);
    const row = lines[line - 1]!;
    const column = at - project.analysis(file)!.lineStarts[line - 1]!;
    const code = project.code(file, line, line);
    const open = code.indexOf("(", column);
    if (!names || names.length < 2 || line === symbol.line || open < 0 || column + (end - at) > row.length || row.length > 200) continue;
    const parts = splitArguments(code, open, column + (end - at) - 1);
    for (let first = 0; first + 1 < Math.min(parts.length, names.length); first += 1) {
      const [[a, b], [c, d]] = [parts[first]!, parts[first + 1]!];
      const [left, right] = [row.slice(a, b), row.slice(c, d)];
      if (left === right || /^(?:\.\.\.|\*|\w+\s*[:=](?![:=]))/.test(left) || /^(?:\.\.\.|\*|\w+\s*[:=](?![:=]))/.test(right)) continue;
      const fits = (argument: string, name: string) => hasWord(argument, name) || [...stems(argument)].some((one) => stems(name).has(one));
      const hits = Number(fits(left, names[first]!)) + Number(fits(right, names[first + 1]!));
      if (!hits || fits(left, names[first + 1]!) || fits(right, names[first]!) || arePair(names[first]!, names[first + 1]!)) continue;
      found.push({ operator: "swapped-arguments", line, original: row, mutated: row.slice(0, a) + right + row.slice(b, c) + left + row.slice(d), value: 7 + hits, told: `two arguments of ${tick(to.symbol.name)} changed places. It takes ${tick(names[first]!)} before ${tick(names[first + 1]!)}` });
    }
  }
  return found.filter(({ original, mutated }) => word(original) !== word(mutated));
}

/** Two parameters of one kind, such as `valueA` and `valueB`, may well take either order. */
function arePair(one: string, other: string): boolean {
  const plain = (name: string) => name.toLowerCase().replace(/(?:left|right|first|second|old|new|prev(?:ious)?|next|lhs|rhs|[ab12xy])$|^(?:left|right|first|second|old|new|prev(?:ious)?|next|lhs|rhs)/, "");
  return plain(one) === plain(other);
}

/** Start and end of each argument on one line, without the space around it. */
function splitArguments(code: string, open: number, close: number): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  let depth = 0;
  let from = open + 1;
  for (let at = open + 1; at <= close; at += 1) {
    const char = code[at];
    if (at === close || (char === "," && depth === 0)) {
      const inside = code.slice(from, at);
      if (inside.trim()) found.push([from + inside.length - inside.trimStart().length, at - inside.length + inside.trimEnd().length]);
      from = at + 1;
    } else if ("([{".includes(char!)) depth += 1;
    else if (")]}".includes(char!)) depth -= 1;
  }
  return found;
}

/** Whether a line does something that could be wrong: it is not a bracket, a label or a bare name. */
const couldBeWrong = (code: string) => /[-+*/%<>=!&|?]|\b(?:if|elif|else if|unless|while|for|return|not|and|or|in|is|case|when|until|switch|match|throw|raise)\b|\w[!?]?\s*\(|\d/.test(code) && /\w/.test(code.replace(/^\s*(?:else|try|do|finally|begin|end|default)\b/, ""));

/** The function to look through, cut to what a question can show. */
function windowAround(examiner: Examiner, on: Declared, line: number): { startLine: number; endLine: number } {
  const range = examiner.project.range(on.file, on.symbol);
  if (range.endLine - range.startLine < MAX_EXCERPT_LINES) return range;
  // The stretch with the most code: long comments are not what is being asked about.
  const last = range.endLine - MAX_EXCERPT_LINES + 1;
  const first = Math.min(last, Math.max(range.startLine, line - MAX_EXCERPT_LINES + 3));
  let best = { startLine: first, code: -1 };
  for (let startLine = first; startLine <= Math.min(last, Math.max(first, line - 1)); startLine += 1) {
    const code = examiner.project.code(on.file, startLine, startLine + MAX_EXCERPT_LINES - 1).split("\n").filter((text) => text.trim()).length;
    if (code > best.code) best = { startLine, code };
  }
  return { startLine: best.startLine, endLine: best.startLine + MAX_EXCERPT_LINES - 1 };
}

/** Up to `most` bug hunts in one function, each with another kind of change on another line. */
export function bugHunts(examiner: Examiner, on: Declared, most: number): Candidate[] {
  const { project } = examiner;
  const { file, symbol } = on;
  if (spanOf(symbol) < 4 || (isPlain(symbol) && symbol.name !== "main" && !isConstructor(symbol))) return [];
  const { path, language } = project.file(file);
  const random = examiner.random("bug", examiner.key(on));
  const chosen: Mutation[] = [];
  for (const { mutation } of mutationsOf(examiner, on).filter(({ value }) => value >= 6).map((mutation) => ({ mutation, score: mutation.value + random() * 3 })).sort((a, b) => b.score - a.score)) {
    if (chosen.length < most && chosen.every(({ operator, line }) => operator !== mutation.operator && line !== mutation.line)) chosen.push(mutation);
  }
  return chosen.flatMap((mutation): Candidate[] => {
    const { startLine, endLine } = windowAround(examiner, on, mutation.line);
    const shown = project.lines(file).slice(startLine - 1, endLine);
    const codeLines = shown.filter((_, row) => project.code(file, startLine + row, startLine + row).trim()).length;
    const suspects = shown.flatMap((text, row) => {
      const line = startLine + row;
      return line === mutation.line || (line > symbol.line && couldBeWrong(project.code(file, line, line))) ? [{ line, text: line === mutation.line ? mutation.mutated : text }] : [];
    });
    if (suspects.length < 4 || shown.some((text) => text.length > 400)) return [];
    // At most 32 choices fit in a question; the nearest lines are the ones in doubt.
    const offered = suspects.length <= 32 ? suspects : [...suspects].sort((a, b) => Math.abs(a.line - mutation.line) - Math.abs(b.line - mutation.line)).slice(0, 32).sort((a, b) => a.line - b.line);
    const name = tick(fullName(symbol, language));
    const showsDoc = symbol.doc !== undefined && startLine <= (language === "python" ? symbol.line : symbol.line - 1);
    const isWhole = startLine <= symbol.line && endLine >= symbol.endLine;
    const text = shown.map((one, row) => startLine + row === mutation.line ? mutation.mutated : one).join("\n");
    if (text.length > 12_000) return [];
    return [{
      kind: "bug-hunt", form: mutation.operator, about: `${examiner.key(on)} ${mutation.original.trim()}`, subjects: [examiner.key(on)], value: 6 + (mutation.value - 6) * 0.6 + (symbol.doc ? 0.8 : 0) + (codeLines > 6 && codeLines <= 25 ? 1 : 0),
      difficulty: codeLines <= 8 ? "easy" : codeLines <= 20 ? "medium" : "hard", place: { file, startLine, endLine }, citations: [project.cite(file, startLine, endLine)],
      question: {
        kind: "multiple_choice", level: "analysis",
        prompt: isWhole ? `One line of ${examiner.title(on)} was changed, and now it is wrong. Which line?` : `One of these lines of ${examiner.title(on)} was changed, and now it is wrong. Which one?`,
        choices: offered.map(({ line, text: said }) => ({ id: `L${line}`, label: `Line ${line}: ${tick(said.trim().slice(0, 300))}` })),
        correctAnswer: `L${mutation.line}`,
        explanation: `Line ${mutation.line} of ${tick(path)} really reads ${tick(mutation.original.trim())}. Here ${mutation.told}.`,
        hint: showsDoc ? "The comments were not changed. Compare what they say with what the code does." : `Take each condition, limit and call in turn, and ask what ${name} needs there.`,
      },
      code: { path, startLine, language, text },
      mutation: { operator: mutation.operator, line: mutation.line, original: mutation.original, mutated: mutation.mutated },
    }];
  });
}

/** Whether a function is one to hunt in: long enough to hide something and short enough to read. */
export const isHuntingGround = (symbol: IndexedSymbol) => isCallable(symbol) && spanOf(symbol) >= 5 && spanOf(symbol) <= 160;
