/** Why a change was made, put together from whatever was read about it. Everything here is made up. */
import { describe, expect, test } from "bun:test";
import type { AskedSession, Discussion, HistoryCommit, HistoryDiscussion, RepoChange } from "../shared/codebase/index.js";
import { asShown, authorsWords, isSilent, isTold, saysMore, shortNumber, silenceOf, tellOnce, titleOf, whatWasSaid, whyChange, whyReview } from "../shared/codebase/index.js";

const id = (letter: string) => letter.repeat(40);
const commit = (letter: string, message: string, more: Partial<HistoryCommit> = {}): HistoryCommit =>
  ({ sha: id(letter), message, author: "Mira Olsen", handle: "mira", coAuthors: [], date: "2026-03-04T10:00:00Z", parents: 1, url: `https://github.com/acme/queue/commit/${id(letter)}`, ...more });
const session = (letter: string, prompt: string, more: Partial<AskedSession> = {}): AskedSession =>
  ({ id: `a3b2c4d5e6f7-${letter}`, commit: id(letter), date: "2026-03-04T09:00:00Z", prompts: [prompt], agent: "Claude Code", url: "https://raw.githubusercontent.com/acme/queue/x/0/prompt.txt", files: [], ...more });
const discussion = (kind: "issue" | "pull", number: number, title: string, body: string, author: string): HistoryDiscussion =>
  ({ kind, number, title, body, author, url: `https://github.com/acme/queue/${kind === "pull" ? "pull" : "issues"}/${number}`, openedAt: "2026-03-01T08:00:00Z", closedAt: "2026-03-05T08:00:00Z", state: kind === "pull" ? "merged" : "closed", labels: [], comments: 2, support: 1 });

const REQUEST = "Retry a job three times before giving up, because one lost connection should not lose the whole order.";
const RETRIES = commit("a", "Retry failed jobs\n\nA job that failed once was dropped without a word, because the worker swallowed the error.");
const ISSUE = discussion("issue", 12, "Orders vanish when the database restarts", "We lost four orders last night. When the database restarts, every job that is running fails and is never tried again.", "tomas");
const PULL = discussion("pull", 14, "Retry failed jobs", "Jobs are tried three times now, so that a short outage does not lose any of them.\n\nFixes #12", "mira");

describe("why one change was made", () => {
  test("puts what was asked for before what the commit says, and keeps the two apart", () => {
    const change = whyChange(RETRIES, { sessions: [session("a", REQUEST), session("b", "Something about another commit.")] });
    expect(change).toMatchObject({ title: "Retry failed jobs", isRoutine: false, also: [] });
    expect(change.asked).toEqual([{ text: REQUEST, source: "session:a3b2c4d5e6f7-a" }]);
    const said = whatWasSaid(change);
    expect(said.map(({ label }) => label)).toEqual(["What was asked for", "The commit message says"]);
    expect(said[0]!.source).toMatchObject({ kind: "session", title: "Asked of Claude Code", by: null, date: "2026-03-04T09:00:00.000Z" });
    expect(said[1]!.quotes[0]!.text).toContain("because the worker swallowed the error");
    expect(said[1]!.source).toMatchObject({ kind: "commit", by: "Mira Olsen", url: RETRIES.url, date: "2026-03-04T10:00:00.000Z" });
    expect(isTold(change)).toBe(true);
  });

  test("a session counts for a file only when it changed that file, or does not say what it changed", () => {
    const evidence = { sessions: [session("a", REQUEST, { files: ["src/worker.ts"] })] };
    expect(whyChange(RETRIES, evidence, "src/worker.ts").asked.length).toBe(1);
    expect(whyChange(RETRIES, evidence, "README.md").asked).toEqual([]);
    expect(whyChange(RETRIES, { sessions: [session("a", REQUEST)] }, "README.md").asked.length).toBe(1);
  });

  test("the words of the pull request come next, and the issue it answers is told as the problem", () => {
    const change = whyChange(commit("a", "Retry failed jobs (#14)"), { sessions: [session("a", REQUEST)], discussion: { pull: PULL, issues: [ISSUE] } });
    expect(whatWasSaid(change).map(({ label }) => label)).toEqual(["What was asked for", "The pull request says", "The problem it answers"]);
    expect(whatWasSaid(change, { problemFirst: true, proposal: "patch" }).map(({ label }) => label)).toEqual(["The problem it answers", "What was asked for", "The patch says"]);
    const problem = whatWasSaid(change, { problemFirst: true })[0]!;
    expect(problem.source).toMatchObject({ kind: "issue", title: ISSUE.title, by: "tomas", url: ISSUE.url });
    expect(ISSUE.body).toContain(problem.quotes[0]!.text);
  });

  test("a commit that the forge made itself is by whoever opened its pull request, once that is known", () => {
    const merged = commit("a", "Retry failed jobs", { author: "", handle: null });
    expect([whyChange(merged).by, whyChange(merged, { discussion: { pull: PULL, issues: [] } }).by, whyChange(RETRIES, { discussion: { pull: { ...PULL, author: "tomas" }, issues: [] } }).by]).toEqual([null, "mira", "Mira Olsen"]);
  });

  test("nothing said is not made up: what remains is a guess, and it does not count as told", () => {
    const quiet = commit("c", "Fix worker loop", { files: [{ path: "src/worker.ts", additions: 4, deletions: 2 }] });
    const change = whyChange(quiet);
    expect(change.reasons).toMatchObject([{ basis: "inferred", quotes: [] }]);
    expect(isTold(change)).toBe(false);
    expect(whatWasSaid(change)).toEqual([]);
    // Whoever asked has said it, so there is nothing to guess.
    expect(whyChange(quiet, { sessions: [session("c", REQUEST)] }).reasons).toEqual([]);
  });

  test("a reason that is not recognised is never called missing: the words are shown as they begin", () => {
    const words = (message: string) => whatWasSaid(whyChange(commit("c", message))).flatMap(({ quotes }) => quotes.map(({ text }) => text));
    const unheard = whyChange(commit("c", "Read orders in batches\n\nGoing to the disk for every single order is very heavy. It prefers many at once.\n\nA batch holds fifty orders."));
    expect(isTold(unheard)).toBe(false);
    expect(isSilent(unheard)).toBe(false);
    expect(whatWasSaid(unheard)).toMatchObject([{ label: "The commit message says", quotes: [{ text: "Going to the disk for every single order is very heavy. It prefers many at once." }], source: { by: "Mira Olsen" } }]);
    // Few words can be all there is to say, and a list has a first item.
    expect(words("Remove the cache\n\ntoo specific")).toEqual(["too specific"]);
    expect(words("Tidy the worker\n\n* read the limit once at the start\n* name the loop")).toEqual(["read the limit once at the start"]);
    // What only says the title again, points elsewhere or announces a list says nothing here.
    expect(words("Read orders in batches\n\nread the orders in batches")).toEqual([]);
    expect(words(`Revert "Read orders in batches"\n\nThis reverts commit ${id("b")}.`)).toEqual([]);
    expect(words("Read orders in batches\n\nThe steps for that are:\n\nEvery batch holds fifty orders.")).toEqual(["Every batch holds fifty orders."]);
    expect(words("Read orders in batches\n\nWrite to mira@example.org about this one.\n\nEvery batch holds fifty orders.")).toEqual(["Every batch holds fifty orders."]);
    // Once somebody is heard saying why, nothing else takes the place of it.
    expect(whatWasSaid(whyChange(unheard.commit, { sessions: [session("c", REQUEST)] })).map(({ label }) => label)).toEqual(["What was asked for"]);
  });

  test("a sentence that was cut says so where it is shown, and the quote itself stays exact", () => {
    const shown = (message: string, prompt?: string) => whatWasSaid(whyChange(commit("a", message), prompt ? { sessions: [session("a", prompt)] } : {})).flatMap(({ quotes }) => quotes.map(asShown));
    const endless = `Retry a job three times ${"and tell the shop about it ".repeat(20)}because orders get lost`;
    const [cut] = whyChange(RETRIES, { sessions: [session("a", endless)] }).asked;
    expect(cut).toMatchObject({ isCutAfter: true });
    expect(endless).toStartWith(cut!.text);
    expect(asShown(cut!)).toBe(`${cut!.text} …`);
    // A whole request needs no mark, with a full stop or without, and neither does a sentence with more after it.
    expect(shown("Retry", "Retry a job three times, orders get lost")).toEqual(["Retry a job three times, orders get lost"]);
    expect(shown(RETRIES.message)).toEqual(["A job that failed once was dropped without a word, because the worker swallowed the error."]);
    expect(shown("Retry failed jobs\n\nThe worker stops at the first error, because nobody\ncatches it. It is tried again now.")).toEqual(["The worker stops at the first error, because nobody\ncatches it. It is tried again now."]);
    // Items of a list end where the next begins.
    expect(shown("Tidy the worker\n\n* read the limit once at the start\n* name the loop")).toEqual(["read the limit once at the start"]);
    // Far into a long sentence, a quote begins where the reason does.
    const winding = `The worker ${"looks at the next job in the list and then ".repeat(12)}waits, because the store is slow.`;
    expect(shown(`Wait for the store\n\n${winding}`)[0]).toMatch(/^… .*because the store is slow\.$/s);
  });

  test("only a change of which nobody wrote more than a title is called bare", () => {
    const bare = (message: string, more = {}) => whyChange(commit("c", message), more).isBare;
    expect(bare("Count the retries (#14)\n\nFixes #12, #13 and #15\nRefs: https://example.org/a\n\nSigned-off-by: Mira Olsen <mira@example.org>\nco-authored-by: Tomas")).toBe(true);
    expect(bare("Count the retries\n\n```\ncount += 1\n```")).toBe(false);
    expect(bare("Count the retries", { discussion: { pull: PULL, issues: [] } })).toBe(false);
    expect(bare("Count the retries", { discussion: { pull: { ...PULL, body: "" }, issues: [{ ...ISSUE, body: "Closes #3" }] } })).toBe(true);
    expect(isSilent(whyChange(commit("c", "Count the retries")))).toBe(true);
    // Never slow, whatever a stranger writes.
    const started = performance.now();
    for (const text of ["fix ".repeat(20_000), `fix ${"a".repeat(80_000)}`, `see ${"a.".repeat(40_000)}`, `pr ${"#1 ".repeat(30_000)}`, `fix ${"a/".repeat(40_000)}`]) saysMore(text);
    expect(performance.now() - started).toBeLessThan(400);
  });

  test("a title that holds the whole reason is not shown a second time as a quote", () => {
    const change = whyChange(commit("d", "fix: close idle sockets so that the server does not run out of them (#31)"));
    expect(isTold(change)).toBe(true);
    expect(whatWasSaid(change)).toEqual([]);
    expect(whyChange(commit("d", "")).title).toBe(id("d").slice(0, 7));
  });

  test("e-mail addresses and keys in a request do not get through", () => {
    // The reader has cleaned it already; nothing here may bring the raw text back.
    const change = whyChange(commit("e", "Send receipts\n\nSo that the shop can find them, write to [address removed].\n\nSigned-off-by: Mira Olsen <mira@example.org>"));
    expect(JSON.stringify({ said: whatWasSaid(change), sources: change.sources })).not.toContain("example.org");
  });
});

describe("a list of changes", () => {
  /** Newest first, as every list of them is. */
  const commits = [
    commit("d", "Give up after an hour"),
    commit("c", "Log each retry\n\nNobody could see that a job was failing, because only the last error was written down."),
    commit("b", "Count the retries"),
    commit("a", "Retry failed jobs"),
  ];

  test("a request that led to several changes is told once, with the earliest of them", () => {
    const asked = commits.slice(1).map((one, at) => whyChange(one, { sessions: [session("cba"[at]!, REQUEST)] }));
    const before = JSON.stringify(asked);
    const changes = tellOnce([whyChange(commits[0]!), ...asked]);
    expect(changes.map(({ title }) => title)).toEqual(["Give up after an hour", "Log each retry", "Retry failed jobs"]);
    expect(changes[2]!.asked[0]!.text).toBe(REQUEST);
    expect(changes[2]!.also.map(({ sha }) => sha)).toEqual([id("b")]);
    // It has words of its own, so it stays, without the request that is told below.
    expect(changes[1]!.asked).toEqual([]);
    expect(whatWasSaid(changes[1]!).map(({ label }) => label)).toEqual(["The commit message says"]);
    expect(JSON.stringify(asked)).toBe(before);
  });

  test("keeps every change in order when nothing was asked", () => {
    expect(tellOnce(commits.map((one) => whyChange(one))).map(({ commit: { sha } }) => sha)).toEqual(commits.map(({ sha }) => sha));
  });
});

test("two requests behind one commit are told apart, whatever kind of id their records have", () => {
  const [first, second] = ["01K7QH5M9XJ3D8F2S6V1B4N0ZC", "01K8AB5M9XJ3D8F2S6V1B4N0QT"];
  const why = whyChange(commit("a", "Retry failed jobs"), { sessions: [
    session("a", "Retry a job three times before giving up, because the database restarts at night.", { id: `${first}-0` }), session("a", "Tell the shop when a job is given up, so that nobody waits for a mail.", { id: `${second}-1`, agent: "Codex" }),
  ] });
  expect(whatWasSaid(why).map(({ source, quotes }) => [source.id, source.title, quotes.length])).toEqual([[`session:${first}-0`, "Asked of Claude Code", 1], [`session:${second}-1`, "Asked of Codex", 1]]);
});

describe("a change that is open for review", () => {
  const files: RepoChange["files"] = [{ path: "src/worker.ts", status: "modified", additions: 20, deletions: 3 }, { path: "test/worker.test.ts", status: "added", additions: 30, deletions: 0 }];
  const change: RepoChange = {
    kind: "pull", number: 14, title: PULL.title, body: PULL.body, author: "mira", date: "2026-03-05T08:00:00Z", url: PULL.url, state: "merged", from: id("0"), to: id("a"), files,
    commits: [commit("b", "Try three times"), commit("a", "Say when a job gives up\n\nThe shop could not tell a slow order from a lost one, because both looked the same.")],
  };

  test("a pull request says what its author wrote, and what was asked for behind any of its commits", () => {
    const why = whyReview(change, { sessions: [session("b", REQUEST)], discussion: { pull: null, issues: [ISSUE] } });
    expect(why).toMatchObject({ title: "Retry failed jobs", commit: { sha: id("a"), author: "mira" } });
    expect(why.asked[0]!.text).toBe(REQUEST);
    const said = whatWasSaid(why, { problemFirst: true });
    expect(said.map(({ label }) => label).slice(0, 3)).toEqual(["The problem it answers", "What was asked for", "The pull request says"]);
    // Its forge gives only the account of whoever opened it. One of the commits says what that person is called.
    expect(said[2]!.source).toMatchObject({ id: "pull:14", by: "Mira Olsen", state: "merged", url: PULL.url });
    // Whatever is quoted from a commit was written in that commit, its last one included.
    const quoted = why.sources.filter(({ kind }) => kind === "commit").map(({ id }) => id);
    for (const source of quoted) expect(change.commits!.map(({ sha }) => `commit:${sha}`)).toContain(source);
  });

  test("the last commit of a pull request is heard when nothing else says why", () => {
    const why = whyReview({ ...change, body: null });
    expect(why.reasons[0]!.quotes[0]).toEqual({ text: "The shop could not tell a slow order from a lost one, because both looked the same.", source: `commit:${id("a")}` });
  });

  test("a commit of a pull request without words speaks for it, also when no reason is found in what it says", () => {
    const quiet = { ...change, title: "Try jobs again", body: null, commits: [commit("b", "Try jobs again"), commit("a", "Count the tries\n\nThree tries, then the job is put aside.")] };
    const why = whyReview(quiet);
    expect([isTold(why), isSilent(why), why.isBare]).toEqual([false, false, false]);
    expect(whatWasSaid(why)).toMatchObject([{ label: "The commit message says", quotes: [{ text: "Three tries, then the job is put aside." }], source: { id: `commit:${id("a")}` } }]);
    // The pull request speaks for itself when it has words.
    expect(whatWasSaid(whyReview({ ...quiet, body: "It works like the mail queue does." })).map(({ label }) => label)).toEqual(["The pull request says"]);
  });

  test("that nobody wrote down why is said only when nothing is left that could tell", () => {
    const [one, many] = [{ ...change, kind: "commit" as const, number: null, title: "Wip", body: null, files: [], commits: [commit("a", "Wip")] }, { ...change, title: "Wip", body: null, files: [], commits: [commit("b", "Wip"), commit("a", "More")] }];
    const nothing = { pull: null, issues: [] };
    const [pull, issue] = [{ ...PULL, body: "" }, { ...ISSUE, body: "" }];
    const say = (under: RepoChange, discussion?: Discussion, proposal?: string) => silenceOf(whyReview(under, { discussion }), { under, discussion, proposal });
    expect(say(one)).toBe("The commit says no more than that.");
    expect(say(one, nothing)).toBe("Nobody wrote down why this was done.");
    expect(say(one, { pull, issues: [] })).toBe("The commit says no more than that, and the pull request was opened with only a title.");
    expect(say(one, { pull: null, issues: [issue] })).toBe("The commit says no more than that, and the issue was opened with only a title.");
    // Its comments may say why, so nobody can be said to have kept silent.
    expect(say(many, nothing)).toBe("The pull request says no more than that, and neither does any of its commits.");
    expect(say({ ...many, commits: undefined }, nothing, "patch")).toBe("The patch says no more than that.");
    expect(silenceOf(whyChange(commit("a", "Wip\n\n| a | b |")))).toBe("Keating found no reason in what was written.");
    expect(silenceOf(whyChange(commit("a", "Wip"), { discussion: nothing }), { discussion: nothing })).toBe("The commit says no more than that.");
  });

  test("a commit speaks for itself, with the name its host gave it when there is one", () => {
    const itself: RepoChange = { ...change, kind: "commit", number: null, title: "Retry failed jobs", body: RETRIES.message.split("\n\n")[1]!, state: null, commits: [RETRIES] };
    expect(whatWasSaid(whyReview(itself))).toMatchObject([{ label: "The commit message says", source: { id: `commit:${id("a")}`, by: "Mira Olsen" } }]);
    const { commits: _, ...elsewhere } = itself;
    expect(whatWasSaid(whyReview(elsewhere))).toMatchObject([{ label: "The commit message says", source: { by: "mira", url: PULL.url } }]);
  });

  test("is called by its title, and a merge by the title of what it brought in", () => {
    const called = (message: string) => titleOf({ ...change, kind: "commit", number: null, title: message.split("\n")[0]!, body: null, commits: [commit("a", message)] });
    expect(called("fix(queue): try again (#3)\n\nIt failed.")).toBe("fix(queue): try again (#3)");
    expect(called("Merge pull request #25 from acme/prune\n\nSay how to run it")).toBe("Say how to run it");
    expect(called("Merge pull request #25 from acme/prune")).toBe("Merge pull request #25 from acme/prune");
    expect(called("Merge branch 'main' into sorted")).toBe("Merge branch 'main' into sorted");
    // Some hosts give the message in two parts only.
    expect(titleOf({ ...change, kind: "commit", number: null, title: "Merge pull request #25 from acme/prune", body: "Say how to run it", commits: undefined })).toBe("Say how to run it");
    expect(titleOf({ ...change, title: "Merge the two queues", body: "They do the same." })).toBe("Merge the two queues");
  });

  test("a number is written with a sign, and an id by how it begins", () => {
    expect([shortNumber(12), shortNumber("12"), shortNumber("2f43a4a9c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6"), shortNumber("1234567890123456789012345678901234567890")]).toEqual(["#12", "#12", "2f43a4a", "1234567"]);
  });

  test("on another forge a change has a name instead of a number, and what it is called follows the forge", () => {
    const why = whyReview({ ...change, number: "e5f0c1d", state: "open", commits: undefined });
    expect(whatWasSaid(why, { proposal: "patch" })).toMatchObject([{ label: "The patch says", source: { id: "pull:e5f0c1d", state: "open" } }]);
  });

  test("without a word from anyone, its own files are what a guess rests on", () => {
    const why = whyReview({ ...change, title: "Add a retry limit", body: null, commits: undefined });
    expect(isTold(why)).toBe(false);
    expect(why.reasons).toMatchObject([{ basis: "inferred", kind: "need" }]);
    expect(why.reasons[0]!.text).toContain("50 lines in two files");
  });

  test("what the author wrote is shown whole, without the lines that are for programs", () => {
    const words = "Retry three times.\n\nNote: the limit is read once.\nFixes: #12";
    expect(authorsWords(`${words}\n\nSigned-off-by: Mira Olsen <mira@example.org>\nEntire-Checkpoint: a3b2c4d5e6f7\nCo-authored-by: Tomas\n  <tomas@example.org>\n`)).toBe(words);
    expect(authorsWords("Change-Id: I0123\n")).toBe("");
    expect(authorsWords(null)).toBe("");
    expect(authorsWords("Ask me at mira@example.org\r\nabout it")).toBe("Ask me at [address removed]\nabout it");
    // Never slow, whatever a stranger writes.
    const started = performance.now();
    authorsWords(`${"A-b: c\n".repeat(3000)}end`);
    authorsWords(`${"A-".repeat(12_000)}`);
    authorsWords(`${"\n ".repeat(12_000)}x`);
    expect(performance.now() - started).toBeLessThan(400);
  });
});
