/** Serialize learner answer state without applying platform readiness policy. */
import type { UiAction, UiQuestion, UiQuestionGroupResponse, UiRowAnswer } from "./ui.js";

export function questionResponse(
  question: UiQuestion,
  answer: string,
  selected: string[],
  blankAnswers: string[],
  rowSelections: string[],
  rowReasons: string[],
  order: string[] = [],
): UiQuestionGroupResponse {
  if (question.kind === "ordering") return { questionId: question.id, type: "order", items: order };
  if (question.kind === "classification" || question.kind === "matching") return {
    questionId: question.id,
    type: "rows",
    rows: (question.items ?? []).map((item, index) => ({ item, optionId: rowSelections[index] ?? "", ...(question.requireReasons ? { reason: rowReasons[index] ?? "" } : {}) })),
  };
  if (question.kind === "blanks" || question.kind === "fill_in") return { questionId: question.id, type: "blanks", answers: blankAnswers };
  if (question.choices) return { questionId: question.id, type: "choice", optionIds: selected, ...(question.allowText ? { text: answer } : {}) };
  return { questionId: question.id, type: "text", answer };
}

/** The structured answer inside an action on one question. */
export function responseForQuestionAction(
  action: Extract<UiAction, { type: "submit-answer" | "choose-option" }>,
  question: UiQuestion,
): UiQuestionGroupResponse {
  const questionId = question.id;
  if (action.type === "choose-option") return { questionId, type: "choice", optionIds: action.optionIds };
  const { answer } = action;
  // The learner wrote their own answer instead of taking one of the choices.
  if (typeof answer === "string") return question.choices ? { questionId, type: "choice", optionIds: [], text: answer } : { questionId, type: "text", answer };
  if (question.kind === "classification" || question.kind === "matching") return { questionId, type: "rows", rows: answer as UiRowAnswer[] };
  if (question.kind === "ordering") return { questionId, type: "order", items: answer as string[] };
  return { questionId, type: "blanks", answers: answer as string[] };
}

/** Whether the learner answered at all: chose, wrote, or filled at least one gap or row. */
export function responseHasAnswer(response: UiQuestionGroupResponse): boolean {
  if (response.type === "text") return response.answer.trim() !== "";
  if (response.type === "choice") return response.optionIds.length > 0 || Boolean(response.text?.trim());
  if (response.type === "blanks") return response.answers.some((answer) => answer.trim() !== "");
  if (response.type === "order") return response.items.length > 0;
  return response.rows.some((row) => row.optionId !== "" || Boolean(row.reason?.trim()));
}

/** A quiz records every answer as one string; `quizResponseForAnswer` reads it back. */
export function answerForQuizResponse(response: UiQuestionGroupResponse): string {
  if (response.type === "text") return response.answer;
  if (response.type === "choice") return response.optionIds.join(",") || (response.text ?? "");
  if (response.type === "blanks") return response.answers.join(",");
  if (response.type === "order") return response.items.join(",");
  return response.rows.map((row) => `${row.item}:${row.optionId}${row.reason ? ` (${row.reason})` : ""}`).join("; ");
}

/**
 * Restore the structured answer behind a saved quiz string. Item texts and
 * blanks may hold commas of their own, so the question decides where one value
 * ends and the next begins. When a string fits more than one reading, the one
 * that matches the answer key wins: the learner's real answer may have been it.
 */
export function quizResponseForAnswer(question: UiQuestion, answer: string): UiQuestionGroupResponse {
  const questionId = question.id;
  if (question.kind === "ordering") return { questionId, type: "order", items: savedOrder(question, answer) };
  if (question.kind === "classification" || question.kind === "matching") return { questionId, type: "rows", rows: savedRows(question, answer) };
  if (question.kind === "blanks" || question.kind === "fill_in") return { questionId, type: "blanks", answers: savedBlanks(question, answer) };
  if (question.choices) {
    const known = new Set(question.choices.map((choice) => choice.id));
    const optionIds = answer ? answer.split(",") : [];
    return question.allowText && optionIds.some((id) => !known.has(id))
      ? { questionId, type: "choice", optionIds: [], text: answer }
      : { questionId, type: "choice", optionIds };
  }
  return { questionId, type: "text", answer };
}

const looseCommas = (value: string) => value.trim().replace(/\s*,\s*/g, ",");

function savedOrder(question: UiQuestion, answer: string): string[] {
  if (!answer.trim()) return [];
  const key = question.correctAnswers ?? [];
  if (key.length > 0 && looseCommas(key.join(",")) === looseCommas(answer)) return [...key];
  return arrangementOf(question.items ?? [], looseCommas(answer)) ?? answer.split(",").map((item) => item.trim());
}

/** Enough for any real question; items built only from each other's prefixes could otherwise search for ever. */
const MAX_ARRANGEMENT_STEPS = 20_000;

/** The order of `items` that joins into `answer`, or undefined when none does. */
function arrangementOf(items: readonly string[], answer: string): string[] | undefined {
  const texts = items.map(looseCommas);
  const used = texts.map(() => false);
  const placed: string[] = [];
  let steps = 0;
  const place = (offset: number): boolean => {
    if (placed.length === texts.length) return offset === answer.length + 1;
    const tried = new Set<string>();
    for (let index = 0; index < texts.length; index += 1) {
      const text = texts[index]!;
      if (used[index] || tried.has(text) || (steps += 1) > MAX_ARRANGEMENT_STEPS) continue;
      tried.add(text);
      const end = offset + text.length;
      if (!answer.startsWith(text, offset) || (end < answer.length && answer[end] !== ",")) continue;
      used[index] = true;
      placed.push(items[index]!);
      if (place(end + 1)) return true;
      used[index] = false;
      placed.pop();
    }
    return false;
  };
  return texts.length > 0 && place(0) ? placed : undefined;
}

/** How many gaps a fill-in question shows: its declared blanks, or the markers in its prompt. */
function blankCount(question: UiQuestion): number {
  return question.blanks?.length ?? question.prompt.match(/_{3,}|\{\{blank\}\}/g)?.length ?? 0;
}

function savedBlanks(question: UiQuestion, answer: string): string[] {
  if (!answer) return [];
  const count = blankCount(question);
  if (count === 1) return [answer];
  const parts = answer.split(",");
  if (count === 0 || parts.length <= count) return parts;
  // More commas than gaps: the key shows which gaps hold them; failing that, the last gap keeps the rest.
  const keyed = question.correctAnswers?.map((value) => value.split(",").length) ?? [];
  const fits = keyed.length === count && keyed.reduce((sum, width) => sum + width, 0) === parts.length;
  const widths = fits ? keyed : [...Array.from({ length: count - 1 }, () => 1), parts.length - count + 1];
  return widths.map((width) => parts.splice(0, width).join(","));
}

function savedRows(question: UiQuestion, answer: string): UiRowAnswer[] {
  const items = question.items ?? [];
  const optionIds = ["", ...(question.choices ?? []).map((choice) => choice.id)];
  // A reason is free text that may quote another row, so a row begins only where a real option follows its item.
  const rowStart = (item: string, from: number): number => {
    for (let at = answer.indexOf(`; ${item}:`, from); at >= 0; at = answer.indexOf(`; ${item}:`, at + 1)) {
      const cell = answer.slice(at + item.length + 3);
      if (optionIds.some((id) => cell === id || cell.startsWith(`${id}; `) || cell.startsWith(`${id} (`))) return at;
    }
    return answer.length;
  };
  let offset = 0;
  return items.map((item, index) => {
    if (!answer.startsWith(`${item}:`, offset)) return { item, optionId: "" };
    const start = offset + item.length + 1;
    const next = items[index + 1];
    const end = next === undefined ? answer.length : rowStart(next, start);
    offset = end + 2;
    const [optionId = "", ...reason] = answer.slice(start, end).split(" (");
    return { item, optionId, ...(reason.length > 0 ? { reason: reason.join(" (").slice(0, -1) } : {}) };
  });
}
