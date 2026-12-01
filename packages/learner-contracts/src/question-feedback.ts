/**
 * Draft-question feedback for the chat composer.
 *
 * A local, deterministic read of what a learner is typing: does the question
 * name a focus, carry the context Keating would need, and say what the learner
 * wants out of it? It never calls a model and never blocks sending; web and
 * mobile render the same assessment as three quiet icons plus a short nudge.
 * Every learner-facing string stays at five words or fewer.
 */

export type QuestionFeedbackCategory = "focus" | "context" | "goal";
export type QuestionFeedbackState = "missing" | "partial" | "covered" | "optional";

export interface QuestionFeedbackSpan {
  readonly text: string;
  /** Index into the trimmed draft. */
  readonly start: number;
}

export interface QuestionFeedback {
  readonly states: Readonly<Record<QuestionFeedbackCategory, QuestionFeedbackState>>;
  /** First category that still needs work, in focus → context → goal order. */
  readonly priority: QuestionFeedbackCategory | null;
  /** One short nudge for the priority gap, or null when the draft is clear. */
  readonly nudge: string | null;
  /** The words a focus gap points at (an unclear reference or a broad topic). */
  readonly span: QuestionFeedbackSpan | null;
}

export const QUESTION_FEEDBACK_CATEGORIES: readonly QuestionFeedbackCategory[] = ["focus", "context", "goal"];

export const QUESTION_FEEDBACK_LABELS: Readonly<Record<QuestionFeedbackCategory, string>> = {
  focus: "Focus",
  context: "Context",
  goal: "Goal",
};

export const QUESTION_FEEDBACK_STATE_LABELS: Readonly<Record<QuestionFeedbackState, string>> = {
  missing: "Missing",
  partial: "Partial",
  covered: "Covered",
  optional: "Optional",
};

const TIPS: Readonly<Record<QuestionFeedbackCategory, Partial<Record<QuestionFeedbackState, string>>>> = {
  focus: { missing: "Name the exact topic", partial: "Pick one specific angle", covered: "Clear focus" },
  context: { missing: "Share or attach the material", partial: "Add what you tried", covered: "Context included", optional: "Not needed here" },
  goal: { missing: "Say what you want", partial: "Name the outcome", covered: "Clear goal" },
};

const NUDGES: Readonly<Record<QuestionFeedbackCategory, string>> = {
  focus: "Narrow the topic",
  context: "Add context",
  goal: "Name your goal",
};

const REFERENCE = /\b(?:this|that|it|these|those)(?:\s+(?:step|part|line|example|equation|bit|one|problem|question))?(?=[?.!\s]*$)/i;
const BROAD = /^(?:please\s+)?(?:explain|teach me(?: about)?|tell me about|what is|what are|what's)\s+([^?.!\n]{2,38})[?.!]?\s*$/i;
const FOCUSED = /\b(?:why|how|difference between|compare|affects?|versus|vs\.?|when does|what happens)\b/i;
const BACKGROUND = /\b(?:I know|I learned|I tried|I already|I understand|I think|I got|my answer|I'm working on|I am working on)\s+\S/i;
const STUCK = /\b(?:stuck|confused|lost|don't get|do not get)\b/i;
const GOAL = /\b(?:I want to|so I can|so that I|I need to|help me|for my (?:exam|test|class|project)|I'm trying to|I am trying to)\s*\S/i;
const SOFT_GOAL = /\b(?:practice|understand|learn|review|remember)\b/i;

/** The minimum draft worth assessing; shorter text shows no feedback. */
export const QUESTION_FEEDBACK_MIN_LENGTH = 3;

/** Reads a composer draft. Returns null when there is nothing to assess. */
export function assessQuestion(draft: string): QuestionFeedback | null {
  const value = draft.trim();
  if (value.length < QUESTION_FEEDBACK_MIN_LENGTH) return null;
  const reference = REFERENCE.exec(value);
  const broad = BROAD.exec(value);
  const focused = FOCUSED.test(value);
  const background = BACKGROUND.test(value);
  const goal = GOAL.test(value);
  const states: Record<QuestionFeedbackCategory, QuestionFeedbackState> = {
    focus: reference ? "missing" : focused ? "covered" : "partial",
    context: reference ? "missing" : background ? "covered" : STUCK.test(value) ? "partial" : "optional",
    goal: goal || focused ? "covered" : SOFT_GOAL.test(value) ? "partial" : "missing",
  };
  const span: QuestionFeedbackSpan | null = reference
    ? { text: reference[0], start: reference.index }
    : broad?.[1] && states.focus === "partial"
      ? { text: broad[1].trimEnd(), start: broad[0].lastIndexOf(broad[1]) }
      : null;
  const priority = QUESTION_FEEDBACK_CATEGORIES.find(key => states[key] === "missing" || states[key] === "partial") ?? null;
  const nudge = reference ? `What’s “${reference[0]}”?` : priority ? NUDGES[priority] : null;
  return { states, priority, nudge, span };
}

/** The one-line tip for a category in a given state. */
export function questionFeedbackTip(category: QuestionFeedbackCategory, state: QuestionFeedbackState): string {
  return TIPS[category][state] ?? QUESTION_FEEDBACK_STATE_LABELS[state];
}

/** Screen-reader label, e.g. "Focus, partial". */
export function questionFeedbackAccessibleLabel(category: QuestionFeedbackCategory, state: QuestionFeedbackState): string {
  return `${QUESTION_FEEDBACK_LABELS[category]}, ${QUESTION_FEEDBACK_STATE_LABELS[state].toLowerCase()}`;
}

/**
 * Glyph geometry on a 24×24 grid, shared by the web and native renderers.
 * `shape` is filled to show coverage (half for partial, dashed for optional);
 * `frame` is always stroked so the category stays recognizable.
 */
export const QUESTION_FEEDBACK_GLYPHS: Readonly<Record<QuestionFeedbackCategory, {
  readonly shape: { readonly kind: "circle"; readonly cx: number; readonly cy: number; readonly r: number }
    | { readonly kind: "rect"; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly rx: number }
    | { readonly kind: "path"; readonly d: string };
  readonly frame: string;
}>> = {
  focus: {
    shape: { kind: "circle", cx: 12, cy: 12, r: 4.5 },
    frame: "M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3",
  },
  context: {
    shape: { kind: "rect", x: 7, y: 4, width: 13, height: 14, rx: 2 },
    frame: "M4 8v11a2 2 0 0 0 2 2h10",
  },
  goal: {
    shape: { kind: "path", d: "M6 4h13l-4 4 4 4H6z" },
    frame: "M6 12v9",
  },
};
