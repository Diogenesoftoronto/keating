/** A repository that is kept on this device, as the source of a course toward a goal of one's own. */
import { repositoryName, savedSplat, sourceUrl } from "../codebase/address";
import { reservedQuestions } from "../codebase/course-progress";
import { createTexts } from "../codebase/library";
import { emptyProgress, withAnswer } from "../codebase/progress";
import { listCodebases, loadCodebase, loadProgress, saveProgress, type ShelfEntry } from "../codebase/store";
import { repositoryTopic } from "../codebase/topic";
import { repositoryMap } from "../codebase/tutor";
import type { BankEntry, CourseEvidence, CourseSource } from "./contract";
import type { OpenRepository } from "./reading";

/** Text that is fetched when it is not here yet. As much as the tutor of a repository reads before it searches. */
const TEXT = 6_000_000;

/** Opens the copy on this device, with the text of its files. Undefined when there is none any more. */
export async function openRepository(key: string, signal?: AbortSignal): Promise<OpenRepository | undefined> {
	const kept = await loadCodebase(key);
	if (!kept) return undefined;
	const { index, tour, questions, course } = kept.documents;
	const texts = createTexts(kept.repo);
	await texts.fill(index.files.map(({ path }) => path), TEXT, signal);
	// What the checkpoints of the repository's own course will ask is not given away here.
	const reserved = reservedQuestions(course, (await loadProgress(key))?.course);
	return {
		index, tour, questions: { ...questions, questions: questions.questions.filter(({ id }) => !reserved.has(id)) },
		files: await texts.all(), map: repositoryMap(index, tour),
	};
}

/** A saved copy as the source of a course. */
export function sourceOf(entry: ShelfEntry): Pick<CourseSource, "kind" | "title" | "url" | "repository"> {
	const url = sourceUrl(entry.repo);
	return { kind: "repository", title: repositoryName(entry.repo), ...(url ? { url } : {}), repository: { key: entry.key, address: savedSplat(entry), topic: repositoryTopic(entry.repo) } };
}

/** Tells the repository's own progress about an answer, so that practice there does not ask the same again. */
export async function answered(key: string, question: BankEntry, credit: number, { at, kind }: CourseEvidence): Promise<void> {
	const progress = await loadProgress(key) ?? emptyProgress(key, (await listCodebases()).find((entry) => entry.key === key)?.repo.sha ?? "", at);
	await saveProgress(withAnswer(progress, question, credit, at, kind === "assisted" || kind === "exposure"));
}
