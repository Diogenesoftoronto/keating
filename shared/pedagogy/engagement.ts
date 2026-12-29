import { topicTitle } from "./topic-slug.js";
import type { EngagementPolicy } from "./types.js";

export const DEFAULT_ENGAGEMENT_POLICY: EngagementPolicy = {
  name: "spaced-revisit-default",
  retentionHalfLifeDays: 7,
  dueThreshold: 0.5,
  minReviewIntervalDays: 1,
  urgencyTiers: [21, 14, 7, 3],
};

const MS_PER_DAY = 86_400_000;
const MAX_POLICY_DAYS = 3_650;

export type UrgencyLabel = "critical" | "high" | "moderate" | "low" | "fresh";

export interface CoveredTopic {
  slug: string;
  domain: string;
  lastSeenAt: number;
  /** Null when the learner met the topic without answering or reviewing anything in it. */
  masteryEstimate: number | null;
  sessionCount: number;
  /** The learner's latest reaction to the topic was confusion. */
  confused?: boolean;
}

export interface TopicEngagement extends CoveredTopic {
  title: string;
  daysSinceLastSeen: number;
  /** Null without a mastery estimate: nothing is known that could fade. */
  estimatedRetention: number | null;
  isDue: boolean;
  /** 0–1, higher = more urgent */
  urgency: number;
  urgencyLabel: UrgencyLabel;
  /** Null when nothing calls for a review. */
  nextReviewAt: number | null;
}

export interface EngagementTimeline {
  generatedAt: number;
  policy: EngagementPolicy;
  topics: TopicEngagement[];
  summary: {
    totalTopics: number;
    dueCount: number;
    criticalCount: number;
    /** Null when no topic has a mastery estimate. */
    averageRetention: number | null;
    oldestUnreviewedDays: number;
  };
}

/** Settings a saved policy leaves out, or that could never schedule a review, keep their standard value. */
export function parseEngagementPolicy(value: unknown): EngagementPolicy {
  const saved = (value && typeof value === "object" ? value : {}) as Partial<Record<keyof EngagementPolicy, unknown>>;
  const within = (candidate: unknown, min: number, max: number): candidate is number =>
    typeof candidate === "number" && candidate >= min && candidate <= max;
  const tiers = saved.urgencyTiers;
  return {
    name: typeof saved.name === "string" && saved.name ? saved.name : DEFAULT_ENGAGEMENT_POLICY.name,
    retentionHalfLifeDays: within(saved.retentionHalfLifeDays, Number.MIN_VALUE, MAX_POLICY_DAYS) ? saved.retentionHalfLifeDays : DEFAULT_ENGAGEMENT_POLICY.retentionHalfLifeDays,
    dueThreshold: within(saved.dueThreshold, Number.MIN_VALUE, 1) ? saved.dueThreshold : DEFAULT_ENGAGEMENT_POLICY.dueThreshold,
    minReviewIntervalDays: within(saved.minReviewIntervalDays, 0, MAX_POLICY_DAYS) ? saved.minReviewIntervalDays : DEFAULT_ENGAGEMENT_POLICY.minReviewIntervalDays,
    urgencyTiers: Array.isArray(tiers) && tiers.length === 4 && tiers.every((days) => within(days, 0, MAX_POLICY_DAYS))
      ? tiers as EngagementPolicy["urgencyTiers"]
      : DEFAULT_ENGAGEMENT_POLICY.urgencyTiers,
  };
}

/** Higher mastery fades more slowly: from half the policy's half-life up to twice as long. */
function halfLifeDays(mastery: number, policy: EngagementPolicy): number {
  return policy.retentionHalfLifeDays * (0.5 + mastery * 1.5);
}

/** Days until estimated retention falls to the threshold, and never sooner than the shortest interval between reviews. */
function reviewWaitDays(mastery: number, policy: EngagementPolicy): number {
  const untilFaded = mastery > policy.dueThreshold ? halfLifeDays(mastery, policy) * Math.log2(mastery / policy.dueThreshold) : 0;
  return Math.max(policy.minReviewIntervalDays, untilFaded);
}

function overdueLabel(daysSince: number, tiers: EngagementPolicy["urgencyTiers"]): UrgencyLabel {
  if (daysSince >= tiers[0]) return "critical";
  if (daysSince >= tiers[1]) return "high";
  if (daysSince >= tiers[2]) return "moderate";
  return "low";
}

/**
 * When a topic should come back. Retention is estimated from an exponential
 * decay inspired by Ebbinghaus, never measured. A topic without a mastery
 * estimate comes back only when the learner last said it confused them.
 */
export function computeTopicEngagement(topic: CoveredTopic, policy: EngagementPolicy, now: number = Date.now()): TopicEngagement {
  const mastery = topic.masteryEstimate;
  // Another device's clock can be ahead of this one.
  const daysSince = Math.max(0, now - topic.lastSeenAt) / MS_PER_DAY;
  const retention = mastery === null ? null : mastery * 2 ** (-daysSince / halfLifeDays(mastery, policy));
  const waitDays = mastery !== null ? reviewWaitDays(mastery, policy) : topic.confused ? policy.minReviewIntervalDays : null;
  const isDue = waitDays !== null && daysSince >= waitDays;
  const shortfall = retention === null ? 0 : Math.max(0, 1 - retention / policy.dueThreshold);
  return {
    ...topic,
    title: topicTitle(topic.slug.replace(/-/g, " ")),
    daysSinceLastSeen: daysSince,
    estimatedRetention: retention,
    isDue,
    urgency: isDue && daysSince >= 1 ? Math.min(1, shortfall + 0.3) : 0,
    urgencyLabel: daysSince < 1 ? "fresh" : isDue ? overdueLabel(daysSince, policy.urgencyTiers) : "low",
    nextReviewAt: waitDays === null ? null : topic.lastSeenAt + waitDays * MS_PER_DAY,
  };
}

/** Every covered topic, the most urgent first. */
export function buildEngagementTimeline(
  coveredTopics: readonly CoveredTopic[],
  policy: EngagementPolicy = DEFAULT_ENGAGEMENT_POLICY,
  now: number = Date.now(),
): EngagementTimeline {
  const topics = coveredTopics.map((topic) => computeTopicEngagement(topic, policy, now)).sort((a, b) => b.urgency - a.urgency);
  const retention = topics.flatMap((topic) => topic.estimatedRetention ?? []);
  return {
    generatedAt: now,
    policy,
    topics,
    summary: {
      totalTopics: topics.length,
      dueCount: topics.filter((topic) => topic.isDue).length,
      criticalCount: topics.filter((topic) => topic.urgencyLabel === "critical").length,
      averageRetention: retention.length > 0 ? retention.reduce((sum, value) => sum + value, 0) / retention.length : null,
      oldestUnreviewedDays: Math.max(0, ...topics.map((topic) => topic.daysSinceLastSeen)),
    },
  };
}

export function getDueTopics(
  coveredTopics: readonly CoveredTopic[],
  policy: EngagementPolicy = DEFAULT_ENGAGEMENT_POLICY,
  now: number = Date.now(),
): TopicEngagement[] {
  return buildEngagementTimeline(coveredTopics, policy, now).topics.filter((topic) => topic.isDue);
}

export function formatDaysAgo(days: number): string {
  if (days < 1) return "today";
  if (days < 2) return "1 day ago";
  if (days < 7) return `${Math.floor(days)} days ago`;
  if (days < 14) return "1 week ago";
  if (days < 30) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 60) return "1 month ago";
  return `${Math.floor(days / 30)} months ago`;
}

const URGENCY_EMOJI: Record<UrgencyLabel, string> = { critical: "🔴", high: "🟠", moderate: "🟡", low: "🟢", fresh: "✨" };

function statusEmoji(topic: TopicEngagement): string {
  return topic.masteryEstimate === null && !topic.isDue ? "⚪" : URGENCY_EMOJI[topic.urgencyLabel];
}

function retentionText(retention: number | null): string {
  if (retention === null) return "unknown";
  const filled = Math.round(retention * 10);
  return `${"█".repeat(filled)}${"░".repeat(10 - filled)} ${(retention * 100).toFixed(0)}%`;
}

function masteryText(mastery: number | null): string {
  return mastery === null ? "not assessed" : `${(mastery * 100).toFixed(0)}%`;
}

export function engagementTimelineToMarkdown(timeline: EngagementTimeline): string {
  const { summary } = timeline;
  const lines = [
    "# Engagement Timeline",
    "",
    `Generated: ${new Date(timeline.generatedAt).toLocaleString()}`,
    "",
    "## Summary",
    "",
    `- **Topics tracked:** ${summary.totalTopics}`,
    `- **Due for review:** ${summary.dueCount}`,
    `- **Critical:** ${summary.criticalCount}`,
    `- **Average retention:** ${summary.averageRetention === null ? "unknown" : `${(summary.averageRetention * 100).toFixed(1)}%`}`,
    `- **Oldest unreviewed:** ${formatDaysAgo(summary.oldestUnreviewedDays)}`,
    "",
  ];

  if (timeline.topics.length === 0) {
    lines.push("No topics covered yet. Start a lesson to begin tracking.");
    return `${lines.join("\n")}\n`;
  }

  lines.push(
    "## Topics",
    "",
    "| Status | Topic | Last Seen | Retention | Mastery | Sessions | Next Review |",
    "| :---: | --- | --- | --- | ---: | ---: | --- |",
  );
  for (const topic of timeline.topics) {
    const nextReview = topic.isDue ? "**NOW**" : topic.nextReviewAt === null ? "none planned" : new Date(topic.nextReviewAt).toLocaleDateString();
    lines.push(`| ${statusEmoji(topic)} | **${topic.title}** (${topic.domain}) | ${formatDaysAgo(topic.daysSinceLastSeen)} | ${retentionText(topic.estimatedRetention)} | ${masteryText(topic.masteryEstimate)} | ${topic.sessionCount} | ${nextReview} |`);
  }
  lines.push(
    "",
    "### Legend",
    "",
    "- 🔴 Critical — severely overdue, retention critically low",
    "- 🟠 High — significantly overdue, review soon",
    "- 🟡 Moderate — approaching review threshold",
    "- 🟢 Low — retention adequate, no rush",
    "- ✨ Fresh — recently covered",
    "- ⚪ Not assessed — no answers or reviews to estimate from",
    "",
  );
  return `${lines.join("\n")}\n`;
}

export function dueTopicsToMarkdown(topics: readonly TopicEngagement[]): string {
  if (topics.length === 0) {
    return "# Due Topics\n\n✅ All topics are up to date! No reviews needed right now.\n";
  }
  const lines = [
    "# Due Topics",
    "",
    `${topics.length} topic${topics.length === 1 ? "" : "s"} due for review:`,
    "",
  ];
  for (const topic of topics) {
    lines.push(
      `### ${statusEmoji(topic)} ${topic.title}`,
      `- Domain: ${topic.domain}`,
      `- Last seen: ${formatDaysAgo(topic.daysSinceLastSeen)}`,
      ...(topic.masteryEstimate === null
        ? ["- Not assessed yet; the learner last said this was confusing"]
        : [`- Retention: ${retentionText(topic.estimatedRetention)}`, `- Mastery at last review: ${masteryText(topic.masteryEstimate)}`]),
      `- Sessions: ${topic.sessionCount}`,
      "",
    );
  }
  return `${lines.join("\n")}\n`;
}
