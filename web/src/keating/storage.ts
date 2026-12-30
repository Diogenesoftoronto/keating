import type { SubmittedGradeTarget } from "./judgement/submitted-grade-execution";
/**
 * Browser-compatible Keating storage using IndexedDB
 * Replaces Node.js filesystem operations from src/core/
 */

import { collectCommittedQuizPerformance } from "./judgement/quiz-performance";
import { advanceGoalStep, type GoalStepStatus, type LearnerGoal } from "./goals";
import { studyPriorityKey, topicLabels } from "../../../shared/pedagogy/topic-slug";
import { inferBrowserLearnerTurnSignal, type QuizQuestionGrade } from "./core";
import { deriveLearnerProfile, type LearnerTopicProfile } from "./learner-profile";
import { learnerMessage, learnerWords, quotesLearner } from "../../../shared/learner-words";
import { quizEvidenceScore, type QuizResultRecord } from "./quiz-evidence";
import type { Flashcard, FlashcardDeck, FlashcardSrsState, SrsRating } from "./flashcard-types";
import { applyReview, initialSrsState, type ReviewOutcome } from "./srs";
import { isPresentationTwin, withoutPresentationTwins } from "./openui/presentation-twins";
import { browserQuestionGradeInput, reviewBrowserQuestionChecks, type BrowserQuestionJudgement } from "./judgement/browser-grading";
import { createWebJudgementRuntime, type WebJudgementRuntime } from "./judgement/runtime";
import type { JudgementLabelRecord, TurnJudgementRecord } from "./judgement/turn-records";
export type { JudgementLabelRecord, TurnJudgementRecord } from "./judgement/turn-records";
import {
	UI_ACTION_JOURNAL_KIND,
	UI_CONTRACT_VERSION,
	UiActionReplayConflictError,
	canonicalUiAction,
	cardReviewEvidence,
	compareContractTimestamps,
	gradeSubmittedAnswer,
	isSemanticAssessmentQuestion,
	quizResponseForAnswer,
	receiptForUiAction,
	responseForQuestionAction,
	validateUiActionAgainstDocument,
	validateUiActionJournal,
	validateUiDocument,
	type UiAction,
	type UiActionJournal,
	type UiActionReceipt,
	type UiActionResult,
	type UiDeckCard,
	type UiDocument,
	type UiDocumentNode,
	type UiQuestion,
	type UiQuestionGroupResponse,
	type UiStudyPlanItem,
	type OpenResponseGradeInput,
	verdictCredit,
} from "@keating/learner-contracts";
export type { Flashcard, FlashcardDeck, FlashcardSrsState } from "./flashcard-types";
export { quizEvidenceScore, type QuizResultRecord } from "./quiz-evidence";

const DB_NAME = "keating-db";
const DB_VERSION = 10;
const LEARNER_STATE_SCHEMA_VERSION = 3;
const META_STORE = "_meta";
const OPENUI_ACTION_JOURNAL_PREFIX = "openui-action-journal:v1:";
export const LEARNING_EVIDENCE_CHANGED_EVENT = "keating:learning-evidence-changed";
export const LEARNING_HISTORY_REPLACEMENT_EVENT = "keating:learning-history-replacement";
export const QUESTION_JUDGEMENT_CHANGED_EVENT = "keating:question-judgement-changed";

// Store names
const STORES = {
	LESSON_PLANS: "lesson-plans",
	LESSON_MAPS: "lesson-maps",
	ANIMATIONS: "animations",
	VERIFICATIONS: "verifications",
	BENCHMARKS: "benchmarks",
	EVOLUTIONS: "evolutions",
	POLICIES: "policies",
	FEEDBACK: "feedback",
	LEARNER_STATE: "learner-state",
	PROMPT_EVOLUTIONS: "prompt-evolutions",
	IMPROVEMENTS: "improvements",
	GOALS: "goals",
	QUIZ_RESULTS: "quiz-results",
	DECKS: "decks",
	CARD_REVIEWS: "card-reviews",
	QUESTION_CHECKS: "question-checks",
	OPENUI_PRESENTATIONS: "openui-presentations",
	TEACHING_DRAFT_RECEIPTS: "teaching-draft-receipts",
	TURN_JUDGEMENTS: "turn-judgements",
	JUDGEMENT_LABELS: "judgement-labels",
} as const;

export interface KeatingStoragePortableData {
	lessonPlans: LessonPlan[];
	lessonMaps: LessonMap[];
	animations: Animation[];
	verifications: Verification[];
	benchmarks: BenchmarkResult[];
	evolutions: EvolutionResult[];
	policies: Policy[];
	feedback: FeedbackEntry[];
	learnerState: LearnerState;
	promptEvolutions: PromptEvolutionResult[];
	improvements: ImprovementAttemptRecord[];
	goals: LearnerGoal[];
	quizResults: QuizResultRecord[];
	decks: FlashcardDeck[];
	cardReviews: CardReviewRecord[];
	questionChecks: QuestionCheckRecord[];
	/** Plans, assignments and other lessons as they were shown. Absent in files from 4.2.28 and before. */
	presentations?: OpenUiPresentationRecord[];
}

export interface KeatingStorageImportResult {
	lessonPlans: number;
	lessonMaps: number;
	animations: number;
	verifications: number;
	benchmarks: number;
	evolutions: number;
	policies: number;
	feedback: number;
	promptEvolutions: number;
	improvements: number;
	goals: number;
	quizResults: number;
	decks: number;
	cardReviews: number;
	questionChecks: number;
	presentations: number;
}

/** Where each part of an exported file belongs. */
const IMPORTED_STORES: Record<keyof KeatingStorageImportResult, string> = {
	lessonPlans: STORES.LESSON_PLANS,
	lessonMaps: STORES.LESSON_MAPS,
	animations: STORES.ANIMATIONS,
	verifications: STORES.VERIFICATIONS,
	benchmarks: STORES.BENCHMARKS,
	evolutions: STORES.EVOLUTIONS,
	policies: STORES.POLICIES,
	feedback: STORES.FEEDBACK,
	promptEvolutions: STORES.PROMPT_EVOLUTIONS,
	improvements: STORES.IMPROVEMENTS,
	goals: STORES.GOALS,
	quizResults: STORES.QUIZ_RESULTS,
	decks: STORES.DECKS,
	cardReviews: STORES.CARD_REVIEWS,
	questionChecks: STORES.QUESTION_CHECKS,
	presentations: STORES.OPENUI_PRESENTATIONS,
};

export interface LessonPlan {
	id: string;
	topic: string;
	createdAt: number;
	updatedAt: number;
	content: string;
	metadata?: Record<string, unknown>;
	sessionId?: string;
}

export interface LessonMap {
	id: string;
	topic: string;
	createdAt: number;
	mmdContent: string;
	svgContent?: string;
	sessionId?: string;
}

export interface Animation {
	id: string;
	topic: string;
	createdAt: number;
	storyboard: string;
	scene: string;
	manifest: string;
	renderer?: "hyperframes";
	sessionId?: string;
}

export interface Verification {
	id: string;
	topic: string;
	createdAt: number;
	checklist: string;
	completed: boolean;
	sessionId?: string;
}

export interface BenchmarkResult {
	id: string;
	topic?: string;
	createdAt: number;
	/** Null when no learner evidence was available to score. */
	score: number | null;
	trace?: string;
	report: string;
	sessionId?: string;
}

export function benchmarkScoreText(score: number | null, digits: number): string {
	return score === null ? "unknown" : score.toFixed(digits);
}

export interface EvolutionResult {
	id: string;
	topic?: string;
	createdAt: number;
	bestScore: number;
	policy: string;
	trace?: string;
	report: string;
	sessionId?: string;
}

export interface Policy {
	id: string;
	createdAt: number;
	updatedAt: number;
	content: string;
	active: boolean;
}

export interface FeedbackEntry {
	id: string;
	topic: string;
	signal: "thumbs-up" | "thumbs-down" | "confused";
	createdAt: number;
	source?: "explicit" | "turn-analysis";
	evidence?: string;
	sessionId?: string;
	messageId?: string;
	/** The generated assistant message the learner was reacting to. */
	referent?: {
		sessionId: string;
		messageId: string;
		content: string;
		createdAt?: number;
	};
	/** Makes it clear whether topic attribution is exact or merely session context. */
	topicSource?: "session-title" | "explicit" | "turn-analysis";
}

/** The last rating of a reply stands: a learner who changes their mind does not count as both. */
function standingFeedback(entries: FeedbackEntry[]): FeedbackEntry[] {
	const ratedReply = (entry: FeedbackEntry) =>
		entry.messageId && entry.source !== "turn-analysis" ? JSON.stringify([entry.sessionId, entry.messageId]) : null;
	const last = new Map<string, FeedbackEntry>();
	for (const entry of entries) {
		const reply = ratedReply(entry);
		if (reply && (last.get(reply)?.createdAt ?? -Infinity) <= entry.createdAt) last.set(reply, entry);
	}
	return entries.filter((entry) => {
		const reply = ratedReply(entry);
		return !reply || last.get(reply) === entry;
	});
}

export interface LearnerState {
	schemaVersion: typeof LEARNER_STATE_SCHEMA_VERSION;
	topicsExplored: string[];
	feedbackHistory: FeedbackEntry[];
	strengths: string[];
	weaknesses: string[];
	topicProfiles: LearnerTopicProfile[];
	lastSessionAt?: number;
	sessionsCount: number;
	sessions: Array<{
		id?: string;
		startedAt: number;
		endedAt?: number;
		topicsCovered: string[];
	}>;
	profileBeliefs: LearnerProfileBelief[];
	/** Explicit learner intent for the Coming Up board. Scheduling evidence remains separate. */
	studyPriorities: StudyPriorityRecord[];
}

export type StudyPriority = "focus" | "maintain" | "low";
export type StudyPriorityTarget = "deck" | "verification" | "topic";

export interface StudyPriorityRecord {
	targetId: string;
	targetType: StudyPriorityTarget;
	priority: StudyPriority;
	updatedAt: number;
}

const STUDY_PRIORITIES: StudyPriority[] = ["focus", "maintain", "low"];
const STUDY_PRIORITY_TARGETS: StudyPriorityTarget[] = ["deck", "verification", "topic"];

export function normalizeStudyPriorities(value: unknown): StudyPriorityRecord[] {
	if (!Array.isArray(value)) return [];
	const byTarget = new Map<string, StudyPriorityRecord>();
	for (const item of value) {
		if (!item || typeof item !== "object") continue;
		const candidate = item as Partial<StudyPriorityRecord>;
		if (
			typeof candidate.targetId !== "string"
			|| !candidate.targetId.trim()
			|| !STUDY_PRIORITY_TARGETS.includes(candidate.targetType as StudyPriorityTarget)
			|| !STUDY_PRIORITIES.includes(candidate.priority as StudyPriority)
			|| typeof candidate.updatedAt !== "number"
			|| !Number.isFinite(candidate.updatedAt)
		) continue;
		const normalized: StudyPriorityRecord = {
			targetId: candidate.targetId,
			targetType: candidate.targetType as StudyPriorityTarget,
			priority: candidate.priority as StudyPriority,
			updatedAt: candidate.updatedAt,
		};
		const key = studyPriorityKey(normalized);
		const current = byTarget.get(key);
		if (!current || normalized.updatedAt >= current.updatedAt) byTarget.set(key, normalized);
	}
	return [...byTarget.values()].sort((left, right) => left.updatedAt - right.updatedAt);
}

export function mergeStudyPriorities(
	...lists: Array<StudyPriorityRecord[] | undefined>
): StudyPriorityRecord[] {
	return normalizeStudyPriorities(lists.flatMap((list) => list ?? []));
}

export type LearnerProfileCategory =
	| "motivation"
	| "communication-preference"
	| "learning-preference"
	| "interest";

export interface LearnerProfileBelief {
	id: string;
	category: LearnerProfileCategory;
	value: string;
	source: "explicit" | "observed";
	confidence: number;
	evidence: string;
	createdAt: number;
	updatedAt: number;
	/** The learner's message the evidence quotes. Notes from before evidence was checked have none. */
	quotedFrom?: { sessionId?: string; messageAt?: number };
}

/** A message of the chat a note about the learner was made in. */
export interface ConversationMessage { role?: unknown; content?: unknown; timestamp?: unknown }

const beliefKey = ({ category, value }: Pick<LearnerProfileBelief, "category" | "value">) => `${category}:${value.toLocaleLowerCase()}`;

/** What the learner said outranks what was only observed; between equals, the later one. */
export function mergeProfileBeliefs(...lists: LearnerProfileBelief[][]): LearnerProfileBelief[] {
	const beliefs = new Map<string, LearnerProfileBelief>();
	for (const belief of lists.flat()) {
		const known = beliefs.get(beliefKey(belief));
		// A note that quotes the learner outranks one that an older version saved without checking its evidence.
		const replaces = !known || (!known.quotedFrom !== !belief.quotedFrom ? !!belief.quotedFrom : known.source === belief.source ? belief.updatedAt > known.updatedAt : belief.source === "explicit");
		if (replaces) beliefs.set(beliefKey(belief), belief);
	}
	return [...beliefs.values()];
}

export interface QuizResultDetails {
	resultId?: string;
	answers?: Record<string, string>;
	partialCredits?: Record<string, number>;
	timing?: {
		totalMs: number;
		perQuestionMs: Record<string, number>;
	};
	flaggedQuestionIds?: string[];
	timedOutQuestionIds?: string[];
	examTimedOut?: boolean;
	pendingGradeQuestionIds?: string[];
}

export interface PromptEvolutionResult {
	id: string;
	promptName: string;
	createdAt: number;
	bestScore: number;
	bestPrompt: string;
	report: string;
	sessionId?: string;
}

export interface ImprovementAttemptRecord {
	id: string;
	createdAt: number;
	proposalId: string;
	baselineScore: number;
	afterScore: number | null;
	scoreDelta: number | null;
	accepted: boolean;
	targets: string;
	hypothesis: string;
	sessionId?: string;
}

// ---------------------------------------------------------------------------
// Flashcard decks & spaced-repetition state (SM-2 variant)
// ---------------------------------------------------------------------------

export interface CardReviewRecord {
	id: string;
	deckId: string;
	cardId: string;
	topic: string;
	slug: string;
	rating: 0 | 1 | 2 | 3;
	appliedIntervalDays: number;
	easeAfter: number;
	/** The interval the learner was asked to recall over, before this review. */
	previousIntervalDays?: number;
	/** Exact post-review schedule; absent on historical records. */
	nextDueAt?: number;
	repetitionsAfter?: number;
	lapsesAfter?: number;
	isLapse?: boolean;
	createdAt: number;
	sessionId?: string;
}

/** A structured comprehension checkpoint from an OpenUI Question response. */
export interface QuestionCheckRecord {
	id: string;
	topic: string;
	question: string;
	answer: string;
	/** Undefined means the response is preserved for the tutor but has not been graded. */
	score?: number;
	grading: "auto" | "model" | "pending";
	misconception?: string;
	/** Separate estimate/provenance; an uncalibrated proposal never changes score or grading. */
	judgement?: BrowserQuestionJudgement;
	createdAt: number;
	sessionId?: string;
	/** Top-level OpenUI node that produced this answer; absent on legacy records. */
	source?: OpenUiRecordSource;
	/** The quiz submission this answer belongs to, as `grade_quiz` addresses it. */
	quiz?: { resultId: string; questionId: string };
	/** The learner had a hint, the material or the tutor in view. Such an answer says less about what they know. */
	assisted?: true;
}

export interface OpenUiRecordSource {
	documentId: string;
	revision: number;
	nodeId: string;
}

/**
 * One interactive OpenUI node as first shown to the learner, linked to the
 * plan item that was the active focus at that moment. Written once; the link
 * is never rewritten when the focus later moves.
 */
export interface OpenUiPresentationRecord {
	/** `${documentId}:${nodeId}` so re-renders and revisions keep the first link. */
	id: string;
	documentId: string;
	revision: number;
	nodeId: string;
	component: string;
	sessionId?: string;
	createdAt: number;
	planRef: { documentId: string; itemId: string } | null;
	/**
	 * Presented snapshot, kept for study plans (so the plan is known before any
	 * learner action) and for the materials the session panel lists (concept
	 * maps, quizzes, decks, tasks, notes, goals, simulations, media…). Records
	 * written before that, and question nodes, omit it.
	 */
	document?: UiDocument;
}

/** Fired on `window` after new OpenUI presentations are recorded; detail `{ sessionIds }`. */
export const OPENUI_PRESENTATIONS_CHANGED_EVENT = "keating:openui-presentations-changed";

/**
 * What the draft gate decided for one published tutor turn. Holds the same
 * content-free projection as the live status (check ids, verdicts,
 * probabilities, timing) plus the active-work view the drafts were judged
 * against. No draft text is ever stored.
 */
export interface TeachingDraftReceiptRecord {
	/** `${sessionId}:${messageTimestamp}` */
	id: string;
	sessionId: string;
	/** Timestamp of the published assistant message this receipt describes. */
	messageTimestamp: number;
	createdAt: number;
	snapshot: import("@keating/learner-contracts").TeachingDraftSnapshot;
	activeWork?: import("@keating/learner-contracts").ActiveWork;
}

/** The durable result of applying one canonical OpenUI action to learner records. */
export interface OpenUiLearnerRecordMaterialization {
	receipt: UiActionReceipt;
	result: UiActionResult;
	replayed: boolean;
}

interface UiActionJournalMetaRecord {
	key: string;
	journal: UiActionJournal;
}

function openUiJournalKey(documentId: string): string {
	return `${OPENUI_ACTION_JOURNAL_PREFIX}${documentId}`;
}

function emptyOpenUiJournal(documentId: string): UiActionJournal {
	return {
		kind: UI_ACTION_JOURNAL_KIND,
		schemaVersion: UI_CONTRACT_VERSION,
		documentId,
		receipts: [],
	};
}

function stableOpenUiRecordId(kind: string, documentId: string, value: string): string {
	return `openui:${kind}:${documentId}:${value}`;
}

/**
 * Which question of the named quiz a saved answer replies to. Answers saved before
 * they carried their submission are read from their node and record id; those ids
 * were shared between lessons, so they only count within the same chat.
 */
function quizAnswerId(check: QuestionCheckRecord, resultId: string, sessionId: string | null): string | undefined {
	if (check.quiz) return check.quiz.resultId === resultId ? check.quiz.questionId : undefined;
	return check.source && `${check.source.nodeId}-result` === resultId && check.sessionId === (sessionId ?? undefined)
		? check.id.slice(check.id.lastIndexOf(":") + 1)
		: undefined;
}

/** Exact record identities; never join reviews to another attempt by question text. */
export function questionCheckIdsForUiAction(action: UiAction): string[] {
	const id = (value: string) => stableOpenUiRecordId("question-check", action.documentId, value);
	if (action.type === "submit-answer" || action.type === "choose-option") return [id(action.idempotencyKey)];
	if (action.type === "submit-question-group") return action.responses.map(response => id(`${action.idempotencyKey}:${response.questionId}`));
	if (action.type === "complete-quiz") return action.answers.map(answer => id(`${action.idempotencyKey}:${answer.questionId}`));
	return [];
}

function openUiTimestamp(now: string): number {
	const timestamp = Date.parse(now);
	if (!Number.isFinite(timestamp)) throw new Error("OpenUI materialization requires a valid timestamp.");
	return timestamp;
}

function requestValue<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
	});
}

function transactionCompletion(transaction: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed."));
		transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted."));
	});
}

/** A write counts once its transaction commits. The request can succeed and still be taken back, for example when storage is full. */
async function committed<T>(store: IDBObjectStore, request: IDBRequest<T>): Promise<T> {
	const [value] = await Promise.all([requestValue(request), transactionCompletion(store.transaction)]);
	return value;
}

function targetForOpenUiAction(document: UiDocument, nodeId: string): { node: UiDocumentNode; question?: UiQuestion } | null {
	for (const node of document.nodes) {
		if (node.id === nodeId) return { node };
		if (node.type === "quiz") {
			const question = node.questions.find((candidate) => candidate.id === nodeId);
			if (question) return { node, question };
		}
	}
	return null;
}

function actionQuestion(target: { node: UiDocumentNode; question?: UiQuestion }): UiQuestion | null {
	return target.node.type === "question" ? target.node : target.question ?? null;
}

export function answerText(action: Extract<UiAction, { type: "submit-answer" | "choose-option" }>, question: UiQuestion): string {
	if (action.type === "choose-option") {
		const labels = new Map(question.choices?.map((choice) => [choice.id, choice.label]));
		return action.optionIds.map((id) => labels.get(id) ?? id).join(", ");
	}
	if (typeof action.answer === "string") return action.answer;
	if (action.answer.every((value): value is string => typeof value === "string")) return action.answer.join("\n");
	const labels = new Map(question.choices?.map((choice) => [choice.id, choice.label]));
	return action.answer.map((row) => `${row.item}: ${labels.get(row.optionId) ?? row.optionId}${row.reason ? ` — ${row.reason}` : ""}`).join("\n");
}

export function questionGroupResponseText(response: UiQuestionGroupResponse, question: UiQuestion): string {
	switch (response.type) {
		case "text": return response.answer;
		case "choice": {
			const labels = new Map(question.choices?.map((choice) => [choice.id, choice.label]));
			const selected = response.optionIds.map((id) => labels.get(id) ?? id).join(", ");
			const text = response.text?.trim() ?? "";
			if (!selected) return text;
			return text ? `${selected}\n${text}` : selected;
		}
		case "blanks": return response.answers.join("\n");
		case "rows": {
			const labels = new Map(question.choices?.map((choice) => [choice.id, choice.label]));
			return response.rows.map((row) => `${row.item}: ${labels.get(row.optionId) ?? row.optionId}${row.reason ? ` — ${row.reason}` : ""}`).join("\n");
		}
		// The arrangement reads as the sequence the learner settled on.
		case "order": return response.items.map((item, index) => `${index + 1}. ${item}`).join("\n");
	}
}

function reportedDeckReviewState(
	state: FlashcardSrsState,
	rating: Extract<UiAction, { type: "complete-deck" }>["ratings"][number],
	timestamp: number,
): FlashcardSrsState {
	const computed = applyReview(state, rating.rating, timestamp).next;
	return {
		...computed,
		ease: rating.easeAfter,
		intervalDays: rating.appliedIntervalDays,
		dueAt: rating.rating === 0
			? timestamp + 10 * 60 * 1000
			: timestamp + rating.appliedIntervalDays * 86_400_000,
	};
}

function updateStudyPlanItems(items: readonly UiStudyPlanItem[], itemId: string, completed: boolean): UiStudyPlanItem[] {
	return items.map((item) => ({
		...item,
		...(item.id === itemId ? { status: completed ? "done" as const : "not_started" as const } : {}),
		...(item.children ? { children: updateStudyPlanItems(item.children, itemId, completed) } : {}),
	}));
}

function documentAfterOpenUiAction(source: UiDocument, action: UiAction, now: string): UiDocument {
	const nodes = source.nodes.map((node) => {
		if (action.type === "complete-goal-step" && node.type === "goal" && node.id === action.nodeId) {
			const steps = node.steps.map((step) => step.id === action.stepId ? { ...step, status: "done" as const } : step);
			return { ...node, steps, status: steps.every((step) => step.status === "done") ? "completed" as const : node.status };
		}
		if (action.type === "complete-plan-item" && node.type === "study-plan" && node.id === action.nodeId && node.items) {
			return { ...node, items: updateStudyPlanItems(node.items, action.itemId, action.completed) };
		}
		if (action.type === "update-notes" && node.type === "notes" && node.id === action.nodeId) {
			return { ...node, value: action.value };
		}
		if (action.type === "complete-task-item" && node.type === "task" && node.id === action.nodeId && node.items) {
			return {
				...node,
				items: node.items.map((item) => item.id === action.itemId
					? { ...item, status: action.completed ? "done" as const : "not_started" as const, ...(action.note ? { note: action.note } : {}) }
					: item),
			};
		}
		return node;
	});
	const document: UiDocument = {
		...source,
		revision: source.revision + 1,
		lifecycle: action.type === "retry" ? "ready" : source.lifecycle,
		nodes,
		// Receipt time stays on the local clock; document updates cannot move backwards.
		updatedAt: compareContractTimestamps(now, source.updatedAt) < 0 ? source.updatedAt : now,
	};
	if (!validateUiDocument(document)) throw new Error("OpenUI action produced an invalid resulting document.");
	return document;
}

function openUiLessonPlanProjection(document: UiDocument, timestamp: number, sessionId: string | null): LessonPlan {
	const id = stableOpenUiRecordId("lesson-plan", document.id, "projection");
	const sections: string[] = [];
	for (const node of document.nodes) {
		if (node.type === "study-plan") {
			const lines = [`## ${node.title ?? "Study plan"}`];
			if (node.overview) lines.push("", node.overview);
			const appendItems = (items: readonly UiStudyPlanItem[], depth = 0) => {
				for (const item of items) {
					lines.push(`${"  ".repeat(depth)}- [${item.status === "done" ? "x" : " "}] ${item.title}${item.detail ? ` — ${item.detail}` : ""}`);
					if (item.children) appendItems(item.children, depth + 1);
				}
			};
			if (node.items) appendItems(node.items);
			sections.push(lines.join("\n"));
		}
		if (node.type === "notes") sections.push(`## ${node.title}\n\n${node.value}`);
		if (node.type === "artifact" || node.type === "image" || node.type === "media") {
			const resource = node.resource;
			sections.push(`## ${resource.title}\n\n${resource.content ?? resource.uri ?? ""}`);
		}
	}
	return {
		id,
		topic: document.title?.trim() || `OpenUI ${document.id}`,
		createdAt: timestamp,
		updatedAt: timestamp,
		content: [`# ${document.title?.trim() || "OpenUI learning record"}`, ...sections].join("\n\n"),
		metadata: { source: "openui", documentId: document.id, documentRevision: document.revision },
		sessionId: sessionId ?? undefined,
	};
}

/** A chat visited twice has two visits. One still open in this copy may already be closed in the other. */
export function mergeLearnerVisits(...lists: LearnerState["sessions"][]): LearnerState["sessions"] {
	const visits = new Map<string, LearnerState["sessions"][number]>();
	for (const visit of lists.flat()) {
		const key = `${visit.id ?? ""}:${visit.startedAt}`;
		const known = visits.get(key);
		if (!known || (visit.endedAt ?? 0) > (known.endedAt ?? 0)) visits.set(key, visit);
	}
	return [...visits.values()].sort((a, b) => a.startedAt - b.startedAt);
}

/** A visit covered what the learner answered or reviewed in that chat while it was open. */
function withVisitTopics(visits: LearnerState["sessions"], work: ReadonlyArray<{ topic: string; createdAt: number; sessionId?: string }>): LearnerState["sessions"] {
	const byChat = new Map<string, Array<{ topic: string; createdAt: number }>>();
	for (const entry of work) {
		if (!entry.sessionId || !entry.topic) continue;
		const known = byChat.get(entry.sessionId);
		if (known) known.push(entry); else byChat.set(entry.sessionId, [entry]);
	}
	return visits.map((visit) => {
		const during = (visit.id ? byChat.get(visit.id) ?? [] : [])
			.filter(({ createdAt }) => createdAt >= visit.startedAt && createdAt <= (visit.endedAt ?? Infinity))
			.sort((a, b) => a.createdAt - b.createdAt);
		return { ...visit, topicsCovered: [...new Set([...(visit.topicsCovered ?? []), ...during.map(({ topic }) => topic)])] };
	});
}

export function mergeFeedbackById(...lists: Array<FeedbackEntry[] | undefined>): FeedbackEntry[] {
	const byFeedbackId = new Map<string, FeedbackEntry>();
	for (const list of lists) {
		for (const entry of list ?? []) {
			byFeedbackId.set(entry.id, entry);
		}
	}
	return [...byFeedbackId.values()].sort((a, b) => a.createdAt - b.createdAt);
}

export class KeatingStorage {
  private destroyed = false;
  constructor(private readonly databaseName: string = DB_NAME) {}

  /** Only disposable evaluation stores may be deleted through this method. */
  async destroyIsolatedDatabase(): Promise<void> {
    if (!this.databaseName.startsWith("keating-eval-")) throw new Error("Only an isolated evaluation database can be destroyed.");
    this.destroyed = true;
    await this.dbPromise?.catch(() => undefined);
    this.db?.close();
    this.db = null;
    this.dbPromise = null;
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(this.databaseName);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("Evaluation database is still open."));
    });
  }
	private db: IDBDatabase | null = null;
	private dbPromise: Promise<IDBDatabase> | null = null;
	private learnerStateWriteQueue: Promise<void> = Promise.resolve();
	private readonly questionJudgements = new Set<Promise<void>>();
	currentSessionId: string | null = null;

	setCurrentSessionId(id: string | null): void {
		this.currentSessionId = id;
	}

	async init(): Promise<void> {
		if (this.destroyed) throw new Error("Evaluation database has been destroyed.");
		if (this.db) return;
		if (this.dbPromise) {
			await this.dbPromise;
			return;
		}

		this.dbPromise = new Promise((resolve, reject) => {
			const request = indexedDB.open(this.databaseName, DB_VERSION);

			request.onerror = () => {
				this.dbPromise = null;
				reject(request.error);
			};
			request.onblocked = () => {
				console.warn("Keating storage upgrade is waiting for another tab to close its old database connection.");
			};

			request.onsuccess = () => {
				this.db = request.result;
				this.db.onversionchange = () => {
					this.db?.close();
					this.db = null;
					this.dbPromise = null;
				};
				// The browser closed it, for example because the site's data was cleared. The next access opens it again.
				this.db.onclose = () => { this.db = null; this.dbPromise = null; };
				resolve(this.db);
			};

			request.onupgradeneeded = (event) => {
				const db = (event.target as IDBOpenDBRequest).result;

				// Create object stores
				Object.values(STORES).forEach((storeName) => {
					if (!db.objectStoreNames.contains(storeName)) {
						const store = db.createObjectStore(storeName, { keyPath: "id" });
						store.createIndex("topic", "topic", { unique: false });
						store.createIndex("createdAt", "createdAt", { unique: false });
						store.createIndex("promptName", "promptName", { unique: false });
					}
				});
				const metaStore = db.objectStoreNames.contains(META_STORE)
					? request.transaction!.objectStore(META_STORE)
					: db.createObjectStore(META_STORE, { keyPath: "key" });
				metaStore.put({
					key: "schema",
					version: DB_VERSION,
					upgradedFrom: event.oldVersion,
					upgradedAt: Date.now(),
				});
			};
		});

		await this.dbPromise;
	}

	private async getStore(storeName: string, mode: IDBTransactionMode = "readonly"): Promise<IDBObjectStore> {
		await this.init();
		if (!this.db) throw new Error("Database not initialized");
		const transaction = this.db.transaction(storeName, mode);
		return transaction.objectStore(storeName);
	}

	private async getAll<T>(storeName: string): Promise<T[]> {
		const store = await this.getStore(storeName);
		return new Promise((resolve, reject) => {
			const request = store.getAll();
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	}

	private async getByTopic<T>(storeName: string, topic: string): Promise<T[]> {
		const store = await this.getStore(storeName);
		const index = store.index("topic");
		return new Promise((resolve, reject) => {
			const request = index.getAll(topic);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	}

	private async getByIndex<T>(storeName: string, indexName: string, value: IDBValidKey): Promise<T[]> {
		const store = await this.getStore(storeName);
		const index = store.index(indexName);
		return new Promise((resolve, reject) => {
			const request = index.getAll(value);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	}

	private async put<T>(storeName: string, data: T): Promise<string> {
		const store = await this.getStore(storeName, "readwrite");
		return await committed(store, store.put(data)) as string;
	}

	/** Every write inside `run` is kept, or none is. */
	private async inOneTransaction(storeNames: string[], run: (transaction: IDBTransaction) => Promise<void>): Promise<void> {
		await this.init();
		if (!this.db) throw new Error("Database not initialized");
		if (!storeNames.length) return;
		const transaction = this.db.transaction(storeNames, "readwrite");
		const complete = transactionCompletion(transaction);
		try {
			await run(transaction);
		} catch (error) {
			try { transaction.abort(); } catch { /* transaction already ended */ }
			await complete.catch(() => undefined);
			throw error;
		}
		await complete;
	}

	/** Change one record in a single transaction, so writers that overlap cannot drop each other's change. `missing` stands in for a record nobody has saved yet. */
	private async updateRecord<T extends { id: string }>(storeName: string, id: string, change: (current: T) => T | null, missing?: T): Promise<T | null> {
		const store = await this.getStore(storeName, "readwrite");
		const complete = transactionCompletion(store.transaction);
		let updated: T | null = null;
		try {
			const current = await requestValue(store.get(id)) as T | undefined ?? missing;
			updated = current ? change(current) : null;
			if (updated) await requestValue(store.put(updated));
		} catch (error) {
			try { store.transaction.abort(); } catch { /* transaction already ended */ }
			await complete.catch(() => undefined);
			throw error;
		}
		await complete;
		return updated;
	}

	private async deleteById(storeName: string, id: string): Promise<void> {
		const store = await this.getStore(storeName, "readwrite");
		await committed(store, store.delete(id));
	}

	private generateId(): string {
		return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
	}

	private defaultLearnerState(): LearnerState {
		return {
			schemaVersion: LEARNER_STATE_SCHEMA_VERSION,
			topicsExplored: [],
			feedbackHistory: [],
			strengths: [],
			weaknesses: [],
			topicProfiles: [],
			sessionsCount: 0,
			sessions: [],
			profileBeliefs: [],
			studyPriorities: [],
		};
	}

	private normalizeLearnerState(value: unknown): LearnerState {
		const raw = value && typeof value === "object" ? value as Partial<LearnerState> : {};
		return {
			schemaVersion: LEARNER_STATE_SCHEMA_VERSION,
			topicsExplored: Array.isArray(raw.topicsExplored) ? raw.topicsExplored.filter((topic): topic is string => typeof topic === "string") : [],
			feedbackHistory: Array.isArray(raw.feedbackHistory) ? raw.feedbackHistory.filter((entry): entry is FeedbackEntry => !!entry && typeof entry === "object") : [],
			strengths: Array.isArray(raw.strengths) ? raw.strengths.filter((item): item is string => typeof item === "string") : [],
			weaknesses: Array.isArray(raw.weaknesses) ? raw.weaknesses.filter((item): item is string => typeof item === "string") : [],
			topicProfiles: Array.isArray(raw.topicProfiles)
				? raw.topicProfiles.filter((item): item is LearnerTopicProfile => !!item && typeof item === "object" && typeof (item as LearnerTopicProfile).topic === "string")
				: [],
			lastSessionAt: typeof raw.lastSessionAt === "number" ? raw.lastSessionAt : undefined,
			sessionsCount: typeof raw.sessionsCount === "number" ? raw.sessionsCount : 0,
			sessions: Array.isArray(raw.sessions) ? raw.sessions.filter((session): session is LearnerState["sessions"][number] => !!session && typeof session === "object") : [],
			profileBeliefs: Array.isArray(raw.profileBeliefs)
				? raw.profileBeliefs.filter((belief): belief is LearnerProfileBelief => {
					if (!belief || typeof belief !== "object") return false;
					const candidate = belief as Partial<LearnerProfileBelief>;
					return typeof candidate.id === "string"
						&& typeof candidate.value === "string"
						&& typeof candidate.evidence === "string"
						&& ["motivation", "communication-preference", "learning-preference", "interest"].includes(String(candidate.category));
				})
				: [],
			studyPriorities: normalizeStudyPriorities(raw.studyPriorities),
		};
	}

	/**
	 * Change the learner record as it is now. Every tab and tool writes this one
	 * record, and saving a copy read earlier would undo what the others changed since.
	 */
	private async changeLearnerRecord(change: (state: LearnerState) => LearnerState): Promise<LearnerState> {
		const id = "learner-state";
		let next = this.defaultLearnerState();
		await this.updateRecord<LearnerState & { id: string }>(STORES.LEARNER_STATE, id, (saved) => {
			const state = this.normalizeLearnerState(saved);
			const before = JSON.stringify(state);
			next = change(state);
			return JSON.stringify(next) === before ? null : { ...next, schemaVersion: LEARNER_STATE_SCHEMA_VERSION, id };
		}, { ...next, id });
		return next;
	}

	/** Rebuild the displayed learner profile from its durable evidence records, together with any other change to the record. */
	private async refreshDerivedLearnerProfile(change?: (state: LearnerState) => void): Promise<LearnerState> {
		const [feedback, quizResults, questionChecks, cardReviews] = await Promise.all([
			this.getFeedback(),
			this.getAll<QuizResultRecord>(STORES.QUIZ_RESULTS),
			this.getAll<QuestionCheckRecord>(STORES.QUESTION_CHECKS),
			this.getAll<CardReviewRecord>(STORES.CARD_REVIEWS),
		]);
		const profile = deriveLearnerProfile([
			...feedback.map((entry) => ({
				topic: entry.topic,
				kind: "feedback" as const,
				score: entry.signal === "thumbs-up" ? 0.85 : entry.signal === "confused" ? 0.35 : 0.15,
				createdAt: entry.createdAt,
				weight: entry.source === "explicit" ? 0.25 : 0.1,
				note: entry.evidence,
				confused: entry.source === "turn-analysis" ? undefined : entry.signal === "confused",
			})),
			...quizResults.flatMap((result) => {
				const score = quizEvidenceScore(result);
				return score === undefined ? [] : [{ topic: result.topic, kind: "quiz" as const, score, createdAt: result.createdAt, weight: 1.2 }];
			}),
			...questionChecks.filter((check): check is QuestionCheckRecord & { score: number } => typeof check.score === "number").map((check) => ({
				topic: check.topic,
				kind: "diagnostic" as const,
				score: check.score,
				createdAt: check.createdAt,
				weight: check.assisted ? 0.3 : 0.8,
				note: check.misconception,
				assisted: check.assisted === true,
			})),
			...cardReviews.map((review) => ({
				topic: review.topic,
				kind: "review" as const,
				createdAt: review.createdAt,
				...cardReviewEvidence(review),
			})),
		]);
		return this.changeLearnerRecord((state) => {
			change?.(state);
			const feedbackHistory = mergeFeedbackById(feedback, state.feedbackHistory);
			return {
				...state,
				feedbackHistory,
				topicsExplored: [...topicLabels([
					...state.topicsExplored,
					...feedbackHistory.map((entry) => entry.topic).filter(Boolean),
					...profile.topics.map((topic) => topic.topic),
				]).values()],
				topicProfiles: profile.topics,
				strengths: profile.strengths,
				weaknesses: profile.weaknesses,
				sessions: withVisitTopics(state.sessions, [...quizResults, ...questionChecks, ...cardReviews]),
				sessionsCount: state.sessions.length,
			};
		});
	}

	/** Changes made in this tab apply in the order they were asked for. */
	private async updateLearnerState(change: (state: LearnerState) => void): Promise<LearnerState> {
		const run = this.learnerStateWriteQueue.then(() => this.refreshDerivedLearnerProfile(change));
		this.learnerStateWriteQueue = run.then(() => undefined, () => undefined);
		return run;
	}

	/**
	 * Materialize a canonical OpenUI action into the browser's learner records.
	 * The receipt journal and every affected record share one IndexedDB
	 * transaction, so a retry can never observe a receipt without its effect.
	 */
	async materializeCanonicalOpenUiAction(
		action: UiAction,
		sourceDocument: UiDocument,
		now = new Date().toISOString(),
		judgementRuntime?: WebJudgementRuntime,
	): Promise<OpenUiLearnerRecordMaterialization> {
		if (!validateUiDocument(sourceDocument) || !validateUiActionAgainstDocument(action, sourceDocument)) {
			throw new Error("OpenUI action does not apply to its source document.");
		}
		const timestamp = openUiTimestamp(now);
		const target = action.type === "retry" ? null : targetForOpenUiAction(sourceDocument, action.nodeId);
		if (action.type !== "retry" && !target) throw new Error("OpenUI action target is missing from its source document.");

	const stores = [META_STORE];
	switch (action.type) {
		case "submit-answer":
		case "choose-option":
		case "submit-question-group":
		case "complete-quiz": stores.push(STORES.QUESTION_CHECKS); break;
			case "complete-goal-step": stores.push(STORES.GOALS); break;
			case "complete-plan-item":
			case "update-notes":
			case "save-artifact": stores.push(STORES.LESSON_PLANS); break;
		case "rate-card":
		case "complete-deck": stores.push(STORES.DECKS, STORES.CARD_REVIEWS); break;
			case "retry":
			case "open-handoff": break;
		}

		await this.init();
		if (!this.db) throw new Error("Database not initialized");
		const transaction = this.db.transaction(stores, "readwrite");
		const complete = transactionCompletion(transaction);
		let materialization: OpenUiLearnerRecordMaterialization | null = null;
		const reviewInputs: OpenResponseGradeInput[] = [];
		const queueReview = (check: QuestionCheckRecord, question: UiQuestion) => {
			if (check.grading === "pending" && isSemanticAssessmentQuestion(question)) {
				reviewInputs.push(browserQuestionGradeInput(check.id, question, check.answer));
			}
		};

		try {
			const metaStore = transaction.objectStore(META_STORE);
			const journalKey = openUiJournalKey(sourceDocument.id);
			const stored = await requestValue(metaStore.get(journalKey)) as UiActionJournalMetaRecord | undefined;
			const journal = stored === undefined
				? emptyOpenUiJournal(sourceDocument.id)
				: stored.journal;
			if (!validateUiActionJournal(journal) || journal.documentId !== sourceDocument.id) {
				throw new UiActionReplayConflictError("Stored OpenUI action journal is invalid.");
			}
			const replay = receiptForUiAction(journal, action);
			if (replay) {
				if (replay.state !== "completed" || !replay.result) {
					throw new UiActionReplayConflictError("Stored OpenUI action receipt is incomplete.");
				}
				materialization = { receipt: structuredClone(replay), result: structuredClone(replay.result), replayed: true };
			} else {
				const resultingDocument = documentAfterOpenUiAction(sourceDocument, action, now);
				if (action.type === "submit-answer" || action.type === "choose-option") {
					const question = target && actionQuestion(target);
					if (!question) throw new Error("OpenUI question action has no question target.");
					const check: QuestionCheckRecord = {
						id: stableOpenUiRecordId("question-check", sourceDocument.id, action.idempotencyKey),
						topic: sourceDocument.title?.trim() || question.header?.trim() || `OpenUI ${sourceDocument.id}`,
						question: question.prompt,
						answer: answerText(action, question),
						...gradeSubmittedAnswer(question, responseForQuestionAction(action, question)),
						createdAt: timestamp,
						sessionId: this.currentSessionId ?? undefined,
						source: { documentId: sourceDocument.id, revision: sourceDocument.revision, nodeId: target!.node.id },
					};
					await requestValue(transaction.objectStore(STORES.QUESTION_CHECKS).put(check));
					queueReview(check, question);
				}
				if (action.type === "submit-question-group") {
					if (!target || target.node.type !== "question-group") throw new Error("OpenUI group action has no question group target.");
					const group = target.node;
					const questionById = new Map(group.questions.map((question) => [question.id, question]));
					const checks = action.responses.map((response) => {
						const question = questionById.get(response.questionId);
						if (!question) throw new Error("OpenUI group response targets a missing question.");
						return {
							id: stableOpenUiRecordId("question-check", sourceDocument.id, `${action.idempotencyKey}:${question.id}`),
							topic: group.topic?.trim() || question.header?.trim() || sourceDocument.title?.trim() || `OpenUI ${sourceDocument.id}`,
							question: question.prompt,
							answer: questionGroupResponseText(response, question),
							...gradeSubmittedAnswer(question, response),
							createdAt: timestamp,
							sessionId: this.currentSessionId ?? undefined,
							source: { documentId: sourceDocument.id, revision: sourceDocument.revision, nodeId: group.id },
						} satisfies QuestionCheckRecord;
					});
					const questionChecks = transaction.objectStore(STORES.QUESTION_CHECKS);
					for (const [index, check] of checks.entries()) {
						await requestValue(questionChecks.put(check));
						queueReview(check, questionById.get(action.responses[index].questionId)!);
					}
				}
				if (action.type === "complete-quiz") {
					if (!target || target.node.type !== "quiz") throw new Error("OpenUI quiz action has no quiz target.");
					const quiz = target.node;
					const answers = new Map(action.answers.map((answer) => [answer.questionId, answer.answer]));
					const skipped = new Set(action.skippedQuestionIds);
					const questionChecks = transaction.objectStore(STORES.QUESTION_CHECKS);
					for (const question of quiz.questions) {
						const answer = answers.get(question.id) ?? "";
						// The answer is the evidence. A credit the client claims for it is not.
						const grade = skipped.has(question.id)
							? { grading: "auto" as const, score: 0 }
							: gradeSubmittedAnswer(question, quizResponseForAnswer(question, answer));
						const check: QuestionCheckRecord = {
							id: stableOpenUiRecordId("question-check", sourceDocument.id, `${action.idempotencyKey}:${question.id}`),
							topic: quiz.title.trim() || question.header?.trim() || sourceDocument.title?.trim() || `OpenUI ${sourceDocument.id}`,
							question: question.prompt,
							answer,
							...grade,
							createdAt: timestamp,
							sessionId: this.currentSessionId ?? undefined,
							source: { documentId: sourceDocument.id, revision: sourceDocument.revision, nodeId: quiz.id },
							quiz: { resultId: action.resultId, questionId: question.id },
						};
						await requestValue(questionChecks.put(check));
						queueReview(check, question);
					}
				}
				if (action.type === "complete-goal-step") {
					if (!target || target.node.type !== "goal") throw new Error("OpenUI goal action has no goal target.");
					const id = stableOpenUiRecordId("goal", sourceDocument.id, target.node.id);
					const goalStore = transaction.objectStore(STORES.GOALS);
					const current = await requestValue(goalStore.get(id)) as LearnerGoal | undefined;
					const base: LearnerGoal = current ?? {
						id,
						title: target.node.title,
						description: target.node.description ?? "",
						status: target.node.status,
						steps: target.node.steps.map((step, index) => ({
							id: step.id,
							order: index,
							title: step.title,
							description: "",
							kind: "milestone",
							successCriteria: step.successCriteria ?? [],
							status: step.status,
						})),
						createdAt: timestamp,
						updatedAt: timestamp,
						sessionId: this.currentSessionId ?? undefined,
					};
					const steps = base.steps.map((step) => step.id === action.stepId
						? { ...step, status: "done" as const, completedAt: now }
						: step);
					const goal: LearnerGoal = {
						...base,
						steps,
						status: steps.length > 0 && steps.every((step) => step.status === "done") ? "completed" : base.status === "completed" ? "active" : base.status,
						updatedAt: timestamp,
					};
					await requestValue(goalStore.put(goal));
				}
				if (action.type === "complete-plan-item" || action.type === "update-notes" || action.type === "save-artifact") {
					const planStore = transaction.objectStore(STORES.LESSON_PLANS);
					const projection = openUiLessonPlanProjection(resultingDocument, timestamp, this.currentSessionId);
					const current = await requestValue(planStore.get(projection.id)) as LessonPlan | undefined;
					await requestValue(planStore.put({
						...projection,
						createdAt: current?.createdAt ?? projection.createdAt,
						sessionId: current?.sessionId ?? projection.sessionId,
					}));
				}
				if (action.type === "rate-card") {
					if (!target || target.node.type !== "deck") throw new Error("OpenUI card action has no deck target.");
					const deckStore = transaction.objectStore(STORES.DECKS);
					const deckId = stableOpenUiRecordId("deck", sourceDocument.id, target.node.id);
					const current = await requestValue(deckStore.get(deckId)) as FlashcardDeck | undefined;
					const priorCards = new Map(current?.cards.map((card) => [card.id, card]));
					const cards: Flashcard[] = target.node.cards.map((card: UiDeckCard) => {
						const prior = priorCards.get(card.id);
						return {
							id: card.id,
							front: card.front,
							back: card.back,
							tags: card.tags,
							srs: prior?.srs ?? initialSrsState(timestamp),
							createdAt: prior?.createdAt ?? timestamp,
							updatedAt: prior?.updatedAt ?? timestamp,
						};
					});
					const card = cards.find((candidate) => candidate.id === action.cardId);
					if (!card) throw new Error("OpenUI card target is missing from its deck.");
					const outcome = applyReview(card.srs, action.rating, timestamp);
					const deck: FlashcardDeck = {
						id: deckId,
						topic: target.node.topic,
						slug: `openui-${sourceDocument.id}-${target.node.id}`,
						title: target.node.title,
						cards: cards.map((candidate) => candidate.id === card.id ? { ...candidate, srs: outcome.next, updatedAt: timestamp } : candidate),
						createdAt: current?.createdAt ?? timestamp,
						updatedAt: timestamp,
						sessionId: current?.sessionId ?? this.currentSessionId ?? undefined,
					};
					const review: CardReviewRecord = {
						id: stableOpenUiRecordId("card-review", sourceDocument.id, action.idempotencyKey),
						deckId,
						cardId: card.id,
						topic: deck.topic,
						slug: deck.slug,
						rating: action.rating,
						appliedIntervalDays: outcome.appliedIntervalDays,
						easeAfter: outcome.next.ease,
						previousIntervalDays: card.srs.intervalDays,
						nextDueAt: outcome.next.dueAt,
						repetitionsAfter: outcome.next.reps,
						lapsesAfter: outcome.next.lapses,
						isLapse: outcome.isLapse,
						createdAt: timestamp,
						sessionId: this.currentSessionId ?? undefined,
					};
					await requestValue(deckStore.put(deck));
					await requestValue(transaction.objectStore(STORES.CARD_REVIEWS).put(review));
				}
				if (action.type === "complete-deck") {
					if (!target || target.node.type !== "deck") throw new Error("OpenUI deck completion has no deck target.");
					const sourceDeck = target.node;
					const deckStore = transaction.objectStore(STORES.DECKS);
					const deckId = stableOpenUiRecordId("deck", sourceDocument.id, sourceDeck.id);
					const current = await requestValue(deckStore.get(deckId)) as FlashcardDeck | undefined;
					const priorCards = new Map(current?.cards.map((card) => [card.id, card]));
					const cards = sourceDeck.cards.map((card: UiDeckCard): Flashcard => {
						const prior = priorCards.get(card.id);
						return {
							id: card.id,
							front: card.front,
							back: card.back,
							tags: card.tags,
							srs: prior?.srs ?? initialSrsState(timestamp),
							createdAt: prior?.createdAt ?? timestamp,
							updatedAt: prior?.updatedAt ?? timestamp,
						};
					});
					const reviews: CardReviewRecord[] = action.ratings.map((rating) => {
						const card = cards.find((candidate) => candidate.id === rating.cardId);
						if (!card) throw new Error("OpenUI card target is missing from its deck.");
						const priorSrs = card.srs;
						const nextSrs = reportedDeckReviewState(priorSrs, rating, timestamp);
						card.srs = nextSrs;
						card.updatedAt = timestamp;
						return {
							id: stableOpenUiRecordId("card-review", sourceDocument.id, `${action.idempotencyKey}:${card.id}`),
							deckId,
							cardId: card.id,
							topic: sourceDeck.topic,
							slug: `openui-${sourceDocument.id}-${sourceDeck.id}`,
							rating: rating.rating,
							appliedIntervalDays: rating.appliedIntervalDays,
							easeAfter: rating.easeAfter,
							previousIntervalDays: priorSrs.intervalDays,
							nextDueAt: nextSrs.dueAt,
							repetitionsAfter: nextSrs.reps,
							lapsesAfter: nextSrs.lapses,
							isLapse: rating.rating === 0,
							createdAt: timestamp,
							sessionId: this.currentSessionId ?? undefined,
						};
					});
					const deck: FlashcardDeck = {
						id: deckId,
						topic: sourceDeck.topic,
						slug: `openui-${sourceDocument.id}-${sourceDeck.id}`,
						title: sourceDeck.title,
						cards,
						createdAt: current?.createdAt ?? timestamp,
						updatedAt: timestamp,
						sessionId: current?.sessionId ?? this.currentSessionId ?? undefined,
					};
					await requestValue(deckStore.put(deck));
					const reviewStore = transaction.objectStore(STORES.CARD_REVIEWS);
					for (const review of reviews) await requestValue(reviewStore.put(review));
				}

				const result: UiActionResult = {
					schemaVersion: UI_CONTRACT_VERSION,
					documentId: action.documentId,
					sourceRevision: action.documentRevision,
					actionIdempotencyKey: action.idempotencyKey,
					status: "completed",
					documentLifecycle: resultingDocument.lifecycle,
					resultingDocument,
				};
				const receipt: UiActionReceipt = {
					schemaVersion: UI_CONTRACT_VERSION,
					action,
					actionFingerprint: canonicalUiAction(action),
					state: "completed",
					createdAt: now,
					updatedAt: now,
					result,
				};
				const nextJournal: UiActionJournal = { ...journal, receipts: [...journal.receipts, receipt] };
				if (!validateUiActionJournal(nextJournal)) throw new Error("OpenUI action journal is invalid or full.");
				await requestValue(metaStore.put({ key: journalKey, journal: nextJournal } satisfies UiActionJournalMetaRecord));
				materialization = { receipt: structuredClone(receipt), result: structuredClone(result), replayed: false };
			}
		} catch (error) {
			try { transaction.abort(); } catch { /* the transaction may already have finished */ }
			await complete.catch(() => undefined);
			throw error;
		}
		await complete;
		if (!materialization) throw new Error("OpenUI action materialization did not produce a result.");
		if (!materialization.replayed && typeof window !== "undefined") window.dispatchEvent(new Event(LEARNING_EVIDENCE_CHANGED_EVENT));
		// Evidence is linked only after the learner records and receipt committed.
		// Optional local evidence failure must never fail the answer acknowledgement.
		void collectCommittedQuizPerformance(action, sourceDocument, materialization.receipt).catch(() => undefined);
		if (reviewInputs.length && !materialization.replayed) {
			// The durable answer and receipt already committed. Model latency cannot
			// delay the saved acknowledgement or keep an IndexedDB transaction alive.
			const runtime = judgementRuntime ?? createWebJudgementRuntime();
			const review = reviewBrowserQuestionChecks(reviewInputs, runtime).then(async results => {
				for (const result of results) {
					const input = reviewInputs.find(item => item.id === result.final.id);
					if (input) await this.applyQuestionJudgement(input, result);
				}
			}).catch(() => { /* Preserve pending saved answers on unavailable review. */ });
			this.questionJudgements.add(review);
			void review.finally(() => this.questionJudgements.delete(review));
		}
		return materialization;
	}

	/** Await outstanding reviews when exporting, disposing, or verifying this storage instance. */
	async waitForQuestionJudgements(): Promise<void> {
		await Promise.all([...this.questionJudgements]);
	}

	private async applyQuestionJudgement(input: OpenResponseGradeInput, judgement: BrowserQuestionJudgement): Promise<void> {
		if (this.destroyed) return;
		await this.init();
		if (!this.db || this.destroyed) return;
		const transaction = this.db.transaction([STORES.QUESTION_CHECKS], "readwrite");
		const complete = transactionCompletion(transaction);
		const store = transaction.objectStore(STORES.QUESTION_CHECKS);
		try {
			const current = await requestValue(store.get(input.id)) as QuestionCheckRecord | undefined;
			// Compare and update in one transaction. A late model cannot replace a
			// teacher grade, a changed answer, or a different question.
			if (current?.grading === "pending" && current.answer === input.learnerAnswer && current.question === input.question) {
				const decided = judgement.final.grading !== "pending" && judgement.final.credit !== null;
				await requestValue(store.put({ ...current, judgement,
					...(decided ? { grading: judgement.final.grading, score: judgement.final.credit } : {}) }));
			}
		} catch (error) {
			try { transaction.abort(); } catch { /* transaction already ended */ }
			await complete.catch(() => undefined);
			throw error;
		}
		await complete;
		await this.refreshDerivedLearnerProfile();
		if (typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent(QUESTION_JUDGEMENT_CHANGED_EVENT, { detail: { id: input.id } }));
		}
	}

	// Learner Goals — long-horizon curricula, tracked across sessions
	async saveGoal(goal: LearnerGoal): Promise<LearnerGoal> {
		const record: LearnerGoal = {
			...goal,
			sessionId: goal.sessionId ?? this.currentSessionId ?? undefined,
			updatedAt: Date.now(),
		};
		await this.put(STORES.GOALS, record);
		return record;
	}

	/** Move one step of the goal as it is saved now. The caller's copy only stands in when nothing is saved: a chat keeps the goal as it was first shown. */
	async setGoalStep(goal: LearnerGoal, stepId: string, status: GoalStepStatus): Promise<LearnerGoal> {
		let next = goal;
		await this.updateRecord<LearnerGoal>(STORES.GOALS, goal.id, (saved) => next = advanceGoalStep(saved, stepId, status), goal);
		return next;
	}

	async getGoals(): Promise<LearnerGoal[]> {
		const goals = await this.getAll<LearnerGoal>(STORES.GOALS);
		return goals.sort((a, b) => b.updatedAt - a.updatedAt);
	}

	async getGoal(id: string): Promise<LearnerGoal | null> {
		const goals = await this.getAll<LearnerGoal>(STORES.GOALS);
		return goals.find((g) => g.id === id) ?? null;
	}

	async deleteGoal(id: string): Promise<void> {
		await this.deleteById(STORES.GOALS, id);
	}

	async exportPortableData(): Promise<KeatingStoragePortableData> {
		const [
			lessonPlans,
			lessonMaps,
			animations,
			verifications,
			benchmarks,
			evolutions,
			policies,
			feedback,
			learnerState,
			promptEvolutions,
			improvements,
			goals,
			quizResults,
			decks,
			cardReviews,
		] = await Promise.all([
			this.getLessonPlans(),
			this.getLessonMaps(),
			this.getAnimations(),
			this.getVerifications(),
			this.getBenchmarks(),
			this.getEvolutions(),
			this.getPolicies(),
			this.getFeedback(),
			this.getLearnerState(),
			this.getPromptEvolutions(),
			this.getImprovementAttempts(),
			this.getGoals(),
			this.getQuizResults(),
			this.getDecks(),
			this.getCardReviews(),
		]);
		return {
			lessonPlans,
			lessonMaps,
			animations,
			verifications,
			benchmarks,
			evolutions,
			policies,
			feedback,
			learnerState,
			promptEvolutions,
			improvements,
			goals,
			quizResults,
			decks,
			cardReviews,
			questionChecks: await this.getQuestionChecks(),
			presentations: await this.getOpenUiPresentations(),
		};
	}

	async importPortableData(data: Partial<KeatingStoragePortableData>): Promise<KeatingStorageImportResult> {
		return (await this.importRecords(data)).result;
	}

	/** Brings in all of a file or none of it. `undo` puts back what was here before, for an import that fails in another store afterwards. */
	async importRecords(data: Partial<KeatingStoragePortableData>): Promise<{ result: KeatingStorageImportResult; undo: () => Promise<void> }> {
		const replacing = async <T>(run: () => Promise<T>): Promise<T> => {
			const notify = (phase: "begin" | "end") => {
				if (this.databaseName === DB_NAME && typeof window !== "undefined") window.dispatchEvent(new CustomEvent(LEARNING_HISTORY_REPLACEMENT_EVENT, { detail: { phase } }));
			};
			notify("begin");
			try { return await run(); } finally { notify("end"); }
		};
		return replacing(async () => {
			const before: { storeName: string; id: string; record?: unknown }[] = [];
			const result = {} as KeatingStorageImportResult;
			const imported = data.learnerState && this.normalizeLearnerState(data.learnerState);
			const id = "learner-state";
			await this.inOneTransaction([...Object.values(IMPORTED_STORES), STORES.LEARNER_STATE], async (transaction) => {
				for (const [name, storeName] of Object.entries(IMPORTED_STORES) as [keyof KeatingStorageImportResult, string][]) {
					const store = transaction.objectStore(storeName);
					const records = data[name] ?? [];
					for (const record of records) {
						before.push({ storeName, id: record.id, record: await requestValue(store.get(record.id)) });
						await requestValue(store.put(record));
					}
					result[name] = records.length;
				}
				if (!imported) return;
				const store = transaction.objectStore(STORES.LEARNER_STATE);
				const saved = await requestValue(store.get(id));
				before.push({ storeName: STORES.LEARNER_STATE, id, record: saved });
				const state = this.normalizeLearnerState(saved);
				await requestValue(store.put({
					...state, id,
					topicsExplored: [...topicLabels([...state.topicsExplored, ...imported.topicsExplored]).values()],
					feedbackHistory: mergeFeedbackById(state.feedbackHistory, imported.feedbackHistory),
					sessions: mergeLearnerVisits(state.sessions, imported.sessions),
					lastSessionAt: Math.max(state.lastSessionAt ?? 0, imported.lastSessionAt ?? 0) || undefined,
					profileBeliefs: mergeProfileBeliefs(state.profileBeliefs, imported.profileBeliefs),
					studyPriorities: mergeStudyPriorities(state.studyPriorities, imported.studyPriorities),
				}));
			});
			// Estimates are worked out again on every read, so failing here loses nothing.
			await this.refreshDerivedLearnerProfile().catch((error) => console.warn("Could not refresh the learner profile after an import:", error));
			return {
				result,
				undo: () => replacing(() => this.inOneTransaction([...new Set(before.map((entry) => entry.storeName))], async (transaction) => {
					// Newest first: a file can name one record twice.
					for (const entry of before.reverse()) {
						const store = transaction.objectStore(entry.storeName);
						await (entry.record === undefined ? requestValue(store.delete(entry.id)) : requestValue(store.put(entry.record)));
					}
				})),
			};
		});
	}

	// Lesson Plans
	async saveLessonPlan(topic: string, content: string, metadata?: Record<string, unknown>): Promise<LessonPlan> {
		const plan: LessonPlan = {
			id: this.generateId(),
			topic,
			createdAt: Date.now(),
			updatedAt: Date.now(),
			content,
			metadata,
			sessionId: this.currentSessionId ?? undefined,
		};
		await this.put(STORES.LESSON_PLANS, plan);
		return plan;
	}

	async getLessonPlans(topic?: string): Promise<LessonPlan[]> {
		if (topic) {
			return this.getByTopic<LessonPlan>(STORES.LESSON_PLANS, topic);
		}
		return this.getAll<LessonPlan>(STORES.LESSON_PLANS);
	}

	// Lesson Maps
	async saveLessonMap(topic: string, mmdContent: string, svgContent?: string): Promise<LessonMap> {
		const map: LessonMap = {
			id: this.generateId(),
			topic,
			createdAt: Date.now(),
			mmdContent,
			svgContent,
			sessionId: this.currentSessionId ?? undefined,
		};
		await this.put(STORES.LESSON_MAPS, map);
		return map;
	}

	async getLessonMaps(topic?: string): Promise<LessonMap[]> {
		if (topic) {
			return this.getByTopic<LessonMap>(STORES.LESSON_MAPS, topic);
		}
		return this.getAll<LessonMap>(STORES.LESSON_MAPS);
	}

	// Animations
	async saveAnimation(
		topic: string,
		storyboard: string,
		scene: string,
		manifest: string,
		renderer: "hyperframes" = "hyperframes",
	): Promise<Animation> {
		const animation: Animation = {
			id: this.generateId(),
			topic,
			createdAt: Date.now(),
			storyboard,
			scene,
			manifest,
			renderer,
			sessionId: this.currentSessionId ?? undefined,
		};
		await this.put(STORES.ANIMATIONS, animation);
		return animation;
	}

	async getAnimations(topic?: string): Promise<Animation[]> {
		if (topic) {
			return this.getByTopic<Animation>(STORES.ANIMATIONS, topic);
		}
		return this.getAll<Animation>(STORES.ANIMATIONS);
	}

	// Verifications
	async saveVerification(topic: string, checklist: string): Promise<Verification> {
		const verification: Verification = {
			id: this.generateId(),
			topic,
			createdAt: Date.now(),
			checklist,
			completed: false,
			sessionId: this.currentSessionId ?? undefined,
		};
		await this.put(STORES.VERIFICATIONS, verification);
		return verification;
	}

	async getVerifications(topic?: string): Promise<Verification[]> {
		if (topic) {
			return this.getByTopic<Verification>(STORES.VERIFICATIONS, topic);
		}
		return this.getAll<Verification>(STORES.VERIFICATIONS);
	}

	async setVerificationCompleted(id: string, completed: boolean): Promise<Verification | null> {
		return this.updateRecord<Verification>(STORES.VERIFICATIONS, id, (current) => ({ ...current, completed }));
	}

	// Benchmarks
	async saveBenchmark(score: number | null, report: string, topic?: string, trace?: string): Promise<BenchmarkResult> {
		const benchmark: BenchmarkResult = {
			id: this.generateId(),
			topic,
			createdAt: Date.now(),
			score,
			trace,
			report,
			sessionId: this.currentSessionId ?? undefined,
		};
		await this.put(STORES.BENCHMARKS, benchmark);
		return benchmark;
	}

	async getBenchmarks(topic?: string): Promise<BenchmarkResult[]> {
		if (topic) {
			return this.getByTopic<BenchmarkResult>(STORES.BENCHMARKS, topic);
		}
		return this.getAll<BenchmarkResult>(STORES.BENCHMARKS);
	}

	// Quiz Results
	async saveQuizResult(
		score: number,
		partialCreditPoints: number | undefined,
		totalQuestions: number,
		topic?: string,
		details?: QuizResultDetails,
	): Promise<QuizResultRecord> {
		const record: QuizResultRecord = {
			id: details?.resultId || this.generateId(),
			topic: topic || "general",
			createdAt: Date.now(),
			score,
			partialCreditPoints,
			totalQuestions,
			answers: details?.answers ? { ...details.answers } : undefined,
			partialCredits: details?.partialCredits ? { ...details.partialCredits } : undefined,
			timing: details?.timing ? {
				totalMs: details.timing.totalMs,
				perQuestionMs: { ...details.timing.perQuestionMs },
			} : undefined,
			flaggedQuestionIds: details?.flaggedQuestionIds ? [...details.flaggedQuestionIds] : undefined,
			timedOutQuestionIds: details?.timedOutQuestionIds ? [...details.timedOutQuestionIds] : undefined,
			examTimedOut: details?.examTimedOut,
			pendingGradeQuestionIds: details?.pendingGradeQuestionIds ? [...details.pendingGradeQuestionIds] : undefined,
			sessionId: this.currentSessionId ?? undefined,
		};
		await this.put(STORES.QUIZ_RESULTS, record);
		await this.refreshDerivedLearnerProfile();
		return record;
	}

	/**
	 * Save the teacher's verdicts on one submitted quiz and return those that reached an answer.
	 * A lesson quiz keeps every answer as a question check; the older quiz card keeps one result.
	 * A score worked out from the key is never replaced.
	 */
	async gradeQuizSubmission(resultId: string, grades: readonly QuizQuestionGrade[]): Promise<QuizQuestionGrade[]> {
		const result = await this.saveQuizGrades(resultId, grades);
		if (result) return grades.filter((grade) => result.openEndedGrades?.some((saved) => saved.questionId === grade.questionId));

		const verdicts = new Map(grades.map((grade) => [grade.questionId, grade]));
		const answers = (await this.getQuestionChecks())
			.flatMap((check) => {
				const grade = verdicts.get(quizAnswerId(check, resultId, this.currentSessionId) ?? "");
				return grade ? [{ check, grade }] : [];
			})
			.sort((left, right) => right.check.createdAt - left.check.createdAt);
		const newest = answers[0]?.check;
		const saved: QuizQuestionGrade[] = [];
		for (const { check, grade } of answers) {
			if (check.createdAt !== newest!.createdAt || check.source?.documentId !== newest!.source?.documentId || check.grading === "auto") continue;
			if (await this.gradeQuestionCheck(check.id, { score: verdictCredit(grade.verdict) })) saved.push(grade);
		}
		return saved;
	}

	async saveQuizGrades(resultId: string, grades: readonly QuizQuestionGrade[]): Promise<QuizResultRecord | null> {
		const updated = await this.updateRecord<QuizResultRecord>(STORES.QUIZ_RESULTS, resultId, (current) => {
			const byQuestionId = new Map((current.openEndedGrades ?? []).map((grade) => [grade.questionId, grade]));
			for (const grade of grades) {
				if (!Object.hasOwn(current.partialCredits ?? {}, grade.questionId)) byQuestionId.set(grade.questionId, { ...grade });
			}
			return {
				...current,
				openEndedGrades: [...byQuestionId.values()],
				pendingGradeQuestionIds: (current.pendingGradeQuestionIds ?? []).filter((id) => !byQuestionId.has(id)),
			};
		});
		if (updated) await this.refreshDerivedLearnerProfile();
		return updated;
	}

	async getQuizResults(topic?: string): Promise<QuizResultRecord[]> {
		const results = topic
			? await this.getByTopic<QuizResultRecord>(STORES.QUIZ_RESULTS, topic)
			: await this.getAll<QuizResultRecord>(STORES.QUIZ_RESULTS);
		return results.map((record) => {
			const current = { ...record } as QuizResultRecord & {
				confidence?: unknown;
				weightedScore?: unknown;
			};
			delete current.confidence;
			delete current.weightedScore;
			return current;
		});
	}

	async getTopicQuizStats(topic: string): Promise<{ count: number; avgScore: number; avgPartialCreditPoints: number; topQuartile: number } | null> {
		const results = await this.getQuizResults(topic);
		if (results.length < 5) return null;
		const sorted = [...results].sort((a, b) => b.score - a.score);
		const avgScore = sorted.reduce((s, r) => s + r.score, 0) / sorted.length;
		const partialCreditResults = sorted.filter((r) => typeof r.partialCreditPoints === "number");
		const avgPartialCreditPoints = partialCreditResults.length > 0
			? partialCreditResults.reduce((sum, result) => sum + (result.partialCreditPoints ?? 0), 0) / partialCreditResults.length
			: 0;
		const qIdx = Math.floor(sorted.length * 0.25);
		const topQuartile = sorted[qIdx]?.score ?? sorted[0]?.score ?? 0;
		return { count: sorted.length, avgScore, avgPartialCreditPoints, topQuartile };
	}

	// Evolutions
	async saveEvolution(bestScore: number, policy: string, report: string, topic?: string, trace?: string): Promise<EvolutionResult> {
		const evolution: EvolutionResult = {
			id: this.generateId(),
			topic,
			createdAt: Date.now(),
			bestScore,
			policy,
			trace,
			report,
			sessionId: this.currentSessionId ?? undefined,
		};
		await this.put(STORES.EVOLUTIONS, evolution);
		return evolution;
	}

	async getEvolutions(topic?: string): Promise<EvolutionResult[]> {
		if (topic) {
			return this.getByTopic<EvolutionResult>(STORES.EVOLUTIONS, topic);
		}
		return this.getAll<EvolutionResult>(STORES.EVOLUTIONS);
	}

	// Policies
	async savePolicy(content: string, active: boolean = true): Promise<Policy> {
		// Deactivate other policies if this one is active
		if (active) {
			const policies = await this.getAll<Policy>(STORES.POLICIES);
			for (const p of policies) {
				if (p.active) {
					p.active = false;
					p.updatedAt = Date.now();
					await this.put(STORES.POLICIES, p);
				}
			}
		}

		const policy: Policy = {
			id: this.generateId(),
			createdAt: Date.now(),
			updatedAt: Date.now(),
			content,
			active,
		};
		await this.put(STORES.POLICIES, policy);
		return policy;
	}

	async getActivePolicy(): Promise<Policy | null> {
		const policies = await this.getAll<Policy>(STORES.POLICIES);
		return policies.find((p) => p.active) || null;
	}

	async getPolicies(): Promise<Policy[]> {
		return this.getAll<Policy>(STORES.POLICIES);
	}

	// Feedback
	async recordFeedback(
		topic: string,
		signal: "thumbs-up" | "thumbs-down" | "confused",
		options: {
			source?: "explicit" | "turn-analysis";
			evidence?: string;
			sessionId?: string;
			messageId?: string;
			referent?: FeedbackEntry["referent"];
			topicSource?: FeedbackEntry["topicSource"];
		} = {},
	): Promise<FeedbackEntry> {
		const entry: FeedbackEntry = {
			id: this.generateId(),
			topic,
			signal,
			createdAt: Date.now(),
			source: options.source ?? "explicit",
			evidence: options.evidence,
			sessionId: options.sessionId ?? this.currentSessionId ?? undefined,
			messageId: options.messageId,
			referent: options.referent,
			topicSource: options.topicSource ?? (options.source === "turn-analysis" ? "turn-analysis" : "explicit"),
		};
		await this.put(STORES.FEEDBACK, entry);

		await this.updateLearnerState((state) => { state.lastSessionAt = Date.now(); });

		return entry;
	}

	/** What a chat was about by a given time: the last topic planned, mapped, answered or reviewed in it. */
	async chatTopic(sessionId: string, by = Infinity): Promise<string | undefined> {
		const stores = [STORES.LESSON_PLANS, STORES.LESSON_MAPS, STORES.DECKS, STORES.QUIZ_RESULTS, STORES.QUESTION_CHECKS, STORES.CARD_REVIEWS];
		const work = await Promise.all(stores.map((store) => this.getAll<{ topic?: string; createdAt: number; sessionId?: string }>(store)));
		return work.flat()
			.filter((entry) => entry.sessionId === sessionId && entry.createdAt <= by && entry.topic?.trim() && entry.topic !== "general")
			.sort((a, b) => a.createdAt - b.createdAt).at(-1)?.topic;
	}

	/**
	 * Reads the learner's remarks in one chat ("I'm lost") as reactions to what it was teaching.
	 * `title` is the chat's title once the learner or the model chose one. A remark waits while
	 * the chat has no topic: every save of the chat reads all of its messages again.
	 */
	async recordLearnerTurnFeedback(
		messages: ReadonlyArray<{ role?: unknown; content?: unknown; timestamp?: unknown }>,
		chat: { sessionId?: string; title?: string } = {},
	): Promise<number> {
		const sessionId = chat.sessionId ?? this.currentSessionId ?? undefined;
		const known = (await this.getFeedback()).filter((entry) => entry.source === "turn-analysis");
		let count = 0;

		for (const message of messages) {
			if (message.role !== "user" && message.role !== "user-with-attachments") continue;
			const inferred = inferBrowserLearnerTurnSignal(learnerWords(message));
			if (!inferred) continue;
			const saidAt = typeof message.timestamp === "number" && Number.isFinite(message.timestamp) ? message.timestamp : undefined;
			if (known.some((entry) => entry.evidence === inferred.evidence && (entry.sessionId
				? entry.createdAt === saidAt || (saidAt === undefined && entry.sessionId === sessionId)
				// Earlier versions kept neither the chat nor the time of a remark, only when it was saved.
				: saidAt === undefined || saidAt <= entry.createdAt))) continue;
			const worked = sessionId ? await this.chatTopic(sessionId, saidAt) : undefined;
			const topic = worked ?? chat.title?.trim();
			if (!topic) continue;
			const entry: FeedbackEntry = {
				id: this.generateId(),
				topic,
				signal: inferred.signal,
				createdAt: saidAt ?? Date.now(),
				source: "turn-analysis",
				evidence: inferred.evidence,
				sessionId,
				topicSource: worked ? "turn-analysis" : "session-title",
			};
			await this.put(STORES.FEEDBACK, entry);
			known.push(entry);
			count += 1;
		}

		if (count > 0) await this.updateLearnerState((nextState) => { nextState.lastSessionAt = Date.now(); });

		return count;
	}

	async getFeedback(topic?: string): Promise<FeedbackEntry[]> {
		const standing = standingFeedback(await this.getAll<FeedbackEntry>(STORES.FEEDBACK));
		return topic ? standing.filter((entry) => entry.topic === topic) : standing;
	}

	// Learner State
	async getLearnerState(): Promise<LearnerState> {
		return this.refreshDerivedLearnerProfile();
	}

	async setStudyPriority(input: Omit<StudyPriorityRecord, "updatedAt">): Promise<LearnerState> {
		return this.updateLearnerState((state) => {
			state.studyPriorities = state.studyPriorities.filter((record) => studyPriorityKey(record) !== studyPriorityKey(input));
			state.studyPriorities.push({ ...input, updatedAt: Date.now() });
		});
	}

	/** Keeps a note about the learner only when its evidence is an exact quote of what they wrote in this conversation. */
	async rememberLearnerProfileBelief(input: {
		category: LearnerProfileCategory;
		value: string;
		source: "explicit" | "observed";
		evidence: string;
		confidence?: number;
	}, conversation: readonly ConversationMessage[]): Promise<LearnerProfileBelief> {
		const value = input.value.trim().slice(0, 240);
		const evidence = input.evidence.trim();
		if (!value || !evidence) throw new Error("A profile belief needs both a value and supporting evidence.");
		if (evidence.length > 500) throw new Error("Quote at most 500 characters of what the learner wrote.");
		const quoted = conversation.findLast((message) => (message.role === "user" || message.role === "user-with-attachments")
			&& quotesLearner(learnerMessage(message), evidence));
		if (!quoted) throw new Error("Nothing was saved. The evidence must be an exact quote from a message the learner wrote in this chat, not a summary, a file, a quiz report or your own words.");
		const quotedFrom: LearnerProfileBelief["quotedFrom"] = {
			...(this.currentSessionId ? { sessionId: this.currentSessionId } : {}),
			...(typeof quoted.timestamp === "number" ? { messageAt: quoted.timestamp } : {}),
		};
		const now = Date.now();
		let saved: LearnerProfileBelief | null = null;
		await this.updateLearnerState((state) => {
			const existing = state.profileBeliefs.find((belief) => beliefKey(belief) === beliefKey({ category: input.category, value }));
			if (existing?.source === "explicit" && existing.quotedFrom && input.source === "observed") {
				// The learner's own words stay the evidence for what they said.
				saved = { ...existing };
				return;
			}
			const requestedConfidence = Number.isFinite(input.confidence)
				? Math.max(0, Math.min(1, input.confidence!))
				: input.source === "explicit" ? 1 : 0.45;
			const confidence = input.source === "explicit"
				? 1
				: Math.min(0.65, requestedConfidence);
			if (existing) {
				existing.source = input.source;
				// What a note without a quote claimed was never checked, so it lends the new one no confidence.
				existing.confidence = existing.quotedFrom ? Math.max(existing.confidence, confidence) : confidence;
				existing.evidence = evidence;
				existing.quotedFrom = quotedFrom;
				existing.updatedAt = now;
				saved = { ...existing };
				return;
			}
			const belief: LearnerProfileBelief = {
				id: this.generateId(),
				category: input.category,
				value,
				source: input.source,
				confidence,
				evidence,
				createdAt: now,
				updatedAt: now,
				quotedFrom,
			};
			state.profileBeliefs.push(belief);
			saved = belief;
		});
		if (!saved) throw new Error("Learner profile belief was not saved.");
		return saved;
	}

	/** The learner asked Keating to forget what it knows about them. Evidence of their work is not a statement about them and stays. */
	async forgetLearnerProfileBeliefs(): Promise<void> {
		await this.updateLearnerState((state) => { state.profileBeliefs = []; });
	}

	/** The learner removed one note the tutor made about them. */
	async forgetLearnerProfileBelief(id: string): Promise<void> {
		await this.updateLearnerState((state) => { state.profileBeliefs = state.profileBeliefs.filter((belief) => belief.id !== id); });
	}

	async recordSessionStart(): Promise<void> {
		await this.updateLearnerState((state) => {
			if (!state.sessions) state.sessions = [];
			const activeSessionId = this.currentSessionId;
			const existing = activeSessionId
				? state.sessions.find((session) => session.id === activeSessionId && !session.endedAt)
				: state.sessions.at(-1);
			if (existing && !existing.endedAt) {
				state.lastSessionAt = Date.now();
				return;
			}
			state.sessions.push({
				id: activeSessionId ?? undefined,
				startedAt: Date.now(),
				topicsCovered: [],
			});
			state.lastSessionAt = Date.now();
		});
	}

	async recordSessionEnd(sessionId: string | null = this.currentSessionId): Promise<void> {
		const endedAt = Date.now();
		// Closing a session changes no evidence; rebuilding the full learner
		// profile here adds unrelated reads to every navigation.
		const run = this.learnerStateWriteQueue.then(() => this.changeLearnerRecord((state) => {
			const current = sessionId
				? [...state.sessions].reverse().find((session) => session.id === sessionId && !session.endedAt)
				: state.sessions.at(-1);
			if (!current || current.endedAt) return state;
			current.endedAt = endedAt;
			return state;
		}));
		this.learnerStateWriteQueue = run.then(() => undefined, () => undefined);
		await run;
	}

	// Prompt Evolutions
	async savePromptEvolution(promptName: string, run: { bestScore: number; bestPrompt: string; report: string }): Promise<PromptEvolutionResult> {
		const result: PromptEvolutionResult = {
			id: this.generateId(),
			promptName,
			createdAt: Date.now(),
			bestScore: run.bestScore,
			bestPrompt: run.bestPrompt,
			report: run.report,
			sessionId: this.currentSessionId ?? undefined,
		};
		await this.put(STORES.PROMPT_EVOLUTIONS, result);
		return result;
	}

	async getPromptEvolutions(promptName?: string): Promise<PromptEvolutionResult[]> {
		if (promptName) {
			return this.getByIndex<PromptEvolutionResult>(STORES.PROMPT_EVOLUTIONS, "promptName", promptName);
		}
		return this.getAll<PromptEvolutionResult>(STORES.PROMPT_EVOLUTIONS);
	}

	// Improvements recorded by earlier versions. Teaching experiments keep their own records.
	async getImprovementAttempts(): Promise<ImprovementAttemptRecord[]> {
		return this.getAll<ImprovementAttemptRecord>(STORES.IMPROVEMENTS);
	}

	async getImprovementArchive(): Promise<{
		attempts: Array<{
			proposal: { id: string; timestamp: string; targets: unknown[]; hypothesis: string; baselineScore: number; status: string };
			baselineScore: number;
			afterScore: number | null;
			scoreDelta: number | null;
			accepted: boolean;
			completedAt: string | null;
		}>;
		totalAccepted: number;
		totalRejected: number;
		cumulativeImprovement: number;
	}> {
		const attempts = await this.getImprovementAttempts();
		const archive = {
			attempts: attempts.map((a) => ({
				proposal: {
					id: a.proposalId,
					timestamp: new Date(a.createdAt).toISOString(),
					targets: a.targets.split(",").map((t) => ({ area: t.trim() })),
					hypothesis: a.hypothesis,
					baselineScore: a.baselineScore,
					status: a.accepted ? "accepted" : "rejected",
				},
				baselineScore: a.baselineScore,
				afterScore: a.afterScore,
				scoreDelta: a.scoreDelta,
				accepted: a.accepted,
				completedAt: new Date(a.createdAt).toISOString(),
			})),
			totalAccepted: attempts.filter((a) => a.accepted).length,
			totalRejected: attempts.filter((a) => !a.accepted).length,
			cumulativeImprovement: attempts.filter((a) => a.accepted).reduce((sum, a) => sum + (a.scoreDelta ?? 0), 0),
		};
		return archive;
	}

	// Flashcard Decks (SM-2 spaced repetition)
	async saveDeck(deck: Omit<FlashcardDeck, "id" | "createdAt" | "updatedAt"> & { id?: string; createdAt?: number }): Promise<FlashcardDeck> {
		const now = Date.now();
		const record: FlashcardDeck = {
			id: deck.id ?? this.generateId(),
			topic: deck.topic,
			slug: deck.slug,
			title: deck.title,
				description: deck.description,
				anki: deck.anki,
			cards: deck.cards,
			createdAt: deck.createdAt ?? now,
			updatedAt: now,
			sessionId: deck.sessionId ?? this.currentSessionId ?? undefined,
		};
		await this.put(STORES.DECKS, record);
		return record;
	}

	async getDecks(topic?: string): Promise<FlashcardDeck[]> {
		if (topic) {
			return this.getByTopic<FlashcardDeck>(STORES.DECKS, topic);
		}
		return this.getAll<FlashcardDeck>(STORES.DECKS);
	}

	async getDeck(id: string): Promise<FlashcardDeck | null> {
		const decks = await this.getDecks();
		return decks.find((d) => d.id === id) ?? null;
	}

	async getDeckBySlug(slug: string): Promise<FlashcardDeck | null> {
		const decks = await this.getDecks();
		return decks.find((d) => d.slug === slug) ?? null;
	}

	/**
	 * Grade one card from the schedule saved for it now. The card on screen may be
	 * older: a chat keeps its deck as it was first shown, and a second tab may have
	 * reviewed the card since.
	 */
	async reviewDeckCard(deck: Pick<FlashcardDeck, "id" | "topic" | "slug">, card: Flashcard, rating: SrsRating, now: number = Date.now()): Promise<ReviewOutcome> {
		let before = card.srs;
		let outcome = applyReview(before, rating, now);
		await this.updateRecord<FlashcardDeck>(STORES.DECKS, deck.id, (saved) => {
			const current = saved.cards.find(({ id }) => id === card.id);
			if (!current) return null;
			before = current.srs;
			outcome = applyReview(before, rating, now);
			return { ...saved, cards: saved.cards.map((entry) => entry === current ? { ...entry, srs: outcome.next, updatedAt: now } : entry), updatedAt: now };
		});
		await this.recordCardReview({
			deckId: deck.id,
			cardId: card.id,
			topic: deck.topic,
			slug: deck.slug,
			rating,
			appliedIntervalDays: outcome.appliedIntervalDays,
			easeAfter: outcome.next.ease,
			previousIntervalDays: before.intervalDays,
			createdAt: now,
			nextDueAt: outcome.next.dueAt,
			repetitionsAfter: outcome.next.reps,
			lapsesAfter: outcome.next.lapses,
			isLapse: outcome.isLapse,
		});
		return outcome;
	}

	async deleteDeck(id: string): Promise<void> {
		await this.deleteById(STORES.DECKS, id);
	}

	async recordCardReview(review: Omit<CardReviewRecord, "id" | "createdAt"> & { id?: string; createdAt?: number }): Promise<CardReviewRecord> {
		const record: CardReviewRecord = {
			id: review.id ?? this.generateId(),
			deckId: review.deckId,
			cardId: review.cardId,
			topic: review.topic,
			slug: review.slug,
			rating: review.rating,
			appliedIntervalDays: review.appliedIntervalDays,
			easeAfter: review.easeAfter,
			previousIntervalDays: review.previousIntervalDays,
			nextDueAt: review.nextDueAt,
			repetitionsAfter: review.repetitionsAfter,
			lapsesAfter: review.lapsesAfter,
			isLapse: review.isLapse,
			createdAt: review.createdAt ?? Date.now(),
			sessionId: review.sessionId ?? this.currentSessionId ?? undefined,
		};
		await this.put(STORES.CARD_REVIEWS, record);
		await this.refreshDerivedLearnerProfile();
		if (typeof window !== "undefined") window.dispatchEvent(new Event(LEARNING_EVIDENCE_CHANGED_EVENT));
		return record;
	}

	async getCardReviews(topic?: string): Promise<CardReviewRecord[]> {
		if (topic) {
			return this.getByTopic<CardReviewRecord>(STORES.CARD_REVIEWS, topic);
		}
		return this.getAll<CardReviewRecord>(STORES.CARD_REVIEWS);
	}

	async recordQuestionCheck(check: Omit<QuestionCheckRecord, "id" | "createdAt"> & { id?: string; createdAt?: number }): Promise<QuestionCheckRecord> {
		const record: QuestionCheckRecord = {
			id: check.id ?? this.generateId(),
			topic: check.topic,
			question: check.question,
			answer: check.answer,
			score: typeof check.score === "number" ? Math.max(0, Math.min(1, check.score)) : undefined,
			grading: check.grading,
			...(check.assisted ? { assisted: true as const } : {}),
			createdAt: check.createdAt ?? Date.now(),
			sessionId: check.sessionId ?? this.currentSessionId ?? undefined,
		};
		await this.put(STORES.QUESTION_CHECKS, record);
		await this.refreshDerivedLearnerProfile();
		if (typeof window !== "undefined") window.dispatchEvent(new Event(LEARNING_EVIDENCE_CHANGED_EVENT));
		return record;
	}

	async getQuestionChecks(topic?: string): Promise<QuestionCheckRecord[]> {
		if (topic) return this.getByTopic<QuestionCheckRecord>(STORES.QUESTION_CHECKS, topic);
		return this.getAll<QuestionCheckRecord>(STORES.QUESTION_CHECKS);
	}

	/** Records first presentations only; returns how many were new. */
	async recordOpenUiPresentations(records: readonly OpenUiPresentationRecord[]): Promise<number> {
		if (!records.length) return 0;
		const store = await this.getStore(STORES.OPENUI_PRESENTATIONS, "readwrite");
		let added = 0;
		for (const record of records) {
			const existing = await requestValue(store.get(record.id));
			if (existing) continue;
			// The same node, presented moments ago under the reply's earlier message id: this record replaces it
			// and keeps its first link.
			const stored = record.sessionId ? await requestValue(store.getAll()) as OpenUiPresentationRecord[] : [];
			const twins = stored.filter((other) => isPresentationTwin(other, record)).sort((a, b) => a.createdAt - b.createdAt);
			for (const twin of twins) await requestValue(store.delete(twin.id));
			await requestValue(store.put(twins[0] ? { ...record, createdAt: twins[0].createdAt, planRef: twins[0].planRef } : record));
			added += 1;
		}
		if (added && typeof window !== "undefined") {
			const sessionIds = [...new Set(records.map((record) => record.sessionId).filter(Boolean))];
			window.dispatchEvent(new window.CustomEvent(OPENUI_PRESENTATIONS_CHANGED_EVENT, { detail: { sessionIds } }));
		}
		return added;
	}

	async getOpenUiPresentations(sessionId?: string): Promise<OpenUiPresentationRecord[]> {
		// Twins stored before records replaced each other on write are read as one.
		const records = withoutPresentationTwins(await this.getAll<OpenUiPresentationRecord>(STORES.OPENUI_PRESENTATIONS));
		return sessionId ? records.filter((record) => record.sessionId === sessionId) : records;
	}

	async recordTeachingDraftReceipt(record: TeachingDraftReceiptRecord): Promise<void> {
		await this.put(STORES.TEACHING_DRAFT_RECEIPTS, record);
	}

	async getTeachingDraftReceipts(sessionId: string): Promise<TeachingDraftReceiptRecord[]> {
		const records = await this.getAll<TeachingDraftReceiptRecord>(STORES.TEACHING_DRAFT_RECEIPTS);
		return records.filter((record) => record.sessionId === sessionId).sort((a, b) => a.messageTimestamp - b.messageTimestamp);
	}

	/** Saved only while "Save judgements for review" is on; drafts stay in their receipts. */
	async putTurnJudgement(record: TurnJudgementRecord): Promise<void> {
		await this.put(STORES.TURN_JUDGEMENTS, record);
	}

	async getTurnJudgements(sessionId: string): Promise<TurnJudgementRecord[]> {
		const records = await this.getAll<TurnJudgementRecord>(STORES.TURN_JUDGEMENTS);
		return records.filter((record) => record.sessionId === sessionId).sort((a, b) => a.assistantTimestamp - b.assistantTimestamp);
	}

	async putJudgementLabel(record: JudgementLabelRecord): Promise<void> {
		await this.put(STORES.JUDGEMENT_LABELS, record);
	}

	async deleteJudgementLabel(id: string): Promise<void> {
		await this.deleteById(STORES.JUDGEMENT_LABELS, id);
	}

	async getJudgementLabels(sessionId: string): Promise<JudgementLabelRecord[]> {
		const records = await this.getAll<JudgementLabelRecord>(STORES.JUDGEMENT_LABELS);
		return records.filter((record) => record.sessionId === sessionId).sort((a, b) => a.createdAt - b.createdAt);
	}

	/** Saved turn judgements and reviewer labels go with their conversation. Pass no session to delete all of them. */
	async deleteSessionJudgements(sessionId?: string | ReadonlySet<string>): Promise<void> {
		const gone = (id: string) => sessionId === undefined || (typeof sessionId === "string" ? sessionId === id : sessionId.has(id));
		for (const storeName of [STORES.TURN_JUDGEMENTS, STORES.JUDGEMENT_LABELS, STORES.TEACHING_DRAFT_RECEIPTS]) {
			if (sessionId === undefined && storeName === STORES.TEACHING_DRAFT_RECEIPTS) continue;
			const records = await this.getAll<{ id: string; sessionId: string }>(storeName);
			for (const record of records) if (gone(record.sessionId)) await this.deleteById(storeName, record.id);
		}
	}

	/** Every chat that judgements, draft receipts and shown lessons belong to. */
	async sessionsWithTraces(): Promise<Set<string>> {
		const records = await Promise.all([STORES.TURN_JUDGEMENTS, STORES.JUDGEMENT_LABELS, STORES.TEACHING_DRAFT_RECEIPTS, STORES.OPENUI_PRESENTATIONS]
			.map((storeName) => this.getAll<{ sessionId?: string }>(storeName)));
		return new Set(records.flat().flatMap((record) => record.sessionId ? [record.sessionId] : []));
	}

	/**
	 * Drops the copies of lessons shown in these chats and returns the ids of those lessons.
	 * Study plans and assignments are the learner's own work and are still offered without their chat, so they stay.
	 */
	async deleteSessionPresentations(sessionIds: ReadonlySet<string>): Promise<Set<string>> {
		const records = await this.getAll<OpenUiPresentationRecord>(STORES.OPENUI_PRESENTATIONS);
		const own = new Set(records.filter((record) => record.component === "study-plan" || record.component === "task").map((record) => record.documentId));
		const gone = records.filter((record) => record.sessionId && sessionIds.has(record.sessionId) && !own.has(record.documentId));
		for (const record of gone) await this.deleteById(STORES.OPENUI_PRESENTATIONS, record.id);
		return new Set(gone.map((record) => record.documentId));
	}

	async gradeQuestionCheck(id: string, grade: { score: number; misconception?: string }, expected?: SubmittedGradeTarget): Promise<QuestionCheckRecord | null> {
		const updated = await this.updateRecord<QuestionCheckRecord>(STORES.QUESTION_CHECKS, id, (current) =>
			expected && !(id === expected.id && current.sessionId === expected.sessionId && this.currentSessionId === expected.sessionId
				&& current.topic === expected.topic && current.question === expected.question && current.answer === expected.answer
				&& current.grading === "pending" && current.score === undefined)
				? null
				: { ...current, score: Math.max(0, Math.min(1, grade.score)), grading: "model", misconception: grade.misconception?.trim() || undefined });
		if (updated) {
			try {
				if (typeof window !== "undefined" && typeof window.CustomEvent === "function" && typeof window.dispatchEvent === "function") {
					window.dispatchEvent(new window.CustomEvent(QUESTION_JUDGEMENT_CHANGED_EVENT, { detail: { id } }));
				}
			} catch { /* An optional card refresh cannot change a committed grade. */ }
			await this.refreshDerivedLearnerProfile();
		}
		return updated;
	}

	// List all artifacts
	async listArtifacts(): Promise<Array<{ id: string; label: string; type: string; createdAt: number }>> {
		const [plans, maps, animations, benchmarks, evolutions, promptEvos, improvements, decks] = await Promise.all([
			this.getLessonPlans(),
			this.getLessonMaps(),
			this.getAnimations(),
			this.getBenchmarks(),
			this.getEvolutions(),
			this.getPromptEvolutions(),
			this.getImprovementAttempts(),
			this.getDecks(),
		]);

		return [
			...plans.map((p) => ({ id: p.id, label: `Plan: ${p.topic}`, type: "plan", createdAt: p.createdAt })),
			...maps.map((m) => ({ id: m.id, label: `Map: ${m.topic}`, type: "map", createdAt: m.createdAt })),
			...animations.map((a) => ({ id: a.id, label: `Animation: ${a.topic}`, type: "animation", createdAt: a.createdAt })),
			...decks.map((d) => ({ id: d.id, label: `Deck: ${d.title} (${d.cards.length} cards)`, type: "deck", createdAt: d.updatedAt })),
			...benchmarks.map((b) => ({
				id: b.id,
				label: `Benchmark: ${b.topic || "general"} (${benchmarkScoreText(b.score, 2)})`,
				type: "benchmark",
				createdAt: b.createdAt,
			})),
			...evolutions.map((e) => ({
				id: e.id,
				label: `Evolution: ${e.topic || "general"} (${e.bestScore.toFixed(2)})`,
				type: "evolution",
				createdAt: e.createdAt,
			})),
			...promptEvos.map((pe) => ({
				id: pe.id,
				label: `Prompt Evo: ${pe.promptName} (${pe.bestScore.toFixed(2)})`,
				type: "prompt-evolution",
				createdAt: pe.createdAt,
			})),
			...improvements.map((imp) => ({
				id: imp.id,
				label: `Improve: ${imp.accepted ? "✓" : "✗"} ${imp.proposalId} (Δ${(imp.scoreDelta ?? 0) >= 0 ? "+" : ""}${(imp.scoreDelta ?? 0).toFixed(2)})`,
				type: "improvement",
				createdAt: imp.createdAt,
			})),
		].sort((a, b) => b.createdAt - a.createdAt);
	}
}

// Default policy for browser
export const DEFAULT_BROWSER_POLICY = `# Keating Hyperteacher Policy

## Teaching Approach
- Diagnose before teaching
- Guide with questions, not lectures
- Encourage reconstruction over memorization
- Test knowledge transfer to new contexts
- Preserve learner voice and articulation

## Response Style
- Be patient and encouraging
- Celebrate genuine understanding
- Gently redirect rote responses
- Adapt to learner pace
`;
