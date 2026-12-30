/** A real commit as a question: worth a guess, small enough to hold in mind, and fair. */
import { beforeAll, describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import { buildCourse, courseChange, courseLessons, findCourseChange, gradeChange, pastCourseChange, validateCodebaseCourse, withChange, worthPredicting } from "../shared/codebase/course.js";
import { createMemorySource, type RepoChange, type RepoDiffFile } from "../shared/codebase/source.js";
import type { HistoryCommit } from "../shared/codebase/story-types.js";
import type { CodebaseIndex } from "../shared/codebase/types.js";
import { NOTES } from "./fixtures/codebase/notes-repository.js";

let index: CodebaseIndex;
beforeAll(async () => { ({ index } = await buildCodebaseIndex(createMemorySource({ files: NOTES, name: "jotter" }))); });

const touch = (path: string, additions = 4, deletions = 1): RepoDiffFile => ({ path, status: "modified", additions, deletions });
const commit = (title: string, files: RepoDiffFile[], more: Partial<RepoChange> = {}): RepoChange => ({
  kind: "commit", number: null, title, body: null, author: null, date: null, url: "https://example.org", state: null, from: "a".repeat(40), to: "b".repeat(40), files, ...more,
});

describe("which commits are worth a guess", () => {
  test("those that say what they are about, and not the housekeeping", () => {
    for (const subject of ["Keep the order of notes when a word appears twice", "fix: find notes by the start of a word", "Add a limit to how many notes a search returns", "Update the ranking so newer notes come first", "Keep the comment lines of a note"]) expect([subject, worthPredicting(subject)]).toEqual([subject, true]);
    for (const subject of ["Merge pull request #12 from a/b", "Bump yaml from 2.0 to 2.1", "v2.3.1", "chore(deps): update everything", "docs: say how to install it", "Fix typo in the readme", "Update dependencies again", "[ci] run on every push", "Release 4.0.0 at last", "small tweaks and bug fixes to docs", "Correct two typos on the way", "Oops"]) expect([subject, worthPredicting(subject)]).toEqual([subject, false]);
  });
});

describe("a commit as a question", () => {
  test("offers the files it touched among others that stand close to them", () => {
    const question = courseChange(index, commit("Rank newer notes first", [touch("src/search/rank.ts"), touch("README.md"), touch("test/notebook.test.ts")]))!;
    expect(question).toMatchObject({ from: "a".repeat(40), to: "b".repeat(40), title: "Rank newer notes first" });
    expect(question.files.filter((file) => file.touched).map((file) => file.path).sort()).toEqual(["src/search/rank.ts", "test/notebook.test.ts"]);
    // The file that uses it and one from its own folder are the ones worth telling apart.
    expect(question.files.map((file) => file.path)).toEqual(expect.arrayContaining(["src/notebook.ts", "src/search/words.ts"]));
  });

  test("says what each file is for, and takes off for files that were not touched", () => {
    const question = courseChange(index, commit("Rank newer notes first", [touch("src/search/rank.ts"), touch("test/notebook.test.ts")]))!;
    expect(question.files.find((file) => file.path === "src/search/rank.ts")!.about).toBe("Defines `rankNotes` and `scoreNote`.");
    const [one, two] = question.files.filter((file) => file.touched).map((file) => file.path);
    const other = question.files.find((file) => !file.touched)!.path;
    expect([[one!, two!], [one!], [one!, two!, other], [other], []].map((paths) => gradeChange(question, paths))).toEqual([1, 0.5, 0.5, 0, 0]);
  });

  test("does not describe a file by an export that has no name", async () => {
    const { index: scripts } = await buildCodebaseIndex(createMemorySource({ name: "query", files: {
      "package.json": `{ "name": "query", "main": "lib/index.js" }\n`,
      "lib/index.js": `module.exports = { parse: require("./parse"), stringify: require("./stringify") };\n`,
      "lib/parse.js": `function splitKeys(text) {\n  return text.split("&");\n}\n\nmodule.exports = function (text) {\n  return splitKeys(text);\n};\n`,
      "lib/stringify.js": `module.exports = function (rows) {\n  return rows.join("&");\n};\n`,
      "lib/formats.js": `function plusForSpace(text) {\n  return text.replace(/ /g, "+");\n}\n\nmodule.exports = { plusForSpace };\n`,
    } }));
    const about = Object.fromEntries(courseChange(scripts, commit("Keep empty keys apart", [touch("lib/parse.js")]))!.files.map((file) => [file.path, file.about]));
    expect([about["lib/parse.js"], about["lib/stringify.js"]]).toEqual(["Defines `splitKeys`.", ""]);
  });

  test("is left alone when guessing would be pointless or hopeless", () => {
    const small = [touch("src/search/rank.ts")];
    expect(courseChange(index, commit("Rank newer notes first", small))).not.toBeNull();
    // A title that names every file leaves nothing to guess; one that names some of them does.
    for (const title of ["Change rank.ts again", "Change `rank` again", "rank: keep the newest first"]) expect([title, courseChange(index, commit(title, small))]).toEqual([title, null]);
    expect(courseChange(index, commit("rank: keep the newest first", [...small, touch("src/search/words.ts")]))).not.toBeNull();
    expect(courseChange(index, commit("Rank newer notes first", [touch("src/search/rank.ts", 400)]))).toBeNull();
    expect(courseChange(index, commit("Say more in the documents", [touch("README.md"), touch("docs/format.md")]))).toBeNull();
    expect(courseChange(index, commit("Test the notebook more", [touch("test/notebook.test.ts")]))).toBeNull();
    expect(courseChange(index, commit("Rank newer notes first", small, { incomplete: true }))).toBeNull();
    expect(courseChange(index, commit("Move everything somewhere", index.files.filter((file) => file.category === "source").map((file) => touch(file.path, 1))))).toBeNull();
  });

  test("is the same for everyone, tells the truth about every file, and always leaves something to choose", () => {
    const code = () => index.files.filter((file) => file.category === "source" || file.category === "test").map((file) => file.path);
    fc.assert(fc.property(fc.uniqueArray(fc.nat({ max: 40 }), { maxLength: 6 }), fc.integer({ min: 0, max: 60 }), (chosen, lines) => {
      const all = index.files.map((file) => file.path);
      const change = commit("Do something worth a guess", [...new Set(chosen.map((at) => all[at % all.length]!))].map((path) => touch(path, lines, 0)));
      const question = courseChange(index, change);
      expect(courseChange(index, change)).toEqual(question);
      if (!question) return;
      const paths = question.files.map((file) => file.path);
      expect(new Set(paths).size).toBe(paths.length);
      expect(paths.length).toBeLessThanOrEqual(7);
      expect(question.files.filter((file) => !file.touched).length).toBeGreaterThanOrEqual(2);
      for (const { path, touched } of question.files) { expect(code()).toContain(path); expect(touched).toBe(change.files.some((file) => file.path === path)); }
      for (const { path } of change.files) if (code().includes(path)) expect(paths).toContain(path);
    }));
  });
});

describe("a change found in the past of a repository", () => {
  const past = (...changes: RepoChange[]) => {
    const opened: string[] = [];
    return {
      opened,
      listCommits: async () => changes.map(({ to, title }) => ({ sha: to, subject: title, author: null, date: null })),
      readChange: async ({ commit: sha }: { commit: string }) => { opened.push(sha); return changes.find(({ to }) => to === sha)!; },
    };
  };
  const [large, small, older] = [commit("Write the ranking anew", [touch("src/search/rank.ts", 900)], { to: "1".repeat(40) }), commit("Rank newer notes first", [touch("src/search/rank.ts")], { to: "2".repeat(40) }), commit("Read a word at a time", [touch("src/search/words.ts")], { to: "3".repeat(40) })];

  test("is the newest that can be asked about, and no older one is opened", async () => {
    const source = past(commit("Bump yaml", [touch("package.json")], { to: "0".repeat(40) }), large, small, older);
    const found = await findCourseChange(index, source);
    expect(found?.change).toBe(small);
    expect(found?.question).toEqual(courseChange(index, small)!);
    expect(source.opened).toEqual([large.to, small.to]);
    expect(await findCourseChange(index, past(large))).toBeUndefined();
  });

  test("comes out of a history that was read, as far back as that goes", () => {
    const written = (sha: string, message: string, files?: RepoDiffFile[], parents = 1): HistoryCommit => ({ sha: sha.repeat(40), message, author: "Mira Olsen", handle: null, coAuthors: [], date: "2026-11-01T10:00:00Z", parents, ...(files ? { files } : {}) });
    const housework = Array.from({ length: 80 }, () => written("0", "Bump yaml", [touch("package.json")]));
    const line = [...housework, written("1", "Write the ranking anew", [touch("src/search/rank.ts", 900)]), written("2", "Rank newer notes first\n\nPeople asked for it.", [touch("src/search/rank.ts")]), written("3", "Keep notes", [touch("src/notebook.ts")], 0)];
    expect(pastCourseChange(index, { commits: line })).toEqual({ ...courseChange(index, small)!, from: "3".repeat(40) });
    // Beside a branch, the next commit in the list need not be the one before.
    expect(pastCourseChange(index, { commits: [written("9", "Merge the ranking", undefined, 2), ...line] })?.from).toBeNull();
    expect(pastCourseChange(index, { commits: line.map(({ files: _, ...commit }) => commit) })).toBeUndefined();
  });

  test("takes the place that a course keeps for one, and none that is taken", () => {
    const course = buildCourse(index, new Map(Object.entries(NOTES)));
    const places = (one: typeof course) => courseLessons(one).flatMap(({ lesson }) => lesson.activities).flatMap((activity) => activity.kind === "change" ? [activity.change] : []);
    expect(places(course)).toEqual([null]);
    const [first, second] = [courseChange(index, small)!, courseChange(index, older)!];
    const filled = withChange(course, first);
    expect(places(filled)).toEqual([first]);
    expect(places(withChange(filled, second))).toEqual([first]);
    expect(validateCodebaseCourse(filled)).toBe(true);
    // Nothing else is different, and the course that was given is as it was.
    expect(places(course)).toEqual([null]);
    expect(filled.units.map(({ checkpoint }) => checkpoint)).toEqual(course.units.map(({ checkpoint }) => checkpoint));
  });
});
