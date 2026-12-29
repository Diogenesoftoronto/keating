import type { UiAction, UiLanguagePracticeNode, UiLanguageRound, UiLanguageRoundResult } from "@keating/learner-contracts";
import { levenshtein, normalizeLanguagePracticeAnswer } from "@keating/learner-contracts";

export type LanguageCompletion = Omit<Extract<UiAction, { type: "complete-language-practice" }>, "schemaVersion" | "documentId" | "documentRevision" | "idempotencyKey">;

/**
 * Whether the round in progress holds the learner's work: tapped words, typed
 * text, a checked attempt or a recording. These live only in state until the
 * round finishes, so stale-build recovery must not reload over them.
 */
export function languageRoundHasWork(round: { selected: readonly string[]; text: string; attempts: number; recordingState: string; recordingUrl?: string }): boolean {
  return round.selected.length > 0 || round.text.trim() !== "" || round.attempts > 0 || round.recordingState !== "idle" || Boolean(round.recordingUrl);
}

/** Case and sentence punctuation are forgiving; accents and words still matter. */
export function normalizeLanguageAnswer(value: string): string {
  return normalizeLanguagePracticeAnswer(value);
}

type WordOrderRound = Extract<UiLanguageRound, { kind: "word-order" }>;

function tokenLabels(round: WordOrderRound, ids: readonly string[]): string[] {
  return ids.map((id) => round.tokens.find((token) => token.id === id)?.label ?? "");
}

/** Word order is judged by the sentence it reads as, so either copy of a word used twice will do. */
export function checkLanguageAnswer(round: UiLanguageRound, answer: string | readonly string[]): boolean {
  if (round.kind === "pronunciation") return false;
  if (round.kind === "word-order") return typeof answer !== "string" && answer.length === round.correctOrder.length
    && normalizeLanguageAnswer(tokenLabels(round, answer).join(" ")) === normalizeLanguageAnswer(languageReferenceAnswer(round));
  return typeof answer === "string" && round.acceptedAnswers.some((accepted) => normalizeLanguageAnswer(accepted) === normalizeLanguageAnswer(answer));
}

export function languageReferenceAnswer(round: UiLanguageRound): string {
  if (round.kind === "word-order") return tokenLabels(round, round.correctOrder).join(" ");
  return round.kind === "pronunciation" ? round.text : round.acceptedAnswers[0] ?? round.text;
}

/** What is off about one word of a missed answer. "later" follows the first word out of place, so nothing is said about it. */
export type LanguageWordMark = "right" | "punctuation" | "accent" | "close" | "wrong" | "extra" | "missing" | "moved" | "later";

export interface LanguageMiss {
  /** The learner's own words in order, each marked. A missing word is an empty gap: the right word is never shown. */
  words: { text: string; mark: LanguageWordMark }[];
  /** What to look at next, without giving the answer away. */
  note: string;
  /** How many of the words can stay for the next try: all of a nearly right sentence, or the run already in order. */
  kept: number;
  /** Written without spaces between words, so the marks are on single characters. */
  joined: boolean;
}

/** Scripts written without spaces between words, compared a character at a time. */
const JOINED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{M}\p{N}']/gu, "");
const unaccented = (word: string) => bare(word).normalize("NFD").replace(/[\u0300-\u036f]/gu, "");

/** The words as written, less the opening and closing marks the check forgives. */
function writtenWords(value: string, joined: boolean): string[] {
  const text = value.normalize("NFC").replace(/[‘’]/gu, "'").trim().replace(/^[¡¿]+|[.!?]+$/gu, "").trim();
  const words = joined ? Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text.replace(/\s+/gu, "")), (part) => part.segment) : text.split(/\s+/u).filter(Boolean);
  // A mark standing on its own belongs to the word before it, so leaving it out is a slip in punctuation and not a missing word.
  return words.reduce<string[]>((list, word) => list.length && !bare(word) ? [...list.slice(0, -1), list.at(-1)! + word] : [...list, word], []);
}

function compareWords(given: string, wanted: string): "right" | "punctuation" | "accent" | "close" | "wrong" {
  if (given.toLowerCase() === wanted.toLowerCase()) return "right";
  if (bare(given) === bare(wanted)) return "punctuation";
  const [mine, theirs] = [unaccented(given), unaccented(wanted)];
  if (mine === theirs) return "accent";
  // "un" for "una" is another word, not a slip, so short words are never called close.
  return theirs.length > 3 && levenshtein(mine, theirs) <= Math.max(1, Math.floor(theirs.length / 4)) ? "close" : "wrong";
}

const PAIR_COST = { right: 0, punctuation: 0.1, accent: 0.2, close: 0.4, wrong: 1 };
/** Dearer than half a wrong word, so one wrong word reads as wrong rather than as one missing and one too many. */
const GAP_COST = 0.7;

/** Lines the learner's words up against one accepted answer, so a missing word does not make every later word wrong. */
function markWords(given: string[], wanted: string[]): { words: LanguageMiss["words"]; cost: number } {
  const cost = Array.from({ length: given.length + 1 }, (_, i) => Array.from({ length: wanted.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0) * GAP_COST));
  for (let i = 1; i <= given.length; i++) for (let j = 1; j <= wanted.length; j++) {
    cost[i]![j] = Math.min(cost[i - 1]![j - 1]! + PAIR_COST[compareWords(given[i - 1]!, wanted[j - 1]!)], cost[i - 1]![j]! + GAP_COST, cost[i]![j - 1]! + GAP_COST);
  }
  const words: LanguageMiss["words"] = [];
  let i = given.length, j = wanted.length;
  while (i || j) {
    const pair = i && j ? compareWords(given[i - 1]!, wanted[j - 1]!) : undefined;
    if (pair && Math.abs(cost[i - 1]![j - 1]! + PAIR_COST[pair] - cost[i]![j]!) < 1e-9) { words.unshift({ text: given[i - 1]!, mark: pair }); i--; j--; }
    else if (i && Math.abs(cost[i - 1]![j]! + GAP_COST - cost[i]![j]!) < 1e-9) { words.unshift({ text: given[i - 1]!, mark: "extra" }); i--; }
    else { words.unshift({ text: "", mark: "missing" }); j--; }
  }
  return { words, cost: cost[given.length]![wanted.length]! };
}

const sameWords = (one: string[], other: string[]) => one.length === other.length && one.map(bare).sort().join(" ") === other.map(bare).sort().join(" ");

function missNote(words: LanguageMiss["words"], unit: string): string {
  const count = (...marks: LanguageWordMark[]) => words.filter((word) => marks.includes(word.mark)).length;
  const several = (number: number) => `${unit}${number === 1 ? "" : "s"}`;
  const [missing, extra, close, wrong, accent, punctuation] = [count("missing"), count("extra"), count("close"), count("wrong"), count("accent"), count("punctuation")];
  const slips = [accent && "accents", punctuation && "punctuation"].filter(Boolean).join(" and ");
  if (count("moved")) return `The right ${unit}s, in another order.`;
  if (!missing && !extra && !wrong) return close ? `Nearly right. Check the ${accent ? "spelling, the ending and the accents" : "spelling and the ending"} of the marked ${several(close + accent)}.`
    : `Every ${unit} is right. Check the ${slips}.`;
  // A slip never hides behind a missing word: both are marked, so both are named.
  const then = slips ? ` Then check the ${slips} of the dotted ${several(accent + punctuation)}.` : "";
  if (!extra && !close && !wrong) return `${missing === 1 ? `One ${unit} is` : `${missing} ${unit}s are`} missing.${then}`;
  if (!missing && !close && !wrong) return `${extra === 1 ? `One ${unit}` : `${extra} ${unit}s`} too many.${then}`;
  return count("right", "punctuation", "accent") ? `Look again at the marked ${several(missing + extra + close + wrong)}.` : `This round expects different ${unit}s.`;
}

/**
 * Reads a missed answer back to the learner: which of their own words hold, which do not and what kind of
 * slip it is. It never names the right word, so the next try is still theirs to recall.
 */
export function languageMiss(round: UiLanguageRound, answer: string | readonly string[]): LanguageMiss {
  if (round.kind === "word-order") {
    const given = tokenLabels(round, typeof answer === "string" ? [] : answer), wanted = tokenLabels(round, round.correctOrder);
    const slip = given.findIndex((label, index) => label !== wanted[index]);
    const kept = slip < 0 ? given.length : slip;
    return {
      words: given.map((text, index) => ({ text, mark: index < kept ? "right" : index === kept ? "moved" : "later" })),
      note: kept ? `Right as far as “${given[kept - 1]}”. The next word is out of place.` : "The sentence starts with another word.",
      kept,
      joined: false,
    };
  }
  const written = typeof answer === "string" ? answer : answer.join(" ");
  const accepted = round.kind === "pronunciation" ? [round.text] : round.acceptedAnswers;
  const joined = JOINED_SCRIPT.test(accepted[0] ?? "") && !/\s/u.test((accepted[0] ?? "").trim());
  const given = writtenWords(written, joined);
  const best = accepted.map((text) => { const wanted = writtenWords(text, joined); return { wanted, ...markWords(given, wanted) }; })
    .reduce((nearest, next) => next.cost < nearest.cost ? next : nearest);
  const words = sameWords(given, best.wanted) && best.words.some(({ mark }) => mark === "extra" || mark === "wrong")
    ? best.words.filter(({ mark }) => mark !== "missing").map(({ text, mark }) => ({ text, mark: mark === "extra" || mark === "wrong" ? "moved" as const : mark }))
    : best.words;
  const length = Math.max(given.length, best.wanted.length, 1);
  const held = words.filter(({ mark }) => mark === "right" || mark === "punctuation" || mark === "accent").length;
  const near = held / length >= 0.5 || (held + words.filter(({ mark }) => mark === "close").length) / length > 0.5;
  return { words, note: missNote(words, joined ? "character" : "word"), kept: near ? given.length : 0, joined };
}

export function languageCompletion(node: UiLanguagePracticeNode, rounds: UiLanguageRoundResult[], totalMs: number): LanguageCompletion {
  return {
    type: "complete-language-practice",
    nodeId: node.id,
    rounds,
    correct: rounds.filter((round) => round.outcome === "correct").length,
    objectiveTotal: node.rounds.filter((round) => round.kind !== "pronunciation").length,
    pronunciationPracticed: rounds.filter((round) => round.outcome === "practiced").length,
    totalMs: Math.max(0, Math.round(totalMs)),
  };
}
