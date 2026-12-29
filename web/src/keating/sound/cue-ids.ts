import type { CueId } from "./catalogue";

/** The cue for how an answer went, from the credit it earned: 1 is correct, 0 is wrong, anything between is partly there. */
export const answerCue = (credit: number): CueId => (credit >= 1 ? "quiz.correct" : credit > 0 ? "quiz.partial" : "quiz.wrong");

const GRADES = ["again", "hard", "good", "easy"] as const;
/** The cue for grading a flashcard, 0 (Again) to 3 (Easy). */
export const gradeCue = (rating: 0 | 1 | 2 | 3): CueId => `flashcard.grade.${GRADES[rating]}`;
