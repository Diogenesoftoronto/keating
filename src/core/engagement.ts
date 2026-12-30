import { readFile } from "node:fs/promises";

import {
  buildEngagementTimeline as buildTimeline,
  computeTopicEngagement as computeEngagement,
  DEFAULT_ENGAGEMENT_POLICY,
  parseEngagementPolicy,
  type CoveredTopic,
  type EngagementTimeline,
  type TopicEngagement
} from "../../shared/pedagogy/engagement.js";
import { feedbackOnlyTopics, loadLearnerState } from "./learner-state.js";
import { engagementPolicyPath, learnerStatePath } from "./paths.js";
import type { EngagementPolicy, LearnerState } from "./types.js";
import { resolveTopic } from "./topics.js";
import { slugify } from "./util.js";

export { DEFAULT_ENGAGEMENT_POLICY, dueTopicsToMarkdown, engagementTimelineToMarkdown } from "../../shared/pedagogy/engagement.js";
export type { EngagementTimeline, TopicEngagement } from "../../shared/pedagogy/engagement.js";

/** A row of learner.json, or a topic the learner only reacted to, which has no mastery estimate. */
type MetTopic = Omit<LearnerState["coveredTopics"][number], "masteryEstimate"> & { masteryEstimate: number | null; confused?: boolean; basis?: string };

/** Older or hand-written learner.json rows can lack a slug, a readable date or a usable estimate. */
function coveredTopic(topic: MetTopic, now: number): CoveredTopic {
  const lastSeenAt = Date.parse(topic.lastSeen);
  const mastery = topic.masteryEstimate;
  return {
    slug: topic.slug || slugify((topic as { title?: string }).title ?? "unknown topic"),
    domain: topic.domain,
    lastSeenAt: Number.isFinite(lastSeenAt) ? lastSeenAt : now,
    masteryEstimate: typeof mastery === "number" && mastery >= 0 && mastery <= 1 ? mastery : null,
    sessionCount: Number.isFinite(topic.sessionCount) ? topic.sessionCount : 1,
    confused: topic.confused,
    ...(topic.basis ? { basis: topic.basis } : {})
  };
}

export function computeTopicEngagement(topic: MetTopic, policy: EngagementPolicy, now: Date = new Date()): TopicEngagement {
  return computeEngagement(coveredTopic(topic, now.getTime()), policy, now.getTime());
}

export function buildEngagementTimeline(
  state: { coveredTopics: MetTopic[] },
  policy: EngagementPolicy = DEFAULT_ENGAGEMENT_POLICY,
  now: Date = new Date()
): EngagementTimeline {
  return buildTimeline(state.coveredTopics.map((topic) => coveredTopic(topic, now.getTime())), policy, now.getTime());
}

export function dueTopics(
  state: { coveredTopics: MetTopic[] },
  policy: EngagementPolicy = DEFAULT_ENGAGEMENT_POLICY,
  now: Date = new Date()
): TopicEngagement[] {
  return buildEngagementTimeline(state, policy, now).topics.filter((topic) => topic.isDue);
}

const count = (value: number, one: string, many: string) => `${Number(value.toFixed(1))} ${value === 1 ? one : many}`;

/** The saved quizzes behind a topic's average, or nothing when they were not kept. */
export function quizBasis(quizzes: LearnerState["quizResults"], slug: string): string | undefined {
  const own = (quizzes ?? []).filter((quiz) => typeof quiz?.topic === "string" && resolveTopic(quiz.topic).slug === slug);
  if (own.length === 0) return undefined;
  const questions = own.reduce((sum, quiz) => sum + (Number.isFinite(quiz.total) ? quiz.total : 0), 0);
  return `${count(own.length, "quiz", "quizzes")}, ${count(questions, "question", "questions")}`;
}

/** Every topic the learner has met here, and the workspace's review settings. */
export async function loadEngagement(cwd: string): Promise<{ state: { coveredTopics: MetTopic[] }; policy: EngagementPolicy }> {
  const [learner, policy] = await Promise.all([
    loadLearnerState(learnerStatePath(cwd)),
    loadEngagementPolicy(engagementPolicyPath(cwd))
  ]);
  return { state: { coveredTopics: [...learner.coveredTopics.map((topic) => ({ ...topic, basis: quizBasis(learner.quizResults, topic.slug) })), ...feedbackOnlyTopics(learner)] }, policy };
}

export async function loadEngagementPolicy(filePath: string): Promise<EngagementPolicy> {
  try {
    return parseEngagementPolicy(JSON.parse(await readFile(filePath, "utf8")));
  } catch {
    return DEFAULT_ENGAGEMENT_POLICY;
  }
}
