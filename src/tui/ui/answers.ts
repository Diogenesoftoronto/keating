/** What learners answer: the string a quiz records it as, and the words it is read back in. */
import type { UiAnswer, UiQuestion, UiQuestionGroupResponse, UiRowAnswer } from "../learner-contracts.js";

/** An answer as a quiz records it, in one string. The web and mobile apps write the same one. */
export function answerForQuizResponse(response: UiQuestionGroupResponse): string {
  switch (response.type) {
    case "text": return response.answer;
    case "choice": return response.optionIds.join(",") || (response.text ?? "");
    case "blanks": return response.answers.join(",");
    case "order": return response.items.join(",");
    case "rows": return response.rows.map(({ item, optionId, reason }) => `${item}:${optionId}${reason ? ` (${reason})` : ""}`).join("; ");
  }
}

function recordedRows(items: readonly string[], recorded: string): UiRowAnswer[] | undefined {
  const rows: UiRowAnswer[] = [];
  let rest = recorded;
  for (const [index, item] of items.entries()) {
    const next = items[index + 1];
    const end = next === undefined ? rest.length : rest.indexOf(`; ${next}:`);
    if (end < 0 || !rest.startsWith(`${item}:`)) return undefined;
    const [, optionId, reason] = /^(\S+)(?: \(([^]*)\))?$/.exec(rest.slice(item.length + 1, end)) ?? [];
    if (optionId === undefined) return undefined;
    rows.push({ item, optionId, ...(reason ? { reason } : {}) });
    rest = rest.slice(end + 2);
  }
  return rows;
}

/** The parts of a recorded answer, or the string itself where it has none or they cannot be told apart. */
function recordedParts({ blanks = [], choices, items = [], kind }: UiQuestion, recorded: string): UiAnswer {
  if (kind === "classification" || kind === "matching") return recordedRows(items, recorded) ?? recorded;
  const parts = recorded.split(",");
  const known = choices?.length
    ? parts.every((id) => choices.some((choice) => choice.id === id))
    : parts.length === (kind === "ordering" ? items.length : blanks.length);
  return known ? parts : recorded;
}

/** An answer in the words of its question, as Markdown: a list where it has several parts, numbered where their order counts. */
export function answerMarkdown(question: UiQuestion, answer: UiAnswer): string {
  const given = typeof answer === "string" ? recordedParts(question, answer) : answer;
  if (typeof given === "string") return given;
  const label = (id: string) => question.choices?.find((choice) => choice.id === id)?.label ?? id;
  const parts = given.map((part) => (
    typeof part === "string" ? label(part) : `${part.item}: ${label(part.optionId)}${part.reason ? ` — ${part.reason}` : ""}`
  ));
  if (parts.length < 2) return parts.join("");
  const ordered = question.kind === "ordering" || question.kind === "blanks" || question.kind === "fill_in";
  return parts.map((part, index) => `${ordered ? `${index + 1}.` : "-"} ${part}`).join("\n");
}
