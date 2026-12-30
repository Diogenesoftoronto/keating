/** What a course takes from the story of its repository: units made elsewhere, and reasons for its lessons. */
import { beforeAll, describe, expect, test } from "bun:test";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import {
  buildCourse, courseLessons, courseProblems, givesAway, minutesFor, unitActivities, validateCodebaseCourse, withReasons, withUnits,
  type AccountActivity, type CheckedActivity, type CodeActivity, type CodebaseCourse, type CourseUnit, type PlacedUnit,
} from "../shared/codebase/course.js";
import { createMemorySource } from "../shared/codebase/source.js";
import type { CodebaseStory, StoryMoment, StoryReason, StorySource } from "../shared/codebase/story-types.js";
import type { CodebaseIndex, FileTexts, QuestionQuote } from "../shared/codebase/types.js";
import { NOTES } from "./fixtures/codebase/notes-repository.js";

const quote = (text: string, number = 1): QuestionQuote => ({ text, title: `Issue ${number}`, url: `https://github.com/acme/jotter/issues/${number}`, date: "2026-01-02T03:04:05Z" });
const why = (id: string, right: string, words: string): CheckedActivity => ({
  id, kind: "question",
  question: {
    id, kind: "why", difficulty: "medium", stopId: null, module: ".", citations: [], quotes: [quote(words)],
    question: { id, kind: "multiple_choice", level: "analysis", prompt: `What led to ${id}?`, choices: [{ id: "a", label: right }, { id: "b", label: "Nobody asked for it" }], correctAnswer: "a", explanation: "It says so." },
  },
});
const account = (id: string, change: Partial<AccountActivity> = {}): AccountActivity => ({
  id, kind: "account", title: "The first release", text: "Notes used to be spread over many files.", basis: "stated", quotes: [quote("I keep losing track of which file a note is in.", 7)], citation: null, change: { pull: 7 }, ...change,
});
const story = (id: string, change: Partial<CourseUnit> = {}): CourseUnit => ({
  id, kind: "story", title: "Why it is here", outcome: "say why this exists and who looks after it", modules: [],
  lessons: [{ id: `${id}-1`, title: "The first problem", aim: "Say what it was made for.", minutes: 4, activities: [why(`${id}-ask`, "Notes got lost between files", "Notes got lost between two folders again."), account(`${id}-first`)] }],
  checkpoint: [{ id: `${id}-check-1`, activities: ["one", "two", "three"].map((name) => why(`${id}-${name}`, `Reason ${name}`, `Somebody wrote about ${name} at length.`)) }],
  ...change,
});

let index: CodebaseIndex;
let files: FileTexts;
let course: CodebaseCourse;
beforeAll(async () => {
  ({ index, files } = await buildCodebaseIndex(createMemorySource({ files: NOTES, name: "jotter" })));
  course = buildCourse(index, files);
});

describe("units made elsewhere", () => {
  const placed: PlacedUnit[] = [{ place: "after-first", unit: story("story-why") }, { place: "before-last", unit: story("story-way") }];

  test("go after the first unit and before the last", () => {
    const whole = buildCourse(index, files, { units: placed });
    expect(whole.units.map((unit) => unit.id)).toEqual(["orientation", "story-why", "path", ...course.units.filter((unit) => unit.kind === "part").map((unit) => unit.id), "story-way", "change"]);
    expect(validateCodebaseCourse(JSON.parse(JSON.stringify(whole)))).toBe(true);
    expect(courseProblems(whole, index, files)).toEqual([]);
  });

  test("can come later without changing anything else, and are replaced by newer ones", () => {
    const later = withUnits(course, placed);
    expect(later).toEqual(buildCourse(index, files, { units: placed }));
    expect(later.units.filter((unit) => unit.kind !== "story")).toEqual(course.units);
    const newer = withUnits(later, [{ place: "after-first", unit: story("story-why", { title: "Why it is still here" }) }]);
    expect(newer.units.map((unit) => unit.id)).toEqual(later.units.map((unit) => unit.id));
    expect(newer.units[1]!.title).toBe("Why it is still here");
  });

  test("stand on their own when there is nothing else to ask about", () => {
    const empty = { ...course, units: [] };
    expect(withUnits(empty, placed).units.map((unit) => unit.id)).toEqual(["story-why", "story-way"]);
    // It says what can be learned from it before it says that the code gives nothing to ask.
    const thin = { ...empty, promise: "There is too little code in jotter to ask fair questions about." };
    const told = withUnits(thin, placed);
    expect(told.promise).toBe(`When you finish, you can ${placed[0]!.unit.outcome}. You can also ${placed[1]!.unit.outcome}. ${thin.promise}`);
    expect(withUnits(told, placed)).toEqual(told);
    expect(withUnits(course, placed).promise).toBe(course.promise);
    expect(withUnits({ ...course, units: course.units.slice(-1) }, placed).units.map((unit) => unit.id)).toEqual(["story-why", "story-way", "change"]);
    expect(withUnits({ ...course, units: course.units.slice(0, 1) }, placed).units.map((unit) => unit.id)).toEqual(["orientation", "story-why", "story-way"]);
  });

  test("stay out when they do not hold together", () => {
    const taken = unitActivities(course.units[0]!).find((one): one is CheckedActivity => one.kind === "question")!;
    const broken: CourseUnit[] = [
      story("path"),
      story("story-thin", { checkpoint: [{ id: "story-thin-check-1", activities: [why("a1", "One", "One thing or another."), why("a2", "Two", "Two things or more.")] }] }),
      story("story-none", { checkpoint: [] }),
      story("story-again", { lessons: [{ id: "again-1", title: "Again", aim: "Again.", minutes: 1, activities: [taken] }] }),
      story("story-unsaid", { lessons: [{ id: "unsaid-1", title: "Said by nobody", aim: "Read.", minutes: 1, activities: [why("u1", "One", "One thing or another."), account("u2", { quotes: [] })] }] }),
    ];
    for (const unit of broken) expect(withUnits(course, [{ place: "after-first", unit }]).units).toEqual(course.units);
    // One bad unit does not keep a good one out.
    expect(withUnits(course, [{ place: "after-first", unit: broken[1]! }, placed[1]!]).units.map((unit) => unit.id)).toContain("story-way");
  });

  test("ask before they tell, and give something to do", () => {
    const words = "I keep losing track of which file a note is in.";
    const lesson = (activities: CodeActivity[]) => withUnits(course, [{ place: "after-first", unit: story("story-why", { lessons: [{ id: "told-1", title: "Told", aim: "Read.", minutes: 4, activities }] }) }]);
    expect(courseProblems(lesson([account("told"), why("asked", "Notes got lost", words)]), index, files)).toEqual(["told-1 shows the answer to asked before asking it."]);
    expect(courseProblems(lesson([why("asked", "Notes got lost", words), account("told")]), index, files)).toEqual([]);
    expect(courseProblems(lesson([account("told")]), index, files)).toEqual(["told-1 has nothing to do."]);
  });
});

describe("what was written", () => {
  test("gives away a question that rests on the same words", () => {
    const asked = why("asked", "Starting was slow", "Starting takes ten seconds on a cold disk, every time.");
    expect(givesAway([account("a", { quotes: [quote("starting takes  ten seconds\non a cold disk")] })], asked)).toBe(true);
    expect(givesAway([account("a", { quotes: [quote("Stopping takes ten seconds on a cold disk")] })], asked)).toBe(false);
    expect(givesAway([account("a", { text: "Starting was slow, so the cache came." })], asked)).toBe(true);
  });

  test("counts towards the length of a lesson", () => {
    expect(minutesFor(account("long", { text: "word ".repeat(400) }))).toBeGreaterThan(minutesFor(account("short")) + 1);
  });

  test("can stand under a key point or on a card where no line of code does", () => {
    const words = quote("One file is easier to carry.");
    const unit = (grounds: { citation: null; quote?: QuestionQuote }) => story("story-why", {
      lessons: [{ id: "said-1", title: "Say it", aim: "Say it.", minutes: 4, activities: [
        { id: "said", kind: "explain", prompt: "Why one file?", points: [{ text: "It is easy to carry.", ...grounds }] }, { id: "kept", kind: "cards", title: "Reasons", cards: [{ id: "card-1", front: "Why one file", back: "It is easy to carry.", ...grounds }] },
      ] }],
    });
    expect(withUnits(course, [{ place: "after-first", unit: unit({ citation: null, quote: words }) }]).units).toHaveLength(course.units.length + 1);
    expect(withUnits(course, [{ place: "after-first", unit: unit({ citation: null }) }]).units).toHaveLength(course.units.length);
  });
});

describe("reasons for lessons", () => {
  const source: StorySource = { id: "issue:7", kind: "issue", title: "Notes get lost", url: "https://github.com/acme/jotter/issues/7", date: "2026-01-02T03:04:05Z", by: null };
  const reason = (change: Partial<StoryReason> = {}): StoryReason => ({ kind: "need", basis: "stated", text: "People lost notes between files.", quotes: [{ text: "Which file was it in?", source: source.id }], ...change });
  const moment = (id: string, paths: string[], change: Partial<StoryMoment> = {}): StoryMoment => ({
    id, kind: "decision", title: "One file", date: "2026-01-03T00:00:00Z", problem: null, reasons: [reason()], turnedDown: [], people: [], modules: [], paths, change: null, sources: [source.id], ...change,
  });
  const told = (...moments: StoryMoment[]) => ({ sources: [source], moments, threads: [] }) as unknown as CodebaseStory;
  const without = (value: CodebaseCourse) => ({ ...value, units: value.units.map((unit) => ({ ...unit, lessons: unit.lessons.map(({ reason: _reason, ...lesson }) => lesson) })) });
  /** The file one lesson is all about, and the lesson. */
  const SUBJECT = "src/notebook.ts";
  const partOf = () => course.units.find((unit) => unit.kind === "part")!;

  test("come from what is on record about the files a lesson dwells on", () => {
    const explained = withReasons(course, told(moment("m1", [SUBJECT])));
    const lessons = courseLessons(explained).filter(({ lesson }) => lesson.reason);
    expect(lessons.map(({ lesson }) => lesson.id)).toEqual([partOf().lessons[0]!.id]);
    expect(lessons[0]!.lesson.reason).toEqual({ basis: "stated", text: "In January 2026: “One file”. People lost notes between files.", quotes: [{ text: "Which file was it in?", title: source.title, url: source.url, date: source.date }], moment: "m1" });
    expect(validateCodebaseCourse(explained)).toBe(true);
    expect(courseProblems(explained, index, files)).toEqual([]);
    // Everything a learner's progress refers to is as it was.
    expect(without(explained)).toEqual(course);
    expect(withReasons(explained, told())).toEqual(course);
    expect(buildCourse(index, files, { story: told(moment("m1", [SUBJECT])) })).toEqual(explained);
  });

  test("begin with the trouble, where someone described it", () => {
    const [first] = courseLessons(withReasons(course, told(moment("m1", [SUBJECT], { problem: { text: "I lost a note today.", source: source.id } })))).flatMap(({ lesson }) => lesson.reason ?? []);
    expect(first!.quotes.map((quote) => quote.text)).toEqual(["I lost a note today.", "Which file was it in?"]);
  });

  test("stay away from code the change only passed through, and from lessons about no code in particular", () => {
    const about = (change: Partial<StoryMoment>, paths = [SUBJECT], from = course) => courseLessons(withReasons(from, told(moment("m1", paths, change)))).filter(({ lesson }) => lesson.reason).map(({ unit }) => unit.kind);
    const { modules } = partOf();
    expect(about({ modules })).toEqual(["part"]);
    // The change was mostly about another module, although this file was in it.
    expect(about({ modules: ["docs", ...modules] })).toEqual([]);
    expect(about({ modules: ["docs"] }, ["docs/format.md"])).toEqual([]);
    // What is known about a whole part belongs where several of its files are introduced, and not with one of them.
    const broad = { ...course, units: course.units.map((unit) => unit.kind === "part" ? { ...unit, lessons: unit.lessons.slice(1) } : unit) };
    expect(about({ modules }, [], broad)).toEqual(["part"]);
    expect(about({ modules }, [])).toEqual([]);
  });

  test("are never guesses, and never without the words they rest on", () => {
    const guessed = moment("m1", [SUBJECT], { reasons: [reason({ basis: "inferred", quotes: [] })] });
    const unsourced = moment("m2", [SUBJECT], { reasons: [reason({ quotes: [{ text: "Who said this?", source: "issue:404" }] })] });
    expect(withReasons(course, told(guessed, unsourced))).toEqual(course);
    const second = withReasons(course, told(moment("m3", [SUBJECT], { reasons: [reason({ basis: "inferred", quotes: [] }), reason({ basis: "linked", text: "Someone had asked." })] })));
    expect(courseLessons(second).find(({ lesson }) => lesson.reason)?.lesson.reason?.text).toBe("In January 2026: “One file”. Someone had asked.");
  });

  test("never answer what the lesson asks, and are given once", () => {
    for (const { lesson } of courseLessons(course)) for (const one of lesson.activities) {
      const answer = one.kind === "trace" ? one.steps[0]!.choices.find((choice) => choice.id === one.steps[0]!.answer)!.label : undefined;
      if (!answer) continue;
      const spoiled = withReasons(course, told(moment("m1", [...files.keys()].slice(0, 12), { reasons: [reason({ text: `${answer} came later.` })] })));
      expect(courseLessons(spoiled).find((other) => other.lesson.id === lesson.id)?.lesson.reason).toBeUndefined();
    }
    const everywhere = withReasons(course, told(moment("m1", [...files.keys()].filter((path) => path.startsWith("src/")).slice(0, 12))));
    expect(courseLessons(everywhere).filter(({ lesson }) => lesson.reason)).toHaveLength(1);
  });
});
