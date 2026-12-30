import * as codebases from "./codebase/store";
import { exportLessonAnswers, importLessonAnswers } from "./openui/shared-actions";
import * as papers from "./papers/store";
import { selfPacedStore, type SelfPacedExport } from "./self-paced/store";

/** What a learner did outside their chats, each in a database of its own. The papers and repositories themselves are not in it. */
export interface PortableLearning {
	papers: Awaited<ReturnType<typeof papers.listProgress>>;
	codebases: Awaited<ReturnType<typeof codebases.exportLearning>>;
	courses: SelfPacedExport;
	/** Answers given in the lessons of chats, by where they are stored. */
	lessons: Record<string, string>;
}

export async function exportLearning(): Promise<PortableLearning> {
	const [paperRecords, codebaseRecords, courses, lessons] = await Promise.all([papers.listProgress(), codebases.exportLearning(), selfPacedStore().exportCourses(), exportLessonAnswers()]);
	return { papers: paperRecords, codebases: codebaseRecords, courses, lessons };
}

/**
 * Adds it to what is here: a record that both have keeps what was done in either.
 * `undo` receives a way back after each part, for the whole import to be all or nothing.
 */
export async function importLearning({ papers: paperRecords, codebases: codebaseRecords, courses, lessons }: PortableLearning, undo: (step: () => Promise<void>) => void): Promise<number> {
	undo(await papers.importProgress(paperRecords));
	undo(await codebases.importLearning(codebaseRecords));
	undo(await selfPacedStore().importCourses(courses));
	undo(await importLessonAnswers(lessons, window.localStorage));
	return paperRecords.length + codebaseRecords.progress.length + courses.courses.length;
}
