/** What `keating learner-state` and `/learner-state` tell the learner is on record about them. */
import { quizBasis } from "./engagement.js";
import { feedbackOnlyTopics } from "./learner-state.js";
import type { LearnerState } from "./types.js";

const day = (timestamp: string | undefined) => {
  const at = Date.parse(timestamp ?? "");
  return Number.isFinite(at) ? `on ${new Date(at).toLocaleDateString()}` : "at an unknown time";
};
const cut = (text: string) => text.length > 160 ? `${text.slice(0, 160)}…` : text;

/** Files written by hand or by an earlier version can hold rows without the parts a line needs. */
const usable = <T>(rows: readonly T[] | undefined, ...parts: Array<keyof T>) => (rows ?? []).filter((row) => row && parts.every((part) => typeof row[part] === "string" && row[part] !== ""));
const averageText = (value: unknown) => typeof value === "number" && value >= 0 && value <= 1 ? `${Math.round(value * 100)}% right on average` : "no usable average";

export function learnerReportLines(state: LearnerState): string[] {
  const feedback = usable(state.feedback, "topic");
  const reactions = (signal: LearnerState["feedback"][number]["signal"]) => feedback.filter((entry) => entry.signal === signal).length;
  // The latest last, as the other lists are; the file keeps topics in the order they were first met.
  const topics = usable(state.coveredTopics, "slug").sort((left, right) => (Date.parse(left.lastSeen) || 0) - (Date.parse(right.lastSeen) || 0));
  const reacted = feedbackOnlyTopics({ feedback, coveredTopics: topics }).slice(-10).reverse();
  // The open ones first: they are what there is to come back to.
  const noted = usable(state.identifiedMisconceptions, "topic", "misconception").reverse();
  const open = noted.filter((entry) => !entry.addressed);
  const listed = [...open, ...noted.filter((entry) => entry.addressed)].slice(0, 10);
  const chats = usable(state.sessions, "startedAt");
  const lastChat = chats.at(-1);
  const left = (total: number, shown: number) => total > shown ? [`   and ${total - shown} more`] : [];
  return [
    `Chats started or reopened here: ${chats.length || "none yet"}${lastChat ? `, the last ${day(lastChat.startedAt)}` : ""}`,
    "",
    `Topics you answered questions on: ${topics.length || "none yet"}`,
    ...topics.slice(-10).reverse().map((topic) => ` - ${topic.slug}: ${averageText(topic.masteryEstimate)}, from ${quizBasis(state.quizResults, topic.slug) ?? "answers that were not kept"}, last ${day(topic.lastSeen)}`),
    ...left(topics.length, 10),
    ...(reacted.length > 0 ? [`Topics you only reacted to: ${reacted.map((topic) => topic.slug).join(", ")}`] : []),
    `Your reactions to replies: ${reactions("thumbs-up")} helped, ${reactions("thumbs-down")} did not help, ${reactions("confused")} confusing`,
    `Misconceptions the tutor noted: ${noted.length === 0 ? "none" : `${open.length} open, ${noted.length - open.length} put right`}`,
    ...listed.flatMap((entry) => [
      ` - ${entry.topic}: ${cut(entry.misconception)} (${entry.addressed ? "put right" : "open"}${entry.notedAt ? `, noted ${day(entry.notedAt)}` : ""})`,
      ...(entry.evidence ? [`   From you: “${cut(entry.evidence)}”`] : []),
    ]),
    ...left(noted.length, 10),
    "",
    "Not on record: whether you answered without help, what you still know later, and whether you can use it in a new case.",
  ];
}
