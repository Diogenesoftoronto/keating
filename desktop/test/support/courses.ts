/**
 * What a learner does to a course on their own computer, done with the web app's own rules. The desktop app keeps its
 * courses in the files of the web app's server, so both must make the same course of the same change.
 */
import { ankiDeckTag, courseCardsFromAnkiDecks, summarizeAnkiImport, withDeckNameTags } from "../../../web/src/courses/course-anki";
import { artifactSourcesFromSavedWork, assembleCourseInput, safeCourseId, studyPlanFromArtifact, type CourseAssemblyInput, type SavedCourseArtifactCollections } from "../../../web/src/courses/course-assembly";
import { searchCourse } from "../../../web/src/courses/course-search";
import { courseCreateInputSchema, courseOperationSchema, courseSchema, type Course } from "../../../web/src/courses/contracts";
import { courseFromStudyPlan } from "../../../web/src/courses/from-study-plan";
import { applyCourseOperation, projectCourseForViewer } from "../../../web/src/courses/operations";
import type { FlashcardDeck } from "../../../web/src/keating/flashcard-types";

/**
 * What is different in the course after these changes, one after the other. Each was made for the course before it
 * unless it says so.
 */
export function change(course: unknown, account: string, operations: Record<string, unknown>[], now: string) {
  const before = courseSchema.parse(course);
  const after = operations.reduce<Course>((current, operation, index) => {
    const checked = courseOperationSchema.parse({ id: `op_${index + 1}`, courseId: current.id, baseRevision: current.revision, ...operation });
    return courseSchema.parse(applyCourseOperation(current, account, checked, now));
  }, before);
  return Object.fromEntries(Object.entries(after).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(before[field as keyof Course])));
}

/** Whether the server takes this change at all. */
export function fits(operation: Record<string, unknown>): boolean {
  try {
    return courseOperationSchema.safeParse({ id: "op_1", courseId: "course_1", baseRevision: 0, ...operation }).success;
  } catch {
    // The check of an address throws at a text that is none.
    return false;
  }
}

export const view = (course: unknown, account: string) => projectCourseForViewer(courseSchema.parse(course), account);

/** What a new course starts with, as the server reads it. */
export const assemble = (choice: CourseAssemblyInput) => courseCreateInputSchema.parse(assembleCourseInput(choice));

export const plan = (source: Parameters<typeof courseFromStudyPlan>[0]) => courseCreateInputSchema.parse(courseFromStudyPlan(source));

export const savedPlan = studyPlanFromArtifact;

/** Everything saved, by the names of its stores. The newest comes first. */
export const savedWork = (saved: Partial<SavedCourseArtifactCollections>) =>
  artifactSourcesFromSavedWork({ plans: [], maps: [], animations: [], verifications: [], benchmarks: [], evolutions: [], promptEvolutions: [], ...saved });

export const safeId = safeCourseId;
export const deckTag = ankiDeckTag;
export const withDeckTags = (decks: FlashcardDeck[]) => withDeckNameTags(decks);

/** The cards that decks bring, and the sentence about them. */
export function cards(decks: FlashcardDeck[], existingCards: { id?: string; front: string; back: string }[], lessonId?: string) {
  const selection = courseCardsFromAnkiDecks(decks, { existingCards, ...(lessonId ? { lessonId } : {}) });
  return { ...selection, summary: summarizeAnkiImport({ fileName: "cards.txt", decks, cardCount: 0, warnings: [], format: "text" as never }, selection) };
}

/** What people wrote to each other is left out: the desktop app does not look through it. */
export const search = (course: unknown, query: string) =>
  searchCourse(courseSchema.parse(course), query, { kinds: ["lesson", "module", "document", "artifact", "assignment", "card", "note"] });
