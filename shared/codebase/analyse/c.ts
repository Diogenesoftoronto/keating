/** C and C++: functions, types, macros and class members, with preprocessor lines set aside first. */
import { lineAt, matchBrackets } from "../lex.js";
import type { SymbolKind } from "../types.js";
import { afterAngles, afterPair, createOutline, fileSummary, matchAt, nesting, skipSpace, type FileFacts, type ImportFact, type SourceText } from "./source-text.js";

/** Words followed by parentheses that are not function names. */
const NOT_A_FUNCTION = /^(?:if|for|while|switch|return|sizeof|alignof|alignas|decltype|typeof|__typeof__|__attribute__|__declspec|_Alignas|_Static_assert|static_assert|noexcept|throw|catch|defined|asm|__asm__|new|delete|else|do|case|int|void|char|short|long|float|double|unsigned|signed|bool|_Bool|const|static|struct|union|enum)$/;
/** A name with brackets of its own: `int (lua_gettop) (…)` keeps a macro of that name away, and `int (*read)(…)` points to a function. */
const BRACKETED = /^([^()]*[\w*&>]\s*)\(\s*(\*\s*)?((?:\w+\s*::\s*)*\w+)\s*\)\s*(?=\()/;
/** A function that gives back a pointer to another: `void (*signal(int number, …))(int)`. */
const GIVES_FUNCTION = /^([^()]*[\w*&>]\s*)\(\s*\*+\s*(\w+)\s*(?=\()/;

/** `class EXPORT_MACRO Name final : public Base`: qualifiers, attributes and export macros, then the name if there is one. */
const TYPE_HEAD = new RegExp(String.raw`^(?:(?:static|const|constexpr|inline|extern|volatile|friend)\s+)*(class|struct|union|enum(?:\s+(?:class|struct))?)\b`
  + String.raw`(?:\s*(?:\[\[[^\]]*\]\]|alignas\s*\([^)]*\)|__attribute__\s*\(\((?:[^()]|\([^()]*\))*\)\)|\b[A-Z_][A-Z0-9_]*(?:\s*\([^()]*\))?(?=\s+[A-Za-z_])))*`
  + String.raw`(?:\s+((?:\w+\s*::\s*)*\w+))?(?:\s*<[^{;]*>)?\s*(?:\bfinal\s*)?(?::(?!:)[\s\S]*)?$`);
/** A type that is only announced: `struct Row`, or `enum Side : int`. */
const DECLARED_TYPE = /^(?:class|struct|union|enum(?:\s+(?:class|struct))?)\s+\w+(?:\s*:[\w:\s]+)?$/;

interface Scope { parent?: string; member?: boolean; hidden?: boolean }

/** A side of a conditional that is only for Windows, of which most readers of C know the other one better. */
const FOR_WINDOWS = /^(?:(?:n?def)?\s*|\s*(?:defined\s*)?\(?\s*)(?:_?_?WIN(?:32|64)_?_?|_MSC_VER|__MINGW(?:32|64)?__|WIN32_LEAN_AND_MEAN)\b/;

/**
 * Blank preprocessor lines, and all sides but one of a conditional whose sides
 * do not balance on their own: both open the same function, and keeping the two
 * would leave a bracket over. The first side stays, unless it is for Windows.
 */
function withoutPreprocessor(source: SourceText, onDirective: (name: string, rest: string, at: number) => void): SourceText {
  const { code, lineStarts } = source;
  const blanks: Array<[number, number]> = [];
  const open: Array<{ from: number; elses: Array<[number, number]>; at: number; isWindows: boolean }> = [];
  const depthOf = (from: number, to: number) => { let depth = 0; for (let at = from; at < to; at += 1) { if (code[at] === "{") depth += 1; else if (code[at] === "}") depth -= 1; } return depth; };
  for (let line = 0; line < lineStarts.length; line += 1) {
    const start = lineStarts[line]!;
    const directive = matchAt(/[ \t]*#[ \t]*(\w+)[ \t]*/y, code, start);
    if (!directive) continue;
    let last = line;
    while (last + 1 < lineStarts.length && /\\\s*$/.test(source.text.slice(lineStarts[last]!, lineStarts[last + 1]! - 1))) last += 1;
    const end = last + 1 < lineStarts.length ? lineStarts[last + 1]! - 1 : code.length;
    const name = directive[1]!;
    onDirective(name, source.text.slice(start + directive[0].length, end), start);
    blanks.push([start, end]);
    const current = open[open.length - 1];
    if (/^if/.test(name)) open.push({ from: end, elses: [], at: end, isWindows: name !== "ifndef" && FOR_WINDOWS.test(source.text.slice(start + directive[0].length, end)) });
    else if (current && /^el/.test(name)) { if (current.elses.length || current.at !== current.from) current.elses.push([current.at, start]); else current.elses.push([current.from, start]); current.at = end; }
    else if (current && name === "endif") {
      open.pop();
      if (current.elses.length) {
        const sides = [...current.elses, [current.at, start] as [number, number]];
        const kept = current.isWindows ? 1 : 0;
        if (sides.some(([from, to]) => depthOf(from, to) !== 0)) blanks.push(...sides.filter((_, at) => at !== kept));
      }
    }
    line = last;
  }
  if (!blanks.length) return source;
  const out = code.split("");
  for (const [from, to] of blanks) for (let at = from; at < to; at += 1) if (out[at] !== "\n") out[at] = " ";
  const visible = out.join("");
  return { ...source, code: visible, partner: matchBrackets(visible) };
}

export function analyseC(original: SourceText): FileFacts {
  const imports: ImportFact[] = [];
  const macros: Array<{ name: string; at: number; end: number; call: boolean }> = [];
  const isHeader = /\.(?:h|hh|hpp|hxx|ipp|tpp)$/i.test(original.path);
  const lineOf = (offset: number) => lineAt(original.lineStarts, offset);
  const source = withoutPreprocessor(original, (name, rest, at) => {
    if (name === "include") {
      const target = /^(["<])([^">\n]+)[">]/.exec(rest);
      if (target) imports.push({ specifier: target[2]!, line: lineOf(at), names: [], form: target[1] === '"' ? "path" : "module" });
    } else if (name === "define") {
      const macro = /^(\w+)(\()?/.exec(rest);
      // An include guard and a feature flag define a name and nothing else.
      if (macro && rest.slice(macro[1]!.length).replace(/\/\*.*?\*\/|\/\/.*$/gs, "").trim()) macros.push({ name: macro[1]!, at: original.code.indexOf("#", at), end: at + original.code.slice(at).indexOf(rest.slice(0, 1)) + rest.length, call: macro[2] !== undefined });
    }
  });
  const { code } = source;
  const outline = createOutline(source);
  let mainLine = 0;

  /** Where the type arguments that begin at a place end. A head is read more than once, and brackets without an end are long to search. */
  const angles = new Map<number, number>();
  const pastAngles = (at: number): number => {
    let end = angles.get(at);
    if (end === undefined) angles.set(at, end = afterAngles(source, at));
    return end;
  };
  /** The end of a statement's head: `{`, `;` or `=` outside brackets and type arguments. */
  const headEnd = (from: number, limit: number): number => {
    let at = from;
    while (at < limit) {
      const char = code[at]!;
      if (char === "{" || char === ";" || char === "}" || (char === "=" && code[at + 1] !== "=" && !/operator\s*[-+*/%^&|<>!=]*$/.test(code.slice(Math.max(0, at - 14), at)))) return at;
      if (char === "(" || char === "[") at = afterPair(source, at);
      else if (char === "<" && /[\w>]$/.test(code[at - 1] ?? "") && !/operator$/.test(code.slice(Math.max(0, at - 8), at))) at = Math.max(at + 1, pastAngles(at));
      else at += 1;
    }
    return limit;
  };
  const semicolon = (from: number, limit: number): number => {
    let at = from;
    while (at < limit && code[at] !== ";") at = "([{".includes(code[at]!) ? afterPair(source, at) : at + 1;
    return at;
  };
  /** The end of the type arguments that begin at `at`, or `at` itself when it is no such bracket. */
  const afterArguments = (at: number): number => code[at] === "<" && /\w/.test(code[at - 1] ?? "") && !/operator$/.test(code.slice(Math.max(0, at - 8), at)) ? pastAngles(at) : at;
  /** The first bracket that is not among type arguments, as those of `std::function<void()> done` are. */
  const parameters = (from: number, limit: number): number => {
    for (let at = from; at < limit; at = Math.max(at + 1, afterArguments(at))) if (code[at] === "(") return at;
    return -1;
  };
  const withoutArguments = (from: number, limit: number): string => {
    let plain = "";
    let read = from;
    for (let at = from; at < limit; at += 1) { const end = afterArguments(at); if (end > at) { plain += code.slice(read, at); read = end; at = end - 1; } }
    return plain + code.slice(read, limit);
  };

  const scan = nesting((from: number, to: number, scope: Scope): void => {
    let hidden = scope.hidden === true;
    let at = skipSpace(code, from);
    while (at < to) {
      const start = at;
      if (code[at] === ";" || code[at] === "}" || code[at] === ")" || code[at] === "]") { at = skipSpace(code, at + 1); continue; }
      const label = scope.member ? matchAt(/(public|private|protected)(?:\s+\w+)?\s*:(?!:)/y, code, at) : null;
      if (label) { hidden = label[1] !== "public"; at = skipSpace(code, at + label[0].length); continue; }
      // A macro on a line of its own closes what came before it, as `TEST_END` does.
      const alone = matchAt(/[A-Z][A-Z\d_]*[ \t]*\n\s*(?=(?:typedef|static|extern|template|namespace|using|struct|enum|union|class)\b)/y, code, at);
      if (alone) { at += alone[0].length; continue; }
      const template = matchAt(/template\s*(?=<)/y, code, at);
      if (template) at = skipSpace(code, afterAngles(source, at + template[0].length));
      const space = matchAt(/(?:inline\s+)?namespace\b[^{;=]*(?=\{)|extern\s*"\s*"\s*(?=\{)/y, code, at);
      // A namespace with no name keeps its contents to this file.
      if (space) { const open = at + space[0].length; scan(open + 1, afterPair(source, open) - 1, /namespace\s*$/.test(space[0]) ? { ...scope, hidden: true } : scope); at = skipSpace(code, afterPair(source, open)); continue; }

      const stop = headEnd(at, to);
      const head = code.slice(at, stop);
      const isDefinition = code[stop] === "{";
      const add = (name: string, kind: SymbolKind, end: number, headStop = stop, parent = scope.parent, exported = !hidden && (scope.member === true || !/^\s*static\b/.test(head))) =>
        outline.add({ name, kind, at: start, end, head: headStop, docAt: start, parent, exported });

      const using = /^using\s+(\w+)\s*$/.exec(head);
      if (using && code[stop] === "=") { const end = semicolon(stop, to); add(using[1]!, "type", end, end - start <= 160 ? end : stop); at = skipSpace(code, end + 1); continue; }
      if (/^typedef\b/.test(head)) {
        const end = semicolon(stop, to);
        const tail = code.slice(isDefinition ? afterPair(source, stop) : at, end);
        const name = /\(\s*\*\s*(\w+)\s*\)/.exec(tail)?.[1] ?? /(\w+)\s*(?:\[[^\]]*\]\s*)*$/.exec(tail)?.[1];
        const tagged = /^typedef\s+(struct|union|enum|class)\b/.exec(head)?.[1];
        if (name) add(name, tagged && isDefinition ? tagged === "enum" ? "enum" : "struct" : "type", end, isDefinition ? stop : end, undefined);
        at = skipSpace(code, end + 1);
        continue;
      }
      const type = TYPE_HEAD.exec(head);
      if (type && isDefinition && !/\(/.test(head.replace(/\[\[[^\]]*\]\]|__attribute__\s*\(\((?:[^()]|\([^()]*\))*\)\)|[A-Z_]+\s*\([^()]*\)|:[\s\S]*$/g, ""))) {
        const close = afterPair(source, stop);
        const end = semicolon(close, to);
        const name = type[2]?.replace(/\s/g, "").split("::").pop();
        if (name) {
          add(name, type[1] === "class" ? "class" : type[1]!.startsWith("enum") ? "enum" : "struct", end + 1);
          if (!type[1]!.startsWith("enum") && source.language === "cpp") scan(stop + 1, close - 1, { parent: name, member: true, hidden: type[1] === "class" });
        }
        const variable = /(\w+)\s*(?:\[[^\]]*\]\s*)*$/.exec(code.slice(close, end))?.[1];
        if (variable && !scope.member) add(variable, "variable", end + 1, end + 1);
        at = skipSpace(code, end + 1);
        continue;
      }

      // A function: a name directly before the first parentheses, with something before it naming the result.
      const bracketed = BRACKETED.exec(head);
      const pointer = bracketed?.[2] ? bracketed[3] : undefined;
      const inside = bracketed && !pointer ? { result: bracketed[1]!, name: bracketed[3]!, paren: bracketed[0].length } : null;
      const giving = bracketed ? null : GIVES_FUNCTION.exec(head);
      const paren = inside?.paren ?? giving?.[0].length ?? parameters(at, stop) - at;
      const before = inside ? `${inside.result} ${inside.name}` : giving ? `${giving[1]} ${giving[2]}` : paren > 0 ? head.slice(0, paren).trimEnd() : "";
      const callee = /((?:(?:\w+(?:\s*<[^<>()]*>)?)\s*::\s*)*)(operator\s*(?:[^\s\w(]+|\s\w[\w\s*&:]*)|operator\s*\(\s*\)|~?\w+)$/.exec(before);
      const operatorCall = /operator$/.test(before);
      const name = operatorCall ? "operator()" : callee?.[2]?.replace(/\s+/g, " ");
      if (name && pointer === undefined && !NOT_A_FUNCTION.test(name)) {
        const owner = callee?.[1]?.replace(/<[^<>]*>|\s/g, "").split("::").filter(Boolean).pop();
        const result = callee ? before.slice(0, callee.index).trim() : before;
        const isMember = Boolean(owner) || scope.member === true;
        const parent = owner ?? scope.parent;
        const special = isMember && (name === parent || name.startsWith("~") || name.startsWith("operator"));
        const rest = code.slice(at + paren, stop);
        const deleted = code[stop] === "=" && /^=\s*(?:delete|default|0)\b/.test(code.slice(stop, stop + 12));
        if (result || special || (isDefinition && name === "main")) {
          let body = stop;
          let headStop = -1;
          let end: number;
          if (isDefinition && isMember && /\)\s*(?:noexcept\s*)?:(?!:)/.test(rest)) {
            // A constructor's initialiser list may use braces: `: a_{1}, b_(2) {`.
            headStop = afterPair(source, at + paren);
            while (/[\w>]\s*$/.test(code.slice(Math.max(0, body - 40), body)) && matchAt(/\s*[,{]/y, code, afterPair(source, body))) body = headEnd(afterPair(source, body), to);
          }
          if (code[body] === "{") end = afterPair(source, body);
          else end = semicolon(body, to) + 1;
          const isVariable = !isDefinition && !deleted && code[stop] === "=";
          if (!isVariable && (code[body] === "{" || isHeader || scope.member) && !(deleted && /delete/.test(code.slice(stop, stop + 12)))) {
            add(name, isMember ? "method" : "function", end, headStop < 0 ? body : headStop, isMember ? parent : undefined);
            if (name === "main" && code[body] === "{" && !isMember) mainLine = lineOf(start);
          }
          at = skipSpace(code, end);
          continue;
        }
      }

      // What is left at file level declares variables.
      const closed = isDefinition ? skipSpace(code, afterPair(source, stop)) : stop;
      // A macro that wraps a body, such as TEST(a, b) { ... }, takes no semicolon.
      const end = isDefinition && code[closed] !== ";" ? afterPair(source, stop) - 1 : semicolon(closed, to);
      const variable = /^(?:return|friend|using|extern|goto)\b/.test(head) ? undefined : pointer ?? /^(?:[\w:<>,*&\s]+?[\s*&])(\w+)\s*(?:\[[^\]]*\]\s*)*$/.exec(withoutArguments(at, stop).trimEnd())?.[1];
      if (variable && !scope.member && (code[stop] === "=" || code[stop] === ";" || isDefinition) && !DECLARED_TYPE.test(head.trim())) {
        add(variable, /\b(?:const|constexpr)\b/.test(head) ? "constant" : "variable", end + 1, end - at <= 100 && !code.slice(at, end).includes("\n") ? end : stop);
      }
      at = skipSpace(code, Math.max(end + 1, start + 1));
    }
  });
  scan(0, code.length, {});

  for (const { name, call, at, end } of macros) {
    const firstLine = original.code.indexOf("\n", at);
    outline.add({ name, kind: call ? "macro" : "constant", at, end, head: call ? original.code.indexOf(")", at) + 1 : firstLine >= 0 && firstLine < end ? original.code.indexOf(name, at) + name.length : end, exported: isHeader });
  }
  const symbols = outline.symbols.sort((a, b) => a.line - b.line || b.endLine - a.endLine);
  // A definition stands for the forward declaration above it.
  const defined = new Map(symbols.filter((symbol) => symbol.endLine > symbol.line || !isHeader).map((symbol) => [`${symbol.parent ?? ""}.${symbol.name}.${symbol.kind}`, symbol]));
  const kept = symbols.filter((symbol) => { const other = defined.get(`${symbol.parent ?? ""}.${symbol.name}.${symbol.kind}`); return !other || other === symbol || other.line <= symbol.line || symbol.kind === "method"; });
  /** Whether a comment is about the condition or setting for the compiler right below it. The guard around a header is neither. */
  const isAboutSetting = (start: number, end: number): boolean => {
    const next = /^[ \t]*\n[ \t]*#[ \t]*(\w+)[ \t]*([^\n]*)(?:\n[ \t]*#[ \t]*define[ \t]+(\w+))?/.exec(source.text.slice(end, end + 400));
    if (!next || /^(?:include\w*|import|error|warning)$/.test(next[1]!) || (next[1] === "pragma" && next[2]!.startsWith("once"))) return false;
    if (next[3] && /^if(?:ndef)?$/.test(next[1]!) && next[2]!.replace(/^!\s*defined\b/, "").replace(/[\s()]/g, "") === next[3]) return false;
    // The long comment at the top speaks of the file, whatever follows it.
    return start > 0 || !source.text.slice(start, end).includes("\n");
  };
  const summary = fileSummary(source, (at) => !code.startsWith("namespace", at) && !/^extern\s*"/.test(code.slice(at, at + 12)), isAboutSetting);
  return { symbols: kept, imports, ...(summary ? { summary } : {}), ...(mainLine ? { mainLine } : {}) };
}
