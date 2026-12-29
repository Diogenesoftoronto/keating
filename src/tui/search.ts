import type { TranscriptEntry } from "./view-model.js";

export interface SearchOption {
  label: string;
  description?: string;
  value?: string;
}
export type Ranked<T> = T & { score: number };
export type RankedSearchOption = Ranked<SearchOption>;

export interface TranscriptSearchResult {
  entry: TranscriptEntry;
  index: number;
  score: number;
  /** A short line that explains why the entry matched. */
  excerpt: string;
}

/** Below any label that contains the query, above any that merely has its letters in order. */
const DESCRIPTION_SCORE = 300;

function tokens(query: string): string[] {
  return query.toLowerCase().trim().split(/\s+/).filter(Boolean).slice(0, 12);
}

/** What to look for in a text, best first: the query as one phrase, then each of its words. */
export function searchPhrases(query: string): string[] {
  const words = tokens(query);
  return words.length > 1 ? [words.join(" "), ...words] : words;
}

/** A small subsequence scorer suitable for command palettes and selectors. */
export function searchScore(value: string, query: string): number {
  const candidate = value.toLowerCase();
  const needle = query.toLowerCase().trim();
  if (!needle) return 0;
  if (candidate === needle) return 1_000;
  if (candidate.startsWith(needle)) return 800 - candidate.length;
  if (candidate.includes(needle)) return 600 - candidate.indexOf(needle);
  let cursor = 0;
  let score = 0;
  for (const character of needle) {
    const index = candidate.indexOf(character, cursor);
    if (index === -1) return -1;
    score += index === cursor ? 12 : 2;
    cursor = index + 1;
  }
  return score;
}

/**
 * Filter an option list while retaining stable, keyboard-friendly ordering.
 * Scattered letters are enough to find a label; a description has to contain
 * what was typed, or nearly every sentence would match.
 */
export function filterSearchOptions(
  options: readonly SearchOption[],
  query: string,
  limit = options.length,
): RankedSearchOption[] {
  const needle = query.trim();
  return options
    .map((option, index) => {
      const labelScore = searchScore(option.label, needle);
      const descriptionScore = option.description?.toLowerCase().includes(needle.toLowerCase()) ? DESCRIPTION_SCORE : -1;
      const score = !needle ? 0 : Math.max(labelScore, descriptionScore);
      return { ...option, score, index };
    })
    .filter((option) => !needle || option.score >= 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, Math.max(0, limit))
    .map(({ index: _index, ...option }) => option);
}

/** Characters of an excerpt that a results list can be counted on to show. */
const EXCERPT_LINE = 56;

/** The words around the first place the query occurs in `body`. */
function excerpt(body: string, phrase: string, queryTokens: readonly string[]): string {
  const compact = body.replace(/\s+/g, " ").trim();
  const lower = compact.toLowerCase();
  const places = [phrase, ...queryTokens].map((text) => lower.indexOf(text));
  const at = places[0]! >= 0 ? places[0]! : Math.min(...places.map((place) => (place < 0 ? Infinity : place)));
  // Close enough to the front, the opening words are the better context.
  if (at === Infinity || at <= 30 || compact.length <= EXCERPT_LINE) return compact.slice(0, 140);
  // Near the end little follows the match, so more of what comes before it fills the line.
  const start = compact.indexOf(" ", Math.min(at - 24, compact.length - EXCERPT_LINE)) + 1;
  return `…${compact.slice(start > 0 && start <= at ? start : at, at + 120)}`;
}

/**
 * Entries that contain every word of the query, with the part that shows it.
 * Those that hold it as one phrase come first; otherwise the order is the
 * conversation's own.
 */
export function searchTranscript(
  entries: readonly TranscriptEntry[],
  query: string,
  limit = 25,
): TranscriptSearchResult[] {
  const queryTokens = tokens(query);
  const phrase = queryTokens.join(" ");
  if (!phrase) return [];
  return entries
    .map((entry, index) => {
      const haystack = `${entry.title}\n${entry.body}`.toLowerCase().replace(/\s+/g, " ");
      const score = haystack.includes(phrase) ? 2 : queryTokens.every((token) => haystack.includes(token)) ? 1 : 0;
      return { entry, index, score };
    })
    .filter((result) => result.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, Math.max(0, limit))
    .map((result) => ({ ...result, excerpt: excerpt(result.entry.body, phrase, queryTokens) }));
}
