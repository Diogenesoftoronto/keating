/**
 * Writes what a learner answered about a paper into the records the rest of
 * Keating reads: their profile, their reviews and what is due. Reading is not
 * written there, because having a page on screen shows nothing.
 */
export interface AnswerEntry {
	question: string;
	answer: string;
	/** From 0 to 1. Left out for words nobody has judged: they are kept for the tutor to read. */
	credit?: number;
	/** The paper or the tutor was in view. */
	helped: boolean;
}

/** All work on one paper is one topic: its title. */
export async function recordAnswer(title: string, { question, answer, credit, helped }: AnswerEntry): Promise<void> {
	const { keatingStorage } = await import("../../hooks/keating-storage");
	await keatingStorage.recordQuestionCheck({
		topic: title, question, answer, ...(credit === undefined ? { grading: "pending" as const } : { score: credit, grading: "auto" as const }), ...(helped ? { assisted: true as const } : {}),
	});
}
