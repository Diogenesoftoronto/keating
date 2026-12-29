/**
 * Spaced-repetition review: the due cards one after another, or a deck for a
 * topic that is fading when no card is due.
 */
import { flashcardsTopicArtifact } from "../../../core/project.js";
import { roundCelebration } from "../../celebration.js";
import { type SrsRating, formatDueIn } from "../../learner-contracts.js";
import { REVIEW_RATINGS, type TuiReviewCard, type TuiReviewDashboard, loadTuiReviewDashboard, rateTuiReviewCard, ratingRows, reviewCardOption, reviewCardRow, topicsWithoutCards } from "../../review.js";
import { readable } from "../../terminal-words.js";
import { sanitizeDiagnostic } from "../../view-model.js";
import type { HostContext } from "../context.js";
import { countToday } from "../state.js";
import { busySurfaceNotice, chooseFrom, restoreIdleStatus } from "./common.js";

export type ReviewDeps = Pick<HostContext, "cwd" | "dialogs" | "state" | "surface" | "theme" | "view">;

const cards = (count: number) => `${count} card${count === 1 ? "" : "s"}`;

interface RatedCard {
  readonly rating: number;
  readonly ratedAt: string;
  readonly dueAt: string;
}

/** What came of a round, in one line: how many cards, how they went and when the next one is back. */
function roundSummary(rated: readonly RatedCard[], due: number): string {
  const tally = REVIEW_RATINGS.flatMap((option, rating) => {
    const count = rated.filter((card) => card.rating === rating).length;
    return count > 0 ? [`${count} ${option.slice(4).toLowerCase()}`] : [];
  }).join(", ");
  const next = [...rated].sort((left, right) => left.dueAt.localeCompare(right.dueAt))[0]!;
  // Counted from its own rating, so this agrees with what the answer said it would do.
  return `${rated.length === due ? cards(due) : `${rated.length} of ${cards(due)}`} · ${tally} · next one ${formatDueIn(next.dueAt, next.ratedAt)}`;
}

/** From the card chosen on, a question and an answer at a time, until every due card is done or the learner stops. */
async function reviewDueCards(deps: ReviewDeps, dueCards: readonly TuiReviewCard[], now: string): Promise<void> {
  const { cwd, dialogs } = deps;
  const { presentSelect } = dialogs;
  const words = (text: string) => readable(text, deps.theme.profile.design.glyphMode);
  const due = dueCards.map((card) => ({ ...card, front: words(card.front), back: words(card.back) }));
  const first = await chooseFrom(dialogs, `Review · ${cards(due.length)} due, longest overdue first`, due, (card, index) => ({
    option: reviewCardOption(card, index, now), row: reviewCardRow(card, now),
  }));
  if (!first) return;
  const from = due.indexOf(first);
  const queue = [...due.slice(from), ...due.slice(0, from)];
  const rated: RatedCard[] = [];
  try {
    for (const [index, card] of queue.entries()) {
      const title = `Card ${index + 1} of ${queue.length}\n${card.front}`;
      const reveal = await presentSelect(title, ["Reveal answer", "Stop here"], {
        descriptions: new Map([["Reveal answer", "once you have said it to yourself"]]),
      });
      if (reveal !== "Reveal answer") return;
      const shownAt = new Date().toISOString();
      const choice = await presentSelect(title, [...REVIEW_RATINGS, "Stop here"], {
        message: card.back, rows: ratingRows(card, shownAt), selected: "2 · Good",
      });
      const rating = REVIEW_RATINGS.findIndex((option) => option === choice);
      if (rating < 0) return;
      const { next } = await rateTuiReviewCard(cwd, card, rating as SrsRating, shownAt);
      rated.push({ rating, ratedAt: shownAt, dueAt: next.dueAt });
    }
  } finally {
    if (rated.length > 0) {
      deps.view.appendEntry({
        id: `review-rated-${Date.now()}`,
        kind: "notice",
        title: "Review recorded",
        body: roundSummary(rated, due.length),
      });
      const round = rated.length === due.length ? roundCelebration("Review done", rated.map(({ rating }) => rating > 0), " came back") : null;
      const days = countToday(deps.state);
      const earned = round && days ? { ...round, note: `${round.note} · ${days.label}` } : round ?? days;
      if (earned) deps.view.celebrate(earned);
    }
  }
}

/** No card is due, but some topics probably need another look: make cards for one, then review them. */
async function reviewFadingTopic(deps: ReviewDeps, topics: TuiReviewDashboard["dueTopics"]): Promise<void> {
  const { cwd, surface, dialogs } = deps;
  const topic = await chooseFrom(dialogs, "Fading topics · an estimate from your local history, not proven mastery", topics, (candidate, index) => ({
    option: `${index + 1}. ${candidate.title}`,
    row: {
      label: candidate.title,
      detail: candidate.estimatedRetention === null ? "marked confusing" : `perhaps ${Math.round(candidate.estimatedRetention * 100)}% kept`,
      hint: `${Math.floor(candidate.daysSinceLastSeen)}d ago`,
    },
  }));
  if (!topic) return;
  const confirmed = await surface.presentConfirm("Generate review cards?", `Keating writes a deck for ${topic.title} from its local material, without asking a model. The cards are due at once.`);
  if (!confirmed) return;
  const generated = await flashcardsTopicArtifact(cwd, topic.slug);
  deps.view.appendEntry({ id: `review-generated-${Date.now()}`, kind: "notice", title: "Review deck generated", body: generated.flashcardsPath });
  await showReview(deps);
}

export async function showReview(deps: ReviewDeps): Promise<void> {
  const { appendEntry, status } = deps.view;
  if (busySurfaceNotice(deps, "Review")) return;
  status.content = "Loading review queue…";
  try {
    const now = new Date().toISOString();
    const dashboard = await loadTuiReviewDashboard(deps.cwd, now);
    if (dashboard.dueCards.length > 0) return await reviewDueCards(deps, dashboard.dueCards, now);
    const fading = topicsWithoutCards(dashboard);
    if (fading.length > 0) return await reviewFadingTopic(deps, fading);
    const [next] = dashboard.cards;
    appendEntry({
      id: `review-empty-${Date.now()}`,
      kind: "notice",
      title: "Nothing due",
      body: next ? `The next of ${cards(dashboard.cards.length)} comes back ${formatDueIn(next.srs.dueAt, now)}.` : "No card is saved and no topic is fading.",
    });
  } catch (error) {
    appendEntry({ id: `review-error-${Date.now()}`, kind: "error", title: "Review unavailable", body: `${sanitizeDiagnostic(error)}\n\nNothing else was changed. The schedule is kept in .keating/state/tui-review.json.` });
  } finally {
    restoreIdleStatus(deps);
  }
}
