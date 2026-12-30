/** The names a learner keeps from a course, in the deck of their repository. Review brings them back with every other card. */
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { repositoryName, repositoryTopic } from "../../../shared/codebase/progress.js";
import type { CardsActivity } from "../../../shared/codebase/course.js";
import { withoutCodeSpans } from "../../../shared/codebase/course-words.js";
import type { RepoIdentity } from "../../../shared/codebase/types.js";
import { flashcardsToMarkdown, type FlashCard } from "../../core/flashcards.js";
import { flashcardsDir } from "../../core/paths.js";
import { replaceFile } from "../../core/state-file.js";
import { resolveTopic } from "../../core/topics.js";
import { loadTuiReviewDashboard } from "../review.js";
import { parseTuiFlashcardDeck } from "../review-schedule.js";

const deckOf = (cwd: string, repo: RepoIdentity) => {
  // The deck is named as the topic is, so that a topic with cards is not offered for new ones.
  const { slug } = resolveTopic(repositoryTopic(repo));
  return { slug, path: join(flashcardsDir(cwd), `${slug}.md`) };
};
/** A card is one line on either side, and its id one word. */
const inOneLine = (text: string) => withoutCodeSpans(text).replace(/\s+/g, " ").trim();
const wordOf = (id: string) => id.replace(/[^\w.-]+/g, "-");

const readDeck = async (path: string) => {
  const text = await readFile(path, "utf8").catch(() => null);
  return text === null ? [] : parseTuiFlashcardDeck(path, text, new Date().toISOString());
};

export async function keptCards(cwd: string, repo: RepoIdentity): Promise<ReadonlySet<string>> {
  return new Set((await readDeck(deckOf(cwd, repo).path)).map(({ id }) => id));
}

export const isKept = (kept: ReadonlySet<string>, cards: CardsActivity["cards"]) => cards.every(({ id }) => kept.has(wordOf(id)));

/** Adds cards to the deck of a repository. One that is there keeps its place in the schedule, which goes by its id. */
export async function keepCards(cwd: string, repo: RepoIdentity, cards: CardsActivity["cards"], now: number): Promise<void> {
  const { slug, path } = deckOf(cwd, repo);
  const card = (id: string, front: string, back: string): FlashCard => ({ id, front, back, tags: ["codebase"], difficulty: "medium", source: "definition" });
  const all = new Map((await readDeck(path)).map(({ id, front, back }) => [id, card(id, front, back)]));
  for (const { id, front, back } of cards) all.set(wordOf(id), card(wordOf(id), inOneLine(front), inOneLine(back)));
  await mkdir(flashcardsDir(cwd), { recursive: true });
  await replaceFile(path, flashcardsToMarkdown({ topic: `Names in ${repositoryName(repo)}`, slug, generatedAt: new Date(now).toISOString(), cards: [...all.values()] }));
}

/** Ids of the cards of this repository that are due. */
export async function dueCardsOf(cwd: string, repo: RepoIdentity): Promise<string[]> {
  const { slug } = deckOf(cwd, repo);
  return (await loadTuiReviewDashboard(cwd)).dueCards.filter(({ deckId }) => deckId === slug).map(({ id }) => id);
}
