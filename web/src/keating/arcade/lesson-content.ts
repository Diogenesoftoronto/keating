import type { RecessQuestion, RecessQuestionKind } from "../../components/recess/types";
import { isPlainText, type Flashcard, type FlashcardDeck } from "../flashcard-types";
import type { HabitLesson } from "../habits/lesson";
import { analyzeRecessLesson, recessPlainText } from "../habits/recess-lesson";
import { codeFaults } from "./code-faults";
import { gameItemId, type GameChoice, type GameClaim, type GameContent, type GameItem, type GamePair, type GameSkill } from "./content";

/* A chat becomes game content through the same local analysis Recess flies on, so the arcade never asks
 * a model for anything and a lesson that can be flown can be played. A deck becomes pairs. */

/** What answering each kind of Recess question exercises. */
export const SKILL_BY_KIND: Record<RecessQuestionKind, GameSkill> = {
  cloze: "recall", name: "recall", formula: "recall", meaning: "recall",
  order: "ordering",
  swap: "discrimination", correction: "discrimination", truefalse: "discrimination", oddone: "discrimination", compare: "discrimination",
  apply: "transfer", example: "transfer", why: "transfer",
};

/**
 * A Recess question as a choice item. A picture question is left out, because no arcade board shows the
 * picture it needs; so is true-or-false, whose statement comes through as a claim with its correction.
 */
export function choiceFromQuestion(question: RecessQuestion): GameChoice | null {
  if (question.image || question.kind === "truefalse" || question.a.length < 2) return null;
  const [answer, ...distractors] = question.a;
  return {
    type: "choice", id: question.id ?? gameItemId("rq", question.kind ?? "", question.q, answer),
    skill: question.kind ? SKILL_BY_KIND[question.kind] : "recall", prompt: question.q, answer, distractors,
    ...(question.kind ? { kind: question.kind } : {}), ...(question.source ? { source: { ...question.source } } : {}),
  };
}

/** How a pair reads as one printed line: "Stroma: the fluid around the thylakoids". */
const pairLine = (cue: string, answer: string) => /[?:.!]$/.test(cue) ? `${cue} ${answer}` : `${cue}: ${answer}`;

/**
 * True and false statements from pairs: each cue with its own answer, and with answers that belong to other
 * cues. The wrong answers nearest in length come first, so a mismatch cannot be spotted by its shape.
 */
export function claimsFromPairs(pairs: readonly GamePair[]): GameClaim[] {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  return pairs.flatMap(pair => {
    const others = pairs.filter(other => !same(other.answer, pair.answer) && !same(other.cue, pair.cue)).map(other => other.answer);
    const falsehoods = [...new Set(others)].sort((a, b) => Math.abs(a.length - pair.answer.length) - Math.abs(b.length - pair.answer.length))
      .slice(0, 2).map(answer => pairLine(pair.cue, answer));
    return falsehoods.length ? [{
      type: "claim" as const, id: `${pair.id}:line`, skill: "discrimination" as const, truth: pairLine(pair.cue, pair.answer), falsehoods,
      ...(pair.source ? { source: pair.source } : {}),
    }] : [];
  });
}

const sequencePrompt = (intro: string | undefined) => {
  const lead = intro?.trim().replace(/[:.]+$/, "") ?? "";
  return lead && lead.length <= 70 && !/\?$/.test(lead) ? lead : "Keating’s steps";
};

/**
 * Everything in a chat that a game can be played on. `questions` adds ones the local analysis did not
 * write, such as the model's, to the choices. Null when the chat has taught nothing playable yet.
 */
export function gameContentFromLesson(lesson: HabitLesson, options: { questions?: readonly RecessQuestion[] } = {}): GameContent | null {
  const analysis = analyzeRecessLesson(lesson);
  if (!analysis) return null;
  const items: GameItem[] = [];
  const seen = new Set<string>();
  const add = (item: GameItem | null) => {
    if (!item || seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  };
  for (const sequence of analysis.sequences) {
    add({
      type: "sequence", id: gameItemId("seq", ...sequence.steps), skill: "ordering", prompt: sequencePrompt(sequence.intro),
      steps: sequence.steps, ...(sequence.source ? { source: sequence.source } : {}),
    });
  }
  for (const claim of analysis.claims) {
    add({
      type: "claim", id: gameItemId("claim", claim.truth), skill: "discrimination", truth: claim.truth, falsehoods: claim.lies,
      ...(claim.source ? { source: claim.source } : {}),
    });
  }
  for (const { code, source } of analysis.code) for (const fault of codeFaults(code, source)) add(fault);
  const pairs = analysis.meanings.map((item): GamePair => ({
    type: "pair", id: gameItemId("mean", item.word), skill: "recall", cue: item.word, answer: item.meaning, ...(item.source ? { source: item.source } : {}),
  }));
  for (const item of [...pairs, ...claimsFromPairs(pairs)]) add(item);
  for (const question of [...analysis.candidates, ...(options.questions ?? [])]) add(choiceFromQuestion(question));
  if (!items.length) return null;
  const title = analysis.pack.title;
  return { id: gameItemId("chat", ...items.map(item => item.id)), title, topic: analysis.topic ?? (recessPlainText(title) || "Lesson"), origin: "chat", items };
}

const CARD_CUE_MAX = 160, CARD_ANSWER_MAX = 90, DECK_CARDS = 24;
/** Boards show Markdown, so a card with HTML in it, or an imported one whose own marks would be read as formatting, stays in its deck. */
const showsAsWritten = (card: Flashcard) => [card.front, card.back].every(text =>
  !/<[a-z!/][^>]*>/i.test(text) && !(isPlainText(card) && /[*_`~$]|^\s*(?:[#>+-]|\d+[.)])\s/m.test(text)));

/** Cards that are due, soonest first, then the rest. A card too long to read on a playing card is left to the deck's own review. */
export function gameContentFromDeck(deck: FlashcardDeck, now: number): GameContent | null {
  const pairs = [...deck.cards]
    .filter(card => card.front.trim() && card.back.trim() && showsAsWritten(card)
      && card.front.length <= CARD_CUE_MAX && card.back.length <= CARD_ANSWER_MAX)
    .sort((a, b) => Number(a.srs.dueAt > now) - Number(b.srs.dueAt > now) || a.srs.dueAt - b.srs.dueAt)
    .slice(0, DECK_CARDS)
    .map((card): GamePair => ({ type: "pair", id: `card:${deck.id}:${card.id}`, skill: "recall", cue: card.front.trim(), answer: card.back.trim() }));
  return pairs.length ? { id: `deck:${deck.id}`, title: deck.title, topic: deck.topic, origin: "deck", items: [...pairs, ...claimsFromPairs(pairs)] } : null;
}

export function dueCardCount(decks: readonly FlashcardDeck[], now: number): number {
  return decks.reduce((sum, deck) => sum + deck.cards.filter(card => card.srs.dueAt <= now).length, 0);
}
