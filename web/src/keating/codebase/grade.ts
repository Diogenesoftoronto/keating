import type { UiQuestion, UiQuestionGroupResponse } from "@keating/learner-contracts";

/** An answer in the words the learner saw, for a record someone may read later. */
export function answerText(question: UiQuestion, response: UiQuestionGroupResponse): string {
	const label = (id: string) => question.choices?.find((choice) => choice.id === id)?.label ?? id;
	if (response.type === "order") return response.items.join(" → ");
	if (response.type === "rows") return response.rows.map((row) => `${row.item}: ${row.optionId ? label(row.optionId) : "no answer"}`).join("; ");
	if (response.type === "choice") return response.optionIds.map(label).join(", ");
	return response.type === "blanks" ? response.answers.join(", ") : response.answer;
}
