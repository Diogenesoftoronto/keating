import { buildStoryQuestions, buildStoryUnits, withReasons, withUnits, type CodebaseCourse, type CodebaseIndex, type CodebaseStory, type QuestionBank } from "../../../../shared/codebase/index.js";

/**
 * What the record of a repository adds to learning its code, once it has been
 * read. That can be long after the course was made. Everything the course and
 * the bank already hold stays as it is, and so does what a learner has done.
 */

/** The questions about the code, and those about the reasons people gave for it. */
export function bankWithStory(bank: QuestionBank, index: CodebaseIndex, story: CodebaseStory | undefined): QuestionBank {
	return story ? { ...bank, questions: [...bank.questions, ...buildStoryQuestions(story, index, { seed: bank.seed })] } : bank;
}

/**
 * The course with the reasons behind the code of its lessons, and with up to two
 * units: why the project exists, and where it is going. `bank` is the one with
 * the story. `guide` is the text of the project's guide for contributors.
 */
export function courseWithStory(course: CodebaseCourse, index: CodebaseIndex, story: CodebaseStory | undefined, bank: QuestionBank, guide?: string): CodebaseCourse {
	if (!story) return course;
	const files = story.takingPart.guide && guide !== undefined ? new Map([[story.takingPart.guide, guide]]) : undefined;
	return withReasons(withUnits(course, buildStoryUnits(story, index, bank.questions.filter(({ kind }) => kind === "why"), files)), story);
}
