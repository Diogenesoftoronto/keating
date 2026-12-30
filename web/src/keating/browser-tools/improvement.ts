import type { AgentTool } from "@earendil-works/pi-agent-core";
import { benchmarkScoreText, DEFAULT_BROWSER_POLICY, type KeatingStorage, type Policy } from "../storage";
import {
	runBenchmarkSuite,
	benchmarkToMarkdown,
	hasEnoughRealData,
	MIN_REAL_OUTCOMES,
	DEFAULT_POLICY,
	DEFAULT_WEIGHTS,
	parsePolicy,
	diagnoseBenchmark,
	promptEvolutionToMarkdown,
	generateImprovementProposal,
	proposalToMarkdown,
	improvementArchiveToMarkdown,
	type TeacherPolicy,
	type ImprovementArchive,
} from "../core";
import { isNodePodActive, nodePodCreateSnapshot } from "../nodepod-runtime";
import { getActiveKeatingPrompt } from "./prompt";
import { createTool, type KeatingToolsOptions, type OutcomeCollector, type ToolRegistry } from "./shared";
import { evaluateBrowserPrompt, type BrowserPromptEvaluationOptions } from "../judgement/prompt-evaluation";
import { promptEvaluationMarkdown } from "../../../../shared/pedagogy/prompt-judgement";
import { evolveBrowserPrompt } from "../prompt-evolution";
import { loadTeachingRuns } from "../teaching-runs";

const POLICY_FIELDS: Array<keyof Omit<TeacherPolicy, "name">> = [
	"analogyDensity",
	"socraticRatio",
	"formalism",
	"retrievalPractice",
	"exerciseCount",
	"diagramBias",
	"reflectionBias",
	"interdisciplinaryBias",
	"challengeRate",
];

export function parsePolicyFromStorage(policy: Policy | null): TeacherPolicy {
	return policy ? { ...parsePolicy(parsePolicyContent(policy.content)), name: policy.id } : DEFAULT_POLICY;
}

function parsePolicyContent(content: string): Partial<TeacherPolicy> {
	const jsonBlock = content.match(/```json\s*([\s\S]*?)```/i)?.[1] ?? content;
	try {
		const parsed = JSON.parse(jsonBlock) as Partial<TeacherPolicy>;
		return typeof parsed === "object" && parsed !== null ? parsed : {};
	} catch {
		const parsed: Partial<Record<keyof Omit<TeacherPolicy, "name">, number>> = {};
		for (const field of POLICY_FIELDS) {
			const match = content.match(new RegExp(`${field}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`, "i"));
			if (match) {
				parsed[field] = Number(match[1]);
			}
		}
		return parsed;
	}
}

export function createImprovementTools(
	storage: KeatingStorage,
	options: KeatingToolsOptions,
	collectRealOutcomes: OutcomeCollector,
	promptEvaluation: BrowserPromptEvaluationOptions = {},
): AgentTool[] {
	return [
		createTool(
			"evolve",
			"Propose one teaching skill, compare fresh tutor executions, and activate only after validation and holdout gates. Synthetic behavior evidence does not establish human learning.",
			{ topic: { type: "string", description: "The starter suite covers mathematics and programming." } },
			async (_params, signal) => options.runTeachingExperiment
				? options.runTeachingExperiment({ signal })
				: "Teaching experiments are unavailable in this host. No teaching revision was changed."
		),

		createTool(
			"policy",
			"Show the current active teaching policy parameters.",
			{},
			async () => {
				const policy = await storage.getActivePolicy();
				const content = policy?.content || DEFAULT_BROWSER_POLICY;

				return `\`\`\`markdown\n${content}\n\`\`\``;
			}
		),

		// auto_improve - Run a gated teaching experiment
		createTool(
			"auto_improve",
			"Run a bounded teaching experiment: fresh training episodes, one skill proposal, paired validation, and an independent holdout. Accepted experimental skills apply to subsequent sessions. Human retention and transfer remain unmeasured until assessed.",
			{
				topic: { type: "string", description: "The starter suite covers mathematics and programming." },
				force: { type: "boolean", description: "Override cooldown only; cannot bypass evidence gates or reuse a consumed holdout." }
			},
			async (params, signal) => options.runTeachingExperiment
				? options.runTeachingExperiment({ force: params.force === true, signal })
				: "Teaching experiments are unavailable in this host. No teaching revision was changed."
		),

		// improve - Targeted improvement proposal
		createTool(
			"improve",
			"Generate a targeted improvement proposal by diagnosing benchmark weaknesses. Returns specific areas to improve and suggestions. Pass action='history' to view past improvement attempts.",
			{
				action: { type: "string", description: "Pass 'history' to view past improvement attempts" }
			},
			async (params) => {
				const sub = (params.action as string) || "";

				if (sub === "history") {
					const archive = await storage.getImprovementArchive();
					return improvementArchiveToMarkdown(archive as ImprovementArchive);
				}

				const teacherPolicy = parsePolicyFromStorage(await storage.getActivePolicy());

				// Diagnose against the same real-data benchmark used everywhere else,
				// not the synthetic fallback.
				const benchmark = runBenchmarkSuite(teacherPolicy, undefined, 20260401, 3, DEFAULT_WEIGHTS, await collectRealOutcomes());
				const proposal = generateImprovementProposal(benchmark);
				const report = proposalToMarkdown(proposal);

				return report;
			}
		),

		// trace - Browse benchmark/evolution traces
		createTool(
			"trace",
			"Browse benchmark and evolution history. Pass type='benchmark' or type='evolution' to filter.",
			{
				type: { type: "string", enum: ["benchmark", "evolution", "all"], description: "Filter by trace type" }
			},
			async (params) => {
				const type = (params.type as string) || "all";

				const benchmarks = await storage.getBenchmarks();
				const evolutions = await storage.getEvolutions();
				const runs = await loadTeachingRuns(storage);

				if (benchmarks.length === 0 && evolutions.length === 0 && runs.length === 0) {
					return "No traces yet. Run auto_improve or bench first.";
				}

				const lines: string[] = ["Keating Traces\n"];

				if (type === "all" || type === "benchmark") {
					lines.push("## Benchmarks");
					for (const b of benchmarks.slice(0, 10)) {
						lines.push(`- ${b.topic || "general"}: ${benchmarkScoreText(b.score, 2)} (${new Date(b.createdAt).toLocaleDateString()})`);
					}
					lines.push("");
				}

				if (type === "all" || type === "evolution") {
					lines.push("## Teaching runs", "Made-up conversations and prompt wording. They do not show what anyone learned.");
					for (const run of runs.slice(0, 10)) {
						lines.push(`- ${run.title} (${new Date(run.at).toLocaleDateString()}): ${run.outcome} ${run.basis}.`);
					}
					if (evolutions.length > 0) lines.push("", "## Older evolutions");
					for (const e of evolutions.slice(0, 10)) {
						lines.push(`- ${e.topic || "general"}: ${e.bestScore.toFixed(2)} (${new Date(e.createdAt).toLocaleDateString()})`);
					}
				}

				return lines.join("\n");
			}
		),

		// prompt_evolve - Iteratively evolve a teaching prompt template
		createTool(
			"prompt_evolve",
			"Propose a teaching prompt using four deterministic revisions and the independent judgement setting. One pinned scoring source compares the run; estimates do not measure learning or activate a teaching revision.",
			{
				name: { type: "string", description: "Name of the prompt template to evolve (defaults to 'learn')" }
			},
			async (params, signal) => {
				const promptName = (params.name as string) || "learn";
				const basePrompt = await getActiveKeatingPrompt(storage, promptName);

				const { run, receipt, receiptKey } = await evolveBrowserPrompt(basePrompt, promptName, promptEvaluation, signal);
				const retained = receiptKey ? `Raw judgement receipt saved locally: ${receiptKey}.` : "Raw judgement receipt could not be saved locally.";
				if (!run) throw new Error(`Prompt evolution stopped (${receipt.reason ?? "comparison-unavailable"}); no winner was saved. ${retained}`);
				const provenance = receipt.source === "proxy"
					? `Uncalibrated model estimates throughout this comparison: ${receipt.backend!.backend}/${receipt.backend!.model}.`
					: `Deterministic heuristic keyword scores throughout this comparison; typed baseline ${receipt.evaluations[0]?.review.judgement.status ?? "not-requested"} (${receipt.evaluations[0]?.review.judgement.reason ?? "disabled"}).`;
				const report = `${promptEvolutionToMarkdown(run)}\n## Evaluation provenance\n\n${provenance} Human learning remains unmeasured. This saved proposal does not activate a teaching revision.\n\n${retained}\n`;

				await storage.savePromptEvolution(promptName, {
					bestScore: run.best.score,
					bestPrompt: run.best.prompt,
					report,
				});
				// This is a prompt proposal; activation requires fresh episode evidence.

				const outcome = run.best.accepted
					? `Saved a proposal that revises prompt "${promptName}"`
					: `No proposal for prompt "${promptName}": no revision scored higher`;
				return `${outcome}. The active prompt is unchanged.\n\nBaseline: ${run.baselineScore.toFixed(2)} → Best: ${run.best.score.toFixed(2)} | Improved: ${run.best.accepted}\n\n${report}`;
			}
		),

		// prompt_eval - Single-pass prompt evaluation
		createTool(
			"prompt_eval",
			"Inspect prompt wording with the independent judgement setting. Returns labeled proxy estimates or a heuristic baseline; does not measure learning or authorize activation.",
			{
				prompt: { type: "string", description: "The prompt template content to evaluate" }
			},
			async (params, signal) => {
				const promptContent = (params.prompt as string) || "";
				if (!promptContent) {
					return "Prompt content required.";
				}

				const result = await evaluateBrowserPrompt(promptContent, promptEvaluation, signal);
				return promptEvaluationMarkdown(result) + (result.receiptKey ? "\n\nRaw judgement receipt saved locally." : "\n\nJudgement receipt could not be saved locally.");
			},
			["prompt"],
		),

		// timeline - Show engagement timeline
	];
}

export function createImprovementCapabilityTools(registry: ToolRegistry): AgentTool[] {
	return [
		createTool(
			"evaluate_teaching",
			"Evaluate current teaching evidence or a prompt without changing policy. Use this to test a concrete hypothesis before requesting improvement.",
			{
				kind: { type: "string", enum: ["evidence", "prompt"], description: "Evaluate learner evidence with the benchmark, or evaluate supplied prompt content." },
				topic: { type: "string", description: "Optional topic scope for evidence evaluation." },
				prompt: { type: "string", description: "Prompt content, required when kind is prompt." },
				hypothesis: { type: "string", description: "The teaching hypothesis this evaluation is intended to test." },
			},
			async (params, signal) => {
				const kind = params.kind === "prompt" ? "prompt" : "evidence";
				const hypothesis = String(params.hypothesis ?? "").trim();
				const result = kind === "prompt"
					? await registry.invoke( "prompt_eval", { prompt: params.prompt }, signal)
					: await registry.invoke( "bench", { topic: params.topic }, signal);
				return [hypothesis ? `# Evaluation hypothesis\n\n${hypothesis}` : "", result].filter(Boolean).join("\n\n");
			},
			["kind"],
		),
		createTool(
			"request_teaching_improvement",
			"Direct one safeguarded teaching-improvement run after the active teaching moment. State the evidence-backed hypothesis. The current conversation keeps its teaching.",
			{
				scope: { type: "string", enum: ["policy", "prompt", "both"], description: "policy or both: test one new teaching skill and use it from the next session on, only when two independent gates pass. prompt: save a proposed prompt without activating it." },
				hypothesis: { type: "string", description: "Required, falsifiable explanation of what should improve and why." },
				topic: { type: "string", description: "Optional topic scope." },
				target_objectives: { type: "array", items: { type: "string" }, description: "Optional evaluation objectives to emphasize in the report." },
			},
			async (params, signal) => {
				const scope = ["policy", "prompt", "both"].includes(String(params.scope)) ? String(params.scope) : "both";
				const hypothesis = String(params.hypothesis ?? "").trim();
				if (!hypothesis) return "A concrete improvement hypothesis is required.";
				const targetObjectives = Array.isArray(params.target_objectives)
					? params.target_objectives.filter((value): value is string => typeof value === "string")
					: [];
				const result = scope === "policy"
					? await registry.invoke( "evolve", { topic: params.topic }, signal)
					: scope === "prompt"
						? await registry.invoke( "prompt_evolve", { name: "learn" }, signal)
						: await registry.invoke( "auto_improve", { topic: params.topic }, signal);
				return [
					"# Directed teaching improvement",
					`- scope: ${scope}`,
					`- hypothesis: ${hypothesis}`,
					targetObjectives.length ? `- target objectives: ${targetObjectives.join(", ")}` : "",
					"",
					result,
				].filter((line) => line !== "").join("\n");
			},
			["scope", "hypothesis"],
		),
	];
}
