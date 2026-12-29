import { buildStoryQuestions, unitActivities, type CodebaseCourse, type CodebaseIndex, type CodebaseQuestion, type CodebaseStory, type QuestionBank, type QuestionDifficulty, type QuestionKind } from "./index.js";
import { reservedQuestions } from "./course-progress.js";
import { dueQuestions, isDue, type CodebaseProgress } from "./progress.js";

export const QUESTION_KIND_LABELS: Record<QuestionKind, { name: string; does: string }> = {
  locate: { name: "Locate", does: "Find where something lives" },
  structure: { name: "Structure", does: "Say what depends on what" },
  trace: { name: "Trace", does: "Follow the path the code takes" },
  read: { name: "Read", does: "Work out what a name refers to" },
  "bug-hunt": { name: "Bug hunt", does: "Spot the line that was changed" },
  why: { name: "Reasons", does: "Say what problem led to something, and what was decided" },
};

export interface RoundOptions {
  now: number;
  size?: number;
  kinds?: readonly QuestionKind[];
  module?: string;
  stopId?: string;
  /** Only questions settled by this file. */
  path?: string;
  /** Only these questions, for a round about one change. */
  only?: readonly string[];
}

export const ROUND_SIZE = 6;
/** Answers that decide how hard the next questions are. */
const RECENT_ANSWERS = 8;
const LEVELS: Record<QuestionDifficulty, number> = { easy: 0, medium: 1, hard: 2 };

/** The questions about the code, and those about the reasons people gave for it, once their record has been read. */
export function withReasons(bank: QuestionBank, index: CodebaseIndex, story: CodebaseStory | undefined): QuestionBank {
  return story ? { ...bank, questions: [...bank.questions, ...buildStoryQuestions(story, index, { seed: bank.seed })] } : bank;
}

/**
 * What practice may ask: everything but the questions a checkpoint is still
 * keeping for itself, and those the course wrote once the learner has answered
 * them, so that they come back too.
 */
export function practiceBank(bank: QuestionBank, course: CodebaseCourse | undefined, progress: CodebaseProgress | undefined): QuestionBank {
  if (!course) return bank;
  const reserved = reservedQuestions(course, progress?.course);
  const held = new Set(bank.questions.map((question) => question.id));
  const written = course.units.flatMap(unitActivities).flatMap((activity) => activity.kind === "question" && !held.has(activity.id) && !reserved.has(activity.id) && progress?.questions[activity.id] ? [activity.question] : []);
  return { ...bank, questions: [...bank.questions.filter((question) => !reserved.has(question.id)), ...written] };
}

/** How hard new questions should be: up when recent answers were right, down when they were not. */
export function targetLevel(progress: CodebaseProgress | undefined): number {
  const recent = Object.values(progress?.questions ?? {}).sort((a, b) => b.answeredAt - a.answeredAt).slice(0, RECENT_ANSWERS);
  if (recent.length < 3) return LEVELS.easy;
  const right = recent.filter((record) => record.right).length / recent.length;
  return right > 0.8 ? LEVELS.hard : right >= 0.5 ? LEVELS.medium : LEVELS.easy;
}

export function questionsFor(bank: QuestionBank, options: Omit<RoundOptions, "now" | "size">): CodebaseQuestion[] {
  return bank.questions.filter((question) =>
    (!options.kinds?.length || options.kinds.includes(question.kind))
    && (options.module === undefined || question.module === options.module)
    && (options.stopId === undefined || question.stopId === options.stopId)
    && (options.path === undefined || question.citations.some((citation) => citation.path === options.path))
    && (!options.only || options.only.includes(question.id)));
}

/**
 * A short round. What is due comes back first, then new questions about what the
 * learner has read, at a difficulty that follows their recent answers, without
 * asking the same kind or about the same file twice running when it can help it.
 */
export function composeRound(bank: QuestionBank, progress: CodebaseProgress | undefined, options: RoundOptions): CodebaseQuestion[] {
  const size = options.size ?? ROUND_SIZE;
  const pool = questionsFor(bank, options);
  const due = progress ? dueQuestions({ ...bank, questions: pool }, progress, options.now) : [];
  const fresh = pool.filter((question) => !progress?.questions[question.id]);
  // Review never crowds out everything new while there is something new to ask.
  const review = due.slice(0, Math.max(size - fresh.length, Math.ceil(size / 2)));
  const level = targetLevel(progress);
  const position = new Map(bank.questions.map((question, index) => [question.id, index]));
  const readStop = (question: CodebaseQuestion) => Boolean(question.stopId && progress?.stops[question.stopId]);
  const cost = (question: CodebaseQuestion, previous: CodebaseQuestion | undefined) =>
    (readStop(question) ? 0 : 2)
    + Math.abs(LEVELS[question.difficulty] - level)
    + (previous?.kind === question.kind ? 1.5 : 0)
    + (previous && previous.citations[0]?.path === question.citations[0]?.path ? 1.5 : 0);

  const round = [...review];
  const remaining = [...fresh];
  while (round.length < size && remaining.length) {
    const previous = round[round.length - 1];
    let best = 0;
    for (let index = 1; index < remaining.length; index += 1) {
      const difference = cost(remaining[index]!, previous) - cost(remaining[best]!, previous);
      if (difference < 0 || (difference === 0 && position.get(remaining[index]!.id)! < position.get(remaining[best]!.id)!)) best = index;
    }
    round.push(...remaining.splice(best, 1));
  }
  if (round.length < size && progress) {
    const chosen = new Set(round.map((question) => question.id));
    round.push(...pool
      .filter((question) => !chosen.has(question.id) && progress.questions[question.id] && !isDue(progress.questions[question.id], options.now))
      .sort((a, b) => progress.questions[a.id]!.answeredAt - progress.questions[b.id]!.answeredAt)
      .slice(0, size - round.length));
  }
  return round;
}
