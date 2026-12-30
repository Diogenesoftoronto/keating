/** Why a change was made: which words are taken for a problem, a reason or an alternative, and which are left where they are. */
import { describe, expect, test } from "bun:test";
import { reasonsBehind, type HistoryCommit, type HistoryDiscussion } from "../shared/codebase/index.js";
import { tellsBefore, wasWeighed } from "../shared/codebase/story/cues.js";
import { readChangelogs } from "../shared/codebase/story/documents.js";
import { readMessage, shortTitle } from "../shared/codebase/story/messages.js";
import { itemQuote } from "../shared/codebase/story/notes.js";
import { asShown, cutsOf, isWhole, quoteAround, readable, readability, sentencesOf } from "../shared/codebase/story/text.js";

const commit = (message: string, more: Partial<HistoryCommit> = {}): HistoryCommit => ({ sha: "a".repeat(40), author: "Ada Writer", handle: "ada", coAuthors: [], date: "2024-05-01T10:00:00Z", message, parents: 1, files: [{ path: "src/reader.ts", additions: 40, deletions: 20 }], ...more });
const issue = (more: Partial<HistoryDiscussion>): HistoryDiscussion => ({ kind: "issue", number: 7, title: "", body: "", author: "bo", url: "https://github.com/a/b/issues/7", openedAt: "2024-04-01T10:00:00Z", closedAt: null, state: "closed", labels: [], comments: 0, support: 0, ...more });
const why = (message: string) => reasonsBehind({ commit: commit(message) });

describe("a problem", () => {
  test("is what was wrong before the change, in the words of whoever mended it", () => {
    const { problem, reasons } = why("Keep the queue in order\n\nJobs were lost when a worker crashed.\n\nKeeping them until they are done means that a crash costs nothing but time.");
    expect(problem?.text).toBe("Jobs were lost when a worker crashed.");
    expect(reasons[0]!.quotes.map(({ text }) => text)).toEqual(["Keeping them until they are done means that a crash costs nothing but time."]);
  });

  // Every one of these once stood on a page under "The problem", and says what the change did.
  test.each([
    "Open-ended questions (short-answer, transfer, essay) no longer get a pass/fail by exact string match.",
    "The developer review panel leads with what needs attention and drops the empty rows.",
    "Run on the base build, failures are the open handoff items and nothing else.",
    "Draft delivery state makes the opening a receipt the app supplies, so a continuation never claims text that was not shown.",
    "v1 bundles are rejected with an explicit message.",
    "The parser now fails with a clear error instead of hanging.",
  ])("is not what the change does: %s", (said) => {
    expect(tellsBefore(said)).not.toBe("trouble");
    expect(why(`Judge the answers with a model\n\n${said}`).problem).toBeNull();
  });

  test("is told best by whoever reported it", () => {
    const { problem, reasons } = reasonsBehind({ commit: commit("Read tabs as four spaces\n\nFixes #7"), issues: [issue({ title: "Tabs break the outline", body: "The outline is wrong for every file with tabs.\n\nIt works with spaces.", comments: 3 })] });
    expect(problem).toEqual({ text: "The outline is wrong for every file with tabs.", source: "issue:7" });
    expect(reasons).toEqual([{ kind: "bug", basis: "linked", text: "Reported four weeks earlier, in an issue with three replies.", quotes: [problem!] }]);
  });
});

describe("a reason", () => {
  test("is not a pointer to where it was discussed", () => {
    const { problem, reasons } = why("Keep lists as they are\n\nMajor discussion of the issue is in #248.\n\nPeople expect the same list back, because that is what every other library does.");
    expect(problem).toBeNull();
    expect(reasons.flatMap(({ quotes }) => quotes.map(({ text }) => text))).toEqual(["People expect the same list back, because that is what every other library does."]);
  });
});

describe("an alternative", () => {
  test.each([
    "We considered a second connection, but it would have doubled the load.",
    "An alternative would be to keep the list in memory.",
    "I chose a plain file over a database because nobody has to run one.",
    "We decided against a cache, since it is hard to empty at the right moment.",
  ])("was weighed: %s", (said) => expect(wasWeighed(said)).toBe(true));

  test.each([
    "v1 bundles are rejected with an explicit message",
    "RepoSource.readDiff is replaced by readChange",
    "The old helper was removed in favour of the new one.",
    "Use a map instead of an object.",
    "Callers can choose another colour.",
  ])("was not merely replaced or refused: %s", (said) => {
    expect(wasWeighed(said)).toBe(false);
    expect(why(`Read changes from the forge\n\n${said}`).turnedDown).toEqual([]);
  });
});

describe("an attempt", () => {
  const said = "I tried to change the address in a hook, but hooks cannot do that.";

  test("was turned down only by whoever made the change", () => {
    const told = (more: Partial<HistoryDiscussion>) => reasonsBehind({ commit: commit("Add a base address\n\nFixes #7"), issues: [issue({ title: "Addresses are joined twice", body: `Every address is joined twice when it is already whole.\n\n${said}`, ...more })] }).turnedDown.map(({ text }) => text);
    expect(told({ author: "bo" })).toEqual([]);
    expect(told({ author: "Ada" })).toEqual([said]);
    expect(told({ author: "bo", replies: [{ author: "ada", date: "2024-04-02T00:00:00Z", body: said }] })).toEqual([said]);
  });

  test("says nothing about the change when it was one to test it", () => {
    expect(why("Add a base address\n\nI also wanted to write tests for relative addresses, but the runtime does not support them.").turnedDown).toEqual([]);
  });
});

test("a remark on something else is no reason", () => {
  for (const said of ["But I didn't remove every marker, because some are still needed.", "Note that this works in another way than before. We can change it, so that both are the same."]) {
    expect(why(`Remove some markers\n\n${said}`).reasons.filter(({ basis }) => basis !== "inferred")).toEqual([]);
  }
});

test("nobody is said to have been silent when not everything was read", () => {
  const [reason] = why('Revert "Add a base address" (#51)').reasons;
  expect(reason).toMatchObject({ kind: "undo", basis: "inferred", text: "It takes an earlier change back. Keating found no reason for that in what was written." });
});

test("a guess counts a line that was edited once on each side, and not as two that changed", () => {
  const guess = (...files: Array<[path: string, additions: number, deletions: number]>) => reasonsBehind({ commit: commit("Fix the bell", { files: files.map(([path, additions, deletions]) => ({ path, status: "modified", additions, deletions })) }) }).reasons[0]!.text;
  expect(guess(["src/bell.ts", 1, 1])).toBe("This looks like a fix: it adds one line and removes one in one file.");
  expect(guess(["src/bell.ts", 0, 3])).toBe("This looks like a fix: it removes three lines in one file.");
  expect(guess(["src/bell.ts", 3, 1], ["test/bell.test.ts", 6, 0])).toBe("This looks like a fix: it adds nine lines and removes one in two files, a test among them.");
});

describe("the kind of a change", () => {
  const later = "\n\nA failure is shown at once, and the outline no longer breaks on an error or a crash.";
  test.each([
    ["Read GitHub repositories, pull requests and commits", null], ["Outline TypeScript, Python, Go and Rust", null], ["Add model-judged grading of open questions", "need"], ["Question feedback: System One judges the draft", null], ["Show drafting progress while a reply is checked", null],
    ["Gate sign-in step; dropdowns for pronouns and languages", null], ["fix: keep the last line", "bug"], ["Stop the reader from hanging when a file is empty and the server is wrong", "bug"], ["Fast/slow replies, pictures and previews", null],
  ] as const)("comes from its title and not from its message: %s", (title, kind) => expect(readMessage(title + later).kind).toBe(kind));

  test("comes from a label or a closed report when the title does not say", () => {
    const change = { commit: commit("Read tabs as four spaces\n\nPeople use both, so that both have to work.") };
    expect(reasonsBehind(change).reasons[0]!.kind).toBe("design");
    expect(reasonsBehind({ ...change, issues: [issue({ title: "Tabs", labels: ["bug"] })] }).reasons[0]!.kind).toBe("bug");
    expect(reasonsBehind({ ...change, pull: issue({ kind: "pull", title: "Read tabs", labels: ["enhancement"] }) }).reasons[0]!.kind).toBe("need");
  });
});

describe("a quote", () => {
  const quote = (text: string, at: number) => quoteAround(readable(text), sentencesOf(readable(text)), at);

  test("is never cut inside quotation marks or brackets", () => {
    expect(quote("Work the 'O Me! O Life!' philosophy into the core mission of the tutor. Then ship it.", 0)).toStartWith("Work the 'O Me! O Life!' philosophy into the core mission of the tutor.");
    expect(sentencesOf("He said (it works. Mostly.) and left it at that. Then we fixed it for good.").map(({ text }) => text)).toEqual(["He said (it works. Mostly.) and left it at that.", "Then we fixed it for good."]);
  });

  test("is dropped when one of them has no other half", () => {
    for (const broken of ["O Life!' philosophy into the core mission of the tutor", "Stray (open bracket that nobody closed in the end.", "A quotation “that begins and goes on for ever and ever."]) { expect(isWhole(broken)).toBe(false); expect(readability(broken)).toBe(0); }
    expect(isWhole("The users' data isn't theirs in the '90s sense :)")).toBe(true);
  });

  test("keeps a sentence that a line break or a list item runs through", () => {
    expect(sentencesOf("When a route takes its path from a parameter and another one uses the same\nparam name, the second is hidden behind the first.").map(({ text }) => text)).toHaveLength(1);
    expect(sentencesOf("- It reads the file\n  once and keeps it\n- It writes it back").map(({ text, isItem }) => [text, isItem])).toEqual([["It reads the file\n  once and keeps it", true], ["It writes it back", true]]);
  });

  test("does not stop where a list or an example has to follow", () => {
    const { reasons } = why("Check error handlers in order\n\nThis allows adding error handlers like this:\n\n    app.handle(404)\n");
    expect(reasons.flatMap(({ quotes }) => quotes)).toEqual([]);
  });

  test("shows a cut only where the sentence goes on", () => {
    const shown = (text: string, whole: string) => asShown({ text, ...cutsOf(text, whole) });
    const words = "Postbox keeps a job until its worker is done";
    expect(shown(words, `We decided that ${words}, whatever happens.`)).toBe(`… ${words} …`);
    expect(shown(words, `Three things hold here: ${words}:\n\n- it is kept\n- it is counted`)).toBe(`… ${words} …`);
    // The end of a sentence, of a paragraph, of an item or of a message is no cut, and neither is a line break of the author's.
    for (const whole of [`It is slow. ${words}. It is safe.`, `# Jobs\n\n${words}\n\nMore about it.`, `- ${words}\n- another thing`, `${words}\nCloses #12`, `* ${words}`]) expect(shown(words, whole)).toBe(words);
    expect(shown("a job stays until\nits worker is done", "a job stays until\nits worker is done")).toBe("a job stays until\nits worker is done");
    // A number in front of an item or behind it is none of its words, and what a package file says of itself stands between quotation marks.
    for (const whole of [`- 907a2a4: ${words} (#21)`, `- ${words} by @bo in https://github.com/acme/postbox/pull/21`, `{\n  "description": "${words}",\n}`]) expect(shown(words, whole)).toBe(words);
    // The brackets of a link are left out of a quote, and it is still found.
    expect(shown("Reads WSGI files", "Reads [WSGI] files and nothing else.\n\n[wsgi]: https://example.com")).toBe("Reads WSGI files …");
    expect(cutsOf("words from nowhere", "Another text.")).toEqual({});
  });
});

describe("a title", () => {
  test("ends where a clause does", () => {
    expect(shortTitle("Add a new `--hyperlink-format` flag that turns file paths into hyperlinks", 46)).toBe("Add a new `--hyperlink-format` flag");
    expect(shortTitle("Added the public download, privacy, and terms pages to the web app", 40)).toEndWith("…");
  });

  test("is a release when the title says so", () => {
    for (const line of ["Release 4.0.15", "chore: bump version to 2.1.0", "v1.0.0", "Post release version bump to 4.0.1"]) expect(readMessage(line).isRoutine).toBe(true);
    expect(readMessage("Release 4.0.15: time-aware tutoring").isRoutine).toBe(false);
    expect(readMessage("Switch to neostandard").isRoutine).toBe(true);
  });
});

test("a changelog is known by any of its usual names", () => {
  const notes = "# [2.5.3](https://example.com/v2.5.3)\n\n* Only load weights from safe files, which keeps harmful code out\n";
  for (const name of ["CHANGELOG.md", "update_log.md", "docs/release-notes.md", "WhatsNew.txt", "change_log.rst", "version-history.md"]) expect(readChangelogs(new Map([[name, name.endsWith(".rst") ? "2.5.3\n=====\n\n* Only load weights\n" : notes]])).map(({ version }) => version)).toEqual(["2.5.3"]);
  for (const name of ["update_log.py", "login_log.md", "tests/changelog.md", "news-reader.md"]) expect(readChangelogs(new Map([[name, notes]]))).toEqual([]);
});

test("a changelog item under a verb keeps the verb", () => {
  const [entry] = readChangelogs(new Map([["History.md", "4.0.0 / 2014-04-09\n==================\n\n  * remove:\n    - node 0.8 support\n    - `app.configure` - use logic in your own app code\n  * add:\n    - `app.route()`\n"]]));
  expect(entry!.items.map(({ text, lead }) => [lead?.label, text])).toEqual([["remove", "node 0.8 support"], ["remove", "`app.configure` - use logic in your own app code"], ["add", "`app.route()`"]]);
});

test("a changelog item is quoted without the id in front of it, and never from the middle", () => {
  const quoted = (text: string) => itemQuote({ text, line: 1, endLine: 1, under: "", numbers: [] })?.text ?? null;
  expect(quoted("07f23c7: Read everything in a single loop")).toBe("Read everything in a single loop");
  expect(quoted("Read everything in a single loop  a8a3a26")).toBe("Read everything in a single loop");
  expect(quoted("Read the calendar from 20250101")).toBe("Read the calendar from 20250101");
  expect(quoted("The `store::Db::queued` method has been dropped. This also means that the old queue is not checked.")).toBe("The `store::Db::queued` method has been dropped.");
  expect(quoted("Gone. This also means that the old queue is not checked any more.")).toBeNull();
});

test("a hostile message costs no more time than another", () => {
  const long = 24_000;
  const texts = [
    "a".repeat(long), " ".repeat(long), "because ".repeat(long / 8), "so that the ".repeat(long / 12), "since a b c d e f ".repeat(long / 18), "was were not never ".repeat(long / 19), "we first tried ".repeat(long / 15), "instead of x ".repeat(long / 13), "the old thing was ".repeat(long / 18),
    "(".repeat(long), "\"' ".repeat(long / 3), "`".repeat(long), "- ".repeat(long / 2), "Fixes #1, ".repeat(long / 10), "[a](".repeat(long / 4), "a.b.".repeat(long / 4), "bump version to v ".repeat(long / 18), "1.2.3-".repeat(long / 6), "fix wip more ".repeat(long / 13), "prevented a b c from ".repeat(long / 21), "\n\n".repeat(long / 2), "a\n".repeat(long / 2),
    "update dependencies and ".repeat(long / 24), "Signed-off-by: ".repeat(long / 15), "bug in the a b c where ".repeat(long / 23), "caused a b c d e f ".repeat(long / 19), "used to be ".repeat(long / 11), "considered an alternative ".repeat(long / 26),
  ];
  for (const text of texts) for (const message of [text, `Change the reader\n\n${text}`]) {
    const took = () => { const start = performance.now(); reasonsBehind({ commit: commit(message), issues: [issue({ title: text.slice(0, 400), body: text })] }); return performance.now() - start; };
    // A busy machine is slow now and then, a pattern that runs away is slow every time.
    expect([1, 2, 3].some(() => took() < 1500)).toBe(true);
  }
}, 60_000);
