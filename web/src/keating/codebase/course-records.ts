import type { CardsActivity, CheckpointSet, RepoIdentity } from "../../../../shared/codebase/index.js";
import { withoutCodeSpans } from "../../components/lesson/CodeSpans";
import type { FlashcardDeck } from "../flashcard-types";
import { initialSrsState } from "../srs";
import { repositoryKey } from "./address";
import { promptOf } from "./course-answers";
import { resultOf, type Sitting } from "./course-progress";
import { repositoryTopic } from "./topic";

/**
 * Writes what a learner did here into the records the rest of Keating reads:
 * their profile, their reviews and what is due. Progress in this repository is
 * kept on its own, so a write that fails loses nothing here.
 */

const storage = async () => (await import("../../hooks/keating-storage")).keatingStorage;
/** Learner records are grouped by topic. All work on one repository is one topic. */
export const topicOf = repositoryTopic;

export interface AnswerEntry {
	question: string;
	answer: string;
	/** From 0 to 1. Left out for an open answer that nothing but the learner has judged: it is kept for the tutor to read. */
	credit?: number;
	/** Who worked out the credit: the key, unless a model did. */
	by?: "auto" | "model";
	helped: boolean;
}

export async function recordAnswer(repo: RepoIdentity, { question, answer, credit, by = "auto", helped }: AnswerEntry): Promise<void> {
	await (await storage()).recordQuestionCheck({
		topic: topicOf(repo), question, answer, ...(credit === undefined ? { grading: "pending" as const } : { score: credit, grading: by }), ...(helped ? { assisted: true as const } : {}),
	});
}

/**
 * A checkpoint is one result, with what the learner answered to each question
 * when that is known. One where something was looked up shows how they work, not
 * what they know, so it is left out.
 */
export async function recordCheckpoint(repo: RepoIdentity, set: CheckpointSet, sitting: Sitting, words: Readonly<Record<string, string>>): Promise<void> {
	if (sitting.helped || sitting.endedAt === undefined) return;
	const { credit, asked } = resultOf(sitting);
	const credits = Object.values(sitting.credits);
	const answers: Record<string, string> = {};
	const partialCredits: Record<string, number> = {};
	for (const activity of set.activities) {
		const prompt = promptOf(activity);
		// Two questions can have the same words and differ in what they show.
		let question = prompt;
		for (let copy = 2; Object.hasOwn(partialCredits, question); copy += 1) question = `${prompt} (${copy})`;
		if (words[activity.id] !== undefined) answers[question] = words[activity.id]!;
		partialCredits[question] = sitting.credits[activity.id] ?? 0;
	}
	await (await storage()).saveQuizResult(credits.filter((one) => one >= 1).length, credit, asked, topicOf(repo), { answers, partialCredits, timing: { totalMs: sitting.endedAt - sitting.at, perQuestionMs: {} } });
}

const deckSlug = (repo: RepoIdentity) => `codebase-${repositoryKey(repo).replace(/[^a-z0-9]+/g, "-")}`;

/** Ids of the cards of this repository that are already kept for review. */
export async function keptCards(repo: RepoIdentity): Promise<ReadonlySet<string>> {
	const deck = await (await storage()).getDeckBySlug(deckSlug(repo));
	return new Set(deck?.cards.map((card) => card.id));
}

/** Adds cards to the one deck of a repository. A card that is already there keeps its place in the schedule. */
export async function keepCards(repo: RepoIdentity, cards: CardsActivity["cards"], now: number): Promise<FlashcardDeck> {
	const store = await storage();
	const before = await store.getDeckBySlug(deckSlug(repo));
	const held = new Map(before?.cards.map((card) => [card.id, card]));
	for (const card of cards) {
		// Cards are studied in places that show their text as it is.
		const [id, front, back] = [card.id, withoutCodeSpans(card.front), withoutCodeSpans(card.back)];
		const known = held.get(id);
		held.set(id, known ? { ...known, front, back, updatedAt: now } : { id, front, back, tags: ["codebase"], srs: initialSrsState(now), createdAt: now, updatedAt: now });
	}
	return store.saveDeck({
		...(before ? { id: before.id, createdAt: before.createdAt } : {}),
		topic: topicOf(repo), slug: deckSlug(repo), title: `Names in ${repo.name}`, cards: [...held.values()],
	});
}
