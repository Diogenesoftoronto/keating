/** When each flashcard comes back in the terminal, whether it was rated in the review or inside a lesson. */
import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { flashcardsDir, stateDir } from "../core/paths.js";
import { replaceFile, withLock } from "../core/state-file.js";
import { resolveTopic } from "../core/topics.js";
import { applyReview, initialSrsState, validateCardSrsState, type CardSrsState, type SrsRating } from "./learner-contracts.js";

const REVIEW_STATE_VERSION = 1;
const MAX_REVIEW_STATE_BYTES = 8 * 1024 * 1024;
/** Enough to recognise a rating that is handed in again after an interruption. */
const REMEMBERED_ACTIONS = 64;

/** A card that only ever stood in a lesson. Its text is kept here, because no deck file holds it. */
interface LessonCard { topic: string; front: string; back: string }

export interface TuiReviewState {
  version: typeof REVIEW_STATE_VERSION;
  cards: Record<string, CardSrsState>;
  lessonCards?: Record<string, LessonCard>;
  ratedBy?: string[];
}

export interface TuiReviewCard {
  key: string;
  id: string;
  deckId: string;
  topic: string;
  front: string;
  back: string;
  sourcePath: string;
  srs: CardSrsState;
}

function reviewStatePath(cwd: string): string {
  return join(stateDir(cwd), "tui-review.json");
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function validReviewState(value: unknown): value is TuiReviewState {
  if (!isRecord(value) || value.version !== REVIEW_STATE_VERSION || !isRecord(value.cards)) return false;
  if (!Object.entries(value.cards).every(([key, card]) => key.length > 0 && key.length <= 256 && validateCardSrsState(card))) return false;
  return (value.lessonCards === undefined || isRecord(value.lessonCards) && Object.values(value.lessonCards).every((card) =>
    isRecord(card) && [card.topic, card.front, card.back].every((text) => typeof text === "string")))
    && (value.ratedBy === undefined || Array.isArray(value.ratedBy) && value.ratedBy.every((key) => typeof key === "string"));
}

export async function loadReviewState(cwd: string): Promise<TuiReviewState> {
  const path = reviewStatePath(cwd);
  let metadata;
  try {
    metadata = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: REVIEW_STATE_VERSION, cards: {} };
    throw error;
  }
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > MAX_REVIEW_STATE_BYTES) {
    throw new Error("The terminal review schedule is not a bounded regular file.");
  }
  if (typeof process.getuid === "function" && metadata.uid !== process.getuid()) {
    throw new Error("The terminal review schedule is not owned by the current user.");
  }
  let candidate: unknown;
  try {
    candidate = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new Error("The terminal review schedule contains invalid JSON. Preserve it and repair or move it before retrying.");
  }
  if (!validReviewState(candidate)) throw new Error("The terminal review schedule failed schema validation. No review state was changed.");
  return candidate;
}

/** Change the schedule as it is saved now. A second terminal waits its turn, so neither loses a rating. */
export async function changeReviewState(cwd: string, change: (state: TuiReviewState) => void): Promise<void> {
  const path = reviewStatePath(cwd);
  await withLock(`${path}.lock`, "The review schedule is being saved by another terminal. Try again in a moment.", async () => {
    const state = await loadReviewState(cwd);
    change(state);
    if (!validReviewState(state)) throw new Error("Refusing to persist an invalid terminal review schedule.");
    const payload = `${JSON.stringify(state, null, 2)}\n`;
    if (Buffer.byteLength(payload, "utf8") > MAX_REVIEW_STATE_BYTES) throw new Error("The terminal review schedule exceeds its storage limit.");
    await replaceFile(path, payload, 0o600);
  }, 5_000);
}

export function parseTuiFlashcardDeck(sourcePath: string, markdown: string, now: string): TuiReviewCard[] {
  const topic = markdown.match(/^# Flash Cards:\s*(.+)$/m)?.[1]?.trim();
  if (!topic) return [];
  const deckId = basename(sourcePath).replace(/\.md$/i, "");
  const cards: TuiReviewCard[] = [];
  const pattern = /^##\s+([^\s]+)\s+\[[^\]\n]+\]\s*\n\*\*Front:\*\*\s*([^\n]+)\s*\n\s*\n\*\*Back:\*\*\s*([^\n]+)/gm;
  for (const match of markdown.matchAll(pattern)) {
    const id = match[1]?.trim();
    const front = match[2]?.trim();
    const back = match[3]?.trim();
    if (!id || !front || !back) continue;
    cards.push({ key: `${deckId}:${id}`, id, deckId, topic, front, back, sourcePath, srs: initialSrsState(now) });
  }
  return cards;
}

const sameText = (front: string, back: string) => JSON.stringify([front, back].map((text) => text.replace(/\s+/g, " ").trim()));
const lessonKey = (text: string) => `lesson:${createHash("sha256").update(text).digest("hex").slice(0, 32)}`;

/**
 * The cards of the decks and of the lessons, each with its schedule. One that was rated in a lesson
 * and saved in a deck afterwards stands here once, and goes on where the lesson left it.
 */
export function scheduledCards(state: TuiReviewState, deckCards: readonly TuiReviewCard[]): TuiReviewCard[] {
  const inDecks = new Set(deckCards.map((card) => lessonKey(sameText(card.front, card.back))));
  return [
    ...deckCards.map((card) => ({ ...card, srs: state.cards[card.key] ?? state.cards[lessonKey(sameText(card.front, card.back))] ?? card.srs })),
    ...Object.entries(state.lessonCards ?? {}).flatMap(([key, card]) => state.cards[key] && !inDecks.has(key)
      ? [{ key, id: key, deckId: resolveTopic(card.topic).slug, ...card, sourcePath: "", srs: state.cards[key]! }] : []),
  ];
}

/** Cards of the decks saved as files, so that one shown in a lesson keeps the schedule it has. */
async function deckCardKeys(cwd: string, now: string): Promise<Map<string, string>> {
  const directory = flashcardsDir(cwd);
  const names = (await readdir(directory).catch(() => [] as string[])).filter((name) => name.endsWith(".md"));
  const decks = await Promise.all(names.map(async (name) => parseTuiFlashcardDeck(name, await readFile(join(directory, name), "utf8").catch(() => ""), now)));
  return new Map(decks.flat().map((card) => [sameText(card.front, card.back), card.key]));
}

/**
 * Put cards rated inside a lesson on the review schedule and return when each comes back.
 * `action` names the rating: one that was saved before an interruption is not counted again.
 */
export async function rateLessonCards(
  cwd: string,
  topic: string,
  ratings: ReadonlyArray<{ card: { id: string; front: string; back: string }; rating: SrsRating }>,
  action: string,
  now = new Date().toISOString(),
): Promise<Map<string, string>> {
  const saved = await deckCardKeys(cwd, now);
  const due = new Map<string, string>();
  await changeReviewState(cwd, (state) => {
    const again = state.ratedBy?.includes(action);
    for (const { card: { id, front, back }, rating } of ratings) {
      const text = sameText(front, back);
      const key = saved.get(text) ?? lessonKey(text);
      const current = state.cards[key] ?? state.cards[lessonKey(text)];
      state.cards[key] = again && current ? current : applyReview(current ?? initialSrsState(now), rating, now).next;
      if (!saved.has(text)) state.lessonCards = { ...state.lessonCards, [key]: { topic, front, back } };
      due.set(id, state.cards[key]!.dueAt);
    }
    if (!again) state.ratedBy = [...state.ratedBy ?? [], action].slice(-REMEMBERED_ACTIONS);
  });
  return due;
}
