/**
 * The course contract: units, lessons, activities and checkpoints computed from
 * one index. A course is plain JSON and complete in itself, so it can be cached,
 * published with the gallery and checked without the documents it came from.
 */
import type { UiCodeValue } from "../../packages/learner-contracts/src/ui.js";
import type { StoryBasis, StoryChange, StoryPerson } from "./story-types.js";
import type { Citation, CodebaseQuestion, IndexReference, MutationOperator, QuestionCode, QuestionQuote } from "./types.js";

export const COURSE_SCHEMA_VERSION = 1 as const;

export const COURSE_UNIT_KINDS = ["orientation", "path", "part", "tests", "change", "story"] as const;
/**
 * What a unit is for: finding the way around, following one path from start to
 * end, one part that matters, how it is tested, changing it, and the people and
 * reasons behind it. The unit about changing is transfer: its checkpoint asks
 * the learner to plan a change. `buildCourse` makes every kind but `story`,
 * which comes to it as a `PlacedUnit`.
 */
export type CourseUnitKind = typeof COURSE_UNIT_KINDS[number];

export const CODE_ACTIVITY_KINDS = ["read", "question", "trace", "arrange", "wire", "impact", "try", "explain", "cards", "change", "account"] as const;
export type CodeActivityKind = typeof CODE_ACTIVITY_KINDS[number];

interface ActivityBase {
  /** Stable for the same subject across re-indexing, so progress outlives an update. */
  id: string;
}

/** What a statement rests on: lines of code, words someone wrote, or both. */
export interface Grounds {
  citation: Citation | null;
  /** Needed when there are no lines. */
  quote?: QuestionQuote;
}

/** Lines to read, and what to look for in them. */
export interface ReadActivity extends ActivityBase {
  kind: "read";
  /** The tour stop these lines come from; null for lines the tour does not visit. */
  stopId: string | null;
  title: string;
  /** Markdown with code spans only. */
  why: string;
  /** Names of the symbols inside the cited range, lead symbol first. */
  symbols: string[];
  citation: Citation;
}

/** One question from the bank, or one written for the course in the same shape. A `why` question can do without lines of code. */
export interface QuestionActivity extends ActivityBase {
  kind: "question";
  question: CodebaseQuestion;
}

/**
 * Something that happened to the repository, or the people it concerns, to read
 * about. Ask before you tell: a question whose answer stands in these words has
 * to come earlier in the lesson, or in the checkpoint.
 */
export interface AccountActivity extends ActivityBase {
  kind: "account";
  title: string;
  /** What happened and why, in Keating's words. Markdown with code spans only. */
  text: string;
  /** `inferred` is a guess, and a page has to show it as one. */
  basis: StoryBasis;
  /** What people wrote about it, copied exactly; empty only when it is inferred. */
  quotes: QuestionQuote[];
  /** The people it concerns, with what they do here. */
  people?: StoryPerson[];
  /** Lines it led to that are still there. */
  citation: Citation | null;
  /** The commit or pull request to walk through. */
  change: StoryChange | null;
}

/** One function on the way, with the name of what it calls next taken out. */
export interface TraceStep {
  /** The function the learner is standing in. */
  symbol: string;
  /** Its lines, with `GAP` wherever the next name is written. */
  code: QuestionCode;
  /** Line of the call that leads on. */
  line: number;
  choices: Array<{ id: string; label: string }>;
  /** Id of the right choice. */
  answer: string;
  /** Said once the learner has answered. Markdown with code spans only. */
  explanation: string;
  /** The same lines as they are written. */
  citation: Citation;
}

/** Follow a real chain of calls, saying where it goes before the code moves there. */
export interface TraceActivity extends ActivityBase {
  kind: "trace";
  prompt: string;
  steps: TraceStep[];
  /** Where the chain ends. */
  end: { symbol: string; note: string; citation: Citation };
}

/** The statements of one function, out of order. Only functions with one possible order are used. */
export interface ArrangeActivity extends ActivityBase {
  kind: "arrange";
  prompt: string;
  symbol: string;
  language: string | null;
  /** The lines before and after the statements, which stay in place; "" when there are none. */
  head: string;
  tail: string;
  /** Shuffled. A statement can run over several lines and keeps its indentation. */
  blocks: Array<{ id: string; text: string }>;
  /** Block ids in the order they are written. */
  order: string[];
  explanation: string;
  citation: Citation;
}

export interface WireEdge {
  /** Node ids. The first depends on the second. */
  from: string;
  to: string;
  /** The line that connects them. */
  citation: Citation;
}

/** Parts of the repository and the arrows between them, some left for the learner to draw. */
export interface WireActivity extends ActivityBase {
  kind: "wire";
  prompt: string;
  /** `about` says what a part is for, to reason from; "" when nothing in it does. */
  nodes: Array<{ id: string; label: string; path: string; about: string }>;
  given: WireEdge[];
  /** Together with `given`, every arrow there is between these nodes. */
  missing: WireEdge[];
}

/** Which files would a change to one name reach? */
export interface ImpactActivity extends ActivityBase {
  kind: "impact";
  prompt: string;
  symbol: string;
  /** Files to judge. `about` says what one is for, to reason from; `use` is the line that takes the name, null for a file that does not. */
  candidates: Array<{ path: string; about: string; use: Citation | null }>;
  /** How many more files use the name than are listed. */
  others: number;
  hint: string;
  explanation: string;
  /** Where the name is defined. */
  citation: Citation;
}

/** A function without side effects, run in the browser: repair it, then predict what it gives back. */
export interface TryActivity extends ActivityBase {
  kind: "try";
  prompt: string;
  symbol: string;
  language: "javascript" | "typescript";
  /** What the function needs from its file, to run before it; "" when it needs nothing. */
  helpers: string;
  /** The function itself. Expected results come from running it. */
  source: string;
  entrypoint: string;
  cases: Array<{ id: string; args: UiCodeValue[] }>;
  /** Copies of `source` with one mistake each. The reader uses the first that changes a result, so there may be none to use. */
  broken: Array<{ source: string; operator: MutationOperator }>;
  citation: Citation;
}

/** Explain something in your own words, held against points taken from the index or the record. */
export interface ExplainActivity extends ActivityBase {
  kind: "explain";
  prompt: string;
  /** What a full answer covers, each with what it rests on. */
  points: Array<Grounds & { text: string }>;
}

/** Names and what they are for, to keep for spaced review. */
export interface CardsActivity extends ActivityBase {
  kind: "cards";
  title: string;
  cards: Array<Grounds & { id: string; front: string; back: string }>;
}

/** What one real change did, for the learner to predict from its title. */
export interface CourseChange {
  /** The commit it led from and to; `from` is null for a first commit, and where nobody said what came before it. */
  from: string | null;
  to: string;
  title: string;
  /** Files to choose from: those the change touched, and others it might have. `about` says what one is for, "" when nothing in it does. */
  files: Array<{ path: string; about: string; touched: boolean }>;
}

export interface ChangeActivity extends ActivityBase {
  kind: "change";
  /** Null when no change was known: the reader finds a small one in the repository's history. */
  change: CourseChange | null;
}

export type CodeActivity =
  | ReadActivity | QuestionActivity | TraceActivity | ArrangeActivity | WireActivity | ImpactActivity
  | TryActivity | ExplainActivity | CardsActivity | ChangeActivity | AccountActivity;

export const CHECKED_ACTIVITY_KINDS = ["question", "arrange", "wire", "impact"] as const;
/** Activities with one right answer, which are the ones a checkpoint may ask. */
export type CheckedActivity = Extract<CodeActivity, { kind: typeof CHECKED_ACTIVITY_KINDS[number] }>;

/** Something on record about the code of a lesson: a change, and why it was made. A guess has no place here. */
export interface CourseReason {
  /** Which change it was and what it was for, in Keating's words. Markdown with code spans only. */
  text: string;
  basis: Exclude<StoryBasis, "inferred">;
  /** The words it rests on, copied exactly. Never empty. */
  quotes: QuestionQuote[];
  /** The turning point of the story it comes from, for a page that can open it. */
  moment?: string;
}

export interface CourseLesson {
  id: string;
  title: string;
  /** What the learner does here and why, in one or two sentences. */
  aim: string;
  /** Absent when nobody wrote one down. */
  reason?: CourseReason;
  /** A situation the activities share, such as a change to plan. */
  brief?: string;
  minutes: number;
  activities: CodeActivity[];
}

/** One sitting of a checkpoint: at least `SMALLEST_SET` questions, none of which appears in a lesson or in another set. */
export interface CheckpointSet {
  id: string;
  brief?: string;
  activities: CheckedActivity[];
}

export interface CourseUnit {
  id: string;
  kind: CourseUnitKind;
  title: string;
  /** Completes "You will be able to". */
  outcome: string;
  /** Module paths (`ModuleInfo.path`) this unit is about. */
  modules: string[];
  lessons: CourseLesson[];
  /** Tried in order, so a second try asks different questions. Never empty. */
  checkpoint: CheckpointSet[];
  /** Tour stops a film of this unit visits; absent when there are too few to make one. */
  film?: string[];
}

export const UNIT_PLACES = ["after-first", "before-last"] as const;

/** A unit made by something other than `buildCourse`, such as the story of the repository, and where it goes. */
export interface PlacedUnit {
  place: typeof UNIT_PLACES[number];
  /** Complete, with lessons and checkpoints of its own, and ids that no other unit uses. */
  unit: CourseUnit;
}

export interface CodebaseCourse {
  schemaVersion: typeof COURSE_SCHEMA_VERSION;
  repo: IndexReference;
  seed: string;
  title: string;
  /** What someone who finishes can do. */
  promise: string;
  /** Empty when the repository holds too little code to ask about fairly. */
  units: CourseUnit[];
}

/** What stands in code where a name was taken out. */
export const GAP = "______";

/** Fewest questions a checkpoint can decide on. */
export const SMALLEST_SET = 3;

/** How many of a set must be right, without help, to show a unit. */
export const passMark = (asked: number): number => Math.ceil(asked * 0.75);
