/**
 * Learning in a codebase: its course, the checkpoints that decide, and
 * practice. Every question goes through `question-walk.ts`, as those of the
 * tutor do, and is asked on the page, where there is room for the code.
 *
 * What counts as what is settled in `shared/codebase/course-progress.ts`: a
 * lesson is practice, and only a checkpoint passed without help shows a unit.
 */
import {
  gradeChange, isChecked, passMark, type ArrangeActivity, type CardsActivity, type ChangeActivity, type CheckedActivity, type CodeActivity, type CourseLesson, type CourseUnit, type ExplainActivity, type ImpactActivity,
  type ReadActivity, type TraceActivity, type TryActivity, type WireActivity,
} from "../../../../shared/codebase/course.js";
import { answerWords, creditFor, NOT_KNOWN, type Answer } from "../../../../shared/codebase/course-answers.js";
import { askedNow, isRecalled, isRested, lessonsToRevisit, resultOf, withSittingAnswer, withSittingBegun, type Sitting, type UnitStanding } from "../../../../shared/codebase/course-progress.js";
import { capital, inWords, scoreWords, stepKind, unitWords, whenOpens, withoutCodeSpans } from "../../../../shared/codebase/course-words.js";
import { wasHelped } from "../../../../shared/codebase/help.js";
import { composeRound } from "../../../../shared/codebase/practice.js";
import { withStopRead } from "../../../../shared/codebase/progress.js";
import type { Citation, CodebaseQuestion, MutationOperator } from "../../../../shared/codebase/types.js";
import type { EvidenceKind } from "../../../../shared/evidence.js";
import { roundCelebration } from "../../celebration.js";
import type { LineMark, PageBlock } from "../../codebase/blocks.js";
import { isKept, keepCards, keptCards } from "../../codebase/cards.js";
import { accountBlocks, apart, codeBlock, coursePage, GAP, lessonEndPage, lessonIntro, linesAt, listed, placeWords, plural, quoteWords, sentence, stepHead, trail, unitPage, type ShownLines, type StudyPage, type StudyRow } from "../../codebase/pages.js";
import { askQuestion, type QuestionSurface } from "../../question-walk.js";
import type { SacredMenuRow } from "../../sacred-menu.js";
import { countToday } from "../state.js";
import type { StudySession } from "./codebase-session.js";
import type { StudiedCodebase } from "./codebase-study.js";

const words = (text: string, more: Partial<Omit<PageBlock & { kind: "words" }, "kind" | "text">> = {}): PageBlock => ({ kind: "words", text, ...more });
const quiet = (text: string): PageBlock => words(text, { ink: "muted" });

const studiedIn = (session: StudySession): StudiedCodebase => session.studied!;

// --- asking on the page --------------------------------------------------------------------

/** How a question was left: with an answer, without knowing one, or by going somewhere else. */
type Asked<T> = { how: "answered"; answer: T } | { how: "unknown" } | { how: "left"; by: "back" | -1 | 1 };

interface Asking {
  /** Names the question, so that it keeps its place while it is put again. */
  readonly id: string;
  readonly title: string;
  /** Above the question: where the learner is. Made anew where it can change while the question waits. */
  readonly head: readonly PageBlock[] | (() => readonly PageBlock[]);
  /** Under it: the code it is about. */
  readonly code: readonly PageBlock[];
  readonly question: string;
  readonly sides?: StudyPage["sides"];
  readonly hint?: string;
  /** Something may be looked up on the way, which makes the answer one given with help. */
  readonly canLookUp?: boolean;
  onHint?(): void;
}

const UNKNOWN = "\0unknown";
const HINT = "\0hint";
const LOOK = "\0look";
const DONE = "\0done";

/** Puts choices on the page, under what they are about. */
class Board {
  private hinted = false;
  outcome: Asked<never> = { how: "left", by: "back" };

  constructor(private readonly session: StudySession, private readonly asking: Asking) {}

  /** Resolves with the id of a row, or with nothing when the learner did something else, which `outcome` tells. */
  async choose(prompt: string, more: readonly PageBlock[], rows: readonly StudyRow[], last: readonly StudyRow[] = [], undo = false): Promise<string | undefined> {
    const { session, asking } = this;
    while (true) {
      const { hint, canLookUp } = asking;
      const answer = await session.show(() => ({
        id: asking.id, title: asking.title, question: asking.question,
        ...(undo ? { sides: { back: true, ahead: false, undoes: "take it back" } } : asking.sides ? { sides: asking.sides } : {}),
        blocks: apart(typeof asking.head === "function" ? asking.head() : asking.head, [words(prompt, { bold: true }), ...(this.hinted && hint ? [words(`Hint: ${hint}`, { ink: "warning" })] : [])], more, asking.code),
        rows: [
          ...rows, ...last,
          { id: UNKNOWN, label: "I don't know", ink: "muted" },
          ...(hint && !this.hinted ? [{ id: HINT, label: "Give me a hint", ink: "muted", hint: "counts as help" } as const] : []),
          ...(canLookUp ? [{ id: LOOK, label: "Look something up", ink: "muted", hint: "counts as help" } as const] : []),
        ],
      }));
      if (answer.kind === "row") {
        if (answer.id === UNKNOWN) { this.outcome = { how: "unknown" }; return undefined; }
        if (answer.id === HINT) { this.hinted = true; asking.onHint?.(); continue; }
        if (answer.id === LOOK) { await session.find(); continue; }
        return answer.id;
      }
      this.outcome = { how: "left", by: answer.kind === "back" ? "back" : answer.by };
      return undefined;
    }
  }

  /** Marks rows and takes marks back until the learner is done. */
  async chooseSeveral(prompt: string, more: readonly PageBlock[], rows: readonly StudyRow[], done = "Check"): Promise<string[] | undefined> {
    const marked = new Set<string>();
    while (true) {
      const chosen = await this.choose(prompt, more, rows.map((row) => ({ ...row, current: marked.has(row.id) })),
        [{ id: DONE, label: done, ink: "accent", hint: marked.size ? `${marked.size} chosen` : "choose at least one" }]);
      if (chosen === undefined) return undefined;
      if (chosen !== DONE) { if (!marked.delete(chosen)) marked.add(chosen); }
      else if (marked.size) return rows.map(({ id }) => id).filter((id) => marked.has(id));
    }
  }

  /** The same board for the walk through a question of the shared kind. */
  surface(): QuestionSurface {
    const listed = (options: readonly string[]) => options.map((option, at): StudyRow => ({ id: option, lead: `${at + 1}  `, label: withoutCodeSpans(option.replace(/^\w{1,2} · /, "")) }));
    const { dialogs } = this.session.deps;
    return {
      presentSelect: (title, options, message) => this.choose(title, (message ?? "").split("\n").filter(Boolean).map((line, at, all) => words(line, at === all.length - 1 ? {} : { ink: "muted" })), listed(options)),
      presentChoices: (title, options) => this.chooseSeveral(title, [quiet("Choose every one that fits. Choosing it again takes it back.")], listed(options)),
      presentInput: (title, placeholder) => dialogs.presentTextInput(title, undefined, placeholder),
      presentEditor: (title, prefill, message) => dialogs.presentTextInput(title, prefill, undefined, { breaks: "keep", message }),
    };
  }
}

/** Asks anything that has one right answer. */
async function ask(session: StudySession, activity: CheckedActivity, about: Omit<Asking, "code" | "question">): Promise<Asked<Answer>> {
  const board = (code: readonly PageBlock[], question: string) => new Board(session, { ...about, code, question });
  switch (activity.kind) {
    case "question": {
      const { question, code } = activity.question;
      const one = board(code ? [{ kind: "code", path: code.path, startLine: code.startLine, text: code.text, language: code.language }] : [], question.prompt);
      const response = await askQuestion(one.surface(), question, question.prompt);
      return response ? { how: "answered", answer: { kind: "question", response } } : one.outcome;
    }
    case "arrange": return arrange(board([], activity.prompt), activity);
    case "wire": return wire(board([], activity.prompt), activity);
    case "impact": {
      const one = board([], activity.prompt);
      const paths = await one.chooseSeveral(activity.prompt, [quiet("Choose every file a change would reach.")], activity.candidates.map(({ path, about: said }) => ({ id: path, label: path, ...(said ? { detail: withoutCodeSpans(said) } : {}) })));
      return paths ? { how: "answered", answer: { kind: "impact", paths } } : one.outcome;
    }
  }
}

/** The statements of a function, put back one after another. Left takes the last one back. */
async function arrange(board: Board, { prompt, blocks, head, tail, language }: ArrangeActivity): Promise<Asked<Answer>> {
  const order: string[] = [];
  const textOf = (id: string) => blocks.find((block) => block.id === id)!.text;
  while (order.length < blocks.length) {
    const left = blocks.filter(({ id }) => !order.includes(id));
    if (left.length === 1) { order.push(left[0]!.id); break; }
    const so = [head, ...order.map(textOf), "…", tail].filter(Boolean).join("\n");
    const chosen = await board.choose(prompt, [quiet(order.length ? "What comes next?" : "What comes first?"), { kind: "code", startLine: 1, text: so, language }], left.map(({ id, text }): StudyRow => {
      const [first = "", ...rest] = text.replace(/\n$/, "").split("\n").map((line) => line.trim());
      return { id, label: first, ...(rest.length ? { detail: rest.join("  "), hint: `${rest.length + 1} lines` } : {}) };
    }), [], order.length > 0);
    if (chosen !== undefined) { order.push(chosen); continue; }
    if (order.length && board.outcome.how === "left" && board.outcome.by === -1) { order.pop(); continue; }
    return board.outcome;
  }
  return { how: "answered", answer: { kind: "arrange", order } };
}

/** Arrows drawn by naming both ends. Naming the same two again takes the arrow back. */
async function wire(board: Board, { prompt, nodes, given, missing }: WireActivity): Promise<Asked<Answer>> {
  const drawn: Array<{ from: string; to: string }> = [];
  const label = (id: string) => nodes.find((node) => node.id === id)?.label ?? id;
  const arrows = (all: ReadonlyArray<{ from: string; to: string }>, mark: "·" | "+") => all.map(({ from, to }) => words(`\`${label(from)}\` → \`${label(to)}\``, { mark, markInk: mark === "+" ? "accent" : "border" }));
  const list = (some: typeof nodes) => some.map((node, at): StudyRow => ({ id: node.id, lead: `${at + 1}  `, label: node.label, ...(node.about ? { detail: withoutCodeSpans(node.about) } : {}) }));
  while (true) {
    const so = [quiet(given.length || drawn.length ? "Drawn so far:" : "Nothing is drawn yet."), ...arrows(given, "·"), ...arrows(drawn, "+")];
    const count = `${plural(missing.length, "arrow")} missing`;
    const from = await board.choose(prompt, [quiet(`${count}. Which one depends on another?`), ...so], list(nodes), drawn.length ? [{ id: DONE, label: "Check", ink: "accent", hint: `${drawn.length} drawn` }] : []);
    if (from === undefined) return board.outcome;
    if (from === DONE) return { how: "answered", answer: { kind: "wire", arrows: drawn } };
    const to = await board.choose(prompt, [words(`What does \`${label(from)}\` depend on?`), ...so], list(nodes.filter(({ id }) => id !== from)), [], true);
    if (to === undefined) {
      // Going back from the second end is a change of mind about the first.
      if (board.outcome.how === "left" && board.outcome.by !== 1) continue;
      return board.outcome;
    }
    const at = drawn.findIndex((arrow) => arrow.from === from && arrow.to === to);
    if (at >= 0) drawn.splice(at, 1);
    else if (!given.some((arrow) => arrow.from === from && arrow.to === to)) drawn.push({ from, to });
  }
}

// --- what settles it ---------------------------------------------------------------------------

/** The lines behind an answer, each once, with a little around a single line so that it can be read. */
function proof(studied: StudiedCodebase, citations: readonly Citation[], most = 3): { blocks: PageBlock[]; lines: ShownLines[] } {
  const { index, files } = studied.copy;
  const lines: ShownLines[] = [];
  const blocks = citations.filter((one, at) => citations.findIndex((other) => placeWords(other) === placeWords(one)) === at).slice(0, most).flatMap((cited) => {
    const around = cited.endLine - cited.startLine < 2 ? 2 : 0;
    const total = files.get(cited.path)?.split("\n").length ?? 0;
    const shown = linesAt(files, { path: cited.path, startLine: Math.max(1, cited.startLine - around), endLine: Math.min(total, cited.endLine + around) });
    if (!shown) return [quiet(placeWords(cited))];
    lines.push(shown);
    const marks = new Map<number, LineMark>(around ? Array.from({ length: cited.endLine - cited.startLine + 1 }, (_, step) => [cited.startLine + step, "here"] as const) : []);
    return [codeBlock(index, shown, marks)];
  });
  return { blocks: blocks.flatMap((block, at) => (at ? [GAP, block] : [block])), lines };
}

function solution(studied: StudiedCodebase, activity: CheckedActivity, said?: Answer): { blocks: PageBlock[]; lines: ShownLines[] } {
  const right = (text: string) => words(text, { mark: "✓", markInk: "success" });
  switch (activity.kind) {
    case "question": {
      const { question, citations, quotes = [], mutation } = activity.question;
      const { choices = [], correctAnswer, correctAnswers = [], items = [], correctMatches } = question;
      const label = (id: string) => choices.find((choice) => choice.id === id)?.label ?? id;
      const key = mutation ? [] : question.kind === "ordering" ? [right(correctAnswers.join(" → "))] : correctMatches ? items.map((item, at) => {
        const picked = said?.kind === "question" && said.response.type === "rows" ? said.response.rows.find((row) => row.item === item)?.optionId : undefined;
        const isRight = picked === undefined || picked === correctMatches[at];
        return words(`${label(correctMatches[at]!)} · ${item}${isRight ? "" : ` You said ${label(picked!)}.`}`, isRight ? { mark: "✓", markInk: "success" } : { mark: "✗", markInk: "danger" });
      })
        : choices.filter(({ id }) => id === correctAnswer || correctAnswers.includes(id)).map((choice) => right(choice.label));
      const shown = proof(studied, citations);
      return { lines: shown.lines, blocks: apart([...key, ...(question.explanation ? [words(question.explanation)] : [])], quotes.map((quote): PageBlock => ({ kind: "quote", text: quote.text, from: quoteWords(quote) })), shown.blocks) };
    }
    case "arrange": {
      const lines = linesAt(studied.copy.files, activity.citation);
      const { head, tail, order, blocks, language } = activity;
      return { lines: lines ? [lines] : [], blocks: apart([words(activity.explanation)], [lines ? codeBlock(studied.copy.index, lines) : { kind: "code", startLine: 1, language, text: [head, ...order.map((id) => blocks.find((block) => block.id === id)!.text), tail].filter(Boolean).join("\n") }]) };
    }
    case "wire": {
      const label = (id: string) => activity.nodes.find((node) => node.id === id)?.label ?? id;
      const shown = proof(studied, activity.missing.map(({ citation }) => citation));
      return { lines: shown.lines, blocks: apart(activity.missing.map(({ from, to, citation }) => right(`\`${label(from)}\` → \`${label(to)}\` · ${placeWords(citation)}`)), shown.blocks) };
    }
    case "impact": {
      const users = activity.candidates.flatMap(({ path, use }) => (use ? [{ path, use }] : []));
      const shown = proof(studied, [activity.citation, ...users.map(({ use }) => use)], 2);
      return { lines: shown.lines, blocks: apart([...users.map(({ path, use }) => right(`\`${path}\`, line ${use.startLine}`)), words(activity.explanation)], shown.blocks) };
    }
  }
}

const COUNTS: Readonly<Record<EvidenceKind, string>> = {
  exposure: "", assisted: "You had help with this one, so it counts as practice.", independent: "You did this without help.", recall: "You still knew this hours later.", transfer: "You used what you know on something new.",
};

/** What an answer that was at least partly right goes to show. */
const countsWords = (kind: EvidenceKind, credit: number): PageBlock[] => (credit > 0 && COUNTS[kind] ? [quiet(COUNTS[kind])] : []);

const verdictOf = (credit: number, isKnown: boolean): PageBlock => (
  !isKnown ? words("Here is the answer.", { bold: true }) : credit >= 1 ? words("Right.", { mark: "✓", markInk: "success", ink: "success", bold: true })
    : credit > 0 ? words("Partly right.", { mark: "◐", markInk: "warning", ink: "warning", bold: true }) : words("Not quite.", { mark: "✗", markInk: "danger", ink: "danger", bold: true })
);

/** What was answered, where that is not told beside what was right. */
const saidWords = (activity: CheckedActivity, answer: Answer | undefined, credit: number): PageBlock[] => (
  answer && credit < 1 && !(answer.kind === "question" && answer.response.type === "rows") ? [quiet(`You said: ${withoutCodeSpans(answerWords(activity, answer))}`)] : []
);

/** What the tutor is asked when an answer did not come out right. It goes to the composer, to be changed or sent. */
function askTutor(session: StudySession, text: string): void {
  const { view } = session.deps;
  view.composer.value = text;
  view.status.content = `${session.askHint()} · edit it first if you like`;
}

const NEXT = "next";
const AGAIN = "again";
const TUTOR = "tutor";

type Onward = { go: "next" } | { go: "again" } | { go: "side"; by: -1 | 1 } | { go: "back" };

/** The answer, with what settles it, and the ways on from there. */
async function verdict(session: StudySession, page: Pick<StudyPage, "title" | "sides"> & { id: string }, blocks: readonly PageBlock[], lines: readonly ShownLines[], { onward, more = [], tutor }: { onward: string; more?: readonly StudyRow[]; tutor?: string }, act?: (id: string) => Promise<void>): Promise<Onward> {
  while (true) {
    const answer = await session.show(() => ({
      ...page, id: `${page.id}:settled`, explains: true, blocks, ...(lines.length ? { lines } : {}),
      rows: [{ id: NEXT, label: onward }, ...more, ...(tutor ? [{ id: TUTOR, label: "Ask the tutor about it" }] : []), { id: AGAIN, label: "Do it again" }],
    }));
    if (answer.kind === "back") return { go: "back" };
    if (answer.kind === "side") return { go: "side", by: answer.by };
    if (answer.id === NEXT) return { go: "next" };
    if (answer.id === AGAIN) return { go: "again" };
    if (answer.id === TUTOR && tutor) askTutor(session, tutor);
    else await act?.(answer.id);
  }
}

// --- the course -----------------------------------------------------------------------------------

export async function studyCourse(session: StudySession, goesOn: boolean): Promise<void> {
  const studied = studiedIn(session);
  if (goesOn) await onwards(session);
  while (true) {
    const answer = await session.show(() => coursePage(studied.course!, studied.progress.course, studied.standing!, session.now()));
    if (answer.kind !== "row") return;
    if (answer.id === "next") await onwards(session);
    else await studyUnit(session, answer.id);
  }
}

/** Whatever comes next, one after another, until the learner stops. */
async function onwards(session: StudySession): Promise<void> {
  const studied = studiedIn(session);
  while (true) {
    const { next } = studied.standing!;
    if (next.kind === "finished" || next.kind === "wait") return;
    const went = next.kind === "check" ? await checkpoint(session, next.unit.id) : await studyLesson(session, next.unit.id, next.lesson.id, next.step);
    if (went !== "onward") return;
  }
}

const unitIn = (studied: StudiedCodebase, id: string): UnitStanding | undefined => studied.standing?.units.find(({ unit }) => unit.id === id);

async function studyUnit(session: StudySession, id: string): Promise<void> {
  const studied = studiedIn(session);
  while (true) {
    if (!unitIn(studied, id)) return;
    const answer = await session.show(() => unitPage(unitIn(studied, id)!, session.now()));
    if (answer.kind !== "row") return;
    const standing = unitIn(studied, id)!;
    if (answer.id === "check") await checkpoint(session, id);
    else if (answer.id === "latest") await showSitting(session, standing.unit, standing.latest!, {});
    else if (await studyLesson(session, id, answer.id) === "onward") await onwards(session);
  }
}

/** Resolves with "onward" when the learner went on from its end. */
async function studyLesson(session: StudySession, unitId: string, lessonId: string, from?: string): Promise<"onward" | "back"> {
  const studied = studiedIn(session);
  /** Its story can add to the course while a lesson is open, so both are looked up each time. */
  const now = () => { const standing = unitIn(studied, unitId); const one = standing?.lessons.find(({ lesson }) => lesson.id === lessonId); return standing && one ? { unit: standing.unit, lesson: one.lesson, standing, next: one.next } : null; };
  let here = now();
  if (!here) return "back";
  let at = Math.max(0, here.lesson.activities.findIndex(({ id }) => id === (from ?? here!.next)));
  const credits: number[] = [];
  const done = async () => { await studied.report(credits.splice(0)); countsToday(session); };
  try {
    while (true) {
      here = now();
      if (!here) return "back";
      const { unit, lesson } = here;
      const activity = lesson.activities[at];
      if (activity) {
        studied.at(lesson.id, activity.id);
        const went = await studyStep(session, { unit, lesson, activity, isFirst: at === 0, heard: (credit) => credits.push(credit) });
        if (went.go === "back") return "back";
        at = Math.max(0, at + (went.go === "side" ? went.by : went.go === "next" ? 1 : 0));
        continue;
      }
      await done();
      // One with a step left out is behind the learner. One never opened is not.
      const { lessons } = here.standing;
      const left = lessons.slice(lessons.findIndex((one) => one.lesson.id === lessonId) + 1).find((one) => !one.isDone) ?? lessons.find((one) => one.done === 0 && one.lesson.id !== lessonId);
      const { next } = studied.standing!;
      const onward = left ? { label: "The next lesson", detail: withoutCodeSpans(left.lesson.title) }
        : here.standing.shownAt === undefined ? { label: "Go to the checkpoint", detail: "what you can do without the lessons" }
        : next.kind === "finished" || next.kind === "wait" ? { label: "Back to the course", detail: "" } : { label: "Go on with the course", detail: withoutCodeSpans(next.unit.title) };
      const answer = await session.show(() => ({ ...lessonEndPage(lesson, studied.record, onward), sides: { back: true, ahead: false } }));
      if (answer.kind === "back") return "back";
      if (answer.kind === "side") at = lesson.activities.length - 1;
      else if (answer.id === "onward") return left ? await studyLesson(session, unitId, left.lesson.id) : here.standing.shownAt === undefined ? await checkpoint(session, unitId) : "onward";
      else at = Math.max(0, lesson.activities.findIndex(({ id }) => id === answer.id));
    }
  } finally { if (credits.length) await done(); }
}

function countsToday({ deps: { state, view } }: StudySession): void {
  const earned = countToday(state);
  if (earned) view.celebrate(earned);
}

interface StepOf<Activity extends CodeActivity = CodeActivity> {
  readonly unit: CourseUnit;
  readonly lesson: CourseLesson;
  readonly activity: Activity;
  readonly isFirst: boolean;
  /** An answer given without help, for the learner's record. */
  heard(credit: number): void;
}

async function studyStep(session: StudySession, step: StepOf): Promise<Onward> {
  const { activity } = step;
  studiedIn(session).asks(activity.id);
  while (true) {
    const went = await doStep(session, step);
    if (went.go !== "again") return went;
    // The answer was on the screen a moment ago.
    studiedIn(session).asks(activity.id);
    studiedIn(session).help.reveal(activity.id);
  }
}

function doStep(session: StudySession, step: StepOf): Promise<Onward> {
  const { activity } = step;
  if (isChecked(activity)) return checkedStep(session, { ...step, activity });
  switch (activity.kind) {
    case "read": return readStep(session, { ...step, activity });
    case "account": return showOnly(session, step, accountBlocks(activity), activity.citation ? [activity.citation] : []);
    case "trace": return traceStep(session, { ...step, activity });
    case "try": return tryStep(session, { ...step, activity });
    case "explain": return explainStep(session, { ...step, activity });
    case "cards": return cardsStep(session, { ...step, activity });
    case "change": return changeStep(session, { ...step, activity });
    default: return Promise.resolve({ go: "next" });
  }
}

const isLast = ({ lesson, activity }: StepOf) => lesson.activities.at(-1) === activity;
const onwardLabel = (step: StepOf) => (isLast(step) ? "Finish the lesson" : "Next step");
const sidesOf = ({ lesson, activity }: StepOf) => ({ back: lesson.activities[0] !== activity, ahead: true });
const headOf = (session: StudySession, { lesson, activity, isFirst }: StepOf): PageBlock[] => {
  const head = stepHead(lesson, activity, studiedIn(session).record);
  return isFirst ? [...head, GAP, ...lessonIntro(lesson)] : lesson.brief ? [...head, words(lesson.brief)] : head;
};
const pageOf = (step: StepOf) => ({ id: `step:${step.activity.id}`, title: withoutCodeSpans(step.lesson.title), sides: sidesOf(step) });

/** Something to read and nothing to answer. */
async function showOnly(session: StudySession, step: StepOf, blocks: readonly PageBlock[], cited: readonly Citation[]): Promise<Onward> {
  const studied = studiedIn(session);
  const shown = proof(studied, cited);
  const answer = await session.show(() => ({ ...pageOf(step), explains: true, lines: shown.lines, blocks: apart(headOf(session, step), blocks, shown.blocks), rows: [{ id: NEXT, label: onwardLabel(step) }] }));
  if (answer.kind === "back") return { go: "back" };
  if (answer.kind === "side" && answer.by < 0) return { go: "side", by: -1 };
  studied.settle(step.unit, step.activity.id, { kind: "exposure" });
  return { go: "next" };
}

async function readStep(session: StudySession, step: StepOf<ReadActivity>): Promise<Onward> {
  const { title, why, citation, stopId } = step.activity;
  const studied = studiedIn(session);
  const changed = stopId !== null && studied.progress.changed.includes(stopId);
  const went = await showOnly(session, step, [words(title, { bold: true }), words(why), ...(changed ? [quiet("This code has changed since you read it.")] : [])], [citation]);
  if (went.go === "next" && stopId) studied.change((progress) => withStopRead(progress, stopId, session.now()));
  return went;
}

/** What was done before, when it was done a while ago or a moment ago. */
function beforeWords(studied: StudiedCodebase, id: string, now: number): PageBlock[] {
  const before = studied.record.activities[id];
  return before && isRested(before, now) ? [quiet("You did this some hours ago. Doing it again shows what stayed.")] : [];
}

async function checkedStep(session: StudySession, step: StepOf<CheckedActivity>): Promise<Onward> {
  const studied = studiedIn(session);
  const { unit, activity } = step;
  const { id } = activity;
  const hint = activity.kind === "question" ? activity.question.question.hint : activity.kind === "impact" ? activity.hint : undefined;
  const asked = await ask(session, activity, { ...pageOf(step), head: [...headOf(session, step), ...beforeWords(studied, id, session.now())], canLookUp: true, ...(hint ? { hint, onHint: () => studied.help.hint(id) } : {}) });
  if (asked.how === "left") return asked.by === "back" ? { go: "back" } : { go: "side", by: asked.by };
  const answer = asked.how === "answered" ? asked.answer : undefined;
  const credit = answer ? creditFor(activity, answer) : 0;
  const counts = studied.settle(unit, id, { credit });
  if (activity.kind === "question") studied.answered(activity.question, credit, counts === "assisted");
  if (counts !== "assisted") step.heard(credit);
  const shown = solution(studied, activity, answer);
  return verdict(session, pageOf(step), apart(
    stepHead(step.lesson, activity, studied.record),
    [words(promptWords(activity)), ...saidWords(activity, answer, credit)],
    [verdictOf(credit, answer !== undefined), ...countsWords(counts, credit)], shown.blocks,
  ), shown.lines, { onward: onwardLabel(step), ...(credit < 1 ? { tutor: `I was asked: “${withoutCodeSpans(promptWords(activity))}” ${answer ? "I did not get all of it." : "I did not know."} Help me see it from the code, one step at a time.` } : {}) });
}

const promptWords = (activity: CheckedActivity) => (activity.kind === "question" ? activity.question.question.prompt : activity.prompt);

/** A real chain of calls: the learner says where it goes, and only then does the code move there. */
async function traceStep(session: StudySession, step: StepOf<TraceActivity>): Promise<Onward> {
  const studied = studiedIn(session);
  const { unit, activity } = step;
  const { steps, end, prompt, id } = activity;
  const answers: Array<string | null> = [];
  const path = (reached: number, finished = false) => words([...steps.slice(0, reached + 1).map(({ symbol }) => `\`${symbol}\``), finished ? `\`${end.symbol}\`` : "?"].join(" → "));
  for (const [at, one] of steps.entries()) {
    const board = new Board(session, {
      ...pageOf(step), id: `step:${id}:${at}`, question: `What does ${one.symbol} call next?`, canLookUp: true,
      head: at === 0 ? [...headOf(session, step), ...beforeWords(studied, id, session.now()), GAP, words(prompt)] : stepHead(step.lesson, activity, studied.record),
      code: [{ kind: "code", path: one.code.path, startLine: one.code.startLine, text: one.code.text, language: one.code.language, marks: new Map([[one.line, "here"]]) }],
    });
    const chosen = await board.choose(`What does \`${one.symbol}\` call next, where the name is missing?`, [path(at)], one.choices.map((choice, place) => ({ id: choice.id, lead: `${place + 1}  `, label: withoutCodeSpans(choice.label) })));
    if (chosen === undefined && board.outcome.how === "left") return board.outcome.by === "back" ? { go: "back" } : { go: "side", by: board.outcome.by };
    answers.push(chosen ?? null);
    const right = chosen === one.answer;
    const isEnd = at === steps.length - 1;
    // The last answer completes the chain, so it is written down even if the learner leaves before reading how it ends.
    if (isEnd) {
      const credit = answers.filter((answer, position) => answer === steps[position]!.answer).length / steps.length;
      if (studied.settle(unit, id, { credit }) !== "assisted") step.heard(credit);
      break;
    }
    const lines = linesAt(studied.copy.files, one.citation);
    const told = await session.show(() => ({
      ...pageOf(step), id: `step:${id}:${at}:told`, ...(lines ? { lines: [lines] } : {}),
      blocks: apart(stepHead(step.lesson, activity, studied.record), [verdictOf(right ? 1 : 0, chosen !== undefined), words(one.explanation), path(at + 1)], lines ? [codeBlock(studied.copy.index, lines, new Map([[one.line, "here"]]))] : []),
      rows: [{ id: NEXT, label: "Go there", detail: steps[at + 1]!.symbol }],
    }));
    if (told.kind === "back") return { go: "back" };
    if (told.kind === "side" && told.by < 0) return { go: "side", by: -1 };
  }
  const { credit = 0, kind } = studied.record.activities[id]!;
  const lines = linesAt(studied.copy.files, end.citation);
  return verdict(session, pageOf(step), apart(
    stepHead(step.lesson, activity, studied.record),
    [verdictOf(credit, answers.some((answer) => answer !== null)), ...countsWords(kind, credit), path(steps.length - 1, true)],
    steps.map((one, at) => words(one.explanation, answers[at] === one.answer ? { mark: "✓", markInk: "success" } : { mark: "✗", markInk: "danger" })),
    [words(end.note)], lines ? [codeBlock(studied.copy.index, lines)] : [],
  ), lines ? [lines] : [], { onward: onwardLabel(step), ...(credit < 1 ? { tutor: `I followed the calls from ${steps[0]!.symbol} to ${end.symbol} and lost my way. Take me through it, one call at a time.` } : {}) });
}

const MISTAKES: Readonly<Record<MutationOperator, string>> = {
  "flipped-comparison": "A comparison points the wrong way.", "off-by-one": "A number is off by one.", "swapped-arguments": "Two arguments have changed places.", "negated-condition": "A condition says the opposite of what it should.", "wrong-constant": "A fixed value is not the one it should be.",
};
const NOT_RUN = "Keating does not run other people's code in a terminal, so you repair this one by reading. In the web app you can run it as well.";

/** A copy of a function with one mistake in it. The browser runs it; here the learner finds the line by reading. */
async function tryStep(session: StudySession, step: StepOf<TryActivity>): Promise<Onward> {
  const studied = studiedIn(session);
  const { unit, activity } = step;
  const { id, source, broken: [broken], citation, language, symbol } = activity;
  const [was, is] = [source.split("\n"), broken?.source.split("\n") ?? []];
  const wrong = is.findIndex((line, at) => line !== was[at]);
  if (!broken || wrong < 0 || is.length !== was.length) return showOnly(session, step, [words(`Read \`${symbol}\`, and say to yourself what it gives back.`), quiet("In the web app you can run it and check.")], [citation]);
  const first = citation.startLine;
  const code = { kind: "code", startLine: first, text: broken.source, language } as const;
  const board = new Board(session, {
    ...pageOf(step), head: [...headOf(session, step), ...beforeWords(studied, id, session.now()), GAP, quiet(NOT_RUN)], code: [code], question: `Which line of this copy of ${symbol} is wrong?`, canLookUp: true,
    hint: MISTAKES[broken.operator], onHint: () => studied.help.hint(id),
  });
  const chosen = await board.choose(`This copy of \`${symbol}\` has one small mistake in it. Which line is wrong?`, [], is.flatMap((line, at): StudyRow[] => (line.trim().length > 1 ? [{ id: String(at), label: line.trim(), hint: String(first + at) }] : [])));
  if (chosen === undefined && board.outcome.how === "left") return board.outcome.by === "back" ? { go: "back" } : { go: "side", by: board.outcome.by };
  const credit = Number(chosen ?? -1) === wrong ? 1 : 0;
  const counts = studied.settle(unit, id, { credit });
  if (counts !== "assisted") step.heard(credit);
  const lines = linesAt(studied.copy.files, citation);
  return verdict(session, pageOf(step), apart(
    stepHead(step.lesson, activity, studied.record),
    [verdictOf(credit, chosen !== undefined), words(`Line ${first + wrong}. ${MISTAKES[broken.operator]}`), ...countsWords(counts, credit)],
    [{ kind: "diff", path: citation.path, language, before: { text: broken.source, startLine: first }, after: { text: source, startLine: first } }],
  ), lines ? [lines] : [], { onward: onwardLabel(step), ...(credit < 1 ? { tutor: `I looked for a mistake in a copy of ${symbol} and did not find it. Take one call through the real one with me, line by line.` } : {}) });
}

/** Saying it back. The learner holds it against the points, and their own opinion of it proves nothing, so it counts as help at most. */
async function explainStep(session: StudySession, step: StepOf<ExplainActivity>): Promise<Onward> {
  const studied = studiedIn(session);
  const { unit, activity } = step;
  const { id, prompt, points } = activity;
  // What was written is there again after a look at something else.
  let said = studied.drafts.get(id) ?? "";
  while (true) {
    const answer = await session.show(() => ({
      ...pageOf(step), ...(said ? { id: `step:${id}:said` } : {}), question: prompt, blocks: apart([...headOf(session, step), ...beforeWords(studied, id, session.now())], [words(prompt, { bold: true }), quiet("Say it as you would to a colleague. Names are enough, exact wording is not needed.")], said ? [{ kind: "quote", text: said, from: "you, so far" }] : []),
      rows: [{ id: "write", label: said ? "Go on writing" : "Write it" }, ...(said ? [{ id: "compare", label: "Compare it with the code" }] : []), { id: "unknown", label: "I can't say it yet", ink: "muted" }],
      ...(said ? { selected: "compare" } : {}),
    }));
    if (answer.kind === "back") return { go: "back" };
    if (answer.kind === "side") return { go: "side", by: answer.by };
    if (answer.id === "write") {
      const written = await session.deps.dialogs.presentTextInput(`In your own words\n${withoutCodeSpans(prompt)}`, said || undefined, "Write it here…", { breaks: "keep" });
      if (written?.trim()) studied.drafts.set(id, said = written.trim());
      continue;
    }
    if (answer.id === "unknown") said = "";
    break;
  }
  const shown = proof(studied, points.flatMap(({ citation }) => citation ?? []), 2);
  const covered = new Set<number>();
  while (true) {
    const answer = await session.show(() => ({
      ...pageOf(step), id: `step:${id}:points`, explains: true, lines: shown.lines,
      blocks: apart(stepHead(step.lesson, activity, studied.record), said ? [{ kind: "quote", text: said, from: "you" }] : [],
        [words(said ? "What a full answer says. Mark what yours said too." : "What a full answer says.", { bold: true }), ...points.flatMap(({ text, citation, quote }) => [words(`${text}${citation ? ` · ${placeWords(citation)}` : ""}`, { mark: "·", markInk: "border" }), ...(quote ? [{ kind: "quote", text: quote.text, from: quoteWords(quote) } as const] : [])])], shown.blocks),
      rows: [...(said ? points.map(({ text }, at): StudyRow => ({ id: String(at), lead: `${at + 1}  `, label: withoutCodeSpans(text), current: covered.has(at) })) : []), { id: NEXT, label: onwardLabel(step), ink: "accent", ...(said ? { hint: `${covered.size} of ${points.length} said` } : {}) }],
    }));
    if (answer.kind === "back") return { go: "back" };
    if (answer.kind === "side" && answer.by < 0) return { go: "side", by: -1 };
    if (answer.kind === "row" && answer.id !== NEXT) { const at = Number(answer.id); if (!covered.delete(at)) covered.add(at); continue; }
    studied.settle(unit, id, { credit: covered.size / points.length, kind: "assisted" });
    studied.drafts.delete(id);
    return { go: "next" };
  }
}

/** Names said aloud, then turned over, and kept for review when the learner wants them. */
async function cardsStep(session: StudySession, step: StepOf<CardsActivity>): Promise<Onward> {
  const studied = studiedIn(session);
  const { unit, activity } = step;
  const { cwd, view } = session.deps;
  const { repo } = studied.copy.index;
  const { cards, title, id } = activity;
  for (const [at, card] of cards.entries()) {
    const place = quiet(`Card ${at + 1} of ${cards.length} · ${withoutCodeSpans(title)}`);
    const front = words(card.front, { bold: true });
    const asked = await session.show(() => ({ ...pageOf(step), id: `step:${id}:${at}`, question: withoutCodeSpans(card.front), blocks: apart(at === 0 ? headOf(session, step) : stepHead(step.lesson, activity, studied.record), [place, front, quiet("Say what it is for, then turn it over.")]), rows: [{ id: "turn", label: "Turn it over" }, { id: "skip", label: "Leave the cards", ink: "muted" }] }));
    if (asked.kind === "back") return { go: "back" };
    if (asked.kind === "side") return { go: "side", by: asked.by };
    if (asked.id === "skip") break;
    const shown = card.citation ? proof(studied, [card.citation]) : { blocks: [], lines: [] };
    const turned = await session.show(() => ({
      ...pageOf(step), id: `step:${id}:${at}:back`, explains: true, lines: shown.lines,
      blocks: apart(stepHead(step.lesson, activity, studied.record), [place, front, words(card.back)], card.quote ? [{ kind: "quote", text: card.quote.text, from: quoteWords(card.quote) }] : [], shown.blocks),
      rows: [{ id: NEXT, label: at + 1 < cards.length ? "The next card" : "That was the last" }],
    }));
    if (turned.kind === "back") return { go: "back" };
    if (turned.kind === "side" && turned.by < 0) return { go: "side", by: -1 };
  }
  const isHeld = isKept(await keptCards(cwd, repo).catch(() => new Set<string>()), cards);
  const answer = await session.show(() => ({
    ...pageOf(step), id: `step:${id}:keep`,
    blocks: apart(stepHead(step.lesson, activity, studied.record), [words(isHeld ? "These are kept with your cards and come back when they are due." : "Keep these names, and Review brings them back when you are about to forget them.")], cards.map((card) => words(`${card.front} · ${withoutCodeSpans(card.back)}`, { mark: "·", markInk: "border" }))),
    rows: isHeld ? [{ id: NEXT, label: onwardLabel(step) }] : [{ id: "keep", label: "Keep them for review", hint: plural(cards.length, "card") }, { id: NEXT, label: "Go on without them" }],
  }));
  if (answer.kind === "back") return { go: "back" };
  if (answer.kind === "side" && answer.by < 0) return { go: "side", by: -1 };
  if (answer.kind === "row" && answer.id === "keep") {
    try { await keepCards(cwd, repo, cards, session.now()); view.status.content = `${plural(cards.length, "card")} kept for review`; }
    catch { view.status.content = "The cards could not be saved. You can go on without them."; }
  }
  studied.settle(unit, id, { kind: "exposure" });
  return { go: "next" };
}

/** Something that really happened to this code, predicted from its title. */
async function changeStep(session: StudySession, step: StepOf<ChangeActivity>): Promise<Onward> {
  const studied = studiedIn(session);
  const { unit, activity: { change, id } } = step;
  if (!change) return showOnly(session, step, [words("None of the latest changes is small enough to work out from its title."), quiet(studied.trouble ?? "The rest of this unit does not need one.")], []);
  const prompt = "This change really happened here. From its title alone, which of these files did it touch?";
  const board = new Board(session, { ...pageOf(step), head: [...headOf(session, step), ...beforeWords(studied, id, session.now())], code: [], question: `${prompt} ${change.title}` });
  const paths = await board.chooseSeveral(prompt, [{ kind: "quote", text: change.title, from: `commit ${change.to.slice(0, 7)}` }], change.files.map(({ path, about }) => ({ id: path, label: path, ...(about ? { detail: withoutCodeSpans(about) } : {}) })), "Compare with what happened");
  if (!paths && board.outcome.how === "left") return board.outcome.by === "back" ? { go: "back" } : { go: "side", by: board.outcome.by };
  const credit = gradeChange(change, paths ?? []);
  const counts = studied.settle(unit, id, { credit });
  if (counts !== "assisted") step.heard(credit);
  const picked = new Set(paths);
  return verdict(session, pageOf(step), apart(
    stepHead(step.lesson, step.activity, studied.record),
    [{ kind: "quote", text: change.title, from: `commit ${change.to.slice(0, 7)}` }],
    [verdictOf(credit, paths !== undefined), ...countsWords(counts, credit)],
    change.files.filter(({ path, touched }) => touched || picked.has(path)).map(({ path, about, touched }) => words(`\`${path}\`${touched ? picked.has(path) ? "" : "  You left this one out." : "  You chose this one, and it was not touched."}${about ? `  ${about}` : ""}`, touched && picked.has(path) ? { mark: "✓", markInk: "success" } : { mark: "✗", markInk: "danger" })),
  ), [], { onward: onwardLabel(step), more: [{ id: "walk", label: "Walk through this change", detail: "step by step, with the code before and after" }] }, async () => { await session.change([change.to]); });
}

// --- checkpoints -----------------------------------------------------------------------------------

type Said = Record<string, string>;

/** The questions that decide whether a unit has been shown: one at a time, forward only, and nothing said about an answer until the last. */
async function checkpoint(session: StudySession, unitId: string): Promise<"onward" | "back"> {
  const studied = studiedIn(session);
  const standing = () => unitIn(studied, unitId);
  const said: Said = {};
  if (!standing()?.open) {
    const before = standing();
    if (!before) return "back";
    const { unit, next } = before;
    const count = next.set.activities.length;
    const isOpen = next.from <= session.now();
    const answer = await session.show(() => ({
      id: `check:${unitId}`, title: next.purpose === "recall" ? "What stayed?" : "Checkpoint",
      blocks: apart(
        [words(next.purpose === "recall" ? "Is it still there?" : "Can you do it without the lessons?", { bold: true }), words(`You will be asked to ${sentence(unit.outcome)}`)],
        isOpen ? [words(`${capital(inWords(count))} questions, and ${inWords(passMark(count))} right show ${next.purpose === "recall" ? "that it stayed" : "the unit"}. You hear how it went after the last one.`), quiet("Looking at the code or asking the tutor on the way turns it into practice. There is always another one.")]
          : [words(`The next one opens ${whenOpens(next.from, session.now())}, so that it asks what you know and not what you just saw.`)],
      ),
      rows: isOpen ? [{ id: "begin", label: next.purpose === "recall" ? "Answer from memory" : "Begin", hint: plural(count, "question") }, { id: "later", label: "Not now" }] : [{ id: "later", label: "Back" }],
    }));
    if (answer.kind !== "row" || answer.id !== "begin") return "back";
    studied.changeCourse((record) => withSittingBegun(record, unit, next.set, next.purpose, session.now()));
  }
  while (true) {
    const now = standing();
    const asked = now && askedNow(now);
    if (!now?.open || !asked) return "back";
    const { unit, open } = now;
    const { set, position } = asked;
    const activity = set.activities[position]!;
    studied.asks(activity.id);
    const answer = await ask(session, activity, {
      id: `check:${activity.id}`, title: `${open.purpose === "recall" ? "From memory" : "Checkpoint"}: ${withoutCodeSpans(unit.title)}`,
      head: () => [
        trail(set.activities.map((one) => (open.credits[one.id] === undefined ? null : "done")), position), quiet(`Question ${position + 1} of ${set.activities.length}`),
        ...(standing()?.open?.helped ? [words("You looked something up, so this one is practice now. Finish it to see what to work on.", { ink: "warning" })] : []), ...(set.brief ? [words(set.brief)] : []),
      ],
    });
    // What was answered is kept, and the unit offers to go on from here.
    if (answer.how === "left") return "back";
    const given = answer.how === "answered" ? answer.answer : undefined;
    const credit = given ? creditFor(activity, given) : 0;
    said[activity.id] = given ? answerWords(activity, given) : NOT_KNOWN;
    const helped = standing()!.open!.helped === true;
    if (activity.kind === "question") studied.answered(activity.question, credit, helped);
    studied.help.settle(activity.id);
    studied.changeCourse((record) => withSittingAnswer(record, unit, activity.id, credit, session.now()));
    if (standing()?.open) continue;
    const ended = standing()!.latest!;
    if (!ended.helped) await studied.report(Object.values(ended.credits));
    const { passed } = resultOf(ended);
    const earned = passed ? roundCelebration(ended.purpose === "recall" ? "It stayed" : "Unit shown", Object.values(ended.credits).map((one) => one >= 1)) : null;
    if (earned) session.deps.view.celebrate(studied.standing!.isFinished ? { ...earned, label: "The whole course shown", finale: true } : earned);
    countToday(session.deps.state);
    return showSitting(session, unit, ended, said);
  }
}

/** How a checkpoint went, and every answer with the lines that settle it. */
async function showSitting(session: StudySession, unit: CourseUnit, sitting: Sitting, said: Said): Promise<"onward" | "back"> {
  const studied = studiedIn(session);
  const set = unit.checkpoint.find((one) => one.id === sitting.set);
  const { needed, passed } = resultOf(sitting);
  const score = scoreWords(sitting.credits);
  const asked = set?.activities.filter(({ id }) => Object.hasOwn(sitting.credits, id)) ?? [];
  const now = unitIn(studied, unit.id)!;
  const opens = now.next.from <= session.now() ? "The next one asks different questions." : `The next one opens ${whenOpens(now.next.from, session.now())}.`;
  const [title, text] = sitting.helped ? [`Practice: ${score}`, `You looked something up on the way, so this shows nothing yet. It does tell you what to work on. ${opens}`]
    : !passed ? [`${score}, and it takes ${needed}`, `This unit is not shown yet, and nothing is lost: every question below comes with the lines that settle it. ${opens}`]
    : sitting.purpose === "recall" ? [`Still there: ${score}`, "You answered this from memory, hours after showing it."]
    : [`Shown: ${score}`, isRecalled(unit) ? "You answered these without help, and you had not seen them before. In some hours Keating asks again, to see what stays." : "You worked out what a change needs, without help, in code nobody walked you through."];
  const revisit = passed ? [] : lessonsToRevisit(unit, sitting);
  while (true) {
    const answer = await session.show(() => ({
      id: `sitting:${sitting.set}:${sitting.at}`, title: "How it went",
      blocks: apart([trail(asked.map(({ id }) => (sitting.credits[id]! >= 1 ? "right" : "wrong")), null), words(title, { bold: true, ink: passed ? "success" : "text" })], [words(text)], [quiet(sentence(unitWords(now, session.now())))]),
      rows: [
        ...revisit.map((lesson): StudyRow => ({ id: `lesson:${lesson.id}`, group: "Again", label: withoutCodeSpans(lesson.title), detail: "this lesson opens the code you missed" })),
        ...asked.map((activity, at): StudyRow => ({ id: activity.id, group: "Answers", label: `${at + 1}. ${withoutCodeSpans(promptWords(activity))}`, hint: sitting.credits[activity.id]! >= 1 ? "right" : sitting.credits[activity.id]! > 0 ? "partly" : "missed", ...(sitting.credits[activity.id]! < 1 ? { hintInk: "warning" as const } : {}) })),
        { id: "onward", group: "Next", label: passed ? "Go on with the course" : "Back to the unit" },
      ],
      ...(passed ? { selected: "onward" } : {}),
    }));
    if (answer.kind !== "row") return "back";
    if (answer.id === "onward") return passed ? "onward" : "back";
    if (answer.id.startsWith("lesson:")) { await studyLesson(session, unit.id, answer.id.slice("lesson:".length)); continue; }
    const activity = asked.find(({ id }) => id === answer.id)!;
    const shown = solution(studied, activity);
    const credit = sitting.credits[activity.id]!;
    await session.show(() => ({
      id: `solution:${activity.id}`, title: "The answer", explains: true, lines: shown.lines,
      blocks: apart([words(promptWords(activity), { bold: true }), ...(said[activity.id] && credit < 1 ? [quiet(`You said: ${withoutCodeSpans(said[activity.id]!)}`)] : [])], [verdictOf(credit, said[activity.id] !== NOT_KNOWN)], shown.blocks), rows: [{ id: "back", label: "Back" }],
    }));
  }
}

// --- practice -----------------------------------------------------------------------------------------

export async function studyPractice(session: StudySession): Promise<void> {
  const studied = studiedIn(session);
  while (true) {
    const round = composeRound(studied.bank!, studied.progress, { now: session.now() });
    if (!round.length) return session.tell("Practice", [words("There are no questions left to ask here just now.")]);
    if (await studyQuestions(session, round, "Practice") !== "again") return;
  }
}

/** Some questions one after another, each settled at once by the lines behind it. */
export async function studyQuestions(session: StudySession, questions: readonly CodebaseQuestion[], title: string): Promise<"again" | "done"> {
  const studied = studiedIn(session);
  const { view } = session.deps;
  const results: Array<{ question: CodebaseQuestion; credit: number; helped: boolean }> = [];
  const report = async () => {
    const alone = results.filter(({ helped }) => !helped);
    await studied.report(alone.map(({ credit }) => credit));
    if (!results.length) return;
    const days = countToday(session.deps.state);
    const round = results.length === questions.length ? roundCelebration("Round done", results.map(({ credit }) => credit >= 1)) : null;
    const earned = round && days ? { ...round, note: `${round.note} · ${days.label}` } : round ?? days;
    if (earned) view.celebrate(earned);
  };
  const marks = (at: number | null) => trail(questions.map((_, place) => { const done = results[place]; return done ? done.credit >= 1 ? "right" : "wrong" : null; }), at);
  for (const [at, question] of questions.entries()) {
    const activity = { id: question.id, kind: "question", question } as const;
    const { hint } = question.question;
    studied.asks(question.id);
    const about = { id: `practice:${question.id}`, title };
    const asked = await ask(session, activity, { ...about, head: [marks(at), quiet(`Question ${at + 1} of ${questions.length} · ${stepKind(activity)}`)], canLookUp: true, ...(hint ? { hint, onHint: () => studied.help.hint(question.id) } : {}) });
    if (asked.how === "left") { await report(); return "done"; }
    const answer = asked.how === "answered" ? asked.answer : undefined;
    const credit = answer ? creditFor(activity, answer) : 0;
    const helped = wasHelped(studied.help.since(question.id));
    studied.help.settle(question.id);
    studied.answered(question, credit, helped);
    results.push({ question, credit, helped });
    const shown = solution(studied, activity, answer);
    const blocks = apart([marks(null), quiet(`Question ${at + 1} of ${questions.length}`)], [words(question.question.prompt), ...saidWords(activity, answer, credit)],
      [verdictOf(credit, answer !== undefined), ...countsWords(helped ? "assisted" : "exposure", credit)], shown.blocks);
    while (true) {
      const next = await session.show(() => ({
        ...about, id: `${about.id}:settled`, explains: true, lines: shown.lines, blocks,
        rows: [{ id: NEXT, label: at + 1 < questions.length ? "Next question" : "See how it went" }, ...(credit < 1 ? [{ id: TUTOR, label: "Ask the tutor about it" }] : [])],
      }));
      if (next.kind === "back") { await report(); return "done"; }
      if (next.kind === "row" && next.id === TUTOR) askTutor(session, `I was asked: “${withoutCodeSpans(question.question.prompt)}” ${answer ? "I did not get it right." : "I did not know."} Help me see it from the code, one step at a time.`);
      else break;
    }
  }
  await report();
  const right = results.filter(({ credit }) => credit >= 1).length;
  const missed = results.filter(({ credit }) => credit < 1);
  while (true) {
    const answer = await session.show(() => ({
      id: "practice:done", title,
      blocks: apart([marks(null), words(`${right} of ${questions.length} right`, { bold: true })], [words(right === questions.length ? "All of them. They come back in a few days, when recalling them is worth more." : "The ones you missed come back soon.")],
        results.some(({ helped }) => helped) ? [quiet("Answers given with help are kept as practice. They do not go into your record.")] : [], missed.length ? [quiet(`Worth another look: ${listed([...new Set(missed.flatMap(({ question }) => question.citations[0]?.path ?? []))])}.`)] : []),
      rows: [...(title === "Practice" ? [{ id: "again", label: "Another round" }] : []), { id: "done", label: "That is enough" }],
    }));
    return answer.kind === "row" && answer.id === "again" ? "again" : "done";
  }
}
