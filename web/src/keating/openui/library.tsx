import { LessonCallout, LessonFrame } from "../../components/lesson/LessonFrame";
import { LessonConceptMap, LessonExplanation, LessonImage } from "../../components/lesson/LessonProse";
import { SharedUiDocumentRenderer } from "./shared-renderer";
import { useMemo } from "react";
import {
	createLibrary,
	defineComponent,
	useIsStreaming,
	useStateField,
	useTriggerAction,
} from "@openuidev/react-lang";
import { z } from "zod";
import { KeatingGlyph } from "../../design-system/glyphs";
import { css, cx } from "../../../styled-system/css";
import { MarkdownBlock } from "../../components/MarkdownBlock";
import { LanguagePractice as LanguagePracticeRenderer } from "../../components/LanguagePractice";
import { ExamRenderer } from "../../components/ExamRenderer";
import { CodingChallenge as CodingChallengeRenderer } from "../../components/CodingChallenge";
import { MusicLab as MusicLabRenderer } from "../../components/MusicLab";
import { compileOpenUISourceToSharedDocument, MIN_EXAM_QUESTIONS, validateSystemDesignSpec, type UiDocumentNode } from "@keating/learner-contracts";
import { FlashcardRenderer } from "../../components/FlashcardRenderer";
import { initialSrsState, type FlashcardDeck } from "../srs";
import { StudyPlan } from "./study-plan";

const lifecycleSchema = z
	.enum(["ephemeral", "resumable", "workspace"])
	.default("ephemeral")
	.describe("How long this interaction should remain available");

const surfaceClass = css({
	marginBlock: "0.75rem",
	maxWidth: "100%",
	overflow: "hidden",
	borderRadius: "0.75rem",
	border: "1px solid var(--border)",
	background: "var(--background)",
});

const bodyClass = css({ padding: "1rem", sm: { padding: "1.25rem" } });

export const Explanation = defineComponent({
	name: "Explanation",
	description: "A concise Markdown explanation. Use normal prose when no interactive structure is needed.",
	props: z.object({
		markdown: z.string().describe("Markdown explanation, capped at a focused section"),
		title: z.string().optional().describe("Optional short heading"),
	}),
	component: ({ props }) => <LessonExplanation title={props.title} markdown={props.markdown} />,
});

export const Callout = defineComponent({
	name: "Callout",
	description: "A compact note, hint, correctness check, or misconception warning.",
	props: z.object({
		markdown: z.string(),
		tone: z.enum(["info", "hint", "check", "warning"]).default("info"),
		title: z.string().optional(),
	}),
	component: ({props}) => <LessonCallout tone={props.tone} title={props.title ?? ({info:"Note",hint:"Hint",check:"Check",warning:"Watch for"})[props.tone]}><MarkdownBlock content={props.markdown}/></LessonCallout>,
});

/** An ordering key is the same rows in their right order, or no learner could ever reach it. */
function reachableOrder(items: string[], key: string[]): boolean {
	const [rows, answers] = [[...items].sort(), [...key].sort()];
	return rows.length === answers.length && rows.every((row, index) => row === answers[index]);
}

const questionFieldSchema = z.object({
	header: z.string().optional().describe("Short label for this question"),
	question: z.string().min(1).describe("Learner-facing prompt"),
	type: z.enum(["choice", "text", "blanks", "classification", "matching", "ordering"]).optional().describe("Interaction format; defaults to choice"),
	choices: z.array(z.string().min(1)).min(1).optional().describe("Shared answer choices for choice, classification, or matching"),
	items: z.array(z.string().min(1)).min(1).optional().describe("Rows to classify, match, or put in order"),
	multiSelect: z.boolean().optional().describe("Allow more than one choice answer"),
	allowText: z.boolean().optional().describe("Show an open response field; text questions enable this automatically"),
	blanks: z.array(z.object({ placeholder: z.string().optional(), hint: z.string().optional() })).optional().describe("Input metadata for blanks in prompt order"),
	requireReasons: z.boolean().optional().describe("Require a brief justification for each classification row; defaults to true"),
	itemLabel: z.string().optional().describe("Heading for classification or matching items"),
	choiceLabel: z.string().optional().describe("Heading for the shared choice bank"),
	reasonLabel: z.string().optional().describe("Heading for classification justifications"),
	uniqueMatches: z.boolean().optional().describe("Use each matching choice at most once; defaults to true"),
	correctMatches: z.array(z.string()).optional().describe("Correct matching choice for each item, in item order"),
	correctAnswers: z.array(z.string()).optional().describe("Ordering only: every item once, in the right order"),
	hint: z.string().optional().describe("Brief scaffold that does not reveal the answer"),
}).superRefine((field, context) => {
	const type = field.type ?? "choice";
	const promptBlankCount = field.question.match(/_{3,}|\{\{blank\}\}/g)?.length ?? 0;
	if (type === "choice" && !field.choices?.length && field.allowText !== true) {
		context.addIssue({ code: "custom", message: "Choice questions require choices or a text answer control." });
	}
	if (type === "blanks" && promptBlankCount === 0) {
		context.addIssue({ code: "custom", message: "Blank questions require ___ or {{blank}} placeholders in the prompt." });
	}
	if (type === "blanks" && field.blanks && field.blanks.length !== promptBlankCount) {
		context.addIssue({ code: "custom", message: "Blank metadata must match the number of prompt placeholders." });
	}
	if ((type === "classification" || type === "matching") && (!field.items?.length || !field.choices?.length)) {
		context.addIssue({ code: "custom", message: `${type} questions require complete item and choice pairs.` });
	}
	if (type === "matching" && field.correctMatches && field.correctMatches.length !== field.items?.length) {
		context.addIssue({ code: "custom", message: "Matching answer keys must contain one entry per item." });
	}
	if (type === "matching" && field.correctMatches?.some((answer) => !field.choices?.includes(answer))) {
		context.addIssue({ code: "custom", message: "Every matching answer-key entry must come from choices." });
	}
	if (type === "ordering" && (field.items?.length ?? 0) < 2) {
		context.addIssue({ code: "custom", message: "Ordering questions require at least two items." });
	}
	if (type === "ordering" && field.items && field.correctAnswers && !reachableOrder(field.items, field.correctAnswers)) {
		context.addIssue({ code: "custom", message: "The ordering answer key must name every item once." });
	}
});

const questionPropsSchema = z.object({
	questions: z.array(questionFieldSchema).min(1).max(8),
	lifecycle: lifecycleSchema,
	topic: z.string().optional(),
	intro: z.string().optional(),
});

function OpenUIQuestion({ props }: { props: z.infer<typeof questionPropsSchema> }) {
	const triggerAction = useTriggerAction();
	const streaming = useIsStreaming();
	const document = useMemo(() => compileOpenUISourceToSharedDocument(
		`root = LearningSurface([question])\nquestion = Question(${JSON.stringify(props)})`,
		{ documentId: "question-preview", retention: props.lifecycle },
	), [props]);
	return <SharedUiDocumentRenderer document={{ ...document, lifecycle: streaming ? "streaming" : "ready" }} onAction={(event) => {
		void triggerAction(event.humanFriendlyMessage, undefined, { type: "continue_conversation", params: { interaction: "question", topic: props.topic, ...event.intent } });
		return true;
	}} />;
}

export const Question = defineComponent({
	name: "Question",
	description: "A conversational check using choice, open text, blanks, classification, matching, or ordering. Use Quiz for scored assessments.",
	props: questionPropsSchema,
	component: OpenUIQuestion,
});

const quizQuestionSchema = z.object({
	id: z.string(),
	type: z.enum(["multiple_choice", "short_answer", "true_false", "fill_in", "transfer", "slider", "dropdown", "multi_select", "ordering"]),
	level: z.enum(["recall", "comprehension", "application", "analysis", "transfer"]),
	question: z.string(),
	options: z.array(z.string()).optional(),
	items: z.array(z.string().min(1)).optional().describe("Ordering only: the rows to put in order"),
	blanks: z.array(z.object({ placeholder: z.string().optional(), hint: z.string().optional() })).optional(),
	min: z.number().optional(),
	max: z.number().optional(),
	step: z.number().optional(),
	correctAnswer: z.string(),
	correctAnswers: z.array(z.string()).optional(),
	explanation: z.string(),
	rubric: z.string().optional(),
	// 0 means untimed, as the timing guidance below tells the tutor.
	timeLimit: z.number().int().nonnegative().optional(),
}).refine(
	(question) => question.type !== "ordering"
		|| ((question.items?.length ?? 0) >= 2 && reachableOrder(question.items!, question.correctAnswers ?? [])),
	"Ordering questions require at least two items and a `correctAnswers` key that names every item once.",
);

const quizPropsSchema = z.object({
	id: z.string(),
	topic: z.string(),
	questions: z.array(quizQuestionSchema).min(1).max(20),
	lifecycle: lifecycleSchema.default("resumable"),
	timeLimit: z.number().optional(),
});

function OpenUIQuiz({ props }: { props: z.infer<typeof quizPropsSchema> }) {
	const triggerAction = useTriggerAction();
	const streaming = useIsStreaming();
	const document = useMemo(() => compileOpenUISourceToSharedDocument(
		`root = LearningSurface([quiz])\nquiz = Quiz(${JSON.stringify(props)})`,
		{ documentId: "quiz-preview", retention: props.lifecycle },
	), [props]);
	return <SharedUiDocumentRenderer document={{ ...document, lifecycle: streaming ? "streaming" : "ready" }} onAction={(event) => {
		void triggerAction(event.humanFriendlyMessage, undefined, { type: "continue_conversation", params: { interaction: "quiz", topic: props.topic, ...event.intent } });
		return true;
	}} />;
}

export const QuizDocument = defineComponent({
	name: "Quiz",
	description: "A resumable assessment with objective and open-ended questions.",
	props: quizPropsSchema,
	component: OpenUIQuiz,
});

const examPropsSchema = z.object({
	id: z.string(),
	topic: z.string(),
	questions: z.array(quizQuestionSchema).min(MIN_EXAM_QUESTIONS, "Exams require at least 20 questions.").max(32),
	lifecycle: lifecycleSchema.default("resumable"),
	examTimeLimit: z.number().int().positive().max(86_400).default(1800).describe("Whole-exam time in seconds, independent of per-question timeLimit"),
});

function OpenUIExam({ props }: { props: z.infer<typeof examPropsSchema> }) {
	const triggerAction = useTriggerAction();
	const streaming = useIsStreaming();
	const node = useMemo(() => compileOpenUISourceToSharedDocument(
		`root = LearningSurface([exam], "", "", "resumable")\nexam = Exam(${JSON.stringify(props)})`,
		{ documentId: "exam-preview" },
	).nodes[0] as Extract<UiDocumentNode, { type: "quiz" }>, [props]);
	return <ExamRenderer node={node} disabled={streaming} onAction={(event) => {
		void triggerAction(event.humanFriendlyMessage, undefined, { type: "continue_conversation", params: { interaction: "quiz", mode: "exam", ...event.intent } });
		return true;
	}} />;
}

export const ExamDocument = defineComponent({
	name: "Exam",
	description: "An examination with at least 20 questions, one overall deadline, question navigation, flags, final review, and grading after submission. Use Quiz for short retrieval rounds.",
	props: examPropsSchema,
	component: OpenUIExam,
});

const flashcardSchema = z.object({
	id: z.string(),
	front: z.string(),
	back: z.string(),
	tags: z.array(z.string()).optional(),
});

const flashcardsPropsSchema = z.object({
	id: z.string(),
	topic: z.string(),
	title: z.string(),
	cards: z.array(flashcardSchema).min(1).max(40),
	lifecycle: lifecycleSchema.default("resumable"),
	description: z.string().optional(),
});

function OpenUIFlashcards({ props }: { props: z.infer<typeof flashcardsPropsSchema> }) {
	const triggerAction = useTriggerAction();
	const deck = useMemo<FlashcardDeck>(() => {
		const now = Date.now();
		return {
			id: props.id,
			topic: props.topic,
			slug: props.id,
			title: props.title,
			description: props.description,
			createdAt: now,
			updatedAt: now,
			cards: props.cards.map((card) => ({ ...card, createdAt: now, updatedAt: now, srs: initialSrsState(now) })),
		};
	}, [props]);
	return (
		<FlashcardRenderer
			deck={deck}
			showMeta
			onComplete={(summary) => {
				void triggerAction(
					`I reviewed ${summary.reviewed} flashcards on ${deck.topic}${summary.lapses ? ` with ${summary.lapses} difficult recall${summary.lapses === 1 ? "" : "s"}` : ""}.`,
					undefined,
					{ type: "continue_conversation", params: { interaction: "flashcards", deckId: deck.id, ...summary } },
				);
			}}
		/>
	);
}

export const Flashcards = defineComponent({
	name: "Flashcards",
	description: "A resumable spaced-repetition deck. Use for retrieval practice, not initial explanation.",
	props: flashcardsPropsSchema,
	component: OpenUIFlashcards,
});

export const ConceptMap = defineComponent({
	name: "ConceptMap",
	description: "A Mermaid concept map. Keep labels concise and relationships explicit.",
	props: z.object({
		code: z.string().describe("Mermaid source without a Markdown fence"),
		lifecycle: lifecycleSchema.default("workspace"),
		title: z.string().optional(),
	}),
	component: ({ props }) => <LessonConceptMap title={props.title} source={props.code} />,
});

const designKindSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/).describe("A declared category such as concept, step, organism, resource, or service");
const designIdSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const designCheckBase = { id: designIdSchema, label: z.string().min(1).max(160) };
const systemDesignPropsSchema = z.object({
	id: z.string().min(1).describe("Stable exercise id; keep it when continuing a design"),
	title: z.string().min(1).max(512),
	brief: z.string().min(1).describe("The diagramming task, question, or constraints. Leave the learner's reasoning and construction for them."),
	components: z.array(z.object({ id: designIdSchema, label: z.string().min(1).max(160), kind: designKindSchema })).max(40).describe("Starter components; [] lets the learner build from scratch"),
	connections: z.array(z.object({ id: designIdSchema, from: designIdSchema, to: designIdSchema, label: z.string().max(160).optional() })).max(80).describe("Directed starter connections; endpoints must be existing component ids"),
	checks: z.array(z.discriminatedUnion("type", [
		z.object({ ...designCheckBase, type: z.literal("component"), kind: designKindSchema, minimum: z.number().int().min(1).max(40).optional() }),
		z.object({ ...designCheckBase, type: z.literal("connection"), fromKind: designKindSchema, toKind: designKindSchema }),
		z.object({ ...designCheckBase, type: z.literal("path"), fromKind: designKindSchema, toKind: designKindSchema }),
	])).max(24).describe("Named structural checks recomputed locally. component counts a kind, connection checks a directed edge, path checks directed reachability. These do not establish domain correctness."),
	criteria: z.array(z.string().min(1).max(2048)).max(32).optional().describe("Task-specific model review hooks: e.g. causal relationships in biology, process ordering, state transitions, or architectural trade-offs. Judge from the submitted graph and explanation; a structural pass is not correctness."),
	lifecycle: lifecycleSchema.default("resumable"),
	kinds: z.array(designKindSchema).min(1).max(32).optional().describe("Optional unique categories for this exercise; e.g. [organism, process, resource]. All component and check kinds must come from this palette. Omit for general defaults."),
}).refine((props) => validateSystemDesignSpec({ components: props.components, connections: props.connections, checks: props.checks, ...(props.kinds ? { kinds: props.kinds } : {}) }), "Diagram ids and categories must be valid and unique.");

function OpenUIDiagram({ props }: { props: z.infer<typeof systemDesignPropsSchema> }) {
	const streaming = useIsStreaming();
	const trigger = useTriggerAction();
	const document = useMemo(() => compileOpenUISourceToSharedDocument(`diagram = Diagram(${JSON.stringify(props)})\nroot = LearningSurface([diagram])`, { documentId: props.id, retention: props.lifecycle }), [props]);
	return <SharedUiDocumentRenderer document={{ ...document, lifecycle: streaming ? "streaming" : "ready" }} onAction={(event) => {
		trigger(event.humanFriendlyMessage, undefined, { type: "continue_conversation", params: { interaction: "diagram", ...event.intent } });
		return true;
	}} />;
}

export const Diagram = defineComponent({
	name: "Diagram",
	description: "An editable Mermaid diagram for constructing and explaining relationships. Use for process flows, biology, concept relationships, data pipelines, state models, or system design. Supply task-specific categories, structural checks, and model review criteria.",
	props: systemDesignPropsSchema.clone(),
	component: OpenUIDiagram,
});

function OpenUISystemDesign({ props }: { props: z.infer<typeof systemDesignPropsSchema> }) {
	const streaming = useIsStreaming();
	const trigger = useTriggerAction();
	const document = useMemo(() => compileOpenUISourceToSharedDocument(`design = SystemDesign(${JSON.stringify(props)})\nroot = LearningSurface([design])`, { documentId: props.id, retention: props.lifecycle }), [props]);
	return <SharedUiDocumentRenderer document={{ ...document, lifecycle: streaming ? "streaming" : "ready" }} onAction={(event) => {
		trigger(event.humanFriendlyMessage, undefined, { type: "continue_conversation", params: { interaction: "system-design", ...event.intent } });
		return true;
	}} />;
}

export const SystemDesign = defineComponent({
	name: "SystemDesign",
	description: "Compatibility preset for existing architecture exercises. Prefer Diagram with an infrastructure category palette for new system design exercises; Diagram also supports other domains.",
	props: systemDesignPropsSchema.clone(),
	component: OpenUISystemDesign,
});

export const LearningImage = defineComponent({
	name: "LearningImage",
	description: "A generated or sourced learning image with meaningful alternative text.",
	props: z.object({
		src: z.string(),
		alt: z.string().min(1),
		lifecycle: lifecycleSchema.default("workspace"),
		title: z.string().optional(),
		caption: z.string().optional(),
	}),
	component: ({ props }) => <LessonImage src={props.src} alt={props.alt} title={props.title} caption={props.caption} />,
});

const sharedNotesPropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	lifecycle: lifecycleSchema.default("workspace"),
	initialValue: z.string().optional(),
	placeholder: z.string().optional(),
});

function OpenUISharedNotes({ props }: { props: z.infer<typeof sharedNotesPropsSchema> }) {
	const notes = useStateField<string>(props.id, props.initialValue ?? "");
	const isStreaming = useIsStreaming();
	return (
		<section className={surfaceClass}>
			<label className={css({ display: "flex", alignItems: "center", gap: "0.5rem", borderBottom: "1px solid var(--border)", padding: "0.75rem 1rem", fontSize: "0.875rem", fontWeight: 650 })} htmlFor={`openui-notes-${props.id}`}>
				<KeatingGlyph name="note" size={16} className={css({ color: "var(--primary)" })} />
				{props.title}
			</label>
			<textarea
				id={`openui-notes-${props.id}`}
				value={notes.value}
				disabled={isStreaming}
				onChange={(event) => notes.setValue(event.currentTarget.value)}
				placeholder={props.placeholder ?? "Capture what you understand, what remains unclear, or what you want to test."}
				className={css({ minHeight: "8rem", width: "100%", resize: "vertical", background: "transparent", padding: "0.875rem 1rem", fontSize: "0.875rem", lineHeight: "1.5", outline: "none", _focus: { boxShadow: "inset 0 0 0 2px var(--primary)" }, _disabled: { cursor: "not-allowed", opacity: 0.6 }, "&::placeholder": { color: "var(--muted-foreground)" } })}
			/>
		</section>
	);
}

export const SharedNotes = defineComponent({
	name: "SharedNotes",
	description: "A persistent learner-owned notes area for a shared workspace.",
	props: sharedNotesPropsSchema,
	component: OpenUISharedNotes,
});

// Work the learner does away from the conversation. Key order here IS the
// positional argument order, and must stay in step with POSITIONAL_FIELDS in
// @keating/learner-contracts.
const taskItemSchema = z.object({
	id: z.string(),
	title: z.string(),
	detail: z.string().optional(),
});

function TaskCard({ badge, title, brief, criteria, items, itemsLabel, footer }: { badge: string; title: string; brief: string; criteria?: string[]; items?: z.infer<typeof taskItemSchema>[]; itemsLabel: string; footer?: string }) {
	// Same frame vocabulary as the interactive task in shared-renderer (board L4): glyph by kind,
	// duration as clock meta, flat rows, criteria with amber targets.
	const glyph = ({ Practice: "checklist", Draft: "doc", Fieldwork: "globe", Connect: "people", "Person brief": "person" } as const)[badge as "Practice"] ?? "checklist";
	const sources = badge === "Person brief";
	return (
		<LessonFrame title={title} glyph={glyph} kind={badge} tools={footer ? <span className="task-meta" data-glyph-host><span>{footer.startsWith("~") ? <KeatingGlyph name="clock" size={13} /> : null}{footer}</span></span> : undefined}>
			<div className="lesson-section"><p className="task-card__brief">{brief}</p></div>
			{items?.length ? (
				<section className="lesson-section">
					<h4 className="lesson-section-title" data-glyph-host><KeatingGlyph name={badge === "Connect" ? "share" : sources ? "help" : "checklist"} size={13} />{itemsLabel}<span className="lesson-meta">{items.length}</span></h4>
					<ul className="lesson-group task-steps">
						{items.map((item) => <li key={item.id}><span className="task-step__check"><span><strong>{item.title}</strong>{item.detail ? <small className="lesson-meta">{item.detail}</small> : null}</span></span></li>)}
					</ul>
				</section>
			) : null}
			{criteria?.length ? (
				<section className="lesson-section">
					<h4 className="lesson-section-title" data-glyph-host><KeatingGlyph name={sources ? "link" : "target"} size={13} />{sources ? "Sources" : "Judged on"}</h4>
					<ul className={`lesson-criteria${sources ? " task-sources" : ""}`} data-glyph-host>
						{criteria.map((entry) => <li key={entry}><KeatingGlyph name={sources ? "link" : "target"} size={13} /><span>{entry}</span></li>)}
					</ul>
				</section>
			) : null}
		</LessonFrame>
	);
}

const assignmentPropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	brief: z.string(),
	criteria: z.array(z.string()).optional(),
	lifecycle: lifecycleSchema.default("workspace"),
	estimatedMinutes: z.number().optional(),
	steps: z.array(taskItemSchema).optional(),
	dueAt: z.string().optional(),
	availableFrom: z.string().optional(),
});

export const Assignment = defineComponent({
	name: "Assignment",
	description: "One deliverable the learner produces away from the conversation, then submits for judgement. Author a concrete brief and explicit success criteria.",
	props: assignmentPropsSchema,
	component: ({ props }: { props: z.infer<typeof assignmentPropsSchema> }) => (
		<TaskCard badge="Assignment" title={props.title} brief={props.brief} criteria={props.criteria} items={props.steps} itemsLabel="Steps" footer={props.estimatedMinutes ? `~${props.estimatedMinutes} min` : undefined} />
	),
});

const practicePropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	brief: z.string(),
	exercises: z.array(taskItemSchema).min(1),
	lifecycle: lifecycleSchema.default("workspace"),
	estimatedMinutes: z.number().optional(),
	dueAt: z.string().optional(),
	availableFrom: z.string().optional(),
});

export const Practice = defineComponent({
	name: "Practice",
	description: "A set of discrete exercises the learner works through offline, checking each one off. Use for repetition that builds fluency, not for a single deliverable.",
	props: practicePropsSchema,
	component: ({ props }: { props: z.infer<typeof practicePropsSchema> }) => (
		<TaskCard badge="Practice" title={props.title} brief={props.brief} items={props.exercises} itemsLabel="Exercises" footer={props.estimatedMinutes ? `~${props.estimatedMinutes} min` : undefined} />
	),
});

const draftPropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	prompt: z.string(),
	rubric: z.array(z.string()).optional(),
	lifecycle: lifecycleSchema.default("workspace"),
	targetWords: z.number().optional(),
	round: z.number().optional(),
	dueAt: z.string().optional(),
	availableFrom: z.string().optional(),
});

export const Draft = defineComponent({
	name: "Draft",
	description: "Long-form writing against a prompt and rubric, revised over numbered rounds. Increment round when asking for a revision of earlier work.",
	props: draftPropsSchema,
	component: ({ props }: { props: z.infer<typeof draftPropsSchema> }) => (
		<TaskCard badge="Draft" title={props.title} brief={props.prompt} criteria={props.rubric} itemsLabel="Steps" footer={props.round ? `Round ${props.round}` : undefined} />
	),
});

const fieldworkPropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	objective: z.string(),
	protocol: z.array(taskItemSchema).min(1),
	lifecycle: lifecycleSchema.default("workspace"),
	estimatedMinutes: z.number().optional(),
	dueAt: z.string().optional(),
	availableFrom: z.string().optional(),
});

export const Fieldwork = defineComponent({
	name: "Fieldwork",
	description: "Sends the learner to gather evidence from the world against a collection protocol, then record findings. Use when the material is only convincing from real data.",
	props: fieldworkPropsSchema,
	component: ({ props }: { props: z.infer<typeof fieldworkPropsSchema> }) => (
		<TaskCard badge="Fieldwork" title={props.title} brief={props.objective} items={props.protocol} itemsLabel="Collection protocol" footer={props.estimatedMinutes ? `~${props.estimatedMinutes} min` : undefined} />
	),
});

const connectPropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	idea: z.string(),
	actions: z.array(taskItemSchema).min(1).max(5),
	lifecycle: lifecycleSchema.default("workspace"),
	estimatedMinutes: z.number().optional(),
	dueAt: z.string().optional(),
	availableFrom: z.string().optional(),
});

export const Connect = defineComponent({
	name: "Connect",
	description: "Takes one idea from the lesson out to other people — an online community, a forum, a colleague, a meetup, a study room — with a few concrete ways to share it and a debrief of what people said. Use when the learner would learn more by discussing, teaching, or testing the idea with others than by studying alone.",
	props: connectPropsSchema,
	component: ({ props }: { props: z.infer<typeof connectPropsSchema> }) => (
		<TaskCard badge="Connect" title={props.title} brief={props.idea} items={props.actions} itemsLabel="Ways to share it" footer={props.estimatedMinutes ? `~${props.estimatedMinutes} min` : undefined} />
	),
});

const personBriefPropsSchema = z.object({
	id: z.string(),
	name: z.string(),
	profile: z.string(),
	questions: z.array(taskItemSchema).min(1).max(6),
	sources: z.array(z.string()).min(1),
	lifecycle: lifecycleSchema.default("workspace"),
	meetingAt: z.string().optional(),
});

export const PersonBrief = defineComponent({
	name: "PersonBrief",
	description: "Prepares the learner to learn from a specific person they will meet, interview, or study: a sourced profile, the learner's questions for them, and a debrief afterwards. Every claim in profile must come from a cited source.",
	props: personBriefPropsSchema,
	component: ({ props }: { props: z.infer<typeof personBriefPropsSchema> }) => (
		<TaskCard badge="Person brief" title={props.name} brief={props.profile} criteria={props.sources} items={props.questions} itemsLabel="Questions to ask" />
	),
});

const simulationPropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	parameters: z.array(z.object({
		id: z.string(),
		label: z.string(),
		unit: z.string().optional(),
		min: z.number(),
		max: z.number(),
		step: z.number().optional(),
		value: z.number(),
	})).min(1).max(8),
	readouts: z.array(z.object({
		id: z.string(),
		label: z.string(),
		unit: z.string().optional(),
		expr: z.string(),
		precision: z.number().optional(),
		emphasis: z.boolean().optional(),
	})).min(1).max(8),
	lifecycle: lifecycleSchema.default("workspace"),
	brief: z.string().optional(),
});

export const Simulation = defineComponent({
	name: "Simulation",
	description: "A model the learner manipulates directly, recomputed locally with no turn spent. Declare numeric parameters and readouts whose expr is arithmetic over those parameter ids. The graph opens on the emphasis readout against the first listed parameter it depends on, so list the parameter to vary first. Use when a relationship is more convincing moved than described.",
	props: simulationPropsSchema,
	component: ({ props }: { props: z.infer<typeof simulationPropsSchema> }) => (
		<section className={surfaceClass}>
			<header className={css({ borderBottom: "1px solid var(--border)", padding: "0.875rem 1rem" })}>
				<h2 className={css({ fontSize: "1rem", fontWeight: 700 })}>{props.title}</h2>
				{props.brief ? <p className={css({ marginTop: "0.25rem", maxWidth: "72ch", fontSize: "0.8125rem", color: "var(--muted-foreground)" })}>{props.brief}</p> : null}
			</header>
			<div className={bodyClass}>
				{props.parameters.map((parameter) => (
					<div key={parameter.id} className={css({ display: "flex", justifyContent: "space-between", fontSize: "0.8125rem" })}>
						<span>{parameter.label}</span>
						<span className={css({ fontVariantNumeric: "tabular-nums" })}>{parameter.value}{parameter.unit ? ` ${parameter.unit}` : ""}</span>
					</div>
				))}
				{props.readouts.map((readout) => (
					<div key={readout.id} className={css({ display: "flex", justifyContent: "space-between", borderTop: "1px solid var(--border)", paddingTop: "0.375rem", fontSize: "0.8125rem", fontWeight: readout.emphasis ? 700 : 400 })}>
						<span>{readout.label}</span>
						<span className={css({ color: "var(--muted-foreground)" })}>computed</span>
					</div>
				))}
			</div>
		</section>
	),
});

const codeValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.unknown()), z.record(z.string(), z.unknown())]);
const codingChallengePropsSchema = z.object({
	id: z.string(), title: z.string(), prompt: z.string(), language: z.enum(["javascript", "typescript"]),
	starterCode: z.string(), entrypoint: z.string().describe("Name of the pure function the learner implements, for example twoSum."),
	tests: z.array(z.object({ id: z.string(), label: z.string(), args: z.array(codeValueSchema), expected: codeValueSchema })).min(1).max(24),
	lifecycle: lifecycleSchema.default("workspace"), hint: z.string().optional(),
});

function OpenUICodingChallenge({ props }: { props: z.infer<typeof codingChallengePropsSchema> }) {
	const streaming = useIsStreaming();
	const triggerAction = useTriggerAction();
	const node = useMemo(() => compileOpenUISourceToSharedDocument(`root = LearningSurface([lab])\nlab = CodingChallenge(${JSON.stringify(props)})`, { documentId: props.id }).nodes[0] as Extract<UiDocumentNode, { type: "coding-challenge" }>, [props]);
	return <CodingChallengeRenderer node={node} disabled={streaming} onAction={(event) => {
		void triggerAction(event.humanFriendlyMessage, undefined, { type: "continue_conversation", params: { interaction: "coding-challenge", challenge: node, ...event.intent } });
		return true;
	}} />;
}

export const CodingChallenge = defineComponent({
	name: "CodingChallenge",
	description: "A small JavaScript or TypeScript function exercise with an editable starter and executable sample tests. Each test supplies JSON args and expected output. No imports, DOM, network, or external packages. Runs happen only when the learner presses Run tests, with a three-second limit. Each finished run sends the learner's code and sample results to the tutor. Sample results are formative feedback, not a formal grade.",
	props: codingChallengePropsSchema,
	component: OpenUICodingChallenge,
});

const labPropsSchema = z.object({
	id: z.string(), title: z.string(), brief: z.string(),
	adapter: z.union([
		z.object({ kind: z.literal("code"), language: z.enum(["sh", "nix", "kubernetes"]), source: z.string().max(32768) }),
		z.object({ kind: z.literal("code"), language: z.literal("wat"), source: z.string().max(32768), exportName: z.string().optional(), args: z.array(z.union([z.string(), z.number()])).max(16).optional() }),
		z.object({ kind: z.literal("midi"), requireDevice: z.boolean().optional() }),
		z.object({ kind: z.literal("serial"), baudRate: z.union([z.literal(9600), z.literal(115200)]), unit: z.string(), requireDevice: z.boolean().optional() }),
	]),
	checkpoints: z.array(z.object({
		id: z.string(), title: z.string(), hint: z.string().optional(),
		check: z.union([
			z.object({ kind: z.literal("output"), stdout: z.string(), exitCode: z.number().int().min(0).max(255) }),
			z.object({ kind: z.literal("notes"), notes: z.array(z.number().int().min(0).max(127)).min(1).max(64) }),
			z.object({ kind: z.literal("range"), min: z.number(), max: z.number() }),
		]),
	})).min(1).max(24),
	lifecycle: lifecycleSchema.default("workspace"),
});

function OpenUITeachingLab({ props }: { props: z.infer<typeof labPropsSchema> }) {
	const streaming = useIsStreaming();
	const triggerAction = useTriggerAction();
	if (streaming) return <p role="status">Preparing lab…</p>;
	const document = compileOpenUISourceToSharedDocument(`root = LearningSurface([lab])\nlab = Lab(${JSON.stringify(props)})`, { documentId: props.id });
	return <SharedUiDocumentRenderer document={document} onAction={event => {
		void triggerAction(event.humanFriendlyMessage, undefined, { type: "continue_conversation", params: { ...event.intent, lab: props } });
		return true;
	}} />;
}

export const Lab = defineComponent({
	name: "Lab",
	description: "A tutor-authored lab in the conversation. Use one adapter per lab. Each checkpoint names an observable action, an optional hint, and a check in that adapter's units: output (stdout and exitCode) for runnable code, notes (ordered MIDI note numbers) for performance, range (inclusive min and max) for a numeric sensor reading. Optional requireDevice on MIDI or serial limits completion to device input. Inspect observed attempts and respond to the specific mismatch.",
	props: labPropsSchema, component: OpenUITeachingLab,
});

const musicLabPropsSchema = z.object({
	id: z.string(), title: z.string(), code: z.string(), lifecycle: lifecycleSchema.default("workspace"), brief: z.string().optional(),
	controls: simulationPropsSchema.shape.parameters.element.array().max(8).optional(), visualization: z.enum(["pianoroll", "scope"]).optional(),
});
export const MusicLab = defineComponent({
	name: "MusicLab",
	description: "An interactive Strudel instrument with live numeric sliders, a real pianoroll or audio scope, and optional code editor. Reference controls.<id> in code, e.g. setcpm(controls.tempo / 4) or freq(controls.frequency). Use pianoroll for rhythm/pitch and scope for timbre. Prefer built-in sine, triangle, sawtooth or square synths with modest gain. No external samples or network. Include useful controls and a short listening experiment in brief; playback is explicit.",
	props: musicLabPropsSchema,
	component: ({ props }) => {
		const node = compileOpenUISourceToSharedDocument(`root = LearningSurface([lab])\nlab = MusicLab(${JSON.stringify(props)})`, { documentId: props.id }).nodes[0] as Extract<UiDocumentNode, { type: "music-lab" }>;
		return <MusicLabRenderer node={node} />;
	},
});

const languageRoundBase = { id: z.string(), prompt: z.string(), hint: z.string().optional() };
const languageAudioFields = { text: z.string(), referenceAudioUrl: z.string().optional(), audioCreditUrl: z.string().optional() };
const languagePracticePropsSchema = z.object({
    id: z.string(), title: z.string(), language: z.string(),
    rounds: z.array(z.discriminatedUnion("kind", [
        z.object({ ...languageRoundBase, kind: z.literal("translation"), text: z.string(), acceptedAnswers: z.array(z.string()).min(1).max(16) }),
        z.object({ ...languageRoundBase, kind: z.literal("word-order"), tokens: z.array(z.object({ id: z.string(), label: z.string() })).min(1).max(24), correctOrder: z.array(z.string()).min(1).max(24) }),
        z.object({ ...languageRoundBase, ...languageAudioFields, kind: z.literal("listening"), acceptedAnswers: z.array(z.string()).min(1).max(16) }),
        z.object({ ...languageRoundBase, ...languageAudioFields, kind: z.literal("pronunciation") }),
    ])).min(1).max(16),
    lifecycle: lifecycleSchema.default("resumable"),
});
function OpenUILanguagePractice({ props }: { props: z.infer<typeof languagePracticePropsSchema> }) {
    const streaming = useIsStreaming();
    const triggerAction = useTriggerAction();
    const node = useMemo(() => compileOpenUISourceToSharedDocument(`root = LearningSurface([practice])\npractice = LanguagePractice(${JSON.stringify(props)})`, { documentId: props.id }).nodes[0] as Extract<UiDocumentNode, { type: "language-practice" }>, [props]);
    return <LanguagePracticeRenderer node={node} disabled={streaming} onAction={(event) => {
        void triggerAction(event.humanFriendlyMessage, undefined, { type: "continue_conversation", params: { interaction: "language-practice", ...event.intent } });
        return true;
    }} />;
}
export const LanguagePracticeDocument = defineComponent({
    name: "LanguagePractice",
    description: "Optional short language rounds: translation, tap-to-order words, listening, and listen-record-compare pronunciation. Use acceptedAnswers for objective text rounds and token IDs with correctOrder for word ordering. Audio rounds use referenceAudioUrl when provided, otherwise the learner's configured voice provider. Use audioCreditUrl for source attribution. Pronunciation records practice only, never a fabricated accuracy score. Microphone recordings remain local.",
    props: languagePracticePropsSchema,
    component: OpenUILanguagePractice,
});

const responsePropsSchema = z.object({
    id: z.string(), title: z.string(), brief: z.string(), criteria: z.array(z.string()).optional(),
    timeLimitSeconds: z.number().int().min(1).max(180).optional(), lifecycle: lifecycleSchema.default("resumable"),
});
function OpenUIResponse({ props, kind }: { props: z.infer<typeof responsePropsSchema>; kind: "AudioResponse" | "VideoResponse" }) {
    const streaming = useIsStreaming();
    const triggerAction = useTriggerAction();
    const document = useMemo(() => compileOpenUISourceToSharedDocument(`root = LearningSurface([attempt])\nattempt = ${kind}(${JSON.stringify(props)})`, { documentId: props.id }), [props, kind]);
    if (streaming) return <p role="status">Preparing your recording activity…</p>;
    return <SharedUiDocumentRenderer document={document} onAction={event => {
        void triggerAction(event.humanFriendlyMessage, undefined, { type: "continue_conversation", params: { interaction: "recorded-response", ...event.intent } });
        return true;
    }} />;
}
export const AudioResponse = defineComponent({
    name: "AudioResponse", props: responsePropsSchema.extend({}),
    description: "Record, replay, retry and attach a spoken response with reflection. Use for spoken recall, explanation, or roleplay. Optional timeLimitSeconds (1–180) is a fluency target the learner can disable. Specify language and task in brief and observable criteria. Recording does not transcribe, recognize answers or grade pronunciation.",
    component: ({ props }) => <OpenUIResponse props={props} kind="AudioResponse" />,
});
export const VideoResponse = defineComponent({
    name: "VideoResponse", props: responsePropsSchema.extend({}),
    description: "Record, replay, retry and attach a video demonstration with reflection. Use for sign-language practice, showing a process, or explaining a physical example. Specify the sign language and observable criteria in brief. Optional timeLimitSeconds (1–180) is adjustable to untimed practice. Microphone is opt-in. No automated sign recognition or accuracy grading.",
    component: ({ props }) => <OpenUIResponse props={props} kind="VideoResponse" />,
});

// Early-learning manipulatives. Six components share one contract node; key order
// here IS the positional argument order and must match POSITIONAL_FIELDS in
// @keating/learner-contracts. A prompt turns the picture into a task the learner
// works and shares; without one it is a picture to talk over.
const manipulativePrompt = z.string().optional().describe("What the learner should do with the model, in short concrete words. Omit to show a picture only.");
const manipulativeBrief = z.string().optional().describe("Optional one-line framing; Markdown");

function OpenUIManipulative({ props, component }: { props: { id: string; lifecycle: string }; component: string }) {
	const streaming = useIsStreaming();
	const trigger = useTriggerAction();
	const document = useMemo(() => compileOpenUISourceToSharedDocument(`model = ${component}(${JSON.stringify(props)})\nroot = LearningSurface([model])`, { documentId: props.id, retention: props.lifecycle as "ephemeral" }), [props, component]);
	return <SharedUiDocumentRenderer document={{ ...document, lifecycle: streaming ? "streaming" : "ready" }} onAction={(event) => {
		void trigger(event.humanFriendlyMessage, undefined, { type: "continue_conversation", params: { interaction: "manipulative", ...event.intent } });
		return true;
	}} />;
}

const numberLinePropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	min: z.number().describe("First tick"),
	max: z.number().describe("Last tick"),
	step: z.number().positive().default(1).describe("Distance between ticks; at most 40 ticks"),
	marks: z.array(z.object({ value: z.number(), label: z.string().optional() })).max(12).optional().describe("Dots on ticks, e.g. a start number"),
	jumps: z.array(z.object({ from: z.number(), to: z.number(), label: z.string().optional() })).max(12).optional().describe("Hops drawn as arcs, e.g. {from: 3, to: 7, label: \"+4\"}"),
	prompt: manipulativePrompt,
	lifecycle: lifecycleSchema,
	brief: manipulativeBrief,
	labelEvery: z.number().int().positive().optional().describe("Label every nth tick"),
});
export const NumberLine = defineComponent({
	name: "NumberLine",
	description: "A number line with labelled ticks, marked points and hop arcs. Use for counting on and back, adding and subtracting as hops, skip counting, ordering numbers, and decimals or fractions on a line. With a prompt the learner places one point on a tick and shares where it landed.",
	props: numberLinePropsSchema,
	component: ({ props }) => <OpenUIManipulative props={props} component="NumberLine" />,
});

const tenFramePropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	filled: z.number().int().min(0).max(20).describe("Counters already in the frame"),
	frames: z.union([z.literal(1), z.literal(2)]).default(1).describe("Use 2 for numbers to 20"),
	prompt: manipulativePrompt,
	lifecycle: lifecycleSchema,
	brief: manipulativeBrief,
});
export const TenFrame = defineComponent({
	name: "TenFrame",
	description: "One or two ten frames with counters. Use for numbers to 20, making ten, number bonds and subitizing. With a prompt the learner taps spaces to add or remove counters; counters they add show in a second colour.",
	props: tenFramePropsSchema,
	component: ({ props }) => <OpenUIManipulative props={props} component="TenFrame" />,
});

const placeValuePropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	value: z.number().int().min(0).max(999).describe("Number shown as hundreds flats, tens rods and ones cubes; use 0 when the learner builds from nothing"),
	prompt: manipulativePrompt,
	lifecycle: lifecycleSchema,
	brief: manipulativeBrief,
});
export const PlaceValue = defineComponent({
	name: "PlaceValue",
	description: "Base-ten blocks for a whole number up to 999. Use for place value, reading and building numbers, and regrouping. With a prompt the learner adds or takes away hundreds, tens and ones (up to 19 in a column, for regrouping) and shares the number they built.",
	props: placeValuePropsSchema,
	component: ({ props }) => <OpenUIManipulative props={props} component="PlaceValue" />,
});

const fractionBarsPropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	bars: z.array(z.object({ parts: z.number().int().min(1).max(12), shaded: z.number().int().min(0).max(12), label: z.string().optional() })).min(1).max(4).describe("Equal-length wholes, each split into equal parts with some shaded"),
	prompt: manipulativePrompt,
	lifecycle: lifecycleSchema,
	brief: manipulativeBrief,
});
export const FractionBars = defineComponent({
	name: "FractionBars",
	description: "One to four equal-length bars, each split into equal parts with some shaded. Use for unit fractions, equivalent fractions and comparing fractions. With a prompt the learner taps parts to shade them and shares what they shaded.",
	props: fractionBarsPropsSchema,
	component: ({ props }) => <OpenUIManipulative props={props} component="FractionBars" />,
});

const countingArrayPropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	rows: z.number().int().min(1).max(10),
	columns: z.number().int().min(1).max(12),
	symbol: z.enum(["dot", "square", "star", "apple", "ball", "fish", "flower", "car", "heart", "bug"]).optional().describe("What each object looks like; defaults to dot"),
	prompt: manipulativePrompt,
	lifecycle: lifecycleSchema,
	brief: manipulativeBrief,
});
export const CountingArray = defineComponent({
	name: "CountingArray",
	description: "Rows of identical objects. Use for counting a collection, equal groups, repeated addition and multiplication as an array. With a prompt the learner taps each object to count it; each tap shows its count.",
	props: countingArrayPropsSchema,
	component: ({ props }) => <OpenUIManipulative props={props} component="CountingArray" />,
});

const clockPropsSchema = z.object({
	id: z.string(),
	title: z.string(),
	hour: z.number().int().min(1).max(12),
	minute: z.number().int().min(0).max(59),
	prompt: manipulativePrompt,
	lifecycle: lifecycleSchema,
	brief: manipulativeBrief,
});
export const Clock = defineComponent({
	name: "Clock",
	description: "An analog clock face without a digital readout. Use for telling time to the hour, half hour, quarter hour and five minutes. With a prompt the learner moves the hands an hour or five minutes at a time and shares the time they set.",
	props: clockPropsSchema,
	component: ({ props }) => <OpenUIManipulative props={props} component="Clock" />,
});

// Interactive replies. Fourteen components share one contract node (`interactive`);
// key order is the positional order Name(title, config, brief); the OpenUI Lang
// parser takes arguments positionally, so that is the form the prompt teaches. The full config
// schema for a component joins the turn prompt only when the turn offers it
// (components/interactive-replies/catalogue); here each carries one line.
const interactivePropsSchema = z.object({
	title: z.string().describe("Card heading"),
	config: z.record(z.string(), z.unknown()).describe("The component config; its schema arrives with the turn that offers it"),
	brief: z.string().optional().describe("Optional one-line framing; Markdown"),
});

function slug(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "").slice(0, 48) || "reply";
}

function OpenUIInteractive({ props, component }: { props: z.infer<typeof interactivePropsSchema>; component: string }) {
	const streaming = useIsStreaming();
	const trigger = useTriggerAction();
	const documentId = `interactive-${slug(props.title)}`;
	const document = useMemo(() => compileOpenUISourceToSharedDocument(`reply = ${component}(${JSON.stringify(props)})\nroot = LearningSurface([reply])`, { documentId, retention: "ephemeral" }), [props, component, documentId]);
	return <SharedUiDocumentRenderer document={{ ...document, lifecycle: streaming ? "streaming" : "ready" }} onAction={(event) => {
		void trigger(event.humanFriendlyMessage, undefined, { type: "continue_conversation", params: { interaction: "interactive", ...event.intent } });
		return true;
	}} />;
}

function interactiveComponent(name: string, description: string) {
	return defineComponent({
		name,
		description,
		// A fresh schema object per component: the JSON schema keeps one component per shared schema object.
		props: interactivePropsSchema.extend({}),
		component: ({ props }) => <OpenUIInteractive props={props} component={name} />,
	});
}

export const StateMachine = interactiveComponent("StateMachine", "Build, trace or fix a state machine of up to 8 states: a protocol, a device, an automaton or regular expression.");
export const Construction = interactiveComponent("Construction", "One of six compass-and-straightedge constructions done with the tools, with each step checked.");
export const FractionLine = interactiveComponent("FractionLine", "Fraction bars on a 0-to-max number line: lay bars on each other, cut pieces to rename, place a fraction.");
export const EquationWorkbench = interactiveComponent("EquationWorkbench", "Drag terms of one linear equation or expression: solve, expand, factor a number out, simplify, compare.");
export const PermutationLab = interactiveComponent("PermutationLab", "A rearrangement as a rule on places: compose two, sort by fewest swaps, or repeat one until it returns.");
export const LinkedModel = interactiveComponent("LinkedModel", "One parameterised model (iteration, ODE or function) drawn as linked curve, trace, phase plot and table.");
export const SortBoard = interactiveComponent("SortBoard", "Retrieval practice: order steps, sort items into 2–4 bins, or label a diagram, with feedback per miss.");
export const DataExplorer = interactiveComponent("DataExplorer", "Regroup a small dataset to see whether a gap between two groups survives (confounding, Simpson's paradox).");
export const PlanTimeline = interactiveComponent("PlanTimeline", "A plan of dependent tasks on a 5–21 day grid with capacity, a deadline and an optional proposal.");
export const EvidenceBoard = interactiveComponent("EvidenceBoard", "Link sentences of one passage to a claim (backs, partly, undercuts), or rebuild a draft against a rubric.");
export const Anatomy3D = interactiveComponent("Anatomy3D", "A schematic 3D heart or thorax to turn, label, slice at a vertebral level, or trace blood through. Educational, not to scale.");
export const PharmLab = interactiveComponent("PharmLab", "Drag doses, clearance or receptor ligands and watch the concentration or effect curve. Educational, not for clinical dosing.");
export const MethodsLab = interactiveComponent("MethodsLab", "Work a study's machinery: a causal diagram, 1,000 tested people, survival timelines or a forest plot.");
export const PhysicsLab = interactiveComponent("PhysicsLab", "Drag charges, slits or a well's walls and watch the field, the fringes or the quantum levels respond.");

const INTERACTIVE_REPLY_COMPONENTS = [StateMachine, Construction, FractionLine, EquationWorkbench, PermutationLab, LinkedModel, SortBoard, DataExplorer, PlanTimeline, EvidenceBoard, Anatomy3D, PharmLab, MethodsLab, PhysicsLab] as const;

/** Selection policy and one line per component. Full schemas arrive with the turn that offers one. */
export const keatingOpenUIInteractiveRepliesGuide = [
	"## Interactive replies",
	"A reply is prose. It may embed one interactive reply component when moving the subject itself (terms, fraction pieces, tiles, a parameter, sentences) teaches more than reading. Prose is the default. Never use one for a definition, a quick fact, a yes/no question, a formula asked for, or an emotional or conversational message, and give the answer when the learner asks for the answer. The config must be the learner's own case: their numbers, equation, text or plan. Write one or two sentences on what to drag and what to watch, then stop and wait for the share. Author one only on a turn whose decisions offer it; that turn supplies its config schema. A config that breaks the schema shows a fallback line, which is worse than a good paragraph.",
	"- `StateMachine`: what happens next depends on an input (TCP, a vending machine, a regex). A fixed order with no branches is a `SortBoard` sequence.",
	"- `Construction`: only equilateral triangle, perpendicular bisector, angle bisector, copy a segment, copy an angle, hexagon. Any other construction or measuring: prose.",
	"- `FractionLine`: compare, rename or place fractions as lengths. Not decimals, percentages or fraction arithmetic.",
	"- `EquationWorkbench`: one linear equation in one letter, or one expression to expand, factor or simplify. Not quadratics, systems, inequalities or multi-letter formulas.",
	"- `PermutationLab`: composing, sorting by swaps, repeating a rearrangement. Not counting arrangements.",
	"- `LinkedModel`: how a parameter changes a run or a curve. Not solving an equation or evaluating a formula once.",
	"- `SortBoard`: a requested quiz on an order, categories or diagram labels. Not an explanation.",
	"- `DataExplorer`: whether a group gap survives regrouping, with real or labelled made-up data. Not one-number statistics.",
	"- `PlanTimeline`: re-plan dated tasks around a deadline or lost day, at most 21 days. Not general study advice.",
	"- `EvidenceBoard`: which sentences of one text back or undercut a claim, or two drafts against a rubric. Standalone statements into categories are a `SortBoard`.",
	"- `Anatomy3D`: heart and thorax structures in 3D, a CT-style slice at a vertebral level, the path of blood. Not other regions, disease or real scans.",
	"- `PharmLab`: a drug's concentration or effect curve over dose or time. Not a mechanism alone; generic decay is a `LinkedModel`.",
	"- `MethodsLab`: how a study's design makes its number (confounding, test accuracy, survival, meta-analysis). Regrouping counts: `DataExplorer`; a passage's words: `EvidenceBoard`.",
	"- `PhysicsLab`: fields of charges, interference and diffraction, 1-D quantum wells. A generic formula or ODE is a `LinkedModel`.",
	"`Anatomy3D`, `PharmLab` and `MethodsLab` are educational models: never present one as a patient's anatomy, dose, result or care, nor build one from a real patient's numbers.",
	'Syntax is positional: `reply = SortBoard("Chemical or physical change?", { layout: "bins", … }, "optional brief")`. A share arrives as a learner response with what the learner did and the component\'s own analysis. Respond to what they did; the analysis is advisory, so confirm or correct it rather than repeating it.',
].join("\n");

const learningBlock = z.union([
	AudioResponse.ref,
	VideoResponse.ref,
	Explanation.ref,
	Callout.ref,
	Question.ref,
	QuizDocument.ref,
	ExamDocument.ref,
	LanguagePracticeDocument.ref,
	Flashcards.ref,
	StudyPlan.ref,
	ConceptMap.ref,
	Diagram.ref,
	SystemDesign.ref,
	LearningImage.ref,
	SharedNotes.ref,
	Assignment.ref,
	Practice.ref,
	Draft.ref,
	Fieldwork.ref,
	Connect.ref,
	PersonBrief.ref,
	Simulation.ref,
	CodingChallenge.ref,
	Lab.ref,
	MusicLab.ref,
	NumberLine.ref,
	TenFrame.ref,
	PlaceValue.ref,
	FractionBars.ref,
	CountingArray.ref,
	Clock.ref,
	StateMachine.ref,
	Construction.ref,
	FractionLine.ref,
	EquationWorkbench.ref,
	PermutationLab.ref,
	LinkedModel.ref,
	SortBoard.ref,
	DataExplorer.ref,
	PlanTimeline.ref,
	EvidenceBoard.ref,
	Anatomy3D.ref,
	PharmLab.ref,
	MethodsLab.ref,
	PhysicsLab.ref,
]);

export const LearningSurface = defineComponent({
	name: "LearningSurface",
	description: "Root container for one coherent learning interaction. Avoid wrapping unrelated content together.",
	props: z.object({
		content: z.array(learningBlock).min(1).max(24),
		title: z.string().optional(),
		description: z.string().optional(),
		lifecycle: lifecycleSchema,
	}),
	component: ({ props, renderNode }) => (
		<section className={surfaceClass} data-openui-lifecycle={props.lifecycle}>
			{props.title || props.description ? (
				<header className={css({ borderBottom: "1px solid var(--border)", padding: "0.875rem 1rem" })}>
					{props.title ? <h2 className={css({ fontSize: "1rem", fontWeight: 700 })}>{props.title}</h2> : null}
					{props.description ? <p className={css({ marginTop: "0.25rem", maxWidth: "72ch", fontSize: "0.8125rem", color: "var(--muted-foreground)" })}>{props.description}</p> : null}
				</header>
			) : null}
			<div className={bodyClass}>{renderNode(props.content)}</div>
		</section>
	),
});

export const keatingOpenUILibrary = createLibrary({
	id: "keating-learning-v1",
	root: "LearningSurface",
	components: [
		AudioResponse,
		VideoResponse,
		LearningSurface,
		Explanation,
		Callout,
		Question,
		QuizDocument,
		ExamDocument,
		LanguagePracticeDocument,
		Flashcards,
		StudyPlan,
		ConceptMap,
		Diagram,
		SystemDesign,
		LearningImage,
		SharedNotes,
		Assignment,
		Practice,
		Draft,
		Fieldwork,
		Connect,
		PersonBrief,
		Simulation,
		CodingChallenge,
		Lab,
		MusicLab,
		NumberLine,
		TenFrame,
		PlaceValue,
		FractionBars,
		CountingArray,
		Clock,
		...INTERACTIVE_REPLY_COMPONENTS,
	],
	componentGroups: [
		{ name: "Perform and reflect", components: ["AudioResponse", "VideoResponse"] },
		{ name: "Teaching", components: ["Explanation", "Callout", "Question", "Quiz", "Exam", "Flashcards", "LanguagePractice"] },
		{ name: "Workspace", components: ["StudyPlan", "ConceptMap", "LearningImage", "SharedNotes"] },
		{ name: "Work away from the chat", components: ["Assignment", "Practice", "Draft", "Fieldwork"] },
		{ name: "People and community", components: ["PersonBrief", "Connect"] },
		{ name: "Manipulable", components: ["Simulation", "Diagram", "SystemDesign", "CodingChallenge", "MusicLab", "Lab"] },
		{ name: "Early learning", components: ["NumberLine", "TenFrame", "PlaceValue", "FractionBars", "CountingArray", "Clock"] },
		{ name: "Interactive replies", components: INTERACTIVE_REPLY_COMPONENTS.map((component) => component.name) },
	],
});

const openUILibraryPrompt = keatingOpenUILibrary.prompt({
	inlineMode: true,
	toolCalls: false,
	bindings: true,
	preamble: "Use OpenUI only when manipulating or responding to the component materially helps the learner understand and participate.",
	additionalRules: [
		"Use AudioResponse or VideoResponse for recorded performance followed by reflection. Treat timing as optional fluency practice; never infer correctness from speed or claim to have heard or seen a recording from attachment metadata alone.",
		"Wrap every OpenUI program in an openui Markdown fence.",
		"Add lifecycle=ephemeral|resumable|workspace and a stable id=<document-id> to the opening fence.",
		"Use ordinary Markdown for prose that does not need interaction.",
		"Prefer OpenUI components over tool calls when the only purpose is to render learner-facing interaction.",
		"For young or beginning learners working on number, place value, fractions, equal groups or time, prefer one Early learning model over abstract prose.",
		"Use Question for conversational checks and forms; submitted answers return as structured interaction data with a reviewable learner summary.",
		"Create quizzes and flashcards only with OpenUI Quiz and Flashcards, using resumable lifecycle for persistence. Use native tools for grading, goals, media, and workspace side effects; never call legacy quiz or deck creation tools.",
		"Questions are ephemeral by default, quizzes and flashcards are resumable, and authored artifacts are workspace documents.",
		"Never repeat the same question, quiz, or flashcard content outside its component.",
	],
});

/** Parser-valid early-learning example: one model, one action, then wait. */
export const keatingOpenUIEarlyLearningExampleProgram = [
	'root = LearningSurface([hops], "Adding on a number line", "", "ephemeral")',
	'hops = NumberLine("add-3-and-4", "Start at 3, hop 4", 0, 10, 1, [{ value: 3, label: "start" }], [], "Make 4 hops from 3. Where do you land? Put your point there.", "ephemeral")',
].join("\n");

export const keatingOpenUIEarlyLearningGuide = [
	"## Early learning",
	"For young or beginning learners, a concrete model beats a paragraph. Pick the one model that matches the idea: `NumberLine` for counting on and back, adding and subtracting as hops, and ordering numbers; `TenFrame` for numbers to 20, making ten and number bonds; `PlaceValue` for hundreds, tens and ones; `FractionBars` for equal parts, equivalent and compared fractions; `CountingArray` for counting a collection, equal groups and multiplication; `Clock` for telling time.",
	"Keep words short and concrete, and use one model per turn. Without `prompt`, the model is a picture you talk over: draw the worked example, such as jumps of +4 from 3 to 7. With `prompt`, the learner works the model and presses Share. Then stop and wait. Do not draw the answer into the model you ask them to find, such as the landing hop or the shaded parts they must shade.",
	"A share arrives as a learner response with the exact state: the point on the line, the filled spaces, the blocks in each column, the shaded parts of each bar, how many objects they tapped, or the time they set. Respond to that state: say what is right in plain words, and if it is off, name the one step to look at again, such as counting the hops out loud. Do not grade a young learner harshly or count speed.",
	"```openui lifecycle=ephemeral id=add-3-and-4",
	keatingOpenUIEarlyLearningExampleProgram,
	"```",
].join("\n");

/** Canonical, parser-valid pattern models can imitate when learner input should guide the next turn. */
export const keatingOpenUIQuestionExampleProgram = [
	'root = LearningSurface([check], "Check your model", "Your answer determines what we unpack next.", "ephemeral")',
	'check = Question([{ question: "Why can a repeated DNS lookup be faster?", type: "choice", choices: ["A cached record can be reused until its TTL expires", "The browser permanently memorizes every address", "The second request skips DNS entirely"], allowText: true, hint: "Choose the mechanism, or write your own explanation." }], "ephemeral", "DNS caching", "Pick the closest explanation.")',
].join("\n");

/** Model-facing selection guide for every conversational and scored question format. */
export const keatingOpenUIQuestionTypeGuide = [
	"## Exams",
	"Use Exam(id, topic, questions, lifecycle, examTimeLimit) for a full timed test with at least 20 distinct, substantive questions (maximum 32). Exams with fewer than 20 questions are invalid. It uses the same question definitions as Quiz, with one overall countdown (1800 seconds by default), free question navigation, flags, and a final review before submission. It does not reveal correctness while the exam is running. Open-ended answers remain pending until the teacher grades them. examTimeLimit is the total exam duration, never the per-question budget.",
	"",
	"## Quiz timing",
	"Quizzes are timed by default: each question allows 120 seconds, because a retrieval check the learner can sit on indefinitely stops being retrieval. Running out of time advances to the next question and keeps whatever they had written — it never ends the quiz.",
	"Override it when the default is wrong for the material: `timeLimit` on the Quiz sets the per-question default, and `timeLimit` on a single question overrides that. Use `0` at either level for an untimed question or quiz — do that whenever the question rewards thinking rather than recall, such as a transfer or short-answer prompt where a clock would just produce a worse answer.",
	"## Question type catalog",
	"`Question` and `Quiz` use different type names. Never put a Quiz type such as `short_answer` into Question, or a Question type such as `text` into Quiz.",
	"Choose the format from the learning operation, not from habit. Do not default to choice when the learner should construct, organize, or connect an answer.",
	"",
	"Conversational `Question` types:",
	'- `choice`: choose one or several supplied alternatives. Set `multiSelect: true` when several choices may be selected. Set `allowText: true` when a learner-authored alternative is genuinely useful.',
	'- `text`: explain reasoning, make a prediction, reflect, state a preference, or produce an answer that should be reviewed by the tutor. An open response field is added automatically.',
	'- `blanks`: retrieve exact terms, values, syntax, or ordered parts inside a meaningful sentence. Put `___` or `{{blank}}` in the prompt and optionally provide one `blanks` entry per input.',
	'- `classification`: assign several `items` to shared `choices`. Use `requireReasons: true` when the classification reasoning matters. Optional `itemLabel`, `choiceLabel`, and `reasonLabel` make the worksheet clearer.',
	'- `matching`: pair several `items` with shared `choices`. `uniqueMatches` defaults to true. Add `correctMatches` in item order only when immediate objective feedback is appropriate.',
	'- `ordering`: arrange `items` into a sequence. The learner drags the rows, or moves them with per-row up and down controls. Use it when the order *is* the understanding — a process, a proof, a causal chain, a sort. List `items` out of order and give `correctAnswers` as the same items, word for word, in the right order. An arrangement is scored whole: a near-miss sequence is still wrong, so do not use it where several orders are defensible.',
	"",
	"Scored `Quiz` types:",
	'- `multiple_choice`: one correct option; `multi_select`: several correct options; `true_false`: evaluate one precise claim.',
	'- `fill_in`: retrieve exact missing parts; `short_answer`: explain within the taught context; `transfer`: apply the idea in a new context.',
	'- `slider`: choose a bounded numeric value; `dropdown`: make a compact single selection from options.',
	'- `ordering`: arrange `items` into the sequence in `correctAnswers`, scored whole. Both fields are required, and `correctAnswer` names the first step.',
	"Question uses `choices`; Quiz uses `options`. Quiz questions require `correctAnswer` and `explanation`; use `correctAnswers` for multi-select, multi-blank, or ordering answers. Prefer Question when the tutor should interpret the response conversationally.",
].join("\n");

/** Parser-valid sampler showing every Question renderer type and its type-specific fields. */
export const keatingOpenUIQuestionVarietyExampleProgram = [
	'root = LearningSurface([diagnostic], "DNS diagnostic sampler", "Each prompt uses a format suited to a different kind of thinking.", "ephemeral")',
	'diagnostic = Question([',
	'  { header: "Prediction", question: "Which result most strongly suggests the resolver reused cached data?", type: "choice", choices: ["Lower latency with no upstream referral traffic", "A different browser tab was used", "The query name contains fewer labels"], allowText: true, hint: "Look for evidence about both time and network work." },',
	'  { header: "Reasoning", question: "Explain why a cached answer can be fast and still become stale.", type: "text", hint: "Connect reuse to the remaining TTL." },',
	'  { header: "Recall", question: "A cached record can be reused until its ___ reaches zero.", type: "blanks", blanks: [{ placeholder: "term", hint: "three letters" }] },',
	'  { header: "Sort", question: "Classify each observation by the layer it most directly tests.", type: "classification", items: ["The stub sends no query", "The recursive resolver returns SERVFAIL", "The authoritative server lacks the record"], choices: ["client", "resolver", "authoritative"], requireReasons: true, itemLabel: "Observation", choiceLabel: "Layer", reasonLabel: "Evidence" },',
	'  { header: "Match", question: "Match each response code to its closest meaning.", type: "matching", items: ["NOERROR", "NXDOMAIN", "SERVFAIL"], choices: ["The name does not exist", "The server could not complete resolution", "The response completed without that error"], uniqueMatches: true, correctMatches: ["The response completed without that error", "The name does not exist", "The server could not complete resolution"], itemLabel: "Response code", choiceLabel: "Meaning" },',
	'  { header: "Order", question: "Put a cold lookup in order.", type: "ordering", items: ["The resolver asks an authoritative server", "The stub asks its resolver", "The resolver caches the answer"], correctAnswers: ["The stub asks its resolver", "The resolver asks an authoritative server", "The resolver caches the answer"] }',
	'], "ephemeral", "DNS diagnosis", "Answer each prompt in its intended format.")',
].join("\n");

/** Compact parser-valid plans showing nesting, prerequisites, and reciprocal links. */
export const keatingOpenUIStudyPlanExampleProgram = [
	"root = LearningSurface([corePlan, labPlan], \"DNS: understand, then investigate\", \"A compact path from a model to a practical test.\", \"workspace\")",
	"corePlan = StudyPlan(\"dns-resolution-core\", \"DNS resolution\", [",
	"  { id: \"model\", title: \"Explain a lookup\", detail: \"Trace one request from the client to an authoritative answer.\", estimatedMinutes: 15, outcomes: [\"Distinguish the client, resolver, and authoritative server\"], children: [",
	"    { id: \"trace\", title: \"Draw the path\", detail: \"Label each participant and explain what it contributes.\", estimatedMinutes: 10 },",
	"    { id: \"predict\", title: \"Predict a repeated lookup\", detail: \"Predict which requests disappear while a cached record is valid, and justify why.\", dependsOn: [\"trace\"], estimatedMinutes: 5 }",
	"  ] },",
	"  { id: \"transfer\", title: \"Reason about a changed record\", detail: \"Explain why two clients might temporarily see different addresses after a record changes. State what evidence would distinguish your explanation from an alternative.\", dependsOn: [\"model\"], estimatedMinutes: 10, outcomes: [\"Connect cached state and TTL to a real deployment\"] }",
	"], \"workspace\", \"Expand a step only when the learner needs more support.\", [{ planId: \"dns-observability-lab\", title: \"Observe a real lookup\", relation: \"follow-up\" }])",
	"labPlan = StudyPlan(\"dns-observability-lab\", \"Observe a real lookup\", [",
	"  { id: \"compare\", title: \"Compare two lookups\", detail: \"In a disposable lab, predict and inspect cold and warm DNS traffic. Record what changed and what remained the same.\", estimatedMinutes: 20, outcomes: [\"Support a caching claim with observed traffic rather than latency alone\"] },",
	"  { id: \"explain-evidence\", title: \"Explain the evidence\", detail: \"Compare observations with your prediction. Name an alternative explanation and a check that would distinguish it.\", dependsOn: [\"compare\"], estimatedMinutes: 10 }",
	"], \"workspace\", \"Keep the observations so your claims can be checked.\", [{ planId: \"dns-resolution-core\", title: \"DNS resolution\", relation: \"prerequisite\" }])",
].join("\n");

export const keatingOpenUIPrompt = [
	"## Inline experiments",
	"For a quick experiment, write one complete, editable Markdown code fence in your reply. Match its language tag to the runtime. Use sh for a fresh Alpine Unkernel guest: teach processes, descriptors and kernel interfaces with self-contained shell commands. Learners can trace each shell command. Use nix for pure Tvix expressions and wat for a standalone WebAssembly text module with exported functions and no host imports. Use kubernetes for a v1 Service and sample Pods in YAML or JSON to inspect label selection locally. Describe a page-table model as a model and a fixture as a fixture. Each run starts fresh.",
	"For guided practice, author Lab in an openui fence. Tie each checkpoint to something the adapter can observe. Describe one edit, performance or measurement at a time, with a hint that helps the learner diagnose a miss. A serial lab reads newline-delimited numbers. Choose its unit and baud rate to match the learner’s board. MIDI and serial may also offer on-screen notes or a manually entered sample. Set requireDevice to true when the skill requires physical input. Wait for an observe-lab turn before responding to a result; it carries the checkpoint ID and observed evidence.",
	'Example: root = LearningSurface([interval], "Intervals", "Play the requested interval.", "workspace")',
	'interval = Lab("third", "Build a major third", "Play middle C, then a note four semitones higher.", {kind:"midi"}, [{id:"third-up",title:"Play a major third above C",hint:"Count four semitones from 60.",check:{kind:"notes",notes:[60,64]}}], "workspace")',
	"Use Diagram whenever constructing or revising a graph helps the learner reason about relationships: process flows, causal models, biological cycles, concept relationships, data pipelines, state transitions, or system design. System design interviews are one example, not the component's scope. Supply a task brief, an empty or partial starter graph, task-appropriate kinds, named structural checks, and semantic review criteria. Examples of kinds: [organism, process, resource] for biology; [input, step, decision, output] for a process; [client, service, database, cache, queue] for architecture. Directed edges mean only the relationship specified by their labels and the task; do not infer causation from topology alone. Let the learner construct the diagram and explain their choices. A submit-task response contains kind=diagram (legacy kind=system-design is also accepted), graph, Mermaid source, structural observations, and explanation. Review those fields against the original brief and criteria. Structural passes are not domain correctness, measured performance, or learning mastery. Wait for the submitted work before evaluating it. SystemDesign remains a compatibility preset; prefer Diagram for new exercises.",
	openUILibraryPrompt,
	keatingOpenUIQuestionTypeGuide,
	"## Canonical Question interaction",
	"Whenever the next useful teaching step depends on the learner's understanding, prediction, preference, or choice, render one focused OpenUI Question instead of asking only in prose.",
	"Use this pattern after a compact explanation, at a genuine decision point, or for a Socratic check. Choose the Question type that matches the cognitive task, then adapt the topic, wording, controls, and hint to the conversation.",
	"After emitting the Question, stop and wait for the learner's submitted answer. Do not answer it yourself, continue the lesson past it, or repeat it outside the component.",
	"```openui lifecycle=ephemeral id=dns-caching-check",
	keatingOpenUIQuestionExampleProgram,
	"```",
	"## Question variety example",
	"This sampler demonstrates the grammar. In a real lesson, use the smallest number of questions needed and include multiple formats only when each one tests a distinct operation.",
	"```openui lifecycle=ephemeral id=dns-question-variety",
	keatingOpenUIQuestionVarietyExampleProgram,
	"```",
	"## Canonical detailed lesson plan",
	"When the learner asks for a lesson plan, match the number of areas and depth to the learner's goal, prior knowledge, and available time. Describe concrete work and outcomes with stable unique ids.",
	"Use nesting only when it makes the work easier to follow. A focused goal may need a few direct activities; a longer curriculum may need areas, lessons, and exercises. No fixed section count or nesting depth is required.",
	"Use dependsOn ids to encode real prerequisite relationships. Keating derives the expandable dependency graph from those links, so do not emit a second ConceptMap containing the same plan dependencies.",
	"When the learning path is clearer as multiple plans, add relatedPlans entries with stable planId targets and prerequisite, follow-up, or related relations. Emit the linked StudyPlan documents with matching ids so the learner can navigate between them.",
	"Include foundations, guided application, misconceptions, transfer, and review where useful. Every item should tell the learner what to do and what it will help them understand; omit sections that do not serve the goal.",
	"```openui lifecycle=workspace id=dns-learning-path",
	keatingOpenUIStudyPlanExampleProgram,
	"```",
	"## Work away from the conversation",
	"When the learning objective benefits from work beyond the chat, offer one of these concrete tasks. All four are `lifecycle=\"workspace\"` so the learner can leave and come back, and all four are authored by you from the actual material — never a generic template.",
	"- `Assignment`: one deliverable, done once. Author a brief concrete enough to start from without asking you a question, and criteria that name what a good answer does rather than restating the task. Use when you want to see them produce something whole.",
	"- `Practice`: several discrete exercises for fluency through repetition. Each exercise is checked off on its own, so make them individually completable and genuinely distinct — five variations that drill the same operation from different angles, not one task split into five steps.",
	"- `Draft`: long-form writing revised across rounds. Set `targetWords` to shape the scope and `round` to 1 for a first pass. When you ask for a revision, emit a new Draft with the round incremented and a rubric that reflects what their last draft actually got wrong.",
	"- `Fieldwork`: sends them to gather evidence from the world. Use it when the material only becomes convincing from real data — real base rates, real measurements, real observations. The protocol items are the collection steps; keep them small enough to actually do.",
	"## People and community",
	"Learning rarely finishes inside one conversation. Two components help the learner relate what they learned to other people.",
	"- `PersonBrief(id, name, profile, questions, sources, lifecycle, meetingAt)`: when the learner is preparing to meet, interview, work with, or study a specific person. Search first. `profile` is a short markdown summary in which every claim links to the source it came from; `sources` lists those URLs. Never infer a person's background, beliefs, or role beyond what a source says — write \"the sources don't say\" instead. `questions` are the learner's own questions, refined with them; mark at least one question that asks what the other person wants from the conversation. Set `meetingAt` (ISO instant) when the learner gives a time. After the meeting, respond to their debrief: what they learned, and one follow-up.",
	"- `Connect(id, title, idea, actions, lifecycle, estimatedMinutes, dueAt)`: when an idea would grow by being discussed, taught, or tested with others — a lone learner, a project that needs feedback, a lesson worth passing on. `idea` states the one idea in the learner's words. `actions` are two to four concrete, low-stakes ways to share it, mixing online (a named kind of community or forum, a post they could write) and offline (a friend, a colleague, a meetup, a class). Prefer asking people a question over broadcasting an answer. Never post, message, or contact anyone on the learner's behalf, and never invent specific groups, events, or people — name a kind of place, or search for real ones and cite them.",
	"When a Keating study room fits — the learner wants to talk the idea through with a particular person — offer to create an invite with `room_invite`; the learner sends the link themselves.",
	keatingOpenUIEarlyLearningGuide,
	keatingOpenUIInteractiveRepliesGuide,
	"## Manipulable models",
	"When a relationship is more convincing moved than described, stream a `Simulation` instead of explaining it. The learner drags a parameter and the readouts recompute instantly with no turn spent, so they can try twenty variations while their attention is still on the question.",
	"`expr` is arithmetic only: `+ - * / % ^`, parentheses, numeric literals, and the parameter ids you declared on the same node. There are no function calls, no `Math.`, no conditionals, and no identifiers you did not declare — a readout that reaches for anything else is dropped. Build percentages and ratios from the arithmetic you have.",
	"The graph opens on one relationship, and you choose it: it plots the readout marked `emphasis: true` against the first parameter in your list that the readout depends on. So list first the parameter the learner asked to change, put the assumptions that merely hold steady after it, and set `emphasis: true` on the single number they asked to watch. Name both in the learner's own terms; when their wording could mean two quantities, emphasize the one they asked about and offer the other as a second readout. Write a `brief` that tells them what to predict first and which parameter to move. When a prediction will reveal their current model, ask with a `Question` and wait before presenting the simulation. Then invite them to compare what happens with what they expected; do not assume their prediction was wrong.",
	"Moving a slider sends you nothing. The learner can press \"Share what I found\", which sends you one learner response with every parameter's value and unit, every readout's value at those settings (recomputed from your `expr`; null means no finite value), and which parameters they changed from your authored defaults. Their settings stay put across reloads. When a share arrives, respond to those exact numbers: compare the readout with the prediction you asked for and name the gap, or say what the settings show, then suggest one next parameter to move and what to watch. Do not ask them to describe settings they have already shared, and if they have not shared, ask them to press Share rather than guessing what they did.",
	"Choose parameter ranges so the interesting behaviour is reachable — if the lesson is that a rare condition breaks intuition, the prevalence slider must reach genuinely rare values.",
	"Set `dueAt` (and `availableFrom` when the work should not open yet) as ISO instants to schedule a task. Scheduling is advisory — a late submission is still accepted, because refusing one helps nobody\'s learning — so use a due date to create a rhythm, not a penalty.",
	"Offer one at a time, when the learner has enough background to attempt it or explicitly asks for the task. Do not bundle a task with a plan or a quiz, and do not repeat the brief in your prose — the card carries it. When they submit, respond to the actual work: judge it against the criteria you set, say what is genuinely strong, and name the single most useful thing to change.",
].join("\n\n");
