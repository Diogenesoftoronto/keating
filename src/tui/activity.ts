/**
 * What Keating is doing, in words. A phase picks the motion on the composer's
 * frame (see `motion/signal.ts`); the label and note say it in full, so the
 * state is legible without colour, without motion and to a screen reader.
 */

export type ActivityPhase =
  /** Working out what to say. */
  | "thinking"
  /** Looking something up: a file, the project, the learner's history. */
  | "reading"
  /** Making something with a tool. */
  | "tool"
  /** Marking work or checking facts. */
  | "grading"
  /** The answer is arriving. */
  | "speaking"
  /** Nothing moves until the learner acts. */
  | "waiting"
  /** Something failed and can be retried. */
  | "error";

export interface Activity {
  readonly phase: ActivityPhase;
  readonly label: string;
  /** What exactly; left out where there is no room for it. */
  readonly note?: string;
}

/** Notes for the phases that last long enough to be read twice. */
const MUSINGS = {
  thinking: ["turning the question over", "looking for the hinge", "testing the first answer"],
  speaking: ["putting it into words", "laying out the next step", "making the thinking visible"],
} as const;
/** Notes change slowly enough to be read, never at the speed of the motion. */
const MUSING_MS = 4_500;

export const THINKING: Activity = { phase: "thinking", label: "Thinking" };
export const SPEAKING: Activity = { phase: "speaking", label: "Answering" };

/** Shown between sending a question and the tutor's first sign of work on it. */
export const STARTING: Activity = { phase: "thinking", label: "Starting", note: "your question goes first" };
export const NOT_SENT: Activity = { phase: "error", label: "Not sent", note: "your words are back in the composer" };
export const NOT_FINISHED: Activity = { phase: "error", label: "No answer", note: "your words are back in the composer" };

const DOCUMENTS: ReadonlyMap<string, string> = new Map([
  ["quiz", "Quiz ready"],
  ["question", "A question for you"],
  ["question-group", "Questions for you"],
  ["deck", "Cards ready"],
  ["study-plan", "Plan ready"],
  ["goal", "Goal ready"],
  ["task", "Task ready"],
  ["coding-challenge", "Challenge ready"],
  ["language-practice", "Practice ready"],
]);

/** What the learner is being waited for, by the kind of document that just arrived. */
export function waitingActivity(nodeTypes: readonly string[]): Activity {
  const label = nodeTypes.map((type) => DOCUMENTS.get(type)).find((name) => name !== undefined);
  return { phase: "waiting", label: label ?? "Your turn", note: "^U opens it" };
}

/** The note to show `elapsed` milliseconds into the turn. */
export function activityNote({ phase, note }: Activity, elapsed: number): string {
  if (note || (phase !== "thinking" && phase !== "speaking")) return note ?? "";
  const musings = MUSINGS[phase];
  return musings[Math.floor(Math.max(0, elapsed) / MUSING_MS) % musings.length]!;
}

const TOOLS: ReadonlyMap<string, Activity> = new Map<string, Activity>([
  ["read", { phase: "reading", label: "Reading" }],
  ["grep", { phase: "reading", label: "Searching", note: "the project" }],
  ["find", { phase: "reading", label: "Searching", note: "the project" }],
  ["ls", { phase: "reading", label: "Looking through", note: "the project" }],
  ["look_up_code", { phase: "reading", label: "Reading the code" }],
  ["web_search", { phase: "reading", label: "Searching", note: "the web" }],
  ["learner_state", { phase: "reading", label: "Looking up", note: "what is on record about you" }],
  ["timeline", { phase: "reading", label: "Looking up", note: "what is on record about you" }],
  ["due", { phase: "reading", label: "Checking", note: "what is due for review" }],
  ["list_learner_goals", { phase: "reading", label: "Recalling", note: "your goals" }],
  ["outputs", { phase: "reading", label: "Looking through", note: "saved work" }],
  ["trace", { phase: "reading", label: "Looking through", note: "saved work" }],
  ["plan", { phase: "tool", label: "Drafting", note: "a lesson plan" }],
  ["map", { phase: "tool", label: "Drawing", note: "a concept map" }],
  ["animate", { phase: "tool", label: "Sketching", note: "an animation" }],
  ["quiz", { phase: "tool", label: "Writing", note: "a quiz" }],
  ["set_learner_goal", { phase: "tool", label: "Setting down", note: "your goal" }],
  ["update_goal_step", { phase: "tool", label: "Updating", note: "your goal" }],
  ["remember_learner_profile", { phase: "tool", label: "Making a note", note: "of what you told me" }],
  ["note_misconception", { phase: "tool", label: "Making a note", note: "to come back to" }],
  ["consult_tutor", { phase: "tool", label: "Consulting", note: "a second tutor" }],
  ["keating_voice", { phase: "speaking", label: "Speaking", note: "aloud" }],
  ["grade_quiz", { phase: "grading", label: "Marking", note: "your answers" }],
  ["verify", { phase: "grading", label: "Checking", note: "the facts" }],
]);

/** The argument that says what a call is about, when the tool's own words do not. */
function toolSubject(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const value = [record.path, record.query, record.pattern, record.topic].find((candidate) => typeof candidate === "string" && candidate.trim());
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** Describe a tool call by what it is for; an unknown tool goes by its own name. */
export function toolActivity(toolName: string, args?: unknown): Activity {
  const known = TOOLS.get(toolName);
  if (!known) return { phase: "tool", label: "Running", note: toolName };
  const subject = known.note === undefined ? toolSubject(args) : "";
  return subject ? { ...known, note: subject } : known;
}

/** Whole seconds below a minute, then minutes and seconds: long turns stay readable. */
export function formatElapsed(elapsed: number): string {
  const seconds = Math.max(0, Math.floor(elapsed / 1_000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}
