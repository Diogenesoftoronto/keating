/**
 * Quiz cards know their options and answers by text and save each answer as one
 * string. They are graded here by the grader every other question uses.
 */
import type { MathProblem } from "./math-verification.js";
import { gradeQuestionResponse } from "./objective-quiz.js";
import type { UiQuestion, UiQuestionGroupResponse } from "./ui.js";

export interface QuizCardQuestion {
  id: string;
  type: "multiple_choice" | "multi_select" | "true_false" | "dropdown" | "slider" | "fill_in" | "short_answer" | "transfer";
  question: string;
  options?: string[];
  blanks?: unknown[];
  min?: number;
  max?: number;
  step?: number;
  correctAnswer: string;
  correctAnswers?: string[];
  mathProblem?: MathProblem;
}

const sameOption = (left: string, right: string) => left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();

/** The one of these options that is meant. Two that differ only in capitals, such as Co and CO, are told apart by them. */
const meantOption = <T>(options: readonly T[], isExact: (option: T) => boolean, isLoose: (option: T) => boolean): T | undefined => {
  const loose = options.filter(isLoose);
  return loose.find(isExact) ?? (loose.length === 1 ? loose[0] : undefined);
};

const cardOptions = (card: QuizCardQuestion): string[] => card.options?.length ? card.options : (card.type === "true_false" ? ["True", "False"] : []);

/** The options in a saved multi-select answer. An option may hold commas of its own, so the longest that fits is read first. */
export function quizCardSelection(card: QuizCardQuestion, saved: string): string[] {
  const options = cardOptions(card).filter((option) => option.trim()).sort((left, right) => right.length - left.length);
  const selected: string[] = [];
  let rest = saved.trim();
  while (rest) {
    const fitting = options.filter((text) => {
      const next = rest.slice(text.trim().length).trimStart();
      return sameOption(rest.slice(0, text.trim().length), text) && (!next || next.startsWith(","));
    });
    const longest = fitting.filter((text) => text.trim().length === fitting[0]!.trim().length);
    const option = meantOption(longest, (text) => rest.startsWith(text.trim()), () => true);
    const comma = rest.indexOf(",");
    const end = option ? option.trim().length : comma < 0 ? rest.length : comma;
    const part = option ?? rest.slice(0, end).trim();
    if (part) selected.push(part);
    rest = rest.slice(end).trimStart().slice(1).trimStart();
  }
  return selected;
}

/** Credit from 0 to 1 for a saved answer, or undefined when only a teacher can decide it. */
export function quizCardCredit(card: QuizCardQuestion, saved: string): number | undefined {
  const questionId = card.id;
  const texts = cardOptions(card);
  const choice = card.type === "multiple_choice" || card.type === "multi_select" || card.type === "true_false" || card.type === "dropdown";
  const idOf = (text: string) => {
    const index = meantOption([...texts.keys()], (at) => texts[at]!.trim() === text.trim(), (at) => sameOption(texts[at]!, text));
    return index === undefined ? text : `option-${index}`;
  };
  const key = (values: string[]) => choice ? values.map(idOf) : values;
  const question: UiQuestion = {
    id: questionId, prompt: card.question, kind: card.type,
    ...(choice ? { choices: texts.map((label, index) => ({ id: `option-${index}`, label })) } : {}),
    ...(card.blanks?.length ? { blanks: card.blanks.map(() => ({})) } : {}),
    ...(card.min !== undefined ? { min: card.min } : {}),
    ...(card.max !== undefined ? { max: card.max } : {}),
    ...(card.step !== undefined ? { step: card.step } : {}),
    ...(card.type === "multi_select" || card.type === "fill_in"
      ? { correctAnswers: key(card.correctAnswers ?? [card.correctAnswer]) }
      : { correctAnswer: key([card.correctAnswer])[0] }),
    // The verifier reads the key as text, whatever kind of question it stands in.
    ...(card.mathProblem ? { mathProblem: card.mathProblem, correctAnswer: card.correctAnswer } : {}),
  };
  const picked = !saved.trim() ? [] : card.type === "multi_select" ? quizCardSelection(card, saved) : [saved];
  const response: UiQuestionGroupResponse = choice
    ? { questionId, type: "choice", optionIds: picked.map(idOf) }
    : card.type === "fill_in" && card.blanks?.length
      ? { questionId, type: "blanks", answers: saved.split("|").map((part) => part.trim()) }
      : { questionId, type: "text", answer: saved };
  return gradeQuestionResponse(question, response);
}
