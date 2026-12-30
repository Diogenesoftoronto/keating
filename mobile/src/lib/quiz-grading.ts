/**
 * What a finished quiz card scores, and the turns that report cards back to the
 * teacher. Answers are graded by the shared contract; written ones wait for the
 * teacher's verdict.
 *
 * React Native imports stay out of this module so it can run under `bun test`.
 */
import { quizCardCredit } from "@keating/learner-contracts";
import type { QuestionField, QuizQuestion } from "./interactive-tags";

/** 1 for right, 0 for not, undefined while only the teacher can decide. */
export const questionCredit: (question: QuizQuestion, answer: string) => number | undefined = quizCardCredit;

export interface QuizScore {
  /** Graded questions answered right. */
  correct: number;
  /** Questions that could be graded here. */
  graded: number;
  /** Answers only the teacher can judge. */
  pending: number;
}

export function scoreQuiz(questions: QuizQuestion[], answers: Record<string, string>): QuizScore {
  const credits = questions.flatMap((question) => questionCredit(question, answers[question.id] ?? "") ?? []);
  return { correct: credits.filter((credit) => credit === 1).length, graded: credits.length, pending: questions.length - credits.length };
}

/**
 * Builds the user turn sent back to the teacher after a quiz. Open-ended items
 * are flagged explicitly so the teacher knows which answers still need a real
 * verdict.
 */
export function buildQuizReport(topic: string, questions: QuizQuestion[], answers: Record<string, string>): string {
  const score = scoreQuiz(questions, answers);
  const lines = [
    `I finished the ${topic} quiz: ${score.correct}/${score.graded} correct${score.pending ? `, ${score.pending} for you to judge` : ""}.`,
    "",
  ];
  for (const question of questions) {
    const answer = (answers[question.id] ?? "").trim() || "(blank)";
    const credit = questionCredit(question, answers[question.id] ?? "");
    if (credit === undefined) {
      lines.push(`- [open-ended] ${question.question} → my answer: "${answer}" (reference: "${question.correctAnswer}")`);
    } else {
      lines.push(`- ${question.question} → my answer: "${answer}" ${credit === 1 ? "✓" : "✗"}`);
    }
  }
  lines.push("");
  if (score.pending) {
    lines.push(
      "Grade the open-ended answers by meaning rather than exact wording — the reference is one acceptable answer, not the only one.",
    );
  }
  lines.push("Review what I missed and tell me what to work on next.");
  return lines.join("\n");
}

/** Builds the user turn sent back after an ask-the-learner form. */
export function buildQuestionReport(
  fields: QuestionField[],
  answers: string[],
  topic?: string,
): string {
  const lines = [topic ? `Here are my answers about ${topic}:` : "Here are my answers:", ""];
  fields.forEach((field, index) => {
    const answer = (answers[index] ?? "").trim() || "(skipped)";
    lines.push(`- ${field.header ? `${field.header}: ` : ""}${field.question} → ${answer}`);
  });
  lines.push("");
  lines.push("Use these to pitch the next step at the right level.");
  return lines.join("\n");
}
