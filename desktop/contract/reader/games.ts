/**
 * What the arcade of the desktop apps can be played on: the questions that a lesson, a repository or a paper holds,
 * made by the web app's rules. The games themselves are in each shell.
 */
import { gameContentFromLesson } from "../../../web/src/keating/arcade/lesson-content.js";
import { gameContentFromPaper } from "../../../web/src/keating/arcade/paper-content.js";
import { gameContentFromRepository } from "../../../web/src/keating/arcade/repository-content.js";
import { practiceBank } from "../../../shared/codebase/practice.js";
import type { PaperQuestion } from "../../../shared/papers/index.js";
import { bankWithStory, courseWithStory } from "../../../web/src/keating/codebase/course-story.js";
import type { CodebaseProgress } from "../../../web/src/keating/codebase/progress.js";
import { habitLesson } from "../../../web/src/keating/habits/lesson.js";
import type { OpenPaper } from "../../../web/src/keating/papers/library.js";
import type { Study } from "./desk.js";

/** Null while nothing has been taught that a game could ask about. */
export const lessonGames = (messages: unknown) => gameContentFromLesson(habitLesson(Array.isArray(messages) ? messages : []));

export async function codebaseGames({ codebase: { repo, documents: { questions, index } }, course, story }: Study, progress: CodebaseProgress | undefined) {
	const { story: told } = story.current();
	const bank = bankWithStory(questions, index, told);
	// Without a course every question is as good as the next.
	const taught = await course().catch(() => undefined);
	return gameContentFromRepository(repo, practiceBank(bank, taught && courseWithStory(taught, index, told, bank), progress).questions);
}

/** `made` are the questions that the tutor beside the paper has asked. */
export const paperGames = ({ key, meta, questions }: OpenPaper, made: unknown) =>
	gameContentFromPaper({ key, title: meta.title }, [...questions, ...(Array.isArray(made) ? made as PaperQuestion[] : [])]);
