import type { UiQuestion, UiQuestionGroupResponse } from "@keating/learner-contracts";

/** Credit from 0 to 1 for an answer to a question that carries its key, or undefined when it carries none. */
export function gradeResponse(question: UiQuestion, response: UiQuestionGroupResponse): number | undefined {
	const key = question.correctAnswers ?? (question.correctAnswer === undefined ? undefined : [question.correctAnswer]);
	if (response.type === "rows") return question.correctMatches ? Number(question.correctMatches.every((match, index) => response.rows[index]?.optionId === match)) : undefined;
	if (!key?.length) return undefined;
	// Compared as lists, never joined: a file path or a sentence may hold a comma.
	if (response.type === "order") return Number(response.items.length === key.length && response.items.every((item, index) => item === key[index]));
	if (response.type === "choice") return Number(response.optionIds.length === key.length && key.every((id) => response.optionIds.includes(id)));
	return undefined;
}

/** An answer in the words the learner saw, for a record someone may read later. */
export function answerText(question: UiQuestion, response: UiQuestionGroupResponse): string {
	const label = (id: string) => question.choices?.find((choice) => choice.id === id)?.label ?? id;
	if (response.type === "order") return response.items.join(" → ");
	if (response.type === "rows") return response.rows.map((row) => `${row.item}: ${row.optionId ? label(row.optionId) : "no answer"}`).join("; ");
	if (response.type === "choice") return response.optionIds.map(label).join(", ");
	return response.type === "blanks" ? response.answers.join(", ") : response.answer;
}
