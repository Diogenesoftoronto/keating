/**
 * Browse local or hosted courses and prepare a lesson.
 */
import { courseLessonOption, courseLessonPrompt, courseLessonRow, courseLessons, courseMarkdown, courseOption, courseRow, listTuiCourses } from "../../courses.js";
import { sanitizeDiagnostic } from "../../view-model.js";
import type { HostContext } from "../context.js";
import { busySurfaceNotice, chooseFrom, restoreIdleStatus } from "./common.js";

export type CoursesDeps = Pick<HostContext, "cwd" | "dialogs" | "state" | "view">;

export async function showCourses(deps: CoursesDeps): Promise<void> {
  const { cwd, dialogs } = deps;
  const { appendEntry, status, composer: input } = deps.view;
  if (busySurfaceNotice(deps, "Courses")) return;
  status.content = "Loading courses…";
  try {
    const courses = await listTuiCourses(cwd);
    if (courses.length === 0) {
      appendEntry({
        id: `courses-empty-${Date.now()}`,
        kind: "notice",
        title: "No courses available",
        body: "Add a course JSON snapshot under .keating/courses/ or set KEATING_COURSES_ORIGIN for a hosted read-through. The web course workspace remains available through /shell or keating web.",
      });
      return;
    }
    const course = await chooseFrom(dialogs, "Courses", courses, (candidate, index) => ({ option: courseOption(candidate, index), row: courseRow(candidate) }));
    if (!course) return;
    const lessons = courseLessons(course);
    const outline = { option: "Show the course outline", row: { group: "Course", label: "Show the outline", detail: "every lesson, with its aims" } };
    const chosen = await chooseFrom(dialogs, `${course.title} · choose a lesson`, [...lessons, null], (item, index) => (
      item ? { option: courseLessonOption(item.module, item.lesson, index), row: courseLessonRow(item.module, item.lesson) } : outline
    ));
    if (chosen === undefined) return;
    if (chosen === null) {
      appendEntry({ id: `course-${Date.now()}`, kind: "artifact", title: course.title, body: courseMarkdown(course), detail: course.source === "remote" ? "Hosted course snapshot" : "Local course snapshot" });
      return;
    }
    const { lesson } = chosen;
    const action = await dialogs.presentSelect(`Lesson\n${lesson.title}`, ["Start lesson in composer", "Show lesson here"], {
      ...(lesson.summary ? { message: lesson.summary } : {}),
      descriptions: new Map([["Start lesson in composer", "a question to open with, yours to edit"], ["Show lesson here", "read it first"]]),
    });
    if (action === "Start lesson in composer") {
      input.value = courseLessonPrompt(course, lesson);
      appendEntry({ id: `course-prompt-${Date.now()}`, kind: "notice", title: "Lesson prepared", body: "Its opening is in the composer. Edit it, then press Enter." });
    } else if (action === "Show lesson here") {
      appendEntry({ id: `course-lesson-${Date.now()}`, kind: "artifact", title: lesson.title, body: [lesson.summary, lesson.reading, lesson.exercise ? `**Exercise:** ${lesson.exercise.prompt}` : ""].filter(Boolean).join("\n\n") });
    }
  } catch (error) {
    appendEntry({ id: `courses-error-${Date.now()}`, kind: "error", title: "Courses unavailable", body: `${sanitizeDiagnostic(error)}\n\nNo course state was changed. Add a local snapshot or use /shell for the hosted course workspace.` });
  } finally {
    restoreIdleStatus(deps);
  }
}
