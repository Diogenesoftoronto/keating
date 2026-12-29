/** A real commit as a question: worth a guess, small enough to hold in mind, and fair. */
import { beforeAll, describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import { courseChange, gradeChange, worthPredicting } from "../shared/codebase/course.js";
import { createMemorySource, type RepoChange, type RepoDiffFile } from "../shared/codebase/source.js";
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
    for (const subject of ["Keep the order of notes when a word appears twice", "fix: find notes by the start of a word", "Add a limit to how many notes a search returns", "Update the ranking so newer notes come first"]) expect([subject, worthPredicting(subject)]).toEqual([subject, true]);
    for (const subject of ["Merge pull request #12 from a/b", "Bump yaml from 2.0 to 2.1", "v2.3.1", "chore(deps): update everything", "docs: say how to install it", "Fix typo in the readme", "Update dependencies again", "[ci] run on every push", "Release 4.0.0 at last", "Oops"]) expect([subject, worthPredicting(subject)]).toEqual([subject, false]);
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

  test("is left alone when guessing would be pointless or hopeless", () => {
    const small = [touch("src/search/rank.ts")];
    expect(courseChange(index, commit("Rank newer notes first", small))).not.toBeNull();
    expect(courseChange(index, commit("Change rank.ts again", small))).toBeNull();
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
