import { gradeQuestionResponse } from "../../packages/learner-contracts/src/objective-quiz.js";
import type { UiQuestion, UiQuestionGroupResponse } from "../../packages/learner-contracts/src/ui.js";
import { gradeArrange, gradeImpact, gradeWire, type CheckedActivity, type CodeActivity } from "./course.js";

/** Answers to the activities that have one right answer, which lessons and checkpoints share. */

export interface Arrow {
  from: string;
  to: string;
}

export type Answer =
  | { kind: "question"; response: UiQuestionGroupResponse }
  | { kind: "arrange"; order: readonly string[] }
  | { kind: "wire"; arrows: readonly Arrow[] }
  | { kind: "impact"; paths: readonly string[] };

/** Credit from 0 to 1. An answer to another kind of activity earns nothing. */
export function creditFor(activity: CheckedActivity, answer: Answer): number {
  if (activity.kind === "question") return answer.kind === "question" ? gradeQuestionResponse(activity.question.question, answer.response) ?? 0 : 0;
  if (activity.kind === "arrange") return answer.kind === "arrange" ? gradeArrange(activity, answer.order) : 0;
  if (activity.kind === "wire") return answer.kind === "wire" ? gradeWire(activity, answer.arrows) : 0;
  return answer.kind === "impact" ? gradeImpact(activity, answer.paths) : 0;
}

/** What is on the board before the learner has done anything. A question keeps its own controls. */
export function startingAnswer(activity: Exclude<CheckedActivity, { kind: "question" }>): Answer {
  if (activity.kind === "arrange") return { kind: "arrange", order: activity.blocks.map((block) => block.id) };
  return activity.kind === "wire" ? { kind: "wire", arrows: [] } : { kind: "impact", paths: [] };
}

/** The right answer, for a board that is looked at again. */
export function rightAnswer(activity: Exclude<CheckedActivity, { kind: "question" }>): Answer {
  if (activity.kind === "arrange") return { kind: "arrange", order: activity.order };
  return activity.kind === "wire" ? { kind: "wire", arrows: activity.missing.map(({ from, to }) => ({ from, to })) } : { kind: "impact", paths: activity.candidates.filter(({ use }) => use).map(({ path }) => path) };
}

/** Whether there is anything to check yet. Any order of statements is an answer. */
export const isComplete = (answer: Answer): boolean => answer.kind === "wire" ? answer.arrows.length > 0 : answer.kind === "impact" ? answer.paths.length > 0 : true;

export const NOT_KNOWN = "I don't know";

/** What the learner answered, in the words they saw, for a record someone may read later. */
export function answerWords(activity: CheckedActivity, answer: Answer | undefined): string {
  if (!answer) return NOT_KNOWN;
  if (activity.kind === "question" && answer.kind === "question") return answerText(activity.question.question, answer.response);
  if (activity.kind === "arrange" && answer.kind === "arrange") return answer.order.map((id) => activity.blocks.find((block) => block.id === id)?.text.trim().split("\n")[0]).join(" → ");
  if (activity.kind === "wire" && answer.kind === "wire") {
    const label = (id: string) => activity.nodes.find((node) => node.id === id)?.label ?? id;
    return answer.arrows.map(({ from, to }) => `${label(from)} → ${label(to)}`).join(", ") || NOT_KNOWN;
  }
  return answer.kind === "impact" ? answer.paths.join(", ") || "None of them" : NOT_KNOWN;
}

/** What an activity asks, as one text. */
export function promptOf(activity: CodeActivity): string {
  switch (activity.kind) {
    case "question": return activity.question.question.prompt;
    case "read": case "cards": case "account": return activity.title;
    case "change": return "Which files would this change touch?";
    default: return activity.prompt;
  }
}

/** An answer in the words the learner saw, for a record someone may read later. */
export function answerText(question: UiQuestion, response: UiQuestionGroupResponse): string {
  const label = (id: string) => question.choices?.find((choice) => choice.id === id)?.label ?? id;
  if (response.type === "order") return response.items.join(" → ");
  if (response.type === "rows") return response.rows.map((row) => `${row.item}: ${row.optionId ? label(row.optionId) : "no answer"}`).join("; ");
  if (response.type === "choice") return response.optionIds.map(label).join(", ");
  return response.type === "blanks" ? response.answers.join(", ") : response.answer;
}
