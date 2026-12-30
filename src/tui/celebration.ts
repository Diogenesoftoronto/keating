/**
 * What is worth a moment's light, in words and marks: a quiz passed, a deck
 * recalled, a step or a whole plan done, days of study in a row. Every mark
 * stands for a piece of the learner's own work, and only the marks that went
 * well give off sparks. What went badly is recorded where it always is and not
 * remarked upon here, and nothing is said about days that were missed.
 *
 * `motion/sparks.ts` draws it and `celebration-layer.ts` puts it on the page;
 * the transcript or the status line keeps what it says.
 */
import type { UiAction, UiDocument, UiStudyPlanItem } from "./learner-contracts.js";
import { WEEKDAYS, dayKey, daysAgo, studyRun } from "./home.js";

export interface CelebrationMark {
  /** It went well. */
  readonly lit: boolean;
  /** Earned before today; it lights up, but gives off no sparks. */
  readonly old?: boolean;
  /** Drawn in place of a tick: a weekday's initial. */
  readonly glyph?: string;
}

export interface Celebration {
  readonly label: string;
  readonly note?: string;
  readonly marks: readonly CelebrationMark[];
  /** Something is finished for good: the sparks gather into Keating's mark. */
  readonly finale?: boolean;
}

/** From this share of right answers on, a round is worth a small celebration. It is no pass mark. */
const PASS = 0.7;

/** `null` for a round that did not go well enough to make something of. */
export function roundCelebration(label: string, results: readonly boolean[], after = ""): Celebration | null {
  const right = results.filter(Boolean).length;
  if (results.length === 0 || right / results.length < PASS) return null;
  return { label, note: `${right} of ${results.length}${after}`, marks: results.map((lit) => ({ lit })) };
}

const quizCelebration = (results: readonly boolean[]) => (
  roundCelebration(results.length > 1 && results.every(Boolean) ? "Every one right" : "Quiz done", results)
);

/** Days in a row, today being the newest. Null on a first day, which has nothing to be compared with. */
export function studyDaysCelebration(studiedBefore: ReadonlySet<string>, now: Date): Celebration | null {
  const today = dayKey(now);
  const run = studyRun(studiedBefore, now);
  if (studiedBefore.has(today) || run === 0) return null;
  return {
    label: `${run + 1} days running`,
    marks: Array.from({ length: 7 }, (_, index) => {
      const day = daysAgo(now, 6 - index);
      return { glyph: WEEKDAYS[day.getDay()]!, lit: index === 6 || studiedBefore.has(dayKey(day)), old: index < 6 };
    }),
  };
}

function flatten(items: readonly UiStudyPlanItem[]): UiStudyPlanItem[] {
  return items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
}

function stepCelebration(steps: readonly { id: string; status?: string }[], doneNow: string, finished: string): Celebration | null {
  const done = (step: { id: string; status?: string }) => step.id === doneNow || step.status === "done";
  const count = steps.filter(done).length;
  if (count === 0) return null;
  const finale = count === steps.length;
  return {
    label: finale ? finished : "Step done",
    note: `${count} of ${steps.length}`,
    marks: steps.map((step) => ({ lit: done(step), old: step.id !== doneNow })),
    ...(finale ? { finale } : {}),
  };
}

/** What a completed action on `document` earned, if anything. */
export function actionCelebration(action: UiAction, document: UiDocument): Celebration | null {
  const node = document.nodes.find((candidate) => candidate.id === ("nodeId" in action ? action.nodeId : undefined));
  switch (action.type) {
    case "complete-quiz":
      // With answers still to be graded, nobody knows yet how it went.
      return node?.type === "quiz" && action.pendingGradeQuestionIds.length === 0
        ? quizCelebration(node.questions.map((question) => action.partialCredits[question.id] === 1))
        : null;
    case "complete-deck":
      return roundCelebration("Deck done", action.ratings.map(({ rating }) => rating > 0), " came back");
    case "complete-goal-step":
      return node?.type === "goal" ? stepCelebration(node.steps, action.stepId, "Goal reached") : null;
    case "complete-plan-item":
      return node?.type === "study-plan" && action.completed ? stepCelebration(flatten(node.items ?? []), action.itemId, "Plan finished") : null;
    default:
      return null;
  }
}

const record = (value: unknown) => (value && typeof value === "object" ? value as Record<string, unknown> : {});

/** What a quiz marked by the tutor's own tools earned, once no answer is waiting for a grade. */
export function gradedQuizCelebration(toolName: string, result: unknown): Celebration | null {
  if (toolName !== "quiz" && toolName !== "grade_quiz") return null;
  const { quiz, answers, objectiveResults, openEndedGrades } = record(record(result).details);
  const { questions } = record(quiz);
  if (!answers || !Array.isArray(questions)) return null;
  const results = questions.map((question) => {
    const { id } = record(question);
    const objective = record(objectiveResults)[String(id)];
    const { verdict } = record(record(openEndedGrades)[String(id)]);
    return typeof objective === "boolean" ? objective : typeof verdict === "string" ? verdict === "correct" : undefined;
  });
  return results.includes(undefined) ? null : quizCelebration(results.map(Boolean));
}
