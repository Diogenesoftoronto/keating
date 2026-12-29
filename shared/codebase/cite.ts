/** Evidence: citing lines of a file, checking a citation against an index, and finding quoted text. */
import { normaliseNewlines, shortHash } from "./hash.js";
import { splitLines } from "./lex.js";
import { isSafeRepoPath } from "./source.js";
import type { Citation, CodebaseIndex } from "./types.js";

export const CITATION_PROBLEMS = ["malformed", "other_repository", "other_commit", "unknown_path", "out_of_range", "stale_text", "excerpt_mismatch"] as const;
/**
 * What is wrong with a citation: not a citation at all; about another
 * repository or commit; a file the index does not have; lines the file does not
 * have; `fileText` that is not the indexed version of the file; or lines whose
 * text is not what `excerptHash` promises.
 */
export type CitationProblem = typeof CITATION_PROBLEMS[number];

export type CitationCheck =
  /** `excerptChecked` is true when the cited lines were read and match `excerptHash`. */
  | { ok: true; excerptChecked: boolean }
  /** `message` is one plain sentence, fit to hand back to a model that wrote the citation. */
  | { ok: false; reason: CitationProblem; message: string };

const isLine = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;
const isAbsentOr = (value: unknown, pattern: RegExp) => value === undefined || (typeof value === "string" && pattern.test(value));

/** Cite lines of a file, given its text. Throws a `RangeError` for lines the text does not have. */
export function citeLines(index: CodebaseIndex, path: string, fileText: string, startLine: number, endLine: number): Citation {
  const lines = splitLines(normaliseNewlines(fileText));
  if (!isLine(startLine) || !isLine(endLine) || startLine > endLine || endLine > lines.length) throw new RangeError(`${path} has no lines ${startLine}-${endLine}.`);
  return { path, startLine, endLine, sha: index.repo.sha, excerptHash: shortHash(lines.slice(startLine - 1, endLine).join("\n")) };
}

/**
 * Check that a citation points at real lines of the indexed commit. It may come
 * from a model: `sha`, `excerptHash` and `repo` ("owner/name") are compared when
 * present and may be missing. With the file's text, the cited lines are compared
 * with `excerptHash` too.
 */
export function checkCitation(index: CodebaseIndex, citation: unknown, fileText?: string): CitationCheck {
  const fail = (reason: CitationProblem, message: string): CitationCheck => ({ ok: false, reason, message });
  if (typeof citation !== "object" || citation === null) return fail("malformed", "A citation is an object with a path, a startLine and an endLine.");
  const { path, startLine, endLine, sha, excerptHash, repo } = citation as Record<string, unknown>;
  if (typeof path !== "string" || !isSafeRepoPath(path)) return fail("malformed", "The path must be relative to the top of the repository, such as `src/main.ts`.");
  if (!isLine(startLine) || !isLine(endLine) || startLine > endLine) return fail("malformed", "The lines must be whole numbers from 1, with startLine no larger than endLine.");
  if (!isAbsentOr(sha, /^[0-9a-f]{7,64}$/) || !isAbsentOr(excerptHash, /^[0-9a-f]{16}$/) || !isAbsentOr(repo, /^[^/\s]+\/[^/\s]+$/)) return fail("malformed", "The sha, excerptHash or repo is not written the way a citation writes it.");

  const { owner, name, sha: commit } = index.repo;
  if (typeof repo === "string" && owner !== null && repo.toLowerCase() !== `${owner}/${name}`.toLowerCase()) return fail("other_repository", `This index is of ${owner}/${name}, not of ${repo}.`);
  if (typeof sha === "string" && !commit.startsWith(sha)) return fail("other_commit", `This index is of commit ${commit.slice(0, 7)}, not of ${sha.slice(0, 7)}.`);
  const file = index.files.find((one) => one.path === path);
  if (!file) return fail("unknown_path", `The index has no file \`${path}\`.`);
  if (endLine > file.lines) return fail("out_of_range", `\`${path}\` has ${file.lines} ${file.lines === 1 ? "line" : "lines"}, so line ${endLine} does not exist.`);
  if (fileText === undefined) return { ok: true, excerptChecked: false };
  const text = normaliseNewlines(fileText);
  if (shortHash(text) !== file.hash) return fail("stale_text", `The text given for \`${path}\` is not the version in the index.`);
  if (excerptHash === undefined) return { ok: true, excerptChecked: false };
  if (shortHash(splitLines(text).slice(startLine - 1, endLine).join("\n")) !== excerptHash) return fail("excerpt_mismatch", `Lines ${startLine} to ${endLine} of \`${path}\` do not hold the text this citation was made from.`);
  return { ok: true, excerptChecked: true };
}

/** Text without the whitespace that carries no meaning: what is left between two words is one space. `offsets` leads back. */
function squeeze(text: string): { text: string; offsets: number[] } {
  const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_$]/u.test(char);
  const kept: string[] = [];
  const offsets: number[] = [];
  let gap = -1;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (/\s/.test(char)) { if (gap < 0) gap = at; continue; }
    if (gap >= 0 && isWord(kept.at(-1)) && isWord(char)) { kept.push(" "); offsets.push(gap); }
    gap = -1;
    kept.push(char);
    offsets.push(at);
  }
  return { text: kept.join(""), offsets };
}

/**
 * Find quoted code in a file and say which lines it is on, or null when the file
 * does not hold it. Only whitespace may differ: indentation, line breaks and
 * spaces around punctuation. `near` picks the closest of several matches;
 * without it the first one counts.
 */
export function verifyQuote(fileText: string, quote: string, options: { near?: number } = {}): { startLine: number; endLine: number } | null {
  const wanted = squeeze(quote).text;
  if (!wanted) return null;
  const text = normaliseNewlines(fileText);
  const { text: held, offsets } = squeeze(text);
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  const lineOf = (offset: number): number => {
    let [low, high] = [0, starts.length];
    while (high - low > 1) { const middle = (low + high) >> 1; if (starts[middle]! <= offset) low = middle; else high = middle; }
    return low + 1;
  };
  let best: { startLine: number; endLine: number } | null = null;
  let distance = Infinity;
  for (let at = held.indexOf(wanted); at >= 0; at = held.indexOf(wanted, at + 1)) {
    const range = { startLine: lineOf(offsets[at]!), endLine: lineOf(offsets[at + wanted.length - 1]!) };
    if (options.near === undefined) return range;
    const away = Math.max(range.startLine - options.near, options.near - range.endLine, 0);
    if (away < distance) [best, distance] = [range, away];
    // Matches come in file order, so once past the line they only get further away.
    if (range.startLine > options.near) break;
  }
  return best;
}
