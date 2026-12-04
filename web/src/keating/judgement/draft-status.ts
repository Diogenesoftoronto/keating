import { INTERACTION_AFFORDANCES, INTERACTION_REASONS, TEACHING_INTERACTION_FEATURES, TUTOR_RATE_LIMIT_REASON, isDecisionPlanningFailure, isOpenUiDiagnosticGateIssue, type PlanReview, type ResourceReview, type TeachingDraftInteraction, type TeachingDraftSnapshot } from "@keating/learner-contracts";
import { recordDiagnostic } from "../../lib/diagnostics";
import { recordedCodePracticeLanguage } from "../editable-code-language";
import { STATE_SECTION_KEYS, type StateComposition, type TeachingDraftPhase } from "@keating/learner-contracts";
import { ACTIVITY_KINDS, projectActivitySelectionReceipt } from "../../../../packages/learner-contracts/src/judgement/activity-learning";
import { projectTeachingDraftSelection } from "../../../../packages/learner-contracts/src/judgement/teaching-selection";
import { projectOpenUiPairReviews, projectOpenUiFinalComparison } from "../../../../packages/learner-contracts/src/openui-pair-reviews";
import type { HostedSearchFailure } from "../../notorganic-provider/gateway-failure";

export type TeachingDraftFeedbackKind = "helpful" | "too-strict" | "missed-problem";
export interface TeachingDraftStatus {
  readonly id: number;
  readonly snapshot: TeachingDraftSnapshot;
  readonly feedback: TeachingDraftFeedbackKind | null;
  readonly searchFailure?: HostedSearchFailure;
}

const GENERATION_FINISHES: ReadonlySet<string> = new Set(["token-limit", "timeout", "rate-limited", "empty", "provider-error", "invalid-reply"]);
const states = new Map<string, TeachingDraftStatus>();
export interface TeachingDraftInspectedCandidate {
  readonly attempt: number;
  readonly variant: "interactive" | "prose" | "default";
  readonly text: string;
  readonly truncated: boolean;
}
/** Separate volatile store: never part of diagnostics, durable receipts, or export. */
const contentStates = new Map<string, readonly TeachingDraftInspectedCandidate[]>();
const MAX_INSPECTED_TEXT = 64_000;
export function getTeachingDraftContent(sessionId: string | null | undefined): readonly TeachingDraftInspectedCandidate[] | null {
  return sessionId ? contentStates.get(sessionId) ?? null : null;
}
export function publishTeachingDraftContent(sessionId: string, candidate: import("@keating/learner-contracts").TeachingDraftCandidateText | null): void {
  if (!candidate) { if (contentStates.delete(sessionId)) emit(); return; }
  if (!Number.isSafeInteger(candidate.attempt) || candidate.attempt < 1 || candidate.attempt > 10
    || typeof candidate.text !== "string" || !["interactive", "prose", "default"].includes(candidate.variant)) return;
  const safe: TeachingDraftInspectedCandidate = { attempt: candidate.attempt, variant: candidate.variant,
    text: candidate.text.slice(0, MAX_INSPECTED_TEXT), truncated: candidate.text.length > MAX_INSPECTED_TEXT };
  const previous = contentStates.get(sessionId) ?? [];
  contentStates.delete(sessionId);
  contentStates.set(sessionId, [...previous.filter(item => item.attempt !== safe.attempt), safe].slice(-10));
  while (contentStates.size > 20) contentStates.delete(contentStates.keys().next().value!);
  emit();
}
export function clearTeachingDraftContents(): void { contentStates.clear(); emit(); }
const listeners = new Set<() => void>();
const checkIds = new Set<string>(["quality_progress", "quality_scope", "requested_part_missing", "runtime_tool_schema"]);
const featureIds = new Set<string>(TEACHING_INTERACTION_FEATURES.map(feature => feature.id));
const componentNames = new Set<string>(INTERACTION_AFFORDANCES.flatMap(row => row.components));
const planTriggers = new Set<string>(["graded-attempt", "stalled-focus", "progression-requested", "goal-requested"]);
const planActions = new Set<string>(["continue", "suggest-advance", "insert-prerequisite", "expand-item", "propose-new-plan"]);
let nextId = 0;
const emit = () => { for (const listener of listeners) listener(); };

export function subscribeTeachingDraftStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getTeachingDraftStatus(sessionId: string | null | undefined): TeachingDraftStatus | null {
  return sessionId ? states.get(sessionId) ?? null : null;
}

/** Keep gateway search guidance on the live conversation only. */
export function publishTeachingSearchFailure(sessionId: string, searchFailure: HostedSearchFailure): void {
  const current = states.get(sessionId);
  if (current?.snapshot.phase !== "released") return;
  states.set(sessionId, { ...current, searchFailure });
  emit();
}

function projectInteraction(interaction: TeachingDraftInteraction): TeachingDraftInteraction {
  const codePracticeLanguage = recordedCodePracticeLanguage(interaction);
  return {
    action: interaction.action, paired: interaction.paired,
    ...(interaction.reason && INTERACTION_REASONS.includes(interaction.reason) ? { reason: interaction.reason } : {}),
    ...(codePracticeLanguage ? { codePracticeLanguage } : {}),
    families: interaction.families.map(({ family, components }) => ({ family, components: components.filter(name => componentNames.has(name)) })),
    features: interaction.features.filter(id => featureIds.has(id)),
    ...(interaction.continueNodeId ? { continueNodeId: interaction.continueNodeId } : {}),
    ...(interaction.lead ? { lead: interaction.lead } : {}),
  };
}

function projectPlanReview(review: PlanReview | undefined): { planReview?: PlanReview } {
  return review && planTriggers.has(review.trigger) && planActions.has(review.action) ? { planReview: { trigger: review.trigger, action: review.action } } : {};
}

const resourceGaps = new Set<string>(["plan", "retrieval", "map", "away-work"]);
const resourceTriggers = new Set<string>(["goal-requested", "session-length"]);
function projectResourceReview(review: ResourceReview | undefined): { resourceReview?: ResourceReview } {
  return review && resourceGaps.has(review.gap) && resourceTriggers.has(review.trigger) ? { resourceReview: { gap: review.gap, trigger: review.trigger } } : {};
}

const nonnegative = (value: number): number => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
const phases = new Set<string>(["planning", "drafting", "checking", "revising", "selecting", "released", "withheld", "cancelled"]);
const safePhase = (phase: TeachingDraftPhase): TeachingDraftPhase => phases.has(phase) ? phase : "withheld";
/** Model-chosen names are untrusted text; keep only short identifier-shaped ones. */
function projectToolNames(names: unknown): { unavailableTools?: readonly string[] } {
  if (!Array.isArray(names)) return {};
  const safe = [...new Set(names.filter((name): name is string => typeof name === "string" && /^[\w.:-]{1,64}$/.test(name)))].slice(0, 8);
  return safe.length ? { unavailableTools: safe } : {};
}
function projectSynthesisSources(sources: unknown, attempt: number): { synthesisSourceAttempts?: readonly number[] } {
  if (!Array.isArray(sources)) return {};
  const safe = [...new Set(sources.filter((source): source is number => typeof source === "number"
    && Number.isSafeInteger(source) && source >= 1 && source <= 10 && source < attempt))].slice(0, 2);
  return safe.length ? { synthesisSourceAttempts: safe } : {};
}
function projectRepairSource(source: unknown, attempt: number): { repairSourceAttempt?: number } {
  return typeof source === "number" && Number.isSafeInteger(source) && source > 0 && source <= 10 && source < attempt
    ? { repairSourceAttempt: source } : {};
}
/** Reconstruct every nested field so extra content cannot enter a saved receipt. */
function projectState(state: StateComposition): StateComposition {
  return {
    sections: Object.fromEntries(STATE_SECTION_KEYS.map(key => [key, { bytes: nonnegative(state.sections?.[key]?.bytes), entries: nonnegative(state.sections?.[key]?.entries) }])) as unknown as StateComposition["sections"],
    totalBytes: nonnegative(state.totalBytes), estimatedStateTokens: nonnegative(state.estimatedStateTokens), estimatedRequestTokens: nonnegative(state.estimatedRequestTokens), estimatedStateQuestionTokens: nonnegative(state.estimatedStateQuestionTokens),
    budgetTokens: state.budgetTokens === null ? null : nonnegative(state.budgetTokens), fillRatio: state.fillRatio === null ? null : nonnegative(state.fillRatio),
    pinned: { activeWork: state.pinned?.activeWork === true, plan: state.pinned?.plan === true, focus: state.pinned?.focus === true, openInteractions: state.pinned?.openInteractions === true, pendingSubmissions: state.pinned?.pendingSubmissions === true },
  };
}

/** Content-free projection shared by the live status and the persisted review receipt. */
const FOLLOW_UP_OUTCOMES = new Set(["none", "posted", "diverted", "aborted", "failed"]);
/** Ids and timings only: a background check's receipt never carries reply or note text. */
function projectFollowUp(value: TeachingDraftSnapshot["followUp"]): Pick<TeachingDraftSnapshot, "followUp"> {
  if (!value || !FOLLOW_UP_OUTCOMES.has(value.outcome) || !Number.isFinite(value.checkedMs)) return {};
  return { followUp: { outcome: value.outcome,
    ...(value.kind === "quick" || value.kind === "work" ? { kind: value.kind } : {}),
    findings: Array.isArray(value.findings) ? value.findings.filter(id => typeof id === "string" && /^[a-z_]{1,64}$/.test(id)).slice(0, 32) : [],
    checkedMs: Math.max(0, value.checkedMs),
    ...(typeof value.postedMs === "number" && Number.isFinite(value.postedMs) ? { postedMs: Math.max(0, value.postedMs) } : {}) } };
}

/** Route, probability and time only. */
function projectPacingCheck(value: TeachingDraftSnapshot["pacingCheck"]): Pick<TeachingDraftSnapshot, "pacingCheck"> {
  if (!value || (value.route !== "fast" && value.route !== "review") || !Number.isFinite(value.checkedMs)) return {};
  const probability = typeof value.reviewProbability === "number" && Number.isFinite(value.reviewProbability)
    && value.reviewProbability >= 0 && value.reviewProbability <= 1 ? value.reviewProbability : null;
  return { pacingCheck: { route: value.route, reviewProbability: probability, checkedMs: Math.max(0, value.checkedMs) } };
}

export function projectTeachingDraftSnapshot(snapshot: TeachingDraftSnapshot): TeachingDraftSnapshot {
  const activityLearning = projectActivitySelectionReceipt(snapshot.activityLearning);
  const selectionRule = projectTeachingDraftSelection(snapshot)?.rule;
  const pairReviews = projectOpenUiPairReviews(snapshot.pairReviews);
  const finalComparison = projectOpenUiFinalComparison(snapshot.finalComparison);
  const background = snapshot.backgroundActivity;
  const backgroundActivity = background?.version === 1 && background.target === "next-linked-objective-score" && background.causal === false
    && Number.isSafeInteger(background.policyCreatedAt) && background.policyCreatedAt > 0 && ACTIVITY_KINDS.includes(background.preferredKind)
    ? { version: 1 as const, policyCreatedAt: background.policyCreatedAt, preferredKind: background.preferredKind,
      target: "next-linked-objective-score" as const, causal: false as const } : undefined;
  return {
    phase: snapshot.phase, attempt: snapshot.attempt, maxAttempts: snapshot.maxAttempts,
    reasoning: snapshot.reasoning, standard: snapshot.standard, elapsedMs: snapshot.elapsedMs,
    judgeModel: snapshot.judgeModel, selectedAttempt: snapshot.selectedAttempt, reason: snapshot.reason,
    ...(snapshot.delivery === "nothing-sent" || snapshot.delivery === "opening-emitted" || snapshot.delivery === "reply-committed" ? { delivery: snapshot.delivery } : {}),
    ...(isDecisionPlanningFailure(snapshot.decisionFailure) ? { decisionFailure: { ...snapshot.decisionFailure } } : {}),
    ...(selectionRule ? { selectionRule } : {}),
    ...(pairReviews ? { pairReviews } : {}),
    ...(finalComparison ? { finalComparison } : {}),
    ...(Array.isArray(snapshot.parallelAttempts) && snapshot.parallelAttempts.length === 2
      && snapshot.parallelAttempts[0] === 1 && snapshot.parallelAttempts[1] === 2
      ? { parallelAttempts: [1, 2] as const } : {}),
    ...projectRepairSource(snapshot.repairSourceAttempt, snapshot.attempt),
    ...projectSynthesisSources(snapshot.synthesisSourceAttempts, snapshot.attempt),
    ...(snapshot.planningMs === undefined ? {} : { planningMs: snapshot.planningMs }),
    ...(snapshot.interaction ? { interaction: projectInteraction(snapshot.interaction) } : {}),
    ...(activityLearning ? { activityLearning } : {}),
    ...(backgroundActivity ? { backgroundActivity } : {}),
    ...projectPlanReview(snapshot.planReview),
    ...projectResourceReview(snapshot.resourceReview),
    ...projectFollowUp(snapshot.followUp),
    ...projectPacingCheck(snapshot.pacingCheck),
    ...(snapshot.state ? { state: projectState(snapshot.state) } : {}),
    ...(snapshot.slides ? { slides: snapshot.slides.slice(-64).map(slide => ({
      phase: safePhase(slide.phase), attempt: nonnegative(slide.attempt), elapsedMs: nonnegative(slide.elapsedMs),
      ...(slide.reason === "provider-context-limit" ? { reason: slide.reason } : {}),
      turnsDropped: nonnegative(slide.turnsDropped), before: projectState(slide.before), after: slide.after ? projectState(slide.after) : null,
    })) } : {}),
    ...(snapshot.stateHistory ? { stateHistory: snapshot.stateHistory.slice(-64).map(sample => ({ phase: safePhase(sample.phase), attempt: nonnegative(sample.attempt), elapsedMs: nonnegative(sample.elapsedMs), requestIndex: nonnegative(sample.requestIndex), state: projectState(sample.state) })) } : {}),
    attempts: snapshot.attempts.map<TeachingDraftSnapshot["attempts"][number]>(attempt => ({ attempt: attempt.attempt, reasoning: attempt.reasoning, standard: attempt.standard, variant: attempt.variant ?? "default",
      generationMs: attempt.generationMs, judgementMs: attempt.judgementMs, status: attempt.status,
      ...(attempt.status === "generation-error" && attempt.generationFailure === TUTOR_RATE_LIMIT_REASON ? { generationFailure: TUTOR_RATE_LIMIT_REASON } : {}),
      ...(attempt.status === "generation-error" && GENERATION_FINISHES.has(attempt.generationFinish as string) ? { generationFinish: attempt.generationFinish } : {}),
      ...(attempt.reviewFailure === "reviewer-overflow" || attempt.reviewFailure === "reviewer-call-failed" ? { reviewFailure: attempt.reviewFailure } : {}),
      ...(attempt.gradeOnly === true ? { gradeOnly: true as const } : {}),
      ...(attempt.feedbackOnly === true ? { feedbackOnly: true as const } : {}),
      ...(attempt.predictionQuestionOnly === true ? { predictionQuestionOnly: true as const } : {}),
      ...projectRepairSource(attempt.repairSourceAttempt, attempt.attempt),
      ...projectSynthesisSources(attempt.synthesisSourceAttempts, attempt.attempt),
      ...projectToolNames(attempt.unavailableTools),
      checks: attempt.checks.filter(check => isOpenUiDiagnosticGateIssue(check.id) || checkIds.has(check.id)).map(check => ({
        id: check.id, source: check.source, severity: check.severity, status: check.status, probability: check.probability,
        ...(check.applicability === "submitted-grade-without-text" && check.id === "checkpoint_continued"
          || check.applicability === "standalone-direct-answer" || check.applicability === "debugging-expected-output"
          || check.applicability === "feedback-on-attempt" ? { applicability: check.applicability } : {}),
      })),
    })).sort((left, right) => left.attempt - right.attempt),
  };
}

/** Ephemeral, bounded, explicitly projected. No draft or learner content is retained. */
export function publishTeachingDraftStatus(sessionId: string, snapshot: TeachingDraftSnapshot, sameLearnerTurn = false): void {
  const previous = states.get(sessionId);
  const isNew = !previous || snapshot.phase === "planning" && previous.snapshot.phase !== "planning";
  const safe = projectTeachingDraftSnapshot(snapshot);
  if (isNew || safe.phase === "cancelled") contentStates.delete(sessionId);
  states.delete(sessionId);
  const id = isNew ? ++nextId : previous.id;
  if (terminal(safe) && !(previous && previous.id === id && terminal(previous.snapshot))) tallyTerminalTurn(safe);
  const searchFailure = !isNew || sameLearnerTurn ? previous?.searchFailure : undefined;
  states.set(sessionId, { id, snapshot: safe, feedback: isNew ? null : previous.feedback, ...(searchFailure ? { searchFailure } : {}) });
  while (states.size > 20) states.delete(states.keys().next().value!);
  emit();
}

/**
 * Session-local, content-free counts over finished draft turns: which
 * interaction the planner recommended, whether a paired turn released its
 * interactive draft, whether OpenUI released on an activity turn was valid, and which plan
 * proposal was requested. Counts only; never ids from the conversation.
 */
export interface TeachingDraftTally {
  readonly turns: number;
  readonly released: number;
  /** Index 0 records turns that ended before any completed draft attempt. */
  readonly attemptHistogram: readonly number[];
  readonly draftedTurns: number;
  readonly noDraftTurns: number;
  /** Shares and nearest-rank percentiles exclude the zero-attempt bucket. */
  readonly oneOrTwoAttemptShare: number | null;
  readonly overThreeAttemptShare: number | null;
  readonly attemptPercentiles: Readonly<{ p50: number | null; p95: number | null; p99: number | null }>;
  readonly bestEffortReleases: number;
  readonly interactionActions: Readonly<Record<string, number>>;
  readonly paired: number;
  readonly pairedInteractiveSelected: number;
  readonly openuiChecked: number;
  readonly openuiValid: number;
  readonly planActions: Readonly<Record<string, number>>;
}

const emptyTally = (): TeachingDraftTally => ({ turns: 0, released: 0, interactionActions: {}, paired: 0, pairedInteractiveSelected: 0,
  openuiChecked: 0, openuiValid: 0, planActions: {}, attemptHistogram: Array<number>(11).fill(0), draftedTurns: 0,
  noDraftTurns: 0, oneOrTwoAttemptShare: null, overThreeAttemptShare: null,
  attemptPercentiles: { p50: null, p95: null, p99: null }, bestEffortReleases: 0 });
let tally = emptyTally();
const terminal = (snapshot: TeachingDraftSnapshot) => snapshot.phase === "released" || snapshot.phase === "withheld";
const bump = (counts: Readonly<Record<string, number>>, key: string) => ({ ...counts, [key]: (counts[key] ?? 0) + 1 });

function tallyTerminalTurn(snapshot: TeachingDraftSnapshot): void {
  const released = snapshot.phase === "released";
  // Completed attempt records include generation failures. Ignore malformed
  // indices, and bound legacy/foreign values to the supported ten-attempt cap.
  const attempts = snapshot.attempts.reduce((maximum, attempt) => Number.isSafeInteger(attempt.attempt) && attempt.attempt > 0
    ? Math.max(maximum, Math.min(10, attempt.attempt)) : maximum, 0);
  const attemptHistogram = [...tally.attemptHistogram];
  attemptHistogram[attempts] = (attemptHistogram[attempts] ?? 0) + 1;
  const draftedTurns = tally.draftedTurns + (attempts > 0 ? 1 : 0);
  const percentile = (quantile: number): number | null => {
    if (!draftedTurns) return null;
    const rank = Math.ceil(draftedTurns * quantile);
    let cumulative = 0;
    for (let index = 1; index <= 10; index++) {
      cumulative += attemptHistogram[index] ?? 0;
      if (cumulative >= rank) return index;
    }
    return null;
  };
  const bestEffort = released && snapshot.reason === "best-effort-draft";
  const selected = released ? snapshot.attempts.find(attempt => attempt.attempt === snapshot.selectedAttempt) : undefined;
  // Render validity only means something on turns that recommended an activity.
  const offered = snapshot.interaction?.action === "create" || snapshot.interaction?.action === "continue";
  const openui = offered ? selected?.checks.find(check => check.id === "openui_valid") : undefined;
  const paired = snapshot.interaction?.paired === true;
  const interactiveSelected = paired && selected?.variant === "interactive";
  tally = {
    turns: tally.turns + 1,
    released: tally.released + (released ? 1 : 0),
    attemptHistogram,
    draftedTurns,
    noDraftTurns: tally.noDraftTurns + (attempts === 0 ? 1 : 0),
    oneOrTwoAttemptShare: draftedTurns ? ((attemptHistogram[1] ?? 0) + (attemptHistogram[2] ?? 0)) / draftedTurns : null,
    overThreeAttemptShare: draftedTurns ? attemptHistogram.slice(4).reduce((sum, count) => sum + count, 0) / draftedTurns : null,
    attemptPercentiles: { p50: percentile(.5), p95: percentile(.95), p99: percentile(.99) },
    bestEffortReleases: tally.bestEffortReleases + (bestEffort ? 1 : 0),
    interactionActions: snapshot.interaction ? bump(tally.interactionActions, snapshot.interaction.action) : tally.interactionActions,
    paired: tally.paired + (paired ? 1 : 0),
    pairedInteractiveSelected: tally.pairedInteractiveSelected + (interactiveSelected ? 1 : 0),
    openuiChecked: tally.openuiChecked + (openui ? 1 : 0),
    openuiValid: tally.openuiValid + (openui?.status === "pass" ? 1 : 0),
    planActions: snapshot.planReview ? bump(tally.planActions, snapshot.planReview.action) : tally.planActions,
  };
  recordDiagnostic("info", "teaching-drafts", `Draft turn ${snapshot.phase}`, {
    attempts,
    bestEffort,
    interactionAction: snapshot.interaction?.action ?? "unplanned",
    paired,
    interactiveSelected,
    openuiValid: openui ? openui.status === "pass" : "unchecked",
    planAction: snapshot.planReview?.action ?? "none",
  });
}

export function getTeachingDraftTally(): TeachingDraftTally {
  return Object.freeze({ ...tally,
    attemptHistogram: Object.freeze([...tally.attemptHistogram]),
    attemptPercentiles: Object.freeze({ ...tally.attemptPercentiles }),
    interactionActions: Object.freeze({ ...tally.interactionActions }),
    planActions: Object.freeze({ ...tally.planActions }),
  });
}
export function clearTeachingDraftTally(): void { tally = emptyTally(); }

/** Feedback is attached to the exact reviewed turn, never a later response. */
export function recordTeachingDraftFeedback(sessionId: string, id: number, feedback: TeachingDraftFeedbackKind): boolean {
  const current = states.get(sessionId);
  if (!current || current.id !== id || !["released", "withheld"].includes(current.snapshot.phase)) return false;
  states.set(sessionId, { ...current, feedback });
  emit();
  return true;
}

export function clearTeachingDraftStatuses(): void { states.clear(); contentStates.clear(); emit(); }
export function clearTeachingDraftStatus(sessionId: string): void { const changed = states.delete(sessionId); const contentChanged = contentStates.delete(sessionId); if (changed || contentChanged) emit(); }

export function teachingDraftIsActive(status: TeachingDraftStatus | null): boolean {
  return !!status && !["released", "withheld", "cancelled"].includes(status.snapshot.phase);
}
