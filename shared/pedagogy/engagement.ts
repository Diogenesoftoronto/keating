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
  /** What the estimate rests on, such as "2 quizzes, 9 questions". */
  basis?: string;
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

const URGENCY_WORDS: Record<UrgencyLabel, string> = { critical: "Long overdue", high: "Overdue", moderate: "Due", low: "Due", fresh: "Due" };

/** Rounded to tens: a finer figure would look like a measurement. */
function keptText(retention: number | null): string {
  return retention === null ? "unknown" : `perhaps ${Math.round(retention * 10) * 10}%`;
}

function averageText(average: number | null): string {
  return average === null ? "nothing answered" : `${(average * 100).toFixed(0)}%`;
}

const basisText = (topic: TopicEngagement) => topic.masteryEstimate === null ? "a reaction to a reply" : topic.basis ?? "not recorded";
const dateText = (at: number) => new Date(at).toLocaleDateString();

export function engagementTimelineToMarkdown(timeline: EngagementTimeline): string {
  const { summary, policy } = timeline;
  const lines = [
    "# Engagement Timeline",
    "",
    `Generated: ${new Date(timeline.generatedAt).toLocaleString()}`,
    "",
    "## Summary",
    "",
    `- **Topics with a record:** ${summary.totalTopics}`,
    `- **Due for another look:** ${summary.dueCount}`,
    `- **Longest since the last record:** ${summary.totalTopics === 0 ? "none yet" : formatDaysAgo(summary.oldestUnreviewedDays)}`,
    "",
  ];

  if (timeline.topics.length === 0) {
    lines.push("Nothing is recorded yet. A topic appears here after a quiz or a reaction to a reply.");
    return `${lines.join("\n")}\n`;
  }

  lines.push(
    "## Topics",
    "",
    "| Topic | Last record | Average so far | Rests on | Still known, a guess | Another look |",
    "| --- | --- | ---: | --- | --- | --- |",
  );
  for (const topic of timeline.topics) {
    const next = topic.isDue ? `**${URGENCY_WORDS[topic.urgencyLabel]}**` : topic.nextReviewAt === null ? "none planned" : dateText(topic.nextReviewAt);
    lines.push(`| **${topic.title}** (${topic.domain}) | ${formatDaysAgo(topic.daysSinceLastSeen)}, ${dateText(topic.lastSeenAt)} | ${averageText(topic.masteryEstimate)} | ${basisText(topic)} | ${keptText(topic.estimatedRetention)} | ${next} |`);
  }
  lines.push(
    "",
    "### What these figures are",
    "",
    "- **Average so far** is the share right over the graded answers, or the learner's own card ratings where nothing was graded. It does not show that they answered alone.",
    `- **Still known** is a guess, not a measurement. It starts at that average and halves about every ${Number(policy.retentionHalfLifeDays.toFixed(1))} days, sooner after a low average and later after a high one. Only answering again shows what is still known.`,
    "- Whether a topic can be used in a new case is not recorded.",
    "",
  );
  return `${lines.join("\n")}\n`;
}

export function dueTopicsToMarkdown(topics: readonly TopicEngagement[]): string {
  if (topics.length === 0) {
    return "# Due Topics\n\nNo topic is due for another look.\n";
  }
  const lines = [
    "# Due Topics",
    "",
    `${topics.length} topic${topics.length === 1 ? " is" : "s are"} due for another look:`,
    "",
  ];
  for (const topic of topics) {
    lines.push(
      `### ${topic.title}`,
      `- Domain: ${topic.domain}`,
      `- ${URGENCY_WORDS[topic.urgencyLabel]}: last record ${formatDaysAgo(topic.daysSinceLastSeen)}, ${dateText(topic.lastSeenAt)}`,
      ...(topic.masteryEstimate === null
        ? ["- Nothing answered yet; the last reaction was that this was confusing"]
        : [`- Average then: ${averageText(topic.masteryEstimate)}, from ${topic.basis ?? "answers that were not kept"}`, `- Still known: ${keptText(topic.estimatedRetention)}, a guess from that average and the time since`]),
      "",
    );
  }
  return `${lines.join("\n")}\n`;
}
