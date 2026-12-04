import type { UiAction, UiLanguagePracticeNode, UiLanguageRound, UiLanguageRoundResult } from "@keating/learner-contracts";
import { normalizeLanguagePracticeAnswer } from "@keating/learner-contracts";

export type LanguageCompletion = Omit<Extract<UiAction, { type: "complete-language-practice" }>, "schemaVersion" | "documentId" | "documentRevision" | "idempotencyKey">;

/** Case and sentence punctuation are forgiving; accents and words still matter. */
/**
 * Whether the round in progress holds the learner's work: tapped words, typed
 * text, a checked attempt or a recording. These live only in state until the
 * round finishes, so stale-build recovery must not reload over them.
 */
export function languageRoundHasWork(round: { selected: readonly string[]; text: string; attempts: number; recordingState: string; recordingUrl?: string }): boolean {
  return round.selected.length > 0 || round.text.trim() !== "" || round.attempts > 0 || round.recordingState !== "idle" || Boolean(round.recordingUrl);
}

export function normalizeLanguageAnswer(value: string): string {
  return normalizeLanguagePracticeAnswer(value);
}

export function checkLanguageAnswer(round: UiLanguageRound, answer: string | readonly string[]): boolean {
  if (round.kind === "pronunciation") return false;
  if (round.kind === "word-order") return Array.isArray(answer) && answer.length === round.correctOrder.length && answer.every((id, index) => id === round.correctOrder[index]);
  return typeof answer === "string" && round.acceptedAnswers.some((accepted) => normalizeLanguageAnswer(accepted) === normalizeLanguageAnswer(answer));
}

export function languageReferenceAnswer(round: UiLanguageRound): string {
  if (round.kind === "word-order") return round.correctOrder.map((id) => round.tokens.find((token) => token.id === id)?.label ?? "").join(" ");
  return round.kind === "pronunciation" ? round.text : round.acceptedAnswers[0] ?? round.text;
}

export function languageCompletion(node: UiLanguagePracticeNode, rounds: UiLanguageRoundResult[], totalMs: number): LanguageCompletion {
  return {
    type: "complete-language-practice",
    nodeId: node.id,
    rounds,
    correct: rounds.filter((round) => round.outcome === "correct").length,
    objectiveTotal: node.rounds.filter((round) => round.kind !== "pronunciation").length,
    pronunciationPracticed: rounds.filter((round) => round.outcome === "practiced").length,
    totalMs: Math.max(0, Math.round(totalMs)),
  };
}
