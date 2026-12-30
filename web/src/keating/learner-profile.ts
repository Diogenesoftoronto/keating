/**
 * Turns the browser's durable learning events into cautious, topic-level
 * learner beliefs.  These are deliberately derived: the original feedback,
 * quiz, diagnostic, and review records remain the source of truth.
 */

import { topicKey, topicLabels } from "../../../shared/pedagogy/topic-slug";

export type LearningEvidenceKind = "feedback" | "quiz" | "diagnostic" | "review";

export interface LearningEvidence {
	topic: string;
	kind: LearningEvidenceKind;
	score: number;
	createdAt: number;
	weight: number;
	note?: string;
	/** Feedback the learner gave outright: whether it says they are confused. Unset for a reaction inferred from a chat turn. */
	confused?: boolean;
	/** A graded answer given with a hint, the material or the tutor at hand. */
	assisted?: boolean;
}

/** What the records of one topic say as they stand. Reactions to replies are not part of it. */
export interface TopicRecord {
	/** Average share right over the graded quizzes and answers; null before the first. */
	right: number | null;
	graded: number;
	/** How many of those were given with help. */
	assisted: number;
	/** Card reviews, which the learner rates themselves. */
	reviews: number;
	/** When the last of them was made; null before the first. */
	lastAt: number | null;
}

export interface LearnerTopicProfile {
	topic: string;
	/** Null until the learner has answered or reviewed something: a reaction to a reply is not knowledge of its topic. */
	mastery: number | null;
	retention: number | null;
	confidence: number;
	evidenceCount: number;
	lastEvidenceAt: number;
	/** Learner-reported friction or a tutor-supported misconception, never inferred from a score alone. */
	reportedChallenges: string[];
	status: "insufficient" | "strong" | "developing" | "needs-review";
	/** The figures to show or tell anyone. The estimates above only choose what comes next. */
	record?: TopicRecord;
}

const times = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** A topic's record in words for the tutor: how much is right, over how much, how much of it with help, and how old it is. */
export function topicRecordText(record: TopicRecord | undefined): string {
	if (!record?.lastAt) return "nothing answered yet";
	const parts = [
		...(record.right === null ? [] : [`${Math.round(record.right * 100)}% right on average over ${times(record.graded, "graded quiz or answer", "graded quizzes and answers")}${record.assisted ? `, ${record.assisted} of them with help` : ""}`]),
		...(record.reviews ? [`${times(record.reviews, "card review", "card reviews")} you rated yourself`] : []),
	];
	return `${parts.join("; ")}; last on ${new Date(record.lastAt).toISOString().slice(0, 10)}`;
}

export interface LearnerProfileSummary {
	topics: LearnerTopicProfile[];
	strengths: string[];
	weaknesses: string[];
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

function weightedMean(evidence: LearningEvidence[]): number | null {
	const totalWeight = evidence.reduce((sum, item) => sum + item.weight, 0);
	if (totalWeight <= 0) return null;
	return clamp01(evidence.reduce((sum, item) => sum + item.score * item.weight, 0) / totalWeight);
}

/**
 * Derive a compact profile from observed performance. Quizzes and scored
 * checks carry the mastery estimate, sentiment can only shade it, and spaced
 * reviews are the only source of retention.
 */
export function deriveLearnerProfile(evidence: LearningEvidence[]): LearnerProfileSummary {
	const usable = evidence
		.filter((item) => item.topic?.trim() && Number.isFinite(item.score) && item.weight > 0)
		.sort((left, right) => left.createdAt - right.createdAt);
	// Quizzes save a topic as a slug, decks as a title and feedback in the tutor's
	// words, so evidence is grouped by what the label names.
	const labels = topicLabels(usable.map((item) => item.topic));
	const byTopic = new Map<string, LearningEvidence[]>();
	for (const item of usable) {
		const key = topicKey(item.topic);
		const topicEvidence = byTopic.get(key) ?? [];
		topicEvidence.push({ ...item, score: clamp01(item.score) });
		byTopic.set(key, topicEvidence);
	}

	const topics = [...byTopic.entries()].map(([key, topicEvidence]) => {
		const topic = labels.get(key)!;
		const reactions = topicEvidence.filter((item) => item.kind === "feedback");
		const checkEvidence = topicEvidence.filter((item) => item.kind === "quiz" || item.kind === "diagnostic");
		const reviewEvidence = topicEvidence.filter((item) => item.kind === "review");
		// A review still says something about usable knowledge when there are no
		// direct checks yet, but it must not drown out a quiz or diagnostic.
		const demonstrated = checkEvidence.length > 0 ? checkEvidence : reviewEvidence;
		const mastery = demonstrated.length > 0 ? weightedMean([...reactions, ...demonstrated]) : null;
		const saysConfused = reactions.filter((item) => item.confused !== undefined).at(-1)?.confused === true;
		const retention = weightedMean(reviewEvidence);
		const totalWeight = topicEvidence.reduce((sum, item) => sum + item.weight, 0);
		const confidence = clamp01(totalWeight / 5);
		const lastEvidenceAt = Math.max(...topicEvidence.map((item) => item.createdAt));
		const reportedChallenges = [...new Set(topicEvidence
			.filter((item) => (item.kind === "feedback" || item.kind === "diagnostic") && item.score <= 0.5 && item.note?.trim())
			.map((item) => item.note!.trim())
		)].slice(-3);
		const status = mastery === null
			? saysConfused ? "needs-review" : "insufficient"
			: mastery < 0.45 || (retention !== null && retention < 0.45)
				? "needs-review"
				: confidence >= 0.35 && mastery >= 0.75 && (retention === null || retention >= 0.65)
					? "strong"
					: "developing";
		return {
			topic,
			mastery,
			retention,
			confidence,
			evidenceCount: topicEvidence.length,
			lastEvidenceAt,
			reportedChallenges,
			status,
			record: {
				right: checkEvidence.length > 0 ? checkEvidence.reduce((sum, item) => sum + item.score, 0) / checkEvidence.length : null,
				graded: checkEvidence.length,
				assisted: checkEvidence.filter((item) => item.assisted).length,
				reviews: reviewEvidence.length,
				lastAt: demonstrated.length > 0 ? Math.max(...[...checkEvidence, ...reviewEvidence].map((item) => item.createdAt)) : null,
			},
		} satisfies LearnerTopicProfile;
	}).sort((left, right) => right.lastEvidenceAt - left.lastEvidenceAt);

	return {
		topics,
		strengths: topics.filter((topic) => topic.status === "strong").map((topic) => topic.topic),
		weaknesses: topics.filter((topic) => topic.status === "needs-review").map((topic) => topic.topic),
	};
}
