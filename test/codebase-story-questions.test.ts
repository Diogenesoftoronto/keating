/** Questions about why things were done: fair, answerable from the record, and never about a guess. */
import { describe, expect, test } from "bun:test";
import { buildStory, buildStoryQuestions, validateQuestionBank, type CodebaseQuestion, type CodebaseStory } from "../shared/codebase/index.js";
import { topics } from "../shared/codebase/story/topics.js";
import { COMMITS, history, index, sha, type MadeCommit } from "./fixtures/codebase/story-repository.js";

/** Changes of which somebody said what was wrong, or what they were good for. */
const TOLD: ReadonlyArray<[title: string, why: string, file: string]> = [
  ["Wait longer after every failed job", "A shop that was down got a thousand requests a minute, so that it could not come back.", "src/queue/store.ts"],
  ["Sign every reply to a shop", "Previously anybody who knew the address could pretend to be the postbox, and one shop was tricked into sending goods twice.", "src/server.ts"],
  ["Refuse jobs larger than one megabyte", "The process ran out of memory when somebody sent a video, and every other customer was left without an answer.", "src/server.ts"],
  ["Write the clock of the database into each row", "Two machines with different clocks were fighting over the same work, because each thought that the other was late.", "src/queue/store.ts"],
  ["Replace the hand-written parser with a library", "Our own version was wrong about quotation marks in names, and nobody wanted to touch it.", "src/server.ts"],
  ["Let a worker say how much it can take", "This makes it possible to run small machines next to large ones, so that nobody has to pay for power they do not use.", "src/queue/store.ts"],
  ["Show waiting mail on a page", "This helps the people at the desk to see trouble early, without asking a developer to look into the database.", "src/server.ts"],
  ["Split the address book from the queue", "This allows other teams to use the addresses without starting any worker at all, which they asked for all summer.", "src/queue/store.ts"],
];
const more = TOLD.map(([title, why, file], at): MadeCommit => ({
  sha: sha(20 + at), parents: [sha(19 + at)], date: new Date(Date.UTC(2025, 6 + at * 2, 3)).toISOString(), message: `${title}\n\n${why}`, files: [`${90 + at} 12 ${file}`, "30 2 test/store.test.ts"],
})).reverse();
const built = await index();
const tell = (commits: readonly MadeCommit[]) => buildStory(built.index, built.files, { ...history(commits), readAt: "2026-11-01T00:00:00.000Z" });
const story = tell([...more, ...COMMITS]);
const questions = buildStoryQuestions(story, built.index);
const formOf = ({ id }: CodebaseQuestion) => /^why-(.+)-[0-9a-z]+$/.exec(id)![1]!;
const right = ({ question }: CodebaseQuestion) => question.choices!.find(({ id }) => id === question.correctAnswer)!.label;
const flat = (text: string) => text.replace(/\s+/g, " ");
/** Whether an answer is part of what was written, apart from the words it leaves out. */
const isFrom = (label: string, text: string) => { let at = 0; return label.replace(/^“…?|”$/g, "").split("[…]").every((part) => { at = flat(text).indexOf(part.trim(), at); return at >= 0; }); };

describe("questions about a story", () => {
  test("make a bank that can be stored", () => {
    expect(questions.length).toBeGreaterThanOrEqual(8);
    expect(validateQuestionBank({ schemaVersion: 1, repo: story.repo, seed: "keating", questions })).toBe(true);
    expect(questions.every(({ kind }) => kind === "why")).toBe(true);
    expect(new Set(questions.map(formOf)).size).toBeGreaterThanOrEqual(4);
  });

  test("offer what was said of this change against what was said of others", () => {
    const said = questions.filter((one) => ["problem", "loss", "aim"].includes(formOf(one)));
    expect(said.length).toBeGreaterThanOrEqual(3);
    for (const one of said) {
      const [title, why] = TOLD.find(([name]) => one.question.prompt.includes(`“${name}”`)) ?? COMMITS.map(({ message }) => message.split("\n\n")).find(([name]) => one.question.prompt.includes(`“${name}”`))!;
      expect(title).toBeTruthy();
      expect(isFrom(right(one), [why, one.quotes![0]!.text].join(" "))).toBe(true);
      expect(isFrom(right(one), one.quotes![0]!.text)).toBe(true);
      for (const { label } of one.question.choices!) if (label !== right(one)) expect(isFrom(label, one.quotes![0]!.text)).toBe(false);
      // Whoever chose another learns what that one belongs to.
      expect(one.question.explanation).toContain("belongs to “");
      expect(one.question.explanation).not.toContain(`“${title}”`);
    }
  });

  test("leave out the words that would give the answer away, in the wrong answers too", () => {
    const titles = new Map([...story.moments, ...story.threads].map(({ title }) => [title, topics(title)]));
    for (const one of questions.filter((each) => ["problem", "loss", "aim"].includes(formOf(each)))) {
      const [asked] = [...titles].find(([title]) => one.question.prompt.includes(`“${title}”`))!;
      const words = titles.get(asked)!;
      // What is left has no rare word of the title in it. "queue" and "job" stand in half of all the texts here.
      expect([...topics(right(one))].filter((word) => words.has(word) && !/^(?:queu|job|work)/.test(word))).toEqual([]);
    }
    const gaps = questions.filter(({ question }) => JSON.stringify([question.prompt, question.choices]).includes("“") && question.choices?.some(({ label }) => label.includes("[…]")));
    for (const { question } of gaps) expect(question.prompt).toContain("Where you see […], a word is left out");
  });

  test("ask which change it was, by what was said about it", () => {
    const changes = questions.filter((one) => formOf(one) === "change");
    expect(changes.length).toBeGreaterThanOrEqual(1);
    for (const one of changes) {
      const title = right(one).slice(1, -1);
      const told = /“(.+?)” Which/.exec(one.question.prompt)![1]!;
      expect(isFrom(`“${told}”`, one.quotes![0]!.text)).toBe(true);
      expect([...story.moments, ...story.threads].some((change) => change.title === title && change.reasons.some(({ quotes }) => quotes.some(({ text }) => text === one.quotes![0]!.text)) || ("problem" in change && change.problem?.text === one.quotes![0]!.text))).toBe(true);
    }
  });

  test("put turning points in the order they came, and never show them in that order", () => {
    const orders = questions.filter((one) => formOf(one) === "order");
    expect(orders.length).toBeGreaterThanOrEqual(1);
    for (const { question, quotes } of orders) {
      const dates = question.correctAnswers!.map((title) => story.moments.find((moment) => moment.title === title)!.date);
      expect([...dates].sort()).toEqual(dates);
      expect(question.items!.join()).not.toBe(question.correctAnswers!.join());
      expect(quotes).toHaveLength(dates.length);
      // The dates are for the answer, not for the question.
      expect(question.prompt).not.toMatch(/\d{4}/);
    }
  });

  test("ask about each change once", () => {
    const asked = questions.filter((one) => formOf(one) !== "order").map((one) => one.quotes![0]!.text + one.quotes![0]!.date);
    expect(new Set(asked).size).toBe(asked.length);
  });

  test("ask nothing about what was only guessed", () => {
    const guessed = structuredClone(story);
    for (const told of [...guessed.moments, ...guessed.threads]) told.reasons = told.reasons.map((reason) => ({ ...reason, basis: "inferred" as const }));
    for (const moment of guessed.moments) moment.problem = null, moment.turnedDown = [];
    expect(buildStoryQuestions(guessed, built.index)).toEqual([]);
    // Nor when nobody said anything at all.
    expect(buildStoryQuestions(tell(COMMITS.map(({ message, ...commit }) => ({ ...commit, message: message.split("\n")[0]! }))), built.index).filter((one) => formOf(one) !== "order")).toEqual([]);
  });

  test("are the same for a seed, others for another, and as many as are wanted", () => {
    const shown = (all: readonly CodebaseQuestion[]) => all.map(({ question }) => JSON.stringify(question));
    expect(buildStoryQuestions(story, built.index, { seed: "keating" })).toEqual(questions);
    expect(shown(buildStoryQuestions(story, built.index, { seed: "another" }))).not.toEqual(shown(questions));
    expect(buildStoryQuestions(story, built.index, { count: 3 })).toHaveLength(3);
    expect(buildStoryQuestions(story, built.index, { count: 0 })).toEqual([]);
    expect(buildStoryQuestions(story, built.index, { count: Number.NaN })).toEqual([]);
  });

  test("ask for the way that was taken, when a decision names those that were weighed", async () => {
    const record = "# Where the new queue is written\n\n* Status: accepted\n* Date: 2025-08-01\n\n## Context and Problem Statement\n\nThe new queue has to be written while shops go on using the old one. Where do we do that work?\n\n## Considered Options\n\n* In a repository of its own\n* On a branch that lives for a year\n* In a folder beside the old queue\n\n## Decision Outcome\n\nChosen option: \"In a folder beside the old queue\", because every fix to the old one can be carried over on the same day.\n";
    const other = await index({ ...Object.fromEntries(built.files), "docs/adr/0001-where-the-new-queue-is-written.md": record });
    const decided: CodebaseStory = buildStory(other.index, other.files, { ...history([{ sha: sha(40), parents: [sha(27)], date: "2025-08-01T10:00:00Z", message: "Decide where to write the new queue", files: ["30 0 docs/adr/0001-where-the-new-queue-is-written.md"] }, ...COMMITS]), readAt: "2026-11-01T00:00:00.000Z" });
    const [choice] = buildStoryQuestions(decided, other.index).filter((one) => formOf(one) === "choice");
    expect(choice?.question.prompt).toContain("The new queue has to be written while shops go on using the old one.");
    expect(right(choice!)).toBe("“In a folder beside the old queue”");
    expect(choice!.question.choices!.map(({ label }) => label).sort()).toEqual(["“In a folder beside the old queue”", "“In a repository of its own”", "“On a branch that lives for a year”"]);
    expect(choice!.citations.map(({ path }) => path)).toEqual(["docs/adr/0001-where-the-new-queue-is-written.md"]);
  });
});

test("a question about a moving part names the part that is changed most", async () => {
  const files = { ...Object.fromEntries(built.files), "tools/lint.ts": "export const lint = 1;\n".repeat(40), "site/page.ts": "export const page = 1;\n".repeat(40), "lib/shape.ts": "export const shape = 1;\n".repeat(40) };
  const other = await index(files);
  const busy = Array.from({ length: 12 }, (_, at): MadeCommit => ({ sha: sha(60 - at), parents: [sha(59 - at)], date: new Date(Date.UTC(2026, 9, 28 - at * 2)).toISOString(), message: at % 3 ? `Draw part ${at} of the page` : `Draw part ${at} of the page\n\nThe old page was broken on small screens, so that nobody could read step ${at}.`, files: ["20 4 site/page.ts"] }));
  const early = ["tools/lint.ts", "lib/shape.ts", "site/page.ts", "src/server.ts"].map((file, at): MadeCommit => ({ sha: sha(40 - at), parents: [sha(39 - at)], date: new Date(Date.UTC(2025, 5, 9 - at)).toISOString(), message: `Write ${file}`, files: [`40 0 ${file}`] }));
  const moving = buildStory(other.index, other.files, { ...history([...busy, ...early, ...COMMITS]), readAt: "2026-11-01T00:00:00.000Z" });
  const [one] = buildStoryQuestions(moving, other.index).filter((each) => formOf(each) === "moving");
  expect(one).toBeDefined();
  expect(right(one!)).toBe("`site`");
  expect(one!.question.explanation).toContain(moving.direction.parts.find(({ module }) => module === "site")!.text);
  // An index of another commit has other parts, so nothing is said about them.
  expect(buildStoryQuestions(moving, { ...other.index, modules: other.index.modules.slice(1) }).filter((each) => ["moving", "settled"].includes(formOf(each)))).toEqual([]);
});
