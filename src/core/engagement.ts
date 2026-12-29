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
import type { EngagementPolicy, LearnerState } from "./types.js";
import { slugify } from "./util.js";

export { DEFAULT_ENGAGEMENT_POLICY, dueTopicsToMarkdown, engagementTimelineToMarkdown } from "../../shared/pedagogy/engagement.js";
export type { EngagementTimeline, TopicEngagement } from "../../shared/pedagogy/engagement.js";

/** A row of learner.json, or a topic the learner only reacted to, which has no mastery estimate. */
type MetTopic = Omit<LearnerState["coveredTopics"][number], "masteryEstimate"> & { masteryEstimate: number | null; confused?: boolean };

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
    confused: topic.confused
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

export async function loadEngagementPolicy(filePath: string): Promise<EngagementPolicy> {
  try {
    return parseEngagementPolicy(JSON.parse(await readFile(filePath, "utf8")));
  } catch {
    return DEFAULT_ENGAGEMENT_POLICY;
  }
}
