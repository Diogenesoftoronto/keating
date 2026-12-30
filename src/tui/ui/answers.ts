/** The words a learner's answer is read back in. How a quiz records it, and what it is worth, is the shared contract's. */
import { quizResponseForAnswer, type UiAnswer, type UiQuestion } from "../learner-contracts.js";

/** The parts of an answer a quiz recorded as one string, or the string itself where they would have to be guessed. */
function recordedParts(question: UiQuestion, recorded: string): UiAnswer {
  const response = quizResponseForAnswer(question, recorded);
  switch (response.type) {
    case "text": return response.answer;
    case "choice": return response.optionIds.length ? response.optionIds : response.text ?? recorded;
    case "blanks": {
      const commas = (texts: readonly string[]) => texts.join(",").split(",").length;
      return response.answers.length === commas([recorded]) || commas(question.correctAnswers ?? []) === commas([recorded]) ? response.answers : recorded;
    }
    case "order": return response.items.length === question.items?.length && response.items.every((item) => question.items!.includes(item)) ? response.items : recorded;
    case "rows": return response.rows.every((row) => row.optionId) ? response.rows : recorded;
  }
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
