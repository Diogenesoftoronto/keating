import type { HabitsCommand } from "../habits/contracts";
import type { FlashcardDeck, SrsRating } from "../flashcard-types";
import { initialSrsState } from "../srs";
import type { KeatingStorage } from "../storage";
import { quoted, type GameContent, type GameItem } from "./content";
import { GAP, lineGap } from "./marks";
import { summaryAccuracy, summaryAnswers, summaryMisses, type GameCheck, type GameSummary } from "./session";

/* How a finished game reaches the learner's one record. A chat or repository session writes question
 * checks, as a quiz does; a deck session reviews its cards, as flashcard recall does. Either way the run
 * itself goes to the habits engine as a Recess run would. A demo teaches nothing about the learner's own
 * lessons, so it writes nothing. */

type RunEnd = Extract<HabitsCommand, { type: "runEnd" }>;
/** What a game has to say for its answers to be recorded, whichever game it was. */
type Played = Pick<GameSummary, "topic" | "checks">;
type PlayedOn = Pick<GameContent, "id" | "origin" | "items">;

/** Fewer answers than this is not a session, so it earns nothing. */
const REWARD_ANSWERS = 4;

/** What a run gives the companion: a cog for finishing, one more for winning, sparks for accuracy. */
export function runReward(summary: GameSummary): RunEnd["result"]["care"] {
  if (summary.quit || summaryAnswers(summary).of < REWARD_ANSWERS) return { used: 0, cogs: 0, sparks: 0 };
  const accuracy = summaryAccuracy(summary);
  return { used: 0, cogs: summary.won ? 2 : 1, sparks: accuracy >= 0.85 ? 2 : accuracy >= 0.6 ? 1 : 0 };
}

export interface CheckRow { id: string; topic: string; question: string; answer: string; score: number; grading: "auto"; sessionId?: string }

/**
 * One question check for each statement, circuit or card, scored on the first try. The id names the lesson,
 * the item and the day, so an idea met in three games in an afternoon is one piece of evidence and not three.
 */
export function checkRows(summary: Played, content: PlayedOn, context: { sessionId?: string; day: string }): CheckRow[] {
  if (content.origin !== "chat" && content.origin !== "repository") return [];
  return summary.checks.map(check => ({
    id: `arcade:${context.sessionId ?? content.id}:${check.itemId}:${context.day}`, topic: summary.topic, question: check.prompt,
    answer: check.picked ?? "Ran out of time", score: check.credit, grading: "auto", ...(context.sessionId ? { sessionId: context.sessionId } : {}),
  }));
}

export interface CardRating { deckId: string; cardId: string; rating: SrsRating }

/**
 * Deck cards to review. Missing one is a lapse whenever it happens. Getting one right moves it on only when
 * it was due and the game asked for the answer itself: spotting a mismatch is easier than recalling.
 */
export function cardRatings(summary: Played, content: PlayedOn, isDue: (deckId: string, cardId: string) => boolean): CardRating[] {
  if (content.origin !== "deck") return [];
  const rated = new Map<string, CardRating>();
  for (const check of summary.checks) {
    const [, deckId, cardId] = /^card:([^:]+):([^:]+)/.exec(check.itemId) ?? [];
    if (!deckId || !cardId) continue;
    const missed = check.credit < 1;
    if (!missed && (check.skill !== "recall" || !isDue(deckId, cardId))) continue;
    const key = `${deckId}:${cardId}`;
    if (missed || !rated.has(key)) rated.set(key, { deckId, cardId, rating: missed ? 0 : 2 });
  }
  return [...rated.values()];
}

type RecordStore = Pick<KeatingStorage, "getQuestionChecks" | "recordQuestionCheck" | "getDecks" | "reviewDeckCard">;

/** Writes a session to the learner record. Returns how many entries it added. */
export async function saveGame(store: RecordStore, summary: Played, content: PlayedOn, context: { sessionId?: string; now: number }): Promise<number> {
  const { now } = context;
  let written = 0;
  const rows = checkRows(summary, content, { sessionId: context.sessionId, day: new Date(now).toISOString().slice(0, 10) });
  if (rows.length) {
    // The first look of the day is the evidence; playing again to fix a miss does not rewrite it.
    const known = new Set((await store.getQuestionChecks(summary.topic)).map(check => check.id));
    for (const row of rows) if (!known.has(row.id)) {
      await store.recordQuestionCheck({ ...row, createdAt: now });
      written++;
    }
  }
  if (content.origin !== "deck") return written;
  const decks = new Map((await store.getDecks()).map(deck => [deck.id, deck]));
  const cardOf = (deckId: string, cardId: string) => decks.get(deckId)?.cards.find(card => card.id === cardId);
  for (const { deckId, cardId, rating } of cardRatings(summary, content, (deck, card) => (cardOf(deck, card)?.srs.dueAt ?? Infinity) <= now)) {
    const deck = decks.get(deckId), card = cardOf(deckId, cardId);
    if (!deck || !card) continue;
    await store.reviewDeckCard(deck, card, rating, now);
    written++;
  }
  return written;
}

/** A run of backticks that nothing in the code can close early, so the code stays a quotation whatever it holds. */
const ticks = (text: string, least: number) => "`".repeat(Math.max(least, ...(text.match(/`+/g) ?? []).map(run => run.length + 1)));
const codeSpan = (text: string) => { const fence = ticks(text, 1), gap = /^`|`$/.test(text) ? " " : ""; return `${fence}${gap}${text}${gap}${fence}`; };
const codeBlock = (text: string) => { const fence = ticks(text, 3); return `${fence}\n${text}\n${fence}`; };

/** Results keep to one line, so a listing or a long line is cut there. */
const short = (text: string, limit = 160) => text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
function said(text: string, format: GameCheck["format"]): string {
  if (format !== "code") return quoted(short(text));
  // "Line 12: a <= b" names the line, then quotes it.
  const [, line = "", code] = /^(Line \d+: )?([\s\S]*)$/.exec(text.trim())!;
  return `${line}${codeSpan(short(code.trim()))}`;
}
/** Closed with a stop, unless the words already are. */
const sentence = (text: string) => /[.!?…][”’)\]]*$/.test(text) ? text : `${text}.`;

/** Hands one miss to the tutor, in the learner's words. */
export function missDraft(check: GameCheck, game: string): string {
  const asked = sentence(short(check.prompt, 240)), answer = sentence(`The answer was ${said(check.right, check.format)}`);
  return check.picked
    ? `In ${game} I was asked: ${asked} ${sentence(`I answered ${said(check.picked, check.format)}`)} ${answer} Can you help me see why?`
    : `In ${game} I didn’t get to answer this: ${asked} ${answer} Can you walk me through it?`;
}

/** Hands the session's misses to the tutor together. */
export function missesDraft(summary: GameSummary, game: string): string | null {
  const misses = summaryMisses(summary).slice(0, 5);
  if (!misses.length) return null;
  if (misses.length === 1) return missDraft(misses[0], game);
  return `I missed these in ${game}. Take them one at a time: ask me why before you explain.${misses.map(check =>
    `\n- ${sentence(short(check.prompt, 200))} ${sentence(`The answer was ${said(check.right, check.format)}`)}`).join("")}`;
}

export interface MissCard { front: string; back: string }

/** A miss as something worth meeting again: the idea itself, not the board it was missed on. */
export function missCard(check: GameCheck, item: GameItem | undefined): MissCard | null {
  switch (item?.type) {
    case "choice": return { front: item.prompt.replace(/^\s*Fill in:\s*/i, "").replace(/_{3,}/, GAP), back: item.answer };
    case "pair": return { front: item.cue, back: item.answer };
    case "claim": {
      const gap = item.falsehoods.map(falsehood => lineGap(falsehood, item.truth)).find(Boolean);
      return gap ? { front: gap.line, back: gap.answer } : { front: `True or false? ${item.falsehoods[0]}`, back: `False. ${item.truth}` };
    }
    case "fault": {
      // Numbered as on the board, because the answer names a line.
      const first = item.firstLine ?? 1, line = first + item.wrong, code = item.format === "code";
      const wide = String(first + item.lines.length - 1).length;
      const lines = item.lines.map((text, at) => code ? `${String(first + at).padStart(wide)}  ${text}`.trimEnd() : `${first + at}. ${text}`).join("\n");
      return {
        front: `${item.prompt ?? "These lines"}: which line is wrong?\n\n${code ? codeBlock(lines) : lines}`,
        back: `Line ${line} should read: ${code ? codeSpan(item.fix.trim()) : item.fix}`,
      };
    }
    default: return check.prompt && check.right ? { front: check.prompt, back: check.format === "code" ? codeSpan(check.right) : check.right } : null;
  }
}

export function missCards(summary: Pick<GameSummary, "checks">, content: PlayedOn): MissCard[] {
  // A deck's own cards are already scheduled to come back.
  if (content.origin === "deck") return [];
  const items = new Map(content.items.map(item => [item.id, item]));
  const seen = new Set<string>();
  return summaryMisses(summary).map(check => missCard(check, items.get(check.itemId))).filter((card): card is MissCard => {
    if (!card || seen.has(card.front) || card.front.trim().length < 3) return false;
    seen.add(card.front);
    return true;
  });
}

const slugged = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

/**
 * The misses as a deck of their own for this topic, or added to the one made earlier: a card already in it
 * keeps its schedule.
 */
export function missDeck(cards: readonly MissCard[], topic: string, existing: FlashcardDeck | null, context: { now: number; sessionId?: string; newId: () => string }): FlashcardDeck {
  const { now, sessionId, newId } = context;
  const held = new Set(existing?.cards.map(card => card.front));
  const added = cards.filter(card => !held.has(card.front)).map(card => ({
    id: newId(), front: card.front, back: card.back, srs: initialSrsState(now), createdAt: now, updatedAt: now,
  }));
  return {
    id: existing?.id ?? newId(), topic, slug: missDeckSlug(topic), title: `Missed in games: ${topic}`, description: "Cards made from answers you missed in a game.",
    cards: [...(existing?.cards ?? []), ...added], createdAt: existing?.createdAt ?? now, updatedAt: now, ...(sessionId ? { sessionId } : {}),
  };
}

export const missDeckSlug = (topic: string) => `arcade-misses-${slugged(topic) || "lesson"}`;

/** Saves misses to the topic's deck of them, which is made the first time. Returns the deck. */
export async function saveMissCards(store: Pick<KeatingStorage, "getDeckBySlug" | "saveDeck">, cards: readonly MissCard[], topic: string, context: { now: number; sessionId?: string }): Promise<FlashcardDeck> {
  const existing = await store.getDeckBySlug(missDeckSlug(topic));
  return store.saveDeck(missDeck(cards, topic, existing, { ...context, newId: () => crypto.randomUUID() }));
}
