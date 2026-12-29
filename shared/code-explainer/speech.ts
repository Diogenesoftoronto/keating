/** Turns narration as it is written, code names included, into words a voice can say. */
import { codeExplainerWords } from "../../packages/learner-contracts/src/code-explainer.js";
import type { ExplainerTimedWord } from "./timing.js";

const EXTENSIONS: Readonly<Record<string, string>> = {
  ts: "T S", tsx: "T S X", js: "J S", jsx: "J S X", mjs: "M J S", cjs: "C J S", py: "P Y", rs: "R S", rb: "R B", kt: "K T", cs: "C S", go: "go",
  json: "JSON", md: "M D", css: "C S S", html: "H T M L", yml: "YAML", yaml: "YAML", toml: "TOML", sh: "S H", sql: "S Q L", vtt: "V T T", mp4: "M P 4",
};
const ACRONYMS = new Set(["api", "url", "uri", "http", "https", "html", "css", "pdf", "cli", "sql", "ui", "ux", "id", "ip", "cdn", "sdk", "jwt", "csv", "xml", "rss", "ts", "js", "tls", "ssh", "dns", "cpu", "gpu", "ai", "db", "io"]);
const SYMBOLS: Readonly<Record<string, string>> = { "→": "to", "->": "to", "=>": "to", "===": "equals", "==": "equals", "=": "equals", "!==": "is not", "!=": "is not", "&&": "and", "||": "or", "&": "and", "+": "plus", "%": "percent" };
const PER: Readonly<Record<string, string>> = { s: "second", sec: "second", min: "minute", h: "hour" };
const ORDINARY = /^(?:e\.g|i\.e|etc|vs|a\.m|p\.m|u\.s|[\d.,:%]+(?:st|nd|rd|th|x|s|ms|kb|mb|gb|am|pm)?)$/i;

/** Splits an identifier at its underscores, hyphens and capitals. */
function spokenName(name: string): string {
  const parts = name.split(/[_-]+|(?<=[a-z\d])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean);
  const [only = name] = parts;
  // One ordinary word, or an acronym that is already in capitals, is said as it is written.
  if (parts.length < 2 && !(only === only.toUpperCase() && only.length > 4)) return ACRONYMS.has(only.toLowerCase()) ? spelled(only) : only;
  return parts.map((part) => ACRONYMS.has(part.toLowerCase()) ? spelled(part) : part.toLowerCase()).join(" ");
}

const spelled = (acronym: string): string => acronym.length <= 3 ? acronym.toUpperCase().split("").join(" ") : acronym.toUpperCase();

function spokenCode(core: string): string {
  const flag = /^(--?)(?=[A-Za-z])/.exec(core)?.[1];
  const body = flag ? core.slice(flag.length) : core;
  const said: string[] = flag ? [flag === "--" ? "dash dash" : "dash"] : [];
  const pieces = body.match(/\.{2,}|[./~]|[^\s./~()[\]{}<>"'`,;=?&|:]+/g) ?? [];
  pieces.forEach((piece, index) => {
    if (/^\.{2,}$/.test(piece)) return;
    if (piece === "~") said.push("home");
    else if (piece === "/") {
      if (index < pieces.length - 1 || pieces.length === 1) said.push("slash");
    } else if (piece === ".") {
      if (index < pieces.length - 1) said.push("dot");
    } else {
      const extension = pieces[index - 1] === "." && index === pieces.length - 1 && !/\($/.test(body) ? EXTENSIONS[piece.toLowerCase()] : undefined;
      said.push(extension ?? spokenName(piece.replace(/^[#$@:]+|[!?:]+$/g, "")));
    }
  });
  return said.filter(Boolean).join(" ");
}

function spokenWord(word: string): string {
  const bare = word.replaceAll("`", "");
  if (Object.hasOwn(SYMBOLS, bare)) return SYMBOLS[bare]!;
  const [, before = "", core = "", after = ""] = /^(["'“‘(]*)(.*?)([.,;:!?…"'”’)]*)$/su.exec(bare) ?? [];
  if (!core) return bare;
  const [, unit, span = ""] = /^(\d*[A-Za-z]+)\/([a-z]+)$/.exec(core) ?? [];
  if (unit && Object.hasOwn(PER, span)) return `${before}${unit} per ${PER[span]}${after}`;
  const isCode = !ORDINARY.test(core) && (/^--?[A-Za-z]|^\.[A-Za-z]|[_/\\()[\]{}<>#$@=~]|::|[a-z\d][A-Z]|[\p{L}\d]\.[\p{L}\d]/u.test(core) || word.includes("`"));
  if (!isCode) return bare;
  // What closes a call belongs to the name, not to the sentence.
  return `${before.replace(/\($/, "")}${spokenCode(core)}${after.replace(core.includes("(") ? /^["'”’)]+/ : /^\)+/, "")}`;
}

/**
 * The narration with its code names spelled out: `--root` becomes "dash dash
 * root". Those words are English, so a voice in another language gets each name
 * as it is written, and says it its own way.
 */
export function speakable(text: string, language = "en"): string {
  const say = /^en(?![a-z])/i.test(language) ? spokenWord : (word: string) => word.replaceAll("`", "");
  return text.replace(/\S+/g, (word) => say(word)).replace(/\s+/g, " ").trim();
}

/** How many words a voice says for each written word, in order. */
export function spokenWordCounts(text: string, language?: string): number[] {
  return codeExplainerWords(text).map((word) => Math.max(1, codeExplainerWords(speakable(word.text, language)).length));
}

/**
 * When each written word is said, from when each character of
 * `speakable(text, language)` is. Undefined when the two do not line up, and
 * then the words share the voice by their length instead.
 */
export function spokenTimes(text: string, characters: ReadonlyArray<{ start: number; end: number }>, language?: string): ExplainerTimedWord[] | undefined {
  const spoken = speakable(text, language);
  const said = codeExplainerWords(spoken);
  const counts = spokenWordCounts(text, language);
  if (characters.length !== spoken.length || counts.reduce((sum, count) => sum + count, 0) !== said.length) return undefined;
  let next = 0;
  return codeExplainerWords(text).map((word, index) => {
    const first = said[next]!;
    next += counts[index]!;
    const last = said[next - 1]!;
    // The pause after a comma or a full stop counts as part of the mark, and is no part of the word.
    const ends = last.start + last.text.search(/[\p{L}\p{N}][^\p{L}\p{N}]*$/u);
    return { w: word.text, s: characters[first.start]!.start, e: characters[ends]!.end };
  });
}
