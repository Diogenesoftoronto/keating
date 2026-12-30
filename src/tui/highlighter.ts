/**
 * What a block of text is printed in. OpenTUI would ask a grammar for that, in
 * a worker that takes most of a second to start and knows four languages. A
 * lesson holds little code at a time and is as likely to be about Python or
 * SQL, so code is read here: well enough to tell what the language says, what
 * is quoted and what is remarked, which is all the theme has inks for. Markdown
 * arrives as `terminal-words.ts` set it, and is read back by the same rules.
 */
import type { SimpleHighlight, TreeSitterClient } from "@opentui/core";

import { marksIn } from "./terminal-words.js";

interface Language {
  comment: keyof typeof COMMENTS;
  words: string;
  /** Single quotes hold one letter, or belong to a name, and never open a string. */
  letters?: boolean;
  /** Backticks hold a string, over as many lines as it takes. */
  backticks?: boolean;
  /** Keywords count in either case. */
  anyCase?: boolean;
}

const COMMENTS = {
  hash: /(?<![\w$&{\\])#.*/,
  slash: /\/\/.*|\/\*[^]*?(?:\*\/|$)/,
  dash: /--.*/,
  percent: /%.*/,
};

const C = "auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false NULL";
const JAVA = "abstract boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long new null package private protected public record return short static super switch synchronized this throw throws true false try var void while";
const JAVASCRIPT = "as async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield";
const TYPESCRIPT = `${JAVASCRIPT} abstract any asserts bigint boolean declare enum implements infer interface is keyof namespace never number object override private protected public readonly satisfies string symbol type unknown`;

/** By the names OpenTUI gives to what stands behind an opening fence. */
const LANGUAGES: Readonly<Record<string, Language>> = {
  javascript: { comment: "slash", backticks: true, words: JAVASCRIPT },
  javascriptreact: { comment: "slash", backticks: true, words: JAVASCRIPT },
  typescript: { comment: "slash", backticks: true, words: TYPESCRIPT },
  typescriptreact: { comment: "slash", backticks: true, words: TYPESCRIPT },
  python: { comment: "hash", words: "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None" },
  bash: { comment: "hash", words: "if then elif else fi for in do done while until case esac select function return local export readonly declare unset shift break continue exit" },
  ruby: { comment: "hash", words: "alias and begin break case class def do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true unless until when while yield" },
  r: { comment: "hash", words: "if else repeat while function for in next break TRUE FALSE NULL NA Inf NaN library" },
  julia: { comment: "hash", letters: true, words: "begin break catch const continue do else elseif end export false finally for function global if import in let local macro module mutable quote return struct true try using while nothing" },
  matlab: { comment: "percent", letters: true, words: "break case catch classdef continue else elseif end for function global if otherwise parfor persistent return switch try while true false" },
  json: { comment: "slash", words: "true false null" },
  yaml: { comment: "hash", words: "true false null" },
  toml: { comment: "hash", words: "true false" },
  c: { comment: "slash", letters: true, words: C },
  cpp: { comment: "slash", letters: true, words: `${C} catch class constexpr delete explicit final friend mutable namespace new noexcept nullptr operator override private protected public template this throw try typename using virtual` },
  java: { comment: "slash", letters: true, words: JAVA },
  csharp: { comment: "slash", letters: true, words: `${JAVA} as async await base bool decimal delegate event foreach get in internal is lock namespace object operator out override readonly ref sealed set string struct using virtual yield` },
  kotlin: { comment: "slash", letters: true, words: "as break by catch class companion const continue data do else false finally for fun if import in interface internal is lateinit null object open override package private protected public return sealed super suspend this throw true try val var when while" },
  scala: { comment: "slash", letters: true, words: "abstract case catch class def do else enum extends false final finally for given if implicit import lazy match new null object override package private protected return sealed super then this throw trait true try type val var while with yield" },
  swift: { comment: "slash", letters: true, words: "as async await break case catch class continue default defer do else enum extension false for func guard if import in init inout is let mutating nil private protocol public return self static struct super switch throw throws true try var where while" },
  go: { comment: "slash", letters: true, backticks: true, words: "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil" },
  rust: { comment: "slash", letters: true, words: "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while" },
  zig: { comment: "slash", letters: true, words: "align and anyerror anytype asm bool break catch comptime const continue defer else enum errdefer error export extern false fn for if inline noalias null opaque or orelse packed pub return struct switch test true try type undefined union unreachable usingnamespace var void volatile while" },
  php: { comment: "slash", words: "abstract as break case catch class const continue default do echo else elseif extends final finally fn for foreach function if implements instanceof interface match namespace new null private protected public return static switch this throw trait true false try use var while yield" },
  sql: { comment: "dash", anyCase: true, words: "select from where and or not in is null as on join left right inner outer full cross group by having order asc desc limit offset insert into values update set delete create table view index primary key foreign references unique default drop alter add constraint union all distinct case when then else end exists between like with returning" },
  haskell: { comment: "dash", letters: true, words: "case class data default deriving do else if import in infix infixl infixr instance let module newtype of then type where" },
  lua: { comment: "dash", words: "and break do else elseif end false for function goto if in local nil not or repeat return then true until while" },
};

/** The groups a piece of code falls into, by the name of what matched. */
const GROUPS = ["comment", "string", "number", "keyword", "function"] as const;

const readers = new Map<string, RegExp>();
function reader(filetype: string, { comment, words, letters, backticks, anyCase }: Language): RegExp {
  let made = readers.get(filetype);
  if (!made) {
    const strings = [
      String.raw`"""[^]*?(?:"""|$)|'''[^]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"`,
      letters ? String.raw`'(?:\\[^']+|[^'\\\n])'` : String.raw`'(?:\\.|[^'\\\n])*'`,
      ...(backticks ? ["`(?:\\\\[^]|[^`\\\\])*`"] : []),
    ];
    made = new RegExp([
      `(?<comment>${COMMENTS[comment].source})`,
      `(?<string>${strings.join("|")})`,
      String.raw`(?<number>\b(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\b)`,
      `(?<keyword>\\b(?:${words.trim().split(/\s+/).join("|")})\\b)`,
      // Where a function is named, not where it is called.
      String.raw`(?<=\b(?:def|fn|fun|func|function|macro)\s+)(?<function>[A-Za-z_]\w*)`,
      // Any other name is stepped over whole, so that nothing is found inside it.
      String.raw`\w+'*`,
    ].join("|"), anyCase ? "gi" : "g");
    readers.set(filetype, made);
  }
  return made;
}

/** What in a piece of code is a keyword, a string, a number, a remark or the name of a function. */
export function codeHighlights(content: string, filetype: string): SimpleHighlight[] {
  const language = LANGUAGES[filetype];
  if (!language) return [];
  const highlights: SimpleHighlight[] = [];
  for (const { index, 0: { length }, groups } of content.matchAll(reader(filetype, language))) {
    const group = GROUPS.find((name) => groups?.[name] !== undefined);
    if (group) highlights.push([index, index + length, group]);
  }
  return highlights;
}

/** `isInjection` keeps OpenTUI from taking the blank after a hidden mark as well. */
const HIDDEN = { conceal: "", isInjection: true };

const markdownHighlights = (content: string) => marksIn(content).map(({ start, end, ink }): SimpleHighlight =>
  (ink === undefined ? [start, end, "conceal", HIDDEN] : [start, end, ink]));

/** Answers the one question a block of text has for its client: what goes where in this content. */
export function studyHighlighter(): TreeSitterClient {
  const client: Pick<TreeSitterClient, "highlightOnce"> = {
    highlightOnce: async (content, filetype) => ({
      highlights: filetype === "markdown" ? markdownHighlights(content) : codeHighlights(content, filetype),
    }),
  };
  return client as TreeSitterClient;
}
