import { overlaps, passMark, restsOn, shows, type CheckedActivity, type CheckpointSet, type CodebaseCourse, type CourseLesson, type CourseUnit } from "./course.js";
import { evidenceKindFor, recallOpensAt, type EvidenceKind, type Help } from "../evidence.js";

/**
 * What one learner has done in the course of a repository, and what it shows.
 *
 * Lessons are practice. Only a checkpoint, passed without help, shows a unit,
 * and only another one passed at least twelve hours later says that it stayed.
 * Everything is kept by activity id: those outlive a new index of the
 * repository, while the lessons around them may be put together differently.
 */
export interface CourseRecord {
  startedAt: number;
  /** The step the learner was at. */
  last?: { lesson: string; step: string };
  activities: Record<string, ActivityRecord>;
  /** Every sitting of a checkpoint, by unit, oldest first. */
  sittings: Record<string, Sitting[]>;
  /** When everything was shown, recalled and applied for the first time. New units do not take that back. */
  finishedAt?: number;
}

/** The latest try at one activity. */
export interface ActivityRecord {
  kind: EvidenceKind;
  /** 0 to 1; absent for reading and watching. */
  credit?: number;
  tries: number;
  at: number;
}

export interface Sitting {
  /** Id of the checkpoint set. */
  set: string;
  /** Whether the unit had been shown before, so that this one is about memory. */
  purpose: "show" | "recall";
  at: number;
  /** Credit from 0 to 1 by activity id, for the questions answered so far. */
  credits: Record<string, number>;
  /** Code or the tutor came into view in between. It is still practice, but shows nothing. */
  helped?: true;
  /** Absent while there are questions left. */
  endedAt?: number;
}

export const emptyCourse = (now: number): CourseRecord => ({ startedAt: now, activities: {}, sittings: {} });

/** Whether anything in the course has been done, seen or answered. */
export const isBegun = ({ activities, sittings }: CourseRecord): boolean => Object.keys(activities).length > 0 || Object.keys(sittings).length > 0;

export const NO_HELP: Help = { hintShown: false, materialVisible: false };

/** What answering an activity now would show: something new, or something still known. */
export function evidenceNow(unit: CourseUnit, before: ActivityRecord | undefined, help: Help, now: number): EvidenceKind {
  if (!before) return evidenceKindFor(unit.kind === "change" ? "transfer" : "practice", help);
  // The answer was on the screen last time. Until some hours have passed, giving it back shows nothing.
  return evidenceKindFor("recall", now >= recallOpensAt(before.at) ? help : { ...help, materialVisible: true });
}

/** Whether something was answered so long ago that it is worth asking again. Its answer is put away then: with that on the screen, nothing could be remembered. */
export const isRested = (before: ActivityRecord | undefined, now: number): boolean => before?.credit !== undefined && now >= recallOpensAt(before.at);

export function withActivity(record: CourseRecord, id: string, kind: EvidenceKind, credit: number | undefined, now: number): CourseRecord {
  const tries = (record.activities[id]?.tries ?? 0) + 1;
  return { ...record, activities: { ...record.activities, [id]: { kind, tries, at: now, ...(credit === undefined ? {} : { credit }) } } };
}

export function withPlace(record: CourseRecord, lesson: string, step: string): CourseRecord {
  return record.last?.lesson === lesson && record.last.step === step ? record : { ...record, last: { lesson, step } };
}

// ---- Checkpoints ----

const sittingsOf = (record: CourseRecord, unit: CourseUnit): Sitting[] => record.sittings[unit.id] ?? [];
const isAnswered = (credits: Sitting["credits"], one: CheckedActivity): boolean => Object.hasOwn(credits, one.id);
/** The checkpoint that was begun and not ended. One whose questions are gone, because the repository moved on, cannot be gone on with. */
export const openSitting = (record: CourseRecord, unit: CourseUnit): Sitting | undefined =>
  sittingsOf(record, unit).find((sitting) => sitting.endedAt === undefined && unit.checkpoint.some((set) => set.id === sitting.set && set.activities.some((one) => !isAnswered(sitting.credits, one))));

/** What a finished sitting came to. */
export function resultOf(sitting: Sitting): { credit: number; asked: number; needed: number; passed: boolean } {
  const credits = Object.values(sitting.credits);
  const credit = credits.reduce((sum, one) => sum + one, 0);
  const needed = passMark(credits.length);
  return { credit, asked: credits.length, needed, passed: sitting.endedAt !== undefined && !sitting.helped && credits.length > 0 && credit + 1e-9 >= needed };
}

/** How many units of a course somebody has shown, from the record alone: the course need not be at hand. Without the ids of its units, all that were ever shown count. */
export const unitsShown = (record: CourseRecord | undefined, units: readonly string[] = Object.keys(record?.sittings ?? {})): number =>
  units.filter((id) => record?.sittings[id]?.some((sitting) => resultOf(sitting).passed)).length;

const changeSitting = (record: CourseRecord, unit: CourseUnit, change: (sitting: Sitting) => Sitting): CourseRecord => {
  const all = sittingsOf(record, unit);
  const next = all.map((sitting) => sitting.endedAt === undefined ? change(sitting) : sitting);
  return next.every((sitting, at) => sitting === all[at]) ? record : { ...record, sittings: { ...record.sittings, [unit.id]: next } };
};

/** Begins a checkpoint with a set, unless one is still open. */
export function withSittingBegun(record: CourseRecord, unit: CourseUnit, set: CheckpointSet, purpose: Sitting["purpose"], now: number): CourseRecord {
  if (openSitting(record, unit)) return record;
  return { ...record, sittings: { ...record.sittings, [unit.id]: [...sittingsOf(record, unit).filter((sitting) => sitting.endedAt !== undefined), { set: set.id, purpose, at: now, credits: {} }] } };
}

/** Records one answer. The last one of the set ends the sitting. Of the answers before it, those to questions that an update took out of the set no longer count. */
export function withSittingAnswer(record: CourseRecord, unit: CourseUnit, id: string, credit: number, now: number): CourseRecord {
  return changeSitting(record, unit, (sitting) => {
    const set = unit.checkpoint.find((one) => one.id === sitting.set);
    if (Object.hasOwn(sitting.credits, id)) return sitting;
    const given = { ...sitting.credits, [id]: credit };
    const answered = set?.activities.filter((one) => isAnswered(given, one)) ?? [];
    return { ...sitting, credits: set ? Object.fromEntries(answered.map((one) => [one.id, given[one.id]!])) : given, ...(answered.length === (set?.activities.length ?? 0) ? { endedAt: now } : {}) };
  });
}

/** Notes that the learner looked something up while a checkpoint was open. */
export const withSittingHelped = (record: CourseRecord, unit: CourseUnit): CourseRecord => changeSitting(record, unit, (sitting) => sitting.helped ? sitting : { ...sitting, helped: true });

/** Stops a checkpoint early. What was not answered counts as not known. */
export function withSittingEnded(record: CourseRecord, unit: CourseUnit, now: number): CourseRecord {
  return changeSitting(record, unit, (sitting) => {
    const set = unit.checkpoint.find((one) => one.id === sitting.set);
    return { ...sitting, endedAt: now, credits: set ? Object.fromEntries(set.activities.map((one) => [one.id, sitting.credits[one.id] ?? 0])) : sitting.credits };
  });
}

/** Where an open checkpoint stands: its questions, and the place of the one that waits for an answer. */
export function askedNow({ unit, open }: Pick<UnitStanding, "unit" | "open">): { set: CheckpointSet; position: number } | undefined {
  const set = open && unit.checkpoint.find((one) => one.id === open.set);
  const position = set ? set.activities.findIndex((one) => !isAnswered(open!.credits, one)) : -1;
  return set && position >= 0 ? { set, position } : undefined;
}

// ---- What it amounts to ----

export interface LessonStanding {
  lesson: CourseLesson;
  done: number;
  /** The first step not done yet; the first of all when every one is. */
  next: string;
  isDone: boolean;
}

export interface UnitStanding {
  unit: CourseUnit;
  lessons: LessonStanding[];
  /** A checkpoint that was begun and not ended. */
  open?: Sitting;
  /** The latest one that ended. */
  latest?: Sitting;
  /** When its checkpoint was first passed. Until then the unit reads as not shown yet. */
  shownAt?: number;
  /** When it was passed again from memory. */
  recalledAt?: number;
  /** Sittings that ended without passing since anything was last shown. */
  misses: number;
  /** The set to be asked next and when it may be, for showing the unit or, after that, for recalling it. */
  next: { set: CheckpointSet; purpose: Sitting["purpose"]; from: number };
}

/** When each question of a unit was last asked in one of its checkpoints. */
function askedIn(record: CourseRecord, unit: CourseUnit): Map<string, number> {
  const asked = new Map<string, number>();
  for (const sitting of sittingsOf(record, unit)) {
    for (const id of Object.keys(sitting.credits)) asked.set(id, sitting.endedAt ?? sitting.at);
  }
  return asked;
}

/** The first set that was not asked yet; when all were, the one asked longest ago, once it has rested. */
function nextSet(record: CourseRecord, unit: CourseUnit): { set: CheckpointSet; from: number } {
  const asked = askedIn(record, unit);
  const sets = unit.checkpoint.map((set) => {
    const times = set.activities.flatMap((one) => asked.get(one.id) ?? []);
    // A new index can swap a question or two. A set is known when most of it is.
    return { set, at: times.length * 2 > set.activities.length ? Math.max(...times) : undefined };
  });
  const fresh = sets.find((one) => one.at === undefined);
  if (fresh) return { set: fresh.set, from: 0 };
  const [oldest] = sets.sort((a, b) => a.at! - b.at!);
  return { set: oldest!.set, from: recallOpensAt(oldest!.at!) };
}

export function lessonStanding(record: CourseRecord | undefined, lesson: CourseLesson): LessonStanding {
  const left = lesson.activities.filter((one) => !record?.activities[one.id]);
  return { lesson, done: lesson.activities.length - left.length, next: (left[0] ?? lesson.activities[0]!).id, isDone: left.length === 0 };
}

export function unitStanding(record: CourseRecord | undefined, unit: CourseUnit): UnitStanding {
  const kept = record ?? emptyCourse(0);
  const sittings = sittingsOf(kept, unit);
  const ended = sittings.filter((sitting) => sitting.endedAt !== undefined);
  const shown = ended.find((sitting) => resultOf(sitting).passed);
  const recalled = shown && ended.find((sitting) => sitting.purpose === "recall" && resultOf(sitting).passed);
  const lastPassed = ended.map((sitting) => resultOf(sitting).passed).lastIndexOf(true);
  const open = openSitting(kept, unit);
  const latest = ended.at(-1);
  const next = nextSet(kept, unit);
  // Memory is asked for some hours after anything of the unit was last in front of the learner, however that went.
  const seen = [...ended.map((sitting) => sitting.endedAt!), ...unit.lessons.flatMap((lesson) => lesson.activities.flatMap((one) => kept.activities[one.id]?.at ?? []))];
  const rested = shown ? recallOpensAt(Math.max(...seen)) : 0;
  return {
    unit, lessons: unit.lessons.map((lesson) => lessonStanding(record, lesson)),
    ...(open ? { open } : {}), ...(latest ? { latest } : {}), ...(shown ? { shownAt: shown.endedAt! } : {}), ...(recalled ? { recalledAt: recalled.endedAt! } : {}),
    misses: ended.length - 1 - lastPassed,
    next: { set: next.set, purpose: shown ? "recall" : "show", from: Math.max(next.from, rested) },
  };
}

export type NextStep =
  | { kind: "lesson"; unit: CourseUnit; lesson: CourseLesson; step: string }
  /** A checkpoint to take now: to show a unit, to recall one, or one that was left open. */
  | { kind: "check"; unit: CourseUnit; purpose: Sitting["purpose"]; isOpen: boolean }
  /** Nothing is left to do until then. */
  | { kind: "wait"; unit: CourseUnit; purpose: Sitting["purpose"]; from: number }
  | { kind: "finished" };

export interface CourseStanding {
  units: UnitStanding[];
  shown: number;
  recalled: number;
  /** Every unit has been shown, every one before the last recalled, and the last one applied. */
  isFinished: boolean;
  next: NextStep;
}

/** Units that are asked again from memory. The one about making a change is itself where everything before is used. */
export const isRecalled = (unit: CourseUnit): boolean => unit.kind !== "change";

export function courseStanding(course: CodebaseCourse, record: CourseRecord | undefined, now: number): CourseStanding {
  const units = course.units.map((unit) => unitStanding(record, unit));
  const isFinished = units.length > 0 && units.every((one) => one.shownAt !== undefined && (one.recalledAt !== undefined || !isRecalled(one.unit)));
  return {
    units, isFinished, shown: units.filter((one) => one.shownAt !== undefined).length, recalled: units.filter((one) => one.recalledAt !== undefined).length,
    next: nextStep(units, record, now),
  };
}

function nextStep(units: readonly UnitStanding[], record: CourseRecord | undefined, now: number): NextStep {
  const begun = units.find((one) => one.open);
  if (begun) return { kind: "check", unit: begun.unit, purpose: begun.open!.purpose, isOpen: true };
  const wanted = units.filter((one) => one.shownAt === undefined || (one.recalledAt === undefined && isRecalled(one.unit)));
  const check = ({ unit, next }: UnitStanding): NextStep => ({ kind: "check", unit, purpose: next.purpose, isOpen: false });
  // What was shown a while ago is best asked before anything new covers it.
  const due = wanted.find((one) => one.next.purpose === "recall" && one.next.from <= now);
  if (due) return check(due);
  for (const one of wanted) {
    if (one.shownAt !== undefined) continue;
    const left = one.lessons.filter((lesson) => !lesson.isDone);
    const lesson = left.find((each) => each.lesson.id === record?.last?.lesson) ?? left[0];
    if (lesson) {
      const isHere = record?.last?.lesson === lesson.lesson.id && lesson.lesson.activities.some((step) => step.id === record.last!.step && !record.activities[step.id]);
      return { kind: "lesson", unit: one.unit, lesson: lesson.lesson, step: isHere ? record!.last!.step : lesson.next };
    }
    if (one.next.from <= now) return check(one);
  }
  const [soonest] = [...wanted].sort((a, b) => a.next.from - b.next.from);
  return soonest ? { kind: "wait", unit: soonest.unit, purpose: soonest.next.purpose, from: soonest.next.from } : { kind: "finished" };
}

/** Marks the day the whole course was first finished. */
export function withFinish(record: CourseRecord, course: CodebaseCourse, now: number): CourseRecord {
  return record.finishedAt === undefined && courseStanding(course, record, now).isFinished ? { ...record, finishedAt: now } : record;
}

/**
 * Questions no lesson and no practice round may ask yet, because a checkpoint
 * will: those of every set not asked so far, until the unit has been recalled,
 * and those of the set that is resting before it is asked once more.
 */
export function reservedQuestions(course: CodebaseCourse | undefined, record: CourseRecord | undefined): Set<string> {
  const reserved = new Set<string>();
  for (const unit of course?.units ?? []) {
    const { recalledAt, shownAt, next } = unitStanding(record, unit);
    if (recalledAt !== undefined || (shownAt !== undefined && !isRecalled(unit))) continue;
    const asked = askedIn(record ?? emptyCourse(0), unit);
    for (const one of unit.checkpoint.flatMap((set) => set.activities)) if (!asked.has(one.id)) reserved.add(one.id);
    if (next.from > 0) for (const one of next.set.activities) reserved.add(one.id);
  }
  return reserved;
}

/** Lessons of a unit to go back to after a sitting: those that opened the code of what was missed come first, then those about the same files. */
export function lessonsToRevisit(unit: CourseUnit, sitting: Sitting, most = 2): CourseLesson[] {
  const set = unit.checkpoint.find((one) => one.id === sitting.set);
  const missed = (set?.activities ?? []).filter((one) => (sitting.credits[one.id] ?? 1) < 1).map(restsOn);
  const worth = unit.lessons.map((lesson) => {
    const seen = lesson.activities.flatMap(shows);
    return { lesson, worth: missed.reduce((sum, lines) => sum + (lines.some((one) => seen.some((other) => overlaps(one, other))) ? 3 : lines.some((one) => seen.some((other) => one.path === other.path)) ? 1 : 0), 0) };
  });
  return worth.filter((one) => one.worth > 0).sort((a, b) => b.worth - a.worth).slice(0, most).map((one) => one.lesson);
}

/** What a finished sitting is evidence of. */
export function sittingEvidence(unit: CourseUnit, sitting: Sitting): EvidenceKind {
  return evidenceKindFor(sitting.purpose === "recall" ? "recall" : isRecalled(unit) ? "practice" : "transfer", { hintShown: false, materialVisible: sitting.helped === true });
}
