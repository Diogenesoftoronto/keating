import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { FlashcardDeck, KeatingStorage, LearnerState } from "../storage";
import {
	resolveTopic,
	buildEngagementTimeline,
	getDueTopics,
	engagementTimelineToMarkdown,
	dueTopicsToMarkdown,
	DEFAULT_ENGAGEMENT_POLICY,
	type CoveredTopic,
} from "../core";
import { initialSrsState, validateDeckDraft } from "../srs";
import { buildGoal, computeGoalProgress, type GoalStepInput, type GoalStepStatus } from "../goals";
import { slugIdStem, topicKey, topicSlug } from "../../../../shared/pedagogy/topic-slug";
import { createTool, type KeatingToolsOptions } from "./shared";
import { planRevisionChangeFrom, revisePlan } from "../plan-revisions";
import { loadKeatingUiSettings } from "../ui-settings";

/** Topics the learner has answered or reviewed. One they only talked about has nothing yet that could fade. */
function assessedTopics(state: LearnerState): CoveredTopic[] {
	return state.topicProfiles.flatMap((profile) => {
		if (profile.mastery === null) return [];
		const { slug, domain } = resolveTopic(profile.topic);
		const visits = state.sessions.filter((visit) => visit.topicsCovered.some((topic) => topicKey(topic) === topicKey(profile.topic)));
		const { record } = profile;
		// The average shown is that of the answers alone; a deck without any has only the learner's own ratings.
		return [{ slug, domain, lastSeenAt: record?.lastAt ?? profile.lastEvidenceAt, masteryEstimate: record?.right ?? profile.mastery, sessionCount: Math.max(1, visits.length),
			...(record?.lastAt ? { basis: [record.graded ? `${record.graded} graded` : "", record.assisted ? `${record.assisted} with help` : "", record.reviews ? `${record.reviews} card reviews` : ""].filter(Boolean).join(", ") } : {}) }];
	});
}

export function createTeachingTools(storage: KeatingStorage, options: Pick<KeatingToolsOptions, "getConversation"> = {}): AgentTool[] {
	return [
		createTool(
			"deck",
			"Build a spaced-repetition flashcard deck that the chat renders inline. You must author the cards yourself from the material the learner actually covered. Pass `cards` as an array of {front, back, tags?}; generic or duplicate cards are rejected. Keating persists the deck and initializes real SM-2 review state for each card.",
			{
				topic: { type: "string", description: "The topic this deck covers" },
				title: { type: "string", description: "Optional deck title shown in the inline review card. Defaults to '<topic> flashcards'." },
				description: { type: "string", description: "Optional one-line note about what the learner should practice with this deck." },
				cards: {
					type: "array",
					description: "REQUIRED. Model-authored flashcards: [{ front, back, tags? }]. Write concrete retrieval prompts and answers from the lesson; no placeholders or generic cards.",
					items: {
						type: "object",
						properties: {
							front: { type: "string", description: "Prompt side of the card." },
							back: { type: "string", description: "Answer side of the card." },
							tags: { type: "array", items: { type: "string" }, description: "Optional topic tags for the card." },
						},
					},
				},
			},
			async (params) => {
				const topic = String(params.topic ?? "").trim();

				const validated = validateDeckDraft(params.cards);
				if (!validated.ok) {
					return `Author the flashcards yourself. ${validated.error} No template fallback exists.`;
				}

				const resolved = resolveTopic(topic);
				const title = String(params.title ?? "").trim() || `${resolved.title} flashcards`;
				const description = String(params.description ?? "").trim() || undefined;
				const baseSlug = topicSlug(title, 80) || `${slugIdStem(resolved.slug)}-flashcards`;
				const existing = await storage.getDeckBySlug(baseSlug) ?? await deckUnderOldSlug(storage, title);
				const now = Date.now();
				// A card is the question it asks: a rewrite may reorder, add or drop cards,
				// and only a question the learner has already met keeps its schedule.
				const known = new Map(existing?.cards.map((card) => [questionKey(card.front), card]));
				const cards = (validated.cards ?? []).map((card, index) => {
					const earlier = known.get(questionKey(card.front));
					known.delete(questionKey(card.front));
					return {
						id: earlier?.id ?? draftDeckCardId(baseSlug, index),
						front: card.front,
						back: card.back,
						...(card.tags ? { tags: card.tags } : {}),
						srs: earlier?.srs ?? initialSrsState(now),
						createdAt: earlier?.createdAt ?? now,
						updatedAt: now,
					};
				});

				const saved = await storage.saveDeck({
					id: existing?.id,
					createdAt: existing?.createdAt,
					topic: resolved.title,
					slug: baseSlug,
					title,
					description,
					cards,
				});

				return [
					`Created deck **${saved.title}** with ${saved.cards.length} cards.`,
					"",
					`<keating-deck json=${JSON.stringify(JSON.stringify(saved))} />`,
				].join("\n");
			},
			["topic", "cards"],
		),

		// bench - Run learner-feedback benchmark
		createTool(
			"outputs",
			"Browse all saved Keating artifacts (plans, maps, benchmarks, evolutions, etc).",
			{},
			async () => {
				const artifacts = await storage.listArtifacts();

				if (artifacts.length === 0) {
					return "No artifacts yet.";
				}

				const list = artifacts
					.slice(0, 20)
					.map((a) => `- ${a.label} (${new Date(a.createdAt).toLocaleDateString()})`)
					.join("\n");

				return `Keating Artifacts (${artifacts.length} total)\n\n${list}`;
			}
		),

		// learner_state - Load learner profile (agent-facing, renamed from /state)
		createTool(
			"learner_state",
			"Legacy on-demand learner profile inspection. The complete durable learner profile and its underlying evidence are loaded automatically before the first model turn, so do not call this at session start.",
			{},
			async () => {
				const state = await storage.getLearnerState();

				const upCount = state.feedbackHistory.filter((f) => f.signal === "thumbs-up").length;
				const downCount = state.feedbackHistory.filter((f) => f.signal === "thumbs-down").length;
				const confusedCount = state.feedbackHistory.filter((f) => f.signal === "confused").length;

				const topicList = state.topicsExplored.slice(-10).map((t) => `- ${t}`).join("\n") || "None yet";
				const profileBeliefs = (state.profileBeliefs ?? []).slice(-10).map((belief) =>
					`- ${belief.category}: ${belief.value} (${belief.quotedFrom ? `${belief.source}: "${belief.evidence}"` : "noted before its evidence was checked; treat as a guess"})`
				).join("\n") || "- None recorded yet";

				return `Learner Profile:
- Sessions: ${state.sessionsCount || 0}
- Topics explored: ${state.topicsExplored.length}
${topicList}
- Feedback: 👍${upCount} 👎${downCount} 🤔${confusedCount}
- Motivations and preferences:
${profileBeliefs}
- Last session: ${state.lastSessionAt ? new Date(state.lastSessionAt).toLocaleString() : "First session"}`;
			}
		),

		// auto_improve - Full autonomous self-improvement loop
		createTool(
			"timeline",
			"Legacy on-demand engagement timeline. Complete learner history and review evidence are loaded automatically before the first model turn.",
			{},
			async () => {
				const coveredTopics = assessedTopics(await storage.getLearnerState());
				if (coveredTopics.length === 0) {
					return "No topics answered or reviewed yet.";
				}

				const timeline = buildEngagementTimeline(coveredTopics, DEFAULT_ENGAGEMENT_POLICY);
				return engagementTimelineToMarkdown(timeline);
			}
		),

		// due - Show topics due for review
		createTool(
			"due",
			"Legacy on-demand due-review inspection. Complete topic and flashcard review evidence are loaded automatically before the first model turn.",
			{},
			async () => {
				const coveredTopics = assessedTopics(await storage.getLearnerState());
				if (coveredTopics.length === 0) {
					return "No topics answered or reviewed yet.";
				}

				const due = getDueTopics(coveredTopics, DEFAULT_ENGAGEMENT_POLICY);
				if (due.length === 0) {
					return "All topics are up to date. No reviews needed.";
				}

				return dueTopicsToMarkdown(due);
			}
		),

		// Learner-profile evidence is recorded after OpenUI Question interactions.
		createTool(
			"remember_learner_profile",
			"Preserve a useful, non-sensitive fact about how this learner wants to learn or communicate. Use this proactively when the learner states a preference, motivation, or interest, or when their own words support a cautious observation. Keating keeps a note only when `evidence` is an exact quote from a message the learner wrote in this chat. Explicit means the learner said it, not that it is verified; observations must remain tentative. Never infer protected, medical, psychological, or identity traits.",
			{
				category: {
					type: "string",
					enum: ["motivation", "communication-preference", "learning-preference", "interest"],
					description: "The kind of learner-specific fact being remembered.",
				},
				value: { type: "string", description: "A short, actionable description, such as 'prefers concise answers followed by examples'." },
				source: { type: "string", enum: ["explicit", "observed"], description: "Use explicit only when the learner actually said it; otherwise observed." },
				evidence: { type: "string", description: "Exact quote, at most 500 characters, from a message the learner typed in this chat. Not your words, a summary, an attached file, a quoted passage or a quiz report." },
				confidence: { type: "number", minimum: 0, maximum: 1, description: "Optional confidence for observed evidence. Observations are capped at 0.65." },
			},
			async (params) => {
				const category = String(params.category ?? "") as import("../storage").LearnerProfileCategory;
				const allowed = new Set(["motivation", "communication-preference", "learning-preference", "interest"]);
				if (!allowed.has(category)) return "Choose a valid learner profile category.";
				const source = params.source === "explicit" ? "explicit" : "observed";
				const belief = await storage.rememberLearnerProfileBelief({
					category,
					value: String(params.value ?? ""),
					source,
					evidence: String(params.evidence ?? ""),
					confidence: typeof params.confidence === "number" ? params.confidence : undefined,
				}, options.getConversation?.() ?? []);
				return `Remembered ${belief.category}: ${belief.value} (${belief.source}, from their words "${belief.evidence}").`;
			},
			["category", "value", "source", "evidence"],
		),

		createTool(
			"set_learner_goal",
			"Capture what the learner wants to ACCOMPLISH (a task or project) and build a long-horizon, multi-step curriculum that scaffolds toward it. The goal is persisted and its progress is tracked across sessions. Design the `steps` yourself as an ordered path (concept → practice → project → reflection); if you omit steps, a scaffold is generated from the anchor topic. Use update_goal_step to advance it later.",
			{
				title: { type: "string", description: "The goal/task the learner wants to accomplish (e.g. 'Build a personal-finance tracker app')" },
				description: { type: "string", description: "What success looks like / scope of the goal" },
				motivation: { type: "string", description: "Why the learner wants this — used to keep them oriented" },
				target_date: { type: "string", description: "Optional target date or timeframe (free text)" },
				topic: { type: "string", description: "Anchor topic used to auto-scaffold steps when `steps` is omitted" },
				steps: {
					type: "array",
					description: "Ordered curriculum steps building toward the goal",
					items: {
						type: "object",
						properties: {
							title: { type: "string", description: "Step title" },
							description: { type: "string", description: "What the learner does in this step" },
							kind: { type: "string", description: "One of: concept, practice, project, milestone, reflection" },
							topic: { type: "string", description: "Topic this step centers on (enables plan/quiz tooling)" },
							success_criteria: { type: "array", items: { type: "string" }, description: "How the learner knows this step is done" },
						},
					},
				},
			},
			async (params) => {
				const title = String(params.title ?? "").trim();
				if (!title) return "Error: a goal title is required.";

				const rawSteps = Array.isArray(params.steps) ? params.steps : [];
				const steps: GoalStepInput[] = rawSteps
					.filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
					.map((s) => ({
						title: String(s.title ?? ""),
						description: s.description ? String(s.description) : undefined,
						kind: s.kind ? (String(s.kind) as GoalStepInput["kind"]) : undefined,
						topic: s.topic ? String(s.topic) : undefined,
						successCriteria: Array.isArray(s.success_criteria)
							? (s.success_criteria as unknown[]).filter((c): c is string => typeof c === "string")
							: undefined,
					}));

				const goal = buildGoal({
					title,
					description: params.description ? String(params.description) : undefined,
					motivation: params.motivation ? String(params.motivation) : undefined,
					targetDate: params.target_date ? String(params.target_date) : undefined,
					topic: params.topic ? String(params.topic) : undefined,
					steps: steps.length > 0 ? steps : undefined,
				});

				const saved = await storage.saveGoal(goal);
				const progress = computeGoalProgress(saved);
				const summary = [
					`Created goal **${saved.title}** with ${saved.steps.length} steps.`,
					progress.nextStep ? `First up: ${progress.nextStep.title}.` : "",
					"The learner can tap steps in the card below to track progress.",
				]
					.filter(Boolean)
					.join(" ");
				return `${summary}\n\n<keating-goal json=${JSON.stringify(JSON.stringify(saved))} />`;
			},
			["title"],
		),

		// list_learner_goals - Show the learner's goals and progress
		createTool(
			"list_learner_goals",
			"Legacy on-demand goal listing. Every saved goal and curriculum step is loaded automatically before the first model turn.",
			{
				status: { type: "string", description: "Optional filter: active, completed, or paused" },
			},
			async (params) => {
				const filter = params.status ? String(params.status) : undefined;
				let goals = await storage.getGoals();
				if (filter) goals = goals.filter((g) => g.status === filter);
				if (goals.length === 0) return "No saved goals yet. Use set_learner_goal to create one.";
				const lines = goals.map((g) => {
					const p = computeGoalProgress(g);
					const next = p.nextStep ? ` — next: ${p.nextStep.title}` : "";
					return `- **${g.title}** (${g.status}) — ${p.done}/${p.total} steps, ${p.percent}%${next}  \`${g.id}\``;
				});
				return `## Learner goals\n\n${lines.join("\n")}`;
			}
		),

		// update_goal_step - Advance a step in a goal's curriculum
		createTool(
			"update_goal_step",
			"Mark a curriculum step's status to track progress toward a goal. Persists across sessions and recomputes overall goal completion.",
			{
				goal_id: { type: "string", description: "The goal id (from set_learner_goal or list_learner_goals)" },
				step_id: { type: "string", description: "The step id to update" },
				status: { type: "string", description: "New status: not_started, in_progress, or done" },
			},
			async (params) => {
				const goalId = String(params.goal_id ?? "");
				const stepId = String(params.step_id ?? "");
				const status = String(params.status ?? "") as GoalStepStatus;
				if (!goalId || !stepId) return "Error: goal_id and step_id are required.";
				if (!["not_started", "in_progress", "done"].includes(status)) {
					return "Error: status must be not_started, in_progress, or done.";
				}
				const goal = await storage.getGoal(goalId);
				if (!goal) return `Error: no goal found with id ${goalId}.`;
				if (!goal.steps.some((s) => s.id === stepId)) {
					return `Error: goal ${goalId} has no step ${stepId}.`;
				}
				const saved = await storage.setGoalStep(goal, stepId, status);
				const progress = computeGoalProgress(saved);
				const next = progress.nextStep ? `Next: ${progress.nextStep.title}` : "All steps complete! 🎉";
				return `Updated "${saved.title}" → ${progress.done}/${progress.total} steps (${progress.percent}%). ${next}\n\n<keating-goal json=${JSON.stringify(JSON.stringify(saved))} />`;
			},
			["goal_id", "step_id", "status"],
		),

		// revise_study_plan - Apply (or, in approval mode, propose) one bounded study-plan change
		createTool(
			"revise_study_plan",
			"Revise the active study plan by one bounded change. `complete-item` marks an item done; `insert-prerequisite` adds one prerequisite step (items[0]) before item_id; `expand-item` splits item_id into 1-8 specific sub-items. By default the change applies immediately and the rendered plan updates; if the learner turned on plan approval, it is proposed with Accept/Decline instead.",
			{
				plan_document_id: { type: "string", description: "The study plan's document id, as given in the plan review directive." },
				change: { type: "string", description: "One of: complete-item, insert-prerequisite, expand-item." },
				item_id: { type: "string", description: "The plan item the change targets (the item to complete, to put a prerequisite before, or to expand)." },
				items: {
					type: "array",
					description: "New items: exactly one for insert-prerequisite, 1-8 for expand-item. Ids must be new within the plan.",
					items: {
						type: "object",
						properties: {
							id: { type: "string", description: "New unique item id." },
							title: { type: "string", description: "Short concrete step title." },
							detail: { type: "string", description: "Optional one-line detail." },
							outcomes: { type: "array", items: { type: "string" }, description: "Optional observable outcomes." },
						},
					},
				},
			},
			async (params) => {
				const documentId = String(params.plan_document_id ?? "").trim();
				const change = planRevisionChangeFrom(params);
				if (!documentId || !change) return "Error: plan_document_id, a valid change, item_id, and the items that change needs are required.";
				const outcome = await revisePlan(storage, documentId, change, loadKeatingUiSettings().planChanges);
				if (outcome.status === "rejected") {
					return outcome.reason === "no-plan"
						? `Error: no presented study plan with id ${documentId}.`
						: "Error: the change does not fit the plan (unknown item id, duplicate new id, or too many items). Nothing changed.";
				}
				if (outcome.status === "applied") {
					// The browser refused the write: the change shows now but is not durable until the learner retries.
					if (outcome.saved === false) return `Plan revised (${change.op}) on screen, but this device could not save it. The learner sees a "Retry save" control in the workspace panel. Tell them what changed and that it needs saving; do not say it is saved.`;
					return `Plan revised (${change.op}); now at revision ${outcome.document.revision}. Tell the learner what changed.`;
				}
				return `Plan change proposed (${change.op}); the learner sees Accept/Decline. Do not treat it as applied until they accept.\n\n<keating-plan-revision json=${JSON.stringify(JSON.stringify(outcome.proposal))} />`;
			},
			["plan_document_id", "change", "item_id"],
		),

		// source_edit - Apply a search/replace edit inside the NodePod VFS
	];
}

const questionKey = (front: string) => front.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Slugs once dropped every letter outside a-z, so decks titled in other scripts
 * shared one. The deck found there is this one only if its title says so.
 */
async function deckUnderOldSlug(storage: KeatingStorage, title: string): Promise<FlashcardDeck | null> {
	const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
	const deck = await storage.getDeckBySlug(slug || "-flashcards");
	return deck?.title === title ? deck : null;
}

function draftDeckCardId(deckSlug: string, index: number): string {
	const stem = slugIdStem(deckSlug);
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return `${stem}-${crypto.randomUUID()}`;
	}
	return `${stem}-${Date.now()}-${index + 1}`;
}
// Internal-only exports so unit tests can drive the helpers without needing
// to instantiate the full agent tool set.
