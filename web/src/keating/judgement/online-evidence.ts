import { initialSrsState, isContractId, validateCardReviewRecord, validateFlashcardDeck, validateLearnerQuestionCheck, validatePortableLearnerData, type PortableLearnerData } from "@keating/learner-contracts";
import type { CardReviewRecord, FlashcardDeck, QuestionCheckRecord } from "../storage";

export interface WebOnlineEvidence { checks: QuestionCheckRecord[]; reviews: CardReviewRecord[]; decks: FlashcardDeck[] }

/** Ids of chat cards name their document, so they hold colons and can be long. The contract takes neither. */
export function onlineEvidenceId(id: string): string {
  return isContractId(id) ? id : contractIdFor(id);
}
function contractIdFor(id: string): string {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return `x${(hash >>> 0).toString(16).padStart(8, "0")}-${id.replace(/[^A-Za-z0-9._-]+/g, "-").slice(-96)}`;
}

const iso = (value: number) => new Date(value).toISOString();
/** A record that cannot be expressed is missing evidence. It must not cost the learner the rest. */
function expressible<Row, Projected>(rows: readonly Row[], project: (row: Row) => Projected, valid: (value: unknown) => boolean): Projected[] {
  return rows.flatMap(row => {
    try { const projected = project(row); return valid(projected) ? [projected] : []; } catch { return []; }
  });
}

/** The cards whose schedule is the one their latest review here left. Others were scheduled somewhere else since. */
function cardsMatchingReviews({ decks, reviews }: WebOnlineEvidence): Set<string> {
  const latest = new Map<string, CardReviewRecord>();
  for (const review of reviews) {
    const key = JSON.stringify([review.deckId, review.cardId]), known = latest.get(key);
    if (!known || review.createdAt > known.createdAt || (review.createdAt === known.createdAt && onlineEvidenceId(review.id) > onlineEvidenceId(known.id))) latest.set(key, review);
  }
  return new Set(decks.flatMap(deck => deck.cards.flatMap(({ id, srs }) => {
    const key = JSON.stringify([deck.id, id]), review = latest.get(key);
    return review && srs.ease === review.easeAfter && srs.intervalDays === review.appliedIntervalDays && srs.dueAt === review.nextDueAt
      && srs.lastReviewedAt === review.createdAt && srs.lastRating === review.rating && srs.reps === review.repetitionsAfter && srs.lapses === review.lapsesAfter ? [key] : [];
  })));
}

/** A local projection for numerical feature extraction, never an upload payload. */
export function webOnlineEvidence(evidence: WebOnlineEvidence, now: number): PortableLearnerData {
  const matching = cardsMatchingReviews(evidence);
  const decks = expressible(evidence.decks, deck => ({ id: onlineEvidenceId(deck.id), topic: deck.topic, title: deck.title,
    createdAt: iso(deck.createdAt), updatedAt: iso(deck.updatedAt),
    cards: deck.cards.map(({ id, front, back, tags, srs }) => ({ id: onlineEvidenceId(id), front, back, tags: tags ?? [],
      // A card studied elsewhere has a schedule but no review here: to this history it is still new.
      srs: srs.lastReviewedAt ? { ease: srs.ease, intervalDays: srs.intervalDays, repetitions: srs.reps, lapses: srs.lapses,
        dueAt: iso(srs.dueAt), lastRating: srs.lastRating, lastReviewedAt: iso(srs.lastReviewedAt) } : initialSrsState(iso(srs.dueAt)) })) }), validateFlashcardDeck);
  const cards = new Set(decks.flatMap(deck => deck.cards.map(card => JSON.stringify([deck.id, card.id]))));
  const data: PortableLearnerData = {
    generatedAt: iso(now), sessions: [], artifacts: [], goals: [], quizResults: [],
    studyPriorities: [], feedbackEvents: [], usageEvents: [], topicEvidence: [], benchmarks: [], evolutions: [],
    learnerProfile: { topicsExplored: [], strengths: [], weaknesses: [], sessionsCount: 0 },
    questionChecks: expressible(evidence.checks, row => ({ id: onlineEvidenceId(row.id), topic: row.topic, question: row.question,
      answer: row.answer, createdAt: iso(row.createdAt), grading: row.grading,
      ...(row.score === undefined ? {} : { score: row.score }) }), validateLearnerQuestionCheck),
    decks,
    cardReviews: expressible(evidence.reviews, row => ({ id: onlineEvidenceId(row.id), deckId: onlineEvidenceId(row.deckId), cardId: onlineEvidenceId(row.cardId), rating: row.rating,
      appliedIntervalDays: row.appliedIntervalDays, easeAfter: row.easeAfter, createdAt: iso(row.createdAt),
      ...(row.previousIntervalDays === undefined ? {} : { previousIntervalDays: row.previousIntervalDays }),
      ...(row.nextDueAt !== undefined && row.repetitionsAfter !== undefined && row.lapsesAfter !== undefined
        && row.previousIntervalDays !== undefined && row.isLapse !== undefined && matching.has(JSON.stringify([row.deckId, row.cardId]))
        ? { nextDueAt: iso(row.nextDueAt), repetitionsAfter: row.repetitionsAfter, lapsesAfter: row.lapsesAfter, isLapse: row.isLapse }
        : { legacyScheduleUnknown: true as const }) }),
      row => validateCardReviewRecord(row) && cards.has(JSON.stringify([row.deckId, row.cardId]))),
  };
  if (!validatePortableLearnerData(data)) throw new Error("Learning history cannot yet be verified for online predictions.");
  return data;
}
