/** A repository that is kept on this device, as the source of a course toward a goal of one's own. */
import { repositoryName, savedSplat, sourceUrl } from "../codebase/address";
import { reservedQuestions } from "../codebase/course-progress";
import { createTexts, type CodeTexts } from "../codebase/library";
import { emptyProgress, withAnswer } from "../codebase/progress";
import { changeProgress, listCodebases, loadCodebase, loadProgress, type ShelfEntry } from "../codebase/store";
import { repositoryTopic } from "../codebase/topic";
import { repositoryMap } from "../codebase/tutor";
import type { BankEntry, CourseEvidence, CourseSource } from "./contract";
import type { OpenRepository } from "./reading";

/** Text that is fetched when it is not here yet. As much as the tutor of a repository reads before it searches. */
const TEXT = 6_000_000;

/** Opens the copy on this device, with the text of its files. Undefined when there is none any more. */
export async function openRepository(key: string, signal?: AbortSignal): Promise<OpenRepository | undefined> {
	const codebase = await loadCodebase(key);
	if (!codebase) return undefined;
	const { index, tour, questions, course } = codebase.documents;
	const texts = createTexts(codebase.repo);
	await texts.fill(index.files.map(({ path }) => path), TEXT, signal);
	// What the checkpoints of the repository's own course will ask is not given away here.
	const reserved = reservedQuestions(course, (await loadProgress(key))?.course);
	return {
		index, tour, questions: { ...questions, questions: questions.questions.filter(({ id }) => !reserved.has(id)) },
		files: await texts.all(), map: repositoryMap(index, tour),
	};
}

const kept = async (key: string): Promise<ShelfEntry | undefined> => (await listCodebases()).find((entry) => entry.key === key);

/** The files of a repository on this device, each read when it is asked for. */
export async function filesOf(key: string): Promise<CodeTexts | undefined> {
	const entry = await kept(key);
	return entry && createTexts(entry.repo);
}

/** A saved copy as the source of a course. */
export function sourceOf(entry: ShelfEntry): Pick<CourseSource, "kind" | "title" | "url" | "repository"> {
	const url = sourceUrl(entry.repo);
	return { kind: "repository", title: repositoryName(entry.repo), ...(url ? { url } : {}), repository: { key: entry.key, address: savedSplat(entry), topic: repositoryTopic(entry.repo) } };
}

/** Tells the repository's own progress about an answer, so that practice there does not ask the same again. */
export async function answered(key: string, question: BankEntry, credit: number, { at, kind }: CourseEvidence): Promise<void> {
	const sha = (await kept(key))?.repo.sha ?? "";
	await changeProgress(key, (progress = emptyProgress(key, sha, at)) => withAnswer(progress, question, credit, at, kind === "assisted" || kind === "exposure"));
}
