import { dueTopics, loadEngagement } from "../core/engagement.js";
import {
  applyReview,
  formatDueIn,
  isDue,
  type CardSrsState,
  type SrsRating,
  type SrsReviewOutcome,
} from "./learner-contracts.js";
import { listTuiLibraryArtifacts, previewTuiArtifact } from "./library.js";
import { overlayOptionRow } from "./overlay.js";
import { changeReviewState, lessonReviewCards, loadReviewState, parseTuiFlashcardDeck, type TuiReviewCard } from "./review-schedule.js";
import type { SacredMenuRow } from "./sacred-menu.js";

export type { TuiReviewCard } from "./review-schedule.js";

export interface TuiReviewDashboard {
  cards: TuiReviewCard[];
  dueCards: TuiReviewCard[];
  dueTopics: ReturnType<typeof dueTopics>;
  provenance: string;
}

export async function loadTuiReviewDashboard(cwd: string, now = new Date().toISOString()): Promise<TuiReviewDashboard> {
  const [state, artifacts, engagement] = await Promise.all([
    loadReviewState(cwd),
    listTuiLibraryArtifacts(cwd),
    loadEngagement(cwd),
  ]);
  const cards: TuiReviewCard[] = [];
  for (const artifact of artifacts) {
    const normalized = artifact.path.replace(/\\/g, "/");
    if (!normalized.includes("/.keating/outputs/flashcards/") && !normalized.includes(".keating/outputs/flashcards/")) continue;
    if (!normalized.endsWith(".md")) continue;
    const preview = await previewTuiArtifact(cwd, artifact.path);
    if (preview.kind !== "text") continue;
    for (const card of parseTuiFlashcardDeck(artifact.path, preview.content, now)) {
      card.srs = state.cards[card.key] ?? card.srs;
      cards.push(card);
    }
  }
  cards.push(...lessonReviewCards(state));
  cards.sort((left, right) => Date.parse(left.srs.dueAt) - Date.parse(right.srs.dueAt) || left.key.localeCompare(right.key));
  return {
    cards,
    dueCards: cards.filter((card) => isDue(card.srs, now)),
    dueTopics: dueTopics(engagement.state, engagement.policy, new Date(now)),
    provenance: "Card schedules are observed terminal review records. Topic urgency is an estimate derived from local learner history, not provider usage or proven mastery.",
  };
}

/** Fading topics to make cards for. One that has cards comes back when they are due, whatever the estimate says. */
export function topicsWithoutCards({ cards, dueTopics: fading }: Pick<TuiReviewDashboard, "cards" | "dueTopics">): TuiReviewDashboard["dueTopics"] {
  const decks = new Set(cards.map((card) => card.deckId));
  return fading.filter((topic) => !decks.has(topic.slug));
}

export function reviewCardOption(card: TuiReviewCard, index: number, now: string): string {
  return `${index + 1}. ${card.front} · ${card.topic} · ${formatDueIn(card.srs.dueAt, now)}`;
}

export function reviewCardRow(card: TuiReviewCard, now: string): SacredMenuRow {
  return { label: card.front, detail: card.topic, hint: formatDueIn(card.srs.dueAt, now) };
}

/** Ratings in order: the index is the `SrsRating`. */
export const REVIEW_RATINGS = ["0 · Again", "1 · Hard", "2 · Good", "3 · Easy"] as const;
const RATING_MEANS = ["it did not come back", "it took some digging", "it came back", "it was there at once"] as const;

/** Each rating with what it means and, for a card that is on a schedule, when it would bring the card back. */
export function ratingRows(srs: CardSrsState | undefined, now: string): ReadonlyMap<string, SacredMenuRow> {
  return new Map(REVIEW_RATINGS.map((option, rating) => [option, {
    ...overlayOptionRow(option, RATING_MEANS[rating]),
    ...(srs ? { hint: formatDueIn(applyReview(srs, rating as SrsRating, now).next.dueAt, now) } : {}),
  }]));
}

export async function rateTuiReviewCard(cwd: string, card: TuiReviewCard, rating: SrsRating, now = new Date().toISOString()) {
  let outcome!: SrsReviewOutcome;
  await changeReviewState(cwd, (state) => {
    outcome = applyReview(state.cards[card.key] ?? card.srs, rating, now);
    state.cards[card.key] = outcome.next;
  });
  return outcome;
}
