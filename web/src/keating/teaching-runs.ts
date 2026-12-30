/** What became of the attempts to improve the tutor, read back from the records each run saved. */
import type { PromotionDecision, TeachingRevision, TeachingSkill } from "../../../shared/evolution/contracts";
import { loadActiveTeachingRevision, revisionKey, teachingExperimentMarkdown, type TeachingExperiment } from "../../../shared/evolution/loop";
import { composeKeatingSystemPrompt } from "./browser-tools/prompt";
import { loadPersona } from "./persona";
import type { KeatingStorage, PromptEvolutionResult } from "./storage";
import { browserEvolutionStore, type BrowserEvolutionStore } from "./teaching-evolution-store";

export interface TeachingRunCheck {
	label: string;
	/** Average share of the rubric met, 0 to 1, before and after. Null when a conversation broke off. */
	before: number | null;
	after: number | null;
	/** Kinds of made-up conversation that went better, worse and the same with the change. */
	better: number;
	worse: number;
	same: number;
	passed: boolean;
}

export interface TeachingRun {
	id: string;
	kind: "experiment" | "prompt";
	at: number;
	title: string;
	/** What came of it, in one sentence. */
	outcome: string;
	/** How much it rests on. */
	basis: string;
	/** The teaching rule that was tried, when there was one. */
	tried?: Pick<TeachingSkill, "title" | "hypothesis" | "instructions">;
	checks: TeachingRunCheck[];
	report: string;
}

const REASONS: Record<string, string> = {
	insufficient_independent_cases: "too few kinds of conversation to tell",
	improvement_too_small: "the gain was too small",
	case_family_regression: "some conversations went worse",
	improvement_uncertain: "the gain could be chance",
	critical_criterion_failed: "it broke a rule that must always hold",
	incomplete_evidence: "some conversations broke off",
	invalid_episode_evidence: "the records of the conversations did not add up",
	unpaired_evidence: "the two versions did not get the same conversations",
	incompatible_experiments: "the two versions did not get the same conversations",
	runtime_or_model_changed: "the model changed between the two versions",
	experiment_model_changed: "the model changed during the run",
	training_execution_incomplete: "the first conversations broke off",
	validation_execution_incomplete: "the first check broke off",
	holdout_execution_incomplete: "the second check broke off",
	proposal_unchanged: "no new rule was proposed",
	proposal_evidence_invalid: "the proposed rule named no evidence",
	spend_review_cancelled: "it was cancelled before it started",
	spend_review_defer: "the cost review advised to wait",
	spend_review_stale: "its cost review was out of date",
	invalid_wiki_or_budget: "its notes could not be kept",
	invalid_wiki_text: "its notes could not be kept",
	wiki_patch_budget: "its notes grew too long",
	wiki_inspection_budget: "it read more notes than allowed",
	wiki_document_budget: "its notes grew too long",
	skill_budget_exceeded: "the rules grew too long",
	experiment_execution_failed: "a step failed",
};
const because = (codes: readonly string[]) => codes.map((code) => REASONS[code] ?? code.replaceAll("_", " ")).join(", ");
const percent = (value: number | null) => value === null ? "unknown" : `${Math.round(value * 100)}%`;

function check(label: string, split: { baseline: { meanScore: number | null }; candidate: { meanScore: number | null }; decision: PromotionDecision }): TeachingRunCheck {
	return { label, before: split.baseline.meanScore, after: split.candidate.meanScore, better: split.decision.wins, worse: split.decision.losses, same: split.decision.ties, passed: split.decision.accepted };
}

export function experimentRun(experiment: TeachingExperiment, details: { tried?: TeachingSkill; inUse: boolean }): TeachingRun {
	const checks = [
		...(experiment.validation ? [check("First check", experiment.validation)] : []),
		...(experiment.holdout ? [check("Second check, on conversations kept back", experiment.holdout)] : []),
	];
	const last = checks.at(-1);
	const reasons = because(experiment.reasons);
	return {
		id: experiment.id, kind: "experiment", at: Date.parse(experiment.createdAt),
		title: details.tried?.title ?? "Teaching experiment",
		outcome: experiment.status === "accepted" ? `Passed both checks. ${details.inUse ? "In use in new chats." : "Not in use now."}`
			: experiment.status === "rejected" ? `Not used${reasons ? `: ${reasons}` : ""}.` : `Stopped before the end${reasons ? `: ${reasons}` : ""}. Nothing changed.`,
		basis: last ? `${last.better + last.worse + last.same} kinds of made-up conversation, ${percent(last.before)} before and ${percent(last.after)} after` : "It ended before any comparison",
		...(details.tried ? { tried: { title: details.tried.title, hypothesis: details.tried.hypothesis, instructions: details.tried.instructions } } : {}),
		checks, report: teachingExperimentMarkdown(experiment),
	};
}

export function promptRun(saved: PromptEvolutionResult): TeachingRun {
	return {
		id: saved.id, kind: "prompt", at: saved.createdAt, title: `Wording of the “${saved.promptName}” prompt`,
		outcome: "A proposal only. The prompt in use was not changed.",
		basis: "Scored on its wording. No conversation was tried",
		checks: [], report: saved.report,
	};
}

/**
 * Every saved run, the newest first. One damaged record does not hide the others.
 * `basePrompt` is what new chats start from: rules that passed under other instructions are not used with it.
 */
export async function loadTeachingRuns(
	storage: Pick<KeatingStorage, "getPromptEvolutions">,
	store: Pick<BrowserEvolutionStore, "read" | "experiments"> = browserEvolutionStore,
	basePrompt = composeKeatingSystemPrompt(loadPersona()),
): Promise<TeachingRun[]> {
	const [experiments, prompts, active] = await Promise.all([
		store.experiments(), storage.getPromptEvolutions(),
		// A revision that cannot be verified teaches nobody.
		loadActiveTeachingRevision(store as BrowserEvolutionStore).catch(() => null),
	]);
	// A later run builds on the rules before it, so an older run can still be in use.
	const used = new Set(active?.basePrompt === basePrompt ? active.skills.map((skill) => JSON.stringify(skill)) : []);
	const runs = await Promise.all(experiments.map(async (experiment): Promise<TeachingRun[]> => {
		try {
			const read = (id: string | null) => id ? store.read<TeachingRevision>(revisionKey(id)) : null;
			const [before, after] = await Promise.all([read(experiment.baselineRevisionId), read(experiment.candidateRevisionId)]);
			const known = new Set(before?.skills.map((skill) => JSON.stringify(skill)));
			const tried = after?.skills.find((skill) => !known.has(JSON.stringify(skill)));
			return [experimentRun(experiment, { tried, inUse: used.has(JSON.stringify(tried)) })];
		} catch { return []; }
	}));
	return [...runs.flat(), ...prompts.map(promptRun)].sort((left, right) => right.at - left.at);
}
