import type { RecessQuestionKind } from "../../components/recess/types";
import { gameItemsOf, statementKey, textKey, type GameContent, type GameSkill, type GameSource } from "./content";
import { GAP, lineGap } from "./marks";
import { randomInt, roundRng, shuffled } from "./rng";
import {
  adaptDifficulty, answerPoints, plainLength, startDifficulty,
  type Difficulty, type GameCheck, type GameHud, type GameSummary, type RoundPip,
} from "./session";

/* Bookmoth: a moth is eating the words out of the lesson. Each bite it takes is a line with a hole in it,
 * and lands after a few turns; the learner's hand holds slips with words on them. Putting the right slip
 * back closes the hole and shakes dust off the moth, more when the learner said they were sure; a wrong
 * one spends the turn. There is no clock: the pressure is which hole to mend first and how sure to be.
 * Named for the moth in the Old English riddle, who ate words and was none the wiser.
 * These are the rules only: nothing is drawn here. */

export const MOTH_PAGES = 8;
export const MOTH_CHARGE = 5;
/** Right answers in a row that daze the moth: its next turn is lost. */
export const DAZE_STREAK = 3;
export type MothTool = "lamp" | "smoke" | "tape";
/** What each tool costs in sparks, which right answers earn. */
export const TOOL_COST: Record<MothTool, number> = { lamp: 2, smoke: 2, tape: 3 };
const TAPE_PAGES = 2;
const CUE_LIMIT = 190, ANSWER_LIMIT = 72;
/** By level: slips in the hand, spare turns before a new bite lands, and bites at once as the moth gets hungrier. */
const HAND = [0, 4, 5, 5, 6, 6];
const SLACK = [0, 2, 1, 1, 0, 0];
/** At the top level some bites come too quickly to be mended in turn; smoke is for those. */
const QUICK_BITE = 0.3;
const BITES = [[], [1, 1, 2], [1, 2, 2], [2, 2, 3], [2, 3, 3], [2, 3, 3]];

export interface MothCard {
  itemId: string;
  skill: GameSkill;
  kind?: RecessQuestionKind;
  source?: GameSource;
  format?: "markdown" | "code";
  /** A question, a meaning, or a line with `____` where its words were. */
  cue: string;
  answer: string;
  /** The answer as its slip has it, when that is not how the line prints it. */
  slip?: string;
  /** Slips that look as if they might fit. */
  decoys: readonly string[];
  /** Pages it is worth, 1 to 3: recalling a word is less than using an idea somewhere new. */
  weight: number;
}

export interface Slip {
  key: number;
  text: string;
  format?: "markdown" | "code";
}

export interface Bite {
  key: number;
  card: MothCard;
  /** Pages lost when it lands, and dust shaken off when it is mended. */
  size: number;
  /** Turns until it lands. */
  lands: number;
  /** Texts already tried on it. */
  tried: readonly string[];
  /** Its answer was missed earlier in the session. */
  again: boolean;
}

export type MothEvent =
  | { type: "start" }
  | { type: "bite"; key: number }
  | { type: "sure"; on: boolean }
  | { type: "mend"; bite: Bite; slip: Slip; dust: number; combo: number; points: number; sure: boolean }
  | { type: "chew"; bite: number; slip: Slip; sure: boolean }
  | { type: "land"; bite: Bite; pages: number }
  | { type: "daze" }
  | { type: "mood"; mood: number }
  | { type: "tool"; tool: MothTool; slips: readonly number[] }
  | { type: "warning" }
  | { type: "won" }
  | { type: "lost" };

export interface BookmothState {
  content: GameContent;
  seed: number;
  cards: readonly MothCard[];
  /** Cards still to be bitten, by place in `cards`. */
  queue: readonly { card: number; again: boolean }[];
  bites: readonly Bite[];
  /** A slip keeps its place while it is held, so the keys that pick it stay put. */
  hand: readonly Slip[];
  nextKey: number;
  phase: "play" | "done";
  pages: number;
  dust: number;
  maxDust: number;
  /** 0 nibbling, 1 hungry, 2 frantic. */
  mood: number;
  sparks: number;
  /** The next slip is played for double, and costs a page if it is wrong. */
  sure: boolean;
  sureCalls: number;
  sureRight: number;
  /** Words that landed: the moth wears them on its wings. */
  eaten: readonly string[];
  turn: number;
  score: number;
  combo: number;
  bestCombo: number;
  difficulty: Difficulty;
  checks: readonly GameCheck[];
  won: boolean;
  /** What the last action caused, for sound and effects. */
  events: readonly MothEvent[];
}

const WEIGHT: Record<GameSkill, number> = { recall: 1, ordering: 2, discrimination: 2, transfer: 3 };
/** "Which was not listed" and "which did Keating say" have no answer that stands on a slip of its own; orderings belong to Trace. */
const NOT_CARDS: readonly (RecessQuestionKind | undefined)[] = ["oddone", "swap", "order", "truefalse"];
const BLANK = /_{3,}/;

/**
 * A slip as it lies in the hand. A capital from the start of a line, or the bold of the lesson, would say which
 * hole it came out of. The capital goes when the lesson also has the word without one, or has it nowhere at all
 * and the answer beside it lost its own. A name keeps its capital.
 */
function slipForm(text: string, opens: boolean, lesson: string, lone = false): string {
  const bare = text.replace(/^\*\*([^*]+)\*\*$/, "$1"), small = bare.replace(/^\p{Lu}(?=\p{Ll}|\s)/u, letter => letter.toLowerCase());
  if (!opens || small === bare) return bare;
  const has = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])${/^[\p{L}\p{N}'’-]+/u.exec(words)![0]}(?![\\p{L}\\p{N}])`, "u").test(lesson);
  return has(small) || (lone && !has(bare)) ? small : bare;
}

/** Everything in the content that can be bitten: questions, pairs, and claims that turn on one word. */
export function mothCards(content: GameContent): MothCard[] {
  const cards: MothCard[] = [];
  const seen: string[] = [];
  const lesson = content.items.flatMap(item => item.type === "choice" ? [item.prompt, item.answer] : item.type === "claim" ? [item.truth] : item.type === "sequence" ? item.steps : []).join("\n");
  const add = (card: MothCard) => {
    const whole = statementKey(card.cue.replace(BLANK, () => card.answer) + (BLANK.test(card.cue) ? "" : ` ${card.answer}`));
    if (plainLength(card.cue) > CUE_LIMIT || plainLength(card.answer) > ANSWER_LIMIT || !textKey(card.answer)) return;
    if (seen.some(other => other.includes(whole) || whole.includes(other))) return;
    seen.push(whole);
    const answer = textKey(card.answer), code = card.format === "code", opens = /^[*_“"]*_{3,}/.test(card.cue);
    const slip = code ? card.answer : slipForm(card.answer, opens, lesson);
    cards.push({
      ...card, ...(slip === card.answer ? {} : { slip }),
      decoys: [...new Set(card.decoys.map(decoy => code ? decoy : slipForm(decoy, opens, lesson, slip[0] === slip[0].toLowerCase())))].filter(decoy => plainLength(decoy) <= ANSWER_LIMIT && textKey(decoy) !== answer),
    });
  };
  const from = ({ id, skill, source }: { id: string; skill: GameSkill; source?: GameSource }) => ({ itemId: id, skill, weight: WEIGHT[skill], ...(source ? { source } : {}) });
  for (const choice of gameItemsOf(content, "choice")) {
    if (NOT_CARDS.includes(choice.kind)) continue;
    const blanks = choice.prompt.split(BLANK).length - 1;
    if (blanks > 1) continue;
    const cue = blanks ? choice.prompt.replace(/^\s*Fill in:\s*/i, "").replace(/^“([\s\S]*)”$/, "$1").replace(BLANK, GAP) : choice.prompt;
    add({ ...from(choice), cue, answer: choice.answer, decoys: choice.distractors, ...(choice.kind ? { kind: choice.kind } : {}), ...(choice.format ? { format: choice.format } : {}) });
  }
  const pairs = gameItemsOf(content, "pair"), asked = [...seen];
  for (const pair of pairs) {
    // "What does *hola* mean?" has already asked it, and once is one piece of evidence.
    if (asked.some(other => [pair.cue, pair.answer].every(side => ` ${other.replace(/[?!¿¡]/g, " ")} `.includes(` ${textKey(side)} `)))) continue;
    // The slip carries the shorter side, so a term is played on its meaning. Two short sides keep their own direction.
    const turned = plainLength(pair.answer) > 30 && plainLength(pair.answer) > plainLength(pair.cue);
    add({ ...from(pair), kind: "meaning", cue: turned ? pair.answer : pair.cue, answer: turned ? pair.cue : pair.answer, decoys: [] });
  }
  const paired = new Set(pairs.map(pair => `${pair.id}:line`));
  for (const claim of gameItemsOf(content, "claim")) {
    if (paired.has(claim.id) || claim.format === "code") continue;
    const gaps = claim.falsehoods.map(falsehood => lineGap(falsehood, claim.truth)).filter(gap => gap !== null);
    const [first] = gaps;
    // "It would take another study: …" is sorted under its first words, which fit half the lines in the paper.
    if (!first || first.answer.split(/\s+/).length > 5 || first.line.startsWith(`${GAP}:`)) continue;
    add({ ...from(claim), kind: "cloze", cue: first.line, answer: first.answer, decoys: gaps.filter(gap => gap.line === first.line).map(gap => gap.wrong) });
  }
  return cards;
}

/** Five cards, with enough different answers to fill a hand. */
export function bookmothReady(content: GameContent): boolean {
  const cards = mothCards(content);
  return cards.length >= 5 && new Set(cards.map(card => textKey(card.answer))).size >= 4;
}

export function createBookmoth(content: GameContent, options: { seed: number; level?: number }): BookmothState {
  const cards = mothCards(content);
  if (!bookmothReady(content)) throw new Error("Bookmoth needs five cards to play.");
  const queue = shuffled(cards.map((_, card) => ({ card, again: false })), roundRng(options.seed, -1));
  // Sized so that a session of right answers lasts about as many turns as the lesson has cards, up to a dozen.
  const turns = Math.max(8, Math.min(12, cards.length));
  const weight = cards.reduce((sum, card) => sum + card.weight, 0) / cards.length;
  const dust = Math.round(turns * weight * 1.3);
  const state: BookmothState = {
    content, seed: options.seed, cards, queue, bites: [], hand: [], nextKey: 0, phase: "play", pages: MOTH_PAGES, dust, maxDust: dust, mood: 0, sparks: 0,
    sure: false, sureCalls: 0, sureRight: 0, eaten: [], turn: 1, score: 0, combo: 0, bestCombo: 0, difficulty: startDifficulty(options.level), checks: [],
    won: false, events: [{ type: "start" }],
  };
  return refill(arrive(state));
}

const mood = (state: Pick<BookmothState, "dust" | "maxDust">) => state.dust > state.maxDust * 2 / 3 ? 0 : state.dust > state.maxDust / 3 ? 1 : 2;

/** New bites, up to as many as the level and the moth's hunger allow. */
function arrive(state: BookmothState): BookmothState {
  const events = [...state.events];
  const bites = [...state.bites];
  let { nextKey, queue } = state;
  const { level } = state.difficulty;
  while (bites.length < BITES[level][state.mood]) {
    const rng = roundRng(state.seed, 1000 + nextKey);
    if (queue.length < HAND[level]) queue = [...queue, ...restock(state, bites, queue)];
    // Two holes with the same answer at once would let one slip explain the other.
    const at = Math.max(0, queue.findIndex(entry => !bites.some(bite => textKey(bite.card.answer) === textKey(state.cards[entry.card].answer))));
    const entry = queue[at], card = state.cards[entry.card];
    queue = queue.filter((_, index) => index !== at);
    const count = bites.length + 1, luck = rng();
    // Mending one hole a turn, the latest must leave time for the ones before it.
    const lands = level === 5 && count > 1 && luck < QUICK_BITE ? count - 1 : count + SLACK[level] + (luck > 0.7 ? 1 : 0);
    bites.push({ key: nextKey, card, size: Math.min(3, card.weight + (state.mood === 2 ? 1 : 0)), lands, tried: [], again: entry.again });
    events.push({ type: "bite", key: nextKey });
    nextKey++;
  }
  return { ...state, bites, queue, nextKey, events };
}

/** Every card not on the table or in the queue, dealt again; what was missed comes first. */
function restock(state: BookmothState, bites: readonly Bite[], queue: BookmothState["queue"]): BookmothState["queue"] {
  const held = new Set([...queue.map(entry => entry.card), ...bites.map(bite => state.cards.indexOf(bite.card))]);
  const missed = new Set(state.checks.filter(check => !check.ok).map(check => check.itemId));
  const rest = shuffled(state.cards.map((_, card) => card).filter(card => !held.has(card)), roundRng(state.seed, 2000 + state.nextKey));
  const again = (card: number) => missed.has(state.cards[card].itemId);
  const dealt = [...rest.filter(again), ...rest.filter(card => !again(card))];
  return (dealt.length ? dealt : state.cards.map((_, card) => card)).map(card => ({ card, again: again(card) }));
}

/**
 * Fills the hand. It always holds the answer to every open hole and, room allowing, to the next ones, so a
 * slip that has just arrived says nothing about the hole that has just opened.
 */
function refill(state: BookmothState): BookmothState {
  let { nextKey } = state;
  const rng = roundRng(state.seed, 3000 + nextKey);
  const hand: (Slip | null)[] = [...state.hand];
  while (hand.length < HAND[state.difficulty.level]) hand.push(null);
  const open = state.bites.map(bite => bite.card), coming = state.queue.slice(0, 2).map(entry => state.cards[entry.card]);
  const wanted = new Set([...open, ...coming].map(card => textKey(card.answer)));
  const put = (text: string, format: Slip["format"], need: "must" | "want" | "fill") => {
    if (hand.some(slip => slip !== null && textKey(slip.text) === textKey(text))) return;
    let place = hand.indexOf(null);
    if (place < 0 && need !== "fill") {
      // The longest-held slip that nothing wants gives up its place.
      const spare = hand.filter((slip): slip is Slip => slip !== null && !wanted.has(textKey(slip.text))).sort((a, b) => a.key - b.key)[0];
      place = spare ? hand.indexOf(spare) : need === "must" ? hand.push(null) - 1 : -1;
    }
    if (place >= 0) hand[place] = { key: nextKey++, text, ...(format ? { format } : {}) };
  };
  const slipOf = (card: MothCard) => card.slip ?? card.answer;
  for (const card of open) put(slipOf(card), card.format, "must");
  for (const card of coming) put(slipOf(card), card.format, "want");
  for (const { text, format } of shuffled(open.flatMap(card => card.decoys.map(text => ({ text, format: card.format }))), rng)) put(text, format, "fill");
  for (const card of shuffled(state.cards, rng)) put(slipOf(card), card.format, "fill");
  const held = hand.filter((slip): slip is Slip => slip !== null);
  // The opening hand is dealt in order of need, so it is shuffled before it is seen.
  return { ...state, hand: state.hand.length ? held : shuffled(held, rng), nextKey };
}

/** How the learner's record reads for one card: the first slip played on it is the one that counts. */
function withCheck(state: BookmothState, card: MothCard, picked: string | null, ok: boolean): readonly GameCheck[] {
  const old = state.checks.find(check => check.itemId === card.itemId);
  const check: GameCheck = {
    itemId: card.itemId, skill: card.skill, ...(card.kind ? { kind: card.kind } : {}), prompt: card.cue, right: card.answer, picked, ok, credit: ok ? 1 : 0,
    ...(card.source ? { source: card.source } : {}), ...(card.format ? { format: card.format } : {}),
  };
  if (!old) return [...state.checks, check];
  return ok || !old.ok ? state.checks : state.checks.map(item => item === old ? { ...check, credit: 0.5 } : item);
}

/** The learner says they are sure of the next slip, or takes it back. */
export function mothSure(state: BookmothState): BookmothState {
  return state.phase === "play" ? { ...state, sure: !state.sure, events: [{ type: "sure", on: !state.sure }] } : state;
}

/** The learner put a slip into a hole. Either way it is the moth's turn next. */
export function mothPlay(state: BookmothState, slipKey: number, biteKey: number): BookmothState {
  const slip = state.hand.find(item => item.key === slipKey), bite = state.bites.find(item => item.key === biteKey);
  if (state.phase !== "play" || !slip || !bite || bite.tried.includes(textKey(slip.text))) return state;
  const right = textKey(slip.text) === textKey(bite.card.answer);
  const first = bite.tried.length === 0;
  const base: BookmothState = {
    ...state, turn: state.turn + 1, sure: false, sureCalls: state.sureCalls + (state.sure ? 1 : 0), sureRight: state.sureRight + (state.sure && right ? 1 : 0),
    checks: first ? withCheck(state, bite.card, slip.text, right) : state.checks, difficulty: first ? adaptDifficulty(state.difficulty, right) : state.difficulty,
  };
  if (!right) {
    // The wrong word only feeds it: this hole is a turn nearer than the others.
    const chewed: Bite = { ...bite, tried: [...bite.tried, textKey(slip.text)], lands: bite.lands - 1 };
    return mothTurn({
      ...base, combo: 0, pages: state.pages - (state.sure ? 1 : 0), bites: state.bites.map(item => item === bite ? chewed : item),
      events: [{ type: "chew", bite: biteKey, slip, sure: state.sure }],
    });
  }
  const combo = first ? state.combo + 1 : 0;
  const dust = Math.min(state.dust, bite.size * (state.sure ? 2 : 1));
  const points = Math.round(answerPoints({ combo: Math.max(1, combo), level: state.difficulty.level, quickness: state.sure ? 1 : 0 }) * (first ? 1 + (bite.size - 1) * 0.25 : 0.25));
  const next: BookmothState = {
    ...base, combo, bestCombo: Math.max(state.bestCombo, combo), score: state.score + points, dust: state.dust - dust, sparks: Math.min(MOTH_CHARGE, state.sparks + 1),
    bites: state.bites.filter(item => item !== bite), hand: state.hand.filter(item => item !== slip),
    events: [{ type: "mend", bite, slip, dust, combo, points, sure: state.sure }],
  };
  if (next.dust <= 0) return { ...next, phase: "done", won: true, events: [...next.events, { type: "won" }] };
  if (combo > 0 && combo % DAZE_STREAK === 0) return settle({ ...next, events: [...next.events, { type: "daze" }] });
  return mothTurn(next);
}

/** Every hole left open is one turn nearer; the ones that arrive are eaten, words and all. */
function mothTurn(state: BookmothState): BookmothState {
  const events = [...state.events];
  let { pages, checks, difficulty, queue, eaten, combo } = state;
  const bites: Bite[] = [];
  for (const bite of state.bites) {
    if (bite.lands > 1) { bites.push({ ...bite, lands: bite.lands - 1 }); continue; }
    pages -= bite.size;
    combo = 0;
    if (!bite.tried.length) {
      checks = withCheck({ ...state, checks }, bite.card, null, false);
      difficulty = adaptDifficulty(difficulty, false);
    }
    eaten = [...eaten, bite.card.answer];
    // It comes back after a few others have been through.
    queue = [...queue.slice(0, 3), { card: state.cards.indexOf(bite.card), again: true }, ...queue.slice(3)];
    events.push({ type: "land", bite, pages: Math.max(0, pages) });
  }
  const next = { ...state, pages: Math.max(0, pages), checks, difficulty, queue, eaten, combo, bites, events };
  if (next.pages <= 0) return { ...next, phase: "done", events: [...events, { type: "lost" }] };
  return settle(next);
}

/** The table before the learner's next turn: the moth's mood, its new bites, and a full hand. */
function settle(state: BookmothState): BookmothState {
  const now = Math.max(state.mood, mood(state));
  const events = [...state.events, ...(now > state.mood ? [{ type: "mood", mood: now } as const] : [])];
  const next = refill(arrive({ ...state, mood: now, events }));
  const due = next.bites.filter(bite => bite.lands === 1).reduce((sum, bite) => sum + bite.size, 0);
  return due >= next.pages ? { ...next, events: [...next.events, { type: "warning" }] } : next;
}

/** Slips in the hand that fill none of the holes. */
const idle = (state: BookmothState) => state.hand.filter(slip => !state.bites.some(bite => textKey(bite.card.answer) === textKey(slip.text)));

export function toolReady(state: BookmothState, tool: MothTool): boolean {
  if (state.phase !== "play" || state.sparks < TOOL_COST[tool]) return false;
  if (tool === "tape") return state.pages < MOTH_PAGES;
  return tool === "smoke" || idle(state).length > 0;
}

/**
 * Sparks spent on a tool, which does not use up the turn. The lamp burns two slips that fit none of the
 * holes, smoke holds every hole a turn longer, and tape mends two pages.
 */
export function mothTool(state: BookmothState, tool: MothTool): BookmothState {
  if (!toolReady(state, tool)) return state;
  const next = { ...state, sparks: state.sparks - TOOL_COST[tool] };
  if (tool === "tape") return { ...next, pages: Math.min(MOTH_PAGES, state.pages + TAPE_PAGES), events: [{ type: "tool", tool, slips: [] }] };
  if (tool === "smoke") return { ...next, bites: state.bites.map(bite => ({ ...bite, lands: bite.lands + 1 })), events: [{ type: "tool", tool, slips: [] }] };
  const burnt = shuffled(idle(state), roundRng(state.seed, 4000 + state.nextKey + state.turn)).slice(0, 2);
  return { ...next, hand: state.hand.filter(slip => !burnt.includes(slip)), events: [{ type: "tool", tool, slips: burnt.map(slip => slip.key) }] };
}

export function bookmothHud(state: BookmothState): GameHud {
  const third = state.maxDust / 3;
  return {
    score: state.score, combo: state.combo, lives: state.pages, maxLives: MOTH_PAGES, round: state.mood + 1, rounds: 3, level: state.difficulty.level,
    urgent: state.bites.some(bite => bite.lands === 1),
    pips: [2, 1, 0].map((floor, index): RoundPip => state.dust <= Math.round(third * floor) ? "won" : index === state.mood ? "now" : "next"),
  };
}

/**
 * The record of the session. The rules keep no clock, so the board says how long it took. `quit` is for a
 * learner who left before it was decided.
 */
export function bookmothSummary(state: BookmothState, durationMs: number, quit = false): GameSummary {
  const mended = state.checks.filter(check => check.ok).length;
  return {
    game: "bookmoth", contentId: state.content.id, topic: state.content.topic, seed: state.seed, won: state.phase === "done" && state.won,
    quit: quit && state.phase !== "done", score: state.score, bestCombo: state.bestCombo, level: state.difficulty.level,
    durationMs: Math.round(durationMs), checks: state.checks,
    notes: [
      `${mended} of ${state.checks.length} mended first time`,
      ...(state.sureCalls ? [`sure ${state.sureCalls} ${state.sureCalls === 1 ? "time" : "times"}, right ${state.sureRight}`] : []),
    ],
  };
}
