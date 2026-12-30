/** What `keating learner-state` and `/learner-state` tell the learner is on record about them. */
import { quizBasis } from "./engagement.js";
import { feedbackOnlyTopics } from "./learner-state.js";
import type { LearnerState } from "./types.js";

const day = (timestamp: string | undefined) => {
  const at = Date.parse(timestamp ?? "");
  return Number.isFinite(at) ? new Date(at).toLocaleDateString() : "at an unknown time";
};
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const cut = (text: string) => text.length > 160 ? `${text.slice(0, 160)}…` : text;

export function learnerReportLines(state: LearnerState): string[] {
  const reactions = (signal: LearnerState["feedback"][number]["signal"]) => state.feedback.filter((entry) => entry.signal === signal).length;
  const covered = state.coveredTopics.slice(-10).reverse();
  const reacted = feedbackOnlyTopics(state).slice(-10).reverse();
  const noted = state.identifiedMisconceptions.slice(-10).reverse();
  const open = state.identifiedMisconceptions.filter((entry) => !entry.addressed).length;
  const lastSession = state.sessions?.at(-1);
  return [
    `Keating was opened ${plural(state.sessions?.length ?? 0, "time")}${lastSession ? `, last on ${day(lastSession.startedAt)}` : ""}.`,
    "",
    `Topics you answered questions on: ${state.coveredTopics.length || "none yet"}`,
    ...covered.map((topic) => ` - ${topic.slug}: ${Math.round(topic.masteryEstimate * 100)}% right on average, from ${quizBasis(state.quizResults, topic.slug) ?? "answers that were not kept"}, last on ${day(topic.lastSeen)}`),
    ...(reacted.length > 0 ? [`Topics you only reacted to: ${reacted.map((topic) => topic.slug).join(", ")}`] : []),
    `Your reactions to replies: ${reactions("thumbs-up")} helped, ${reactions("thumbs-down")} did not help, ${reactions("confused")} confusing`,
    `Misconceptions the tutor noted: ${noted.length === 0 ? "none" : `${open} open, ${state.identifiedMisconceptions.length - open} put right`}`,
    ...noted.flatMap((entry) => [
      ` - ${entry.topic}: ${cut(entry.misconception)} (${entry.addressed ? "put right" : "open"}${entry.notedAt ? `, noted on ${day(entry.notedAt)}` : ""})`,
      ...(entry.evidence ? [`   You wrote: “${cut(entry.evidence)}”`] : []),
    ]),
    "",
    "Not on record: whether you answered without help, what you still know later, and whether you can use it in a new case.",
  ];
}
