/** The two units of a course that tell why a repository exists and how it came to be what it is. */
import { describe, expect, test } from "bun:test";
import {
  buildCourse, buildStory, buildStoryQuestions, buildStoryUnits, checkCitation, courseProblems, givesAway, validateCodebaseCourse, withUnits,
  type AccountActivity, type CodeActivity, type CodebaseCourse, type CourseUnit, type PlacedUnit, type QuestionActivity,
} from "../shared/codebase/index.js";
import { COMMITS, FILES, history, index, sha, TOLD_COMMITS, type MadeCommit } from "./fixtures/codebase/story-repository.js";

const GUIDE = "# Contributing\n\nThank you for helping.\n\n## Reporting a mistake\n\nOpen an issue before you write any code, and say which version you use.\nWait until one of us has answered.\n\n## Style\n\nTwo spaces.\n";
/** What was done in the years between, so that the record has chapters. */
const EARLIER = ([
  ["Give the page a search box", "Finding one letter among ten thousand took a shop all morning, because the list could only be scrolled.", "site/page.ts"],
  ["Draw the page on the server", "The old page was slow and stayed white for five seconds on a small phone, and most people had left by then.", "site/page.ts"],
  ["Check every address before it is saved", "Half of the bounces were caused by typing errors, which nobody noticed until a week later.", "src/server.ts"],
  ["Keep a copy of every letter for a month", "This makes it possible to answer a customer who says that nothing ever arrived.", "src/queue/store.ts"],
  ["Write the style rules down as a program", "This allows the reviewers to talk about ideas instead of commas, which is what they had asked for.", "tools/lint.ts"],
  ["Stop the lint at a language it does not know", "Previously it went on silently and failed much later, so that a whole folder was never looked at.", "tools/lint.ts"],
  ["Translate the page into four languages", "This helps the shops in the south, where nobody at the desk reads English.", "site/page.ts"],
  ["Use one clock for every test", "The tests were broken each time that the summer time began, and people had learned to ignore them.", "test/store.test.ts"],
] as const).map(([title, why, file], at): MadeCommit => ({
  sha: sha(50 + at), parents: [sha(49 + at)], date: new Date(Date.UTC(2023, 6 + at * 3, 12)).toISOString(), message: `${title}\n\n${why}`, files: [`${80 + at} 9 ${file}`],
}));
/** The small steps between them, of which nobody says more than what they do. The more there are, the more turning points a record can have. */
const STEPS = Array.from({ length: 400 }, (_, at): MadeCommit => ({
  sha: sha(1000 + at), parents: [sha(999 + at)], date: new Date(Date.UTC(2023, 1, 1 + at * 3, 8)).toISOString(), message: `Say what step ${at} does`, files: [`2 1 ${["src/server.ts", "src/queue/store.ts", "site/page.ts"][at % 3]}`],
}));
const commits = [...TOLD_COMMITS, ...EARLIER, ...STEPS, ...COMMITS].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
const files = { ...FILES, "site/page.ts": "export const page = 1;\n".repeat(60), "tools/lint.ts": "export const lint = 1;\n".repeat(60), "CONTRIBUTING.md": GUIDE, "ROADMAP.md": "# Roadmap\n\n## Next\n\n- We want to show how long each job has waited, so that a shop sees trouble early\n" };
const built = await index(files);
const tell = (all: readonly MadeCommit[]) => buildStory(built.index, built.files, { ...history(all), readAt: "2026-11-01T00:00:00.000Z" });
const story = tell(commits);
const questions = buildStoryQuestions(story, built.index);
const placed = buildStoryUnits(story, built.index, questions, built.files);
const [why, way] = placed.map(({ unit }) => unit) as [CourseUnit, CourseUnit];
const alone = (units: readonly PlacedUnit[]): CodebaseCourse => ({ schemaVersion: 1, repo: story.repo, seed: "keating", title: "Postbox", promise: "Say why it exists.", units: units.map(({ unit }) => unit) });
const told = (unit: CourseUnit) => unit.lessons.flatMap(({ activities }) => activities);
const accounts = (all: readonly CodeActivity[]) => all.filter((one): one is AccountActivity => one.kind === "account");
const asked = (all: readonly CodeActivity[]) => all.filter((one): one is QuestionActivity => one.kind === "question");

describe("the units of a story", () => {
  test("take their places in the course of the repository", () => {
    const course = buildCourse(built.index, built.files);
    const whole = withUnits(course, placed);
    expect(placed.map(({ place, unit }) => [place, unit.id, unit.kind])).toEqual([["after-first", "story-why", "story"], ["before-last", "story-way", "story"]]);
    expect(whole.units.filter(({ kind }) => kind === "story").map(({ id }) => id)).toEqual(["story-why", "story-way"]);
    expect(whole.units.filter(({ kind }) => kind !== "story")).toEqual(course.units);
    expect(validateCodebaseCourse(JSON.parse(JSON.stringify(whole)))).toBe(true);
    expect(courseProblems(alone(placed), built.index, built.files)).toEqual([]);
  });

  test("say why it exists, who makes it and how somebody new joins in", () => {
    expect(why.lessons.map(({ title }) => title)).toEqual(["What it is for", "Who makes it, and how to join in", "Why some changes were made"]);
    const [purpose, people] = accounts(told(why));
    expect(purpose!.quotes.map(({ text }) => text).join(" ")).toContain("It exists because sending mail while a customer waits makes every order slow.");
    expect(people!.text).toContain("Ada Writer started postbox in January 2023 and still looks after it.");
    expect(people!.people!.map(({ name }) => name)).toContain("Ada Writer");
    // The guide is shown where it says what to do about a mistake, and not from its first line.
    const guide = told(why).find((one) => one.kind === "read")!;
    expect(guide.citation).toMatchObject({ path: "CONTRIBUTING.md", startLine: 5, endLine: 8 });
    expect(checkCitation(built.index, guide.citation, GUIDE)).toEqual({ ok: true, excerptChecked: true });
    const joining = why.lessons[1]!.activities.at(-1)!;
    expect(joining.kind === "explain" && joining.points[0]!.citation).toEqual(guide.citation);
  });

  test("say how it got here and where it is going", () => {
    expect(way.lessons.map(({ title }) => title)).toEqual(["The way so far", "More changes and their reasons", "Where it is going"]);
    const chapters = accounts(way.lessons[0]!.activities)[0]!;
    for (const { title } of story.eras) expect(chapters.text).toContain(title);
    // How the time is divided is Keating's own view, and is shown as such.
    expect(chapters.basis).toBe("inferred");
    expect(accounts(way.lessons[2]!.activities)[0]!.quotes.map(({ text }) => text).join(" ")).toContain("We want to show how long each job has waited");
  });

  test("ask before they tell, and tell of what was asked", () => {
    for (const { activities } of [why.lessons[2]!, way.lessons[1]!]) {
      expect(asked(activities)).not.toEqual([]);
      activities.forEach((one, at) => {
        if (one.kind !== "question") return;
        const next = activities[at + 1]!;
        expect(next.kind).toBe("account");
        expect((next as AccountActivity).quotes.map(({ text }) => text)).toContain(one.question.quotes![0]!.text);
        expect(givesAway(activities.slice(0, at), one)).toBe(false);
      });
    }
  });

  test("check with questions that nothing in the unit has answered", () => {
    for (const unit of [why, way]) {
      expect(unit.checkpoint.length).toBeGreaterThanOrEqual(1);
      for (const { activities } of unit.checkpoint) {
        expect(activities.length).toBeGreaterThanOrEqual(3);
        activities.forEach((one, at) => expect(givesAway([...told(unit), ...activities.slice(0, at)], one)).toBe(false));
      }
    }
    const ids = [why, way].flatMap((unit) => [...asked(told(unit)), ...unit.checkpoint.flatMap(({ activities }) => activities)].map(({ id }) => id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("quote exactly, and name nobody who is not in the story", () => {
    const everything = [...built.files.values(), ...history(commits).commits.map(({ message }) => message)].join("\n\n");
    for (const { quotes, people = [], change } of accounts([...told(why), ...told(way)])) {
      for (const { text } of quotes) expect(everything).toContain(text);
      for (const { roles, areas, ...one } of people) {
        const { roles: known, areas: parts, ...person } = story.people.find(({ id }) => id === one.id)!;
        expect(one).toEqual(person);
        expect([...roles.filter((role) => !known.includes(role)), ...areas.filter((path) => !parts.includes(path))]).toEqual([]);
      }
      if (change) expect("commit" in change && /^[0-9a-f]{40}$/.test(change.commit)).toBe(true);
    }
  });

  test("do without the guide's lines when its text is not at hand", () => {
    const units = buildStoryUnits(story, built.index, questions);
    expect(units.map(({ unit }) => unit.id)).toEqual(["story-why", "story-way"]);
    expect(told(units[0]!.unit).some(({ kind }) => kind === "read")).toBe(false);
    // What the story quotes from it is enough to ask about.
    expect(units[0]!.unit.lessons[1]!.title).toBe("Who makes it, and how to join in");
    expect(courseProblems(alone(units), built.index, built.files)).toEqual([]);
  });

  test("introduce the people first when nobody says how to join in", () => {
    const silent = structuredClone(story);
    silent.takingPart = { guide: null, conduct: null, decisions: null, owners: [], firstIssues: [] };
    const units = buildStoryUnits(silent, built.index, questions, built.files);
    expect(units[0]!.unit.lessons[0]!.title).toBe("What it is for, and who makes it");
    expect(units[0]!.unit.outcome).toStartWith("say what postbox was made for and who makes it");
    expect(courseProblems(alone(units), built.index, built.files)).toEqual([]);
  });

  test("become one when little is on record, and none when nearly nothing is", () => {
    const few = questions.filter(({ id }) => !/^why-(?:order|moving|settled)/.test(id)).slice(0, 4);
    const [one, ...more] = buildStoryUnits(story, built.index, [...few, ...questions.filter(({ id }) => id.startsWith("why-order")).slice(0, 1)], built.files);
    expect(more).toEqual([]);
    expect(one!.place).toBe("after-first");
    expect(one!.unit.lessons.map(({ title }) => title)).toContain("The way so far");
    expect(courseProblems(alone([one!]), built.index, built.files)).toEqual([]);
    expect(buildStoryUnits(story, built.index, questions.slice(0, 2), built.files)).toEqual([]);
    expect(buildStoryUnits(story, built.index, [], built.files)).toEqual([]);
  });

  test("lead only to changes that can be opened, and are the same every time", () => {
    const elsewhere = structuredClone(story);
    // On Radicle a patch has a long name and no number.
    for (const moment of elsewhere.moments) if (moment.change) moment.change = { pull: sha(7) };
    const units = buildStoryUnits(elsewhere, built.index, questions, built.files);
    expect(accounts(units.flatMap(({ unit }) => told(unit))).every(({ change }) => change === null)).toBe(true);
    expect(courseProblems(alone(units), built.index, built.files)).toEqual([]);
    expect(accounts(told(why)).some(({ change }) => change !== null)).toBe(true);
    expect(buildStoryUnits(story, built.index, questions, built.files)).toEqual(placed);
  });
});
