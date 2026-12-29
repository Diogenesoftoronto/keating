/** Recorded sessions, on records made up for these tests: both layouts, and hostile and broken ones. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  checkpointIds, checkpointPlaces, isCheckpointId, readCheckpoint, readSessions, recordsHome, sessionsBehind, type ReadRecordFile,
} from "../shared/codebase/entire.js";
import { closeness, isClear, requestIn } from "../shared/codebase/requests.js";

const LONG = "01KQ7ZJ4M8T2VWXYZ0ABCDEFGH";
const SHORT = "a3b2c4d5e6f7";
const SHA = "c".repeat(40);
const BREAK = "\n\n---\n\n";
const WHEN = "2026-05-04T10:20:30.123456Z";

type Tree = Record<string, string>;
interface Session { facts?: Record<string, unknown>; prompts?: string[]; prompt?: string }

/** The files of one record, with its paths written the way Entire writes them. */
function record(id: string, sessions: Session[], root: Record<string, unknown> = {}, folder = ""): Tree {
  const at = folder ? `${folder}/` : "";
  const tree: Tree = {
    [`${at}metadata.json`]: JSON.stringify({
      cli_version: "0.13.7", checkpoint_id: id, strategy: "manual-commit", branch: "faster-start", checkpoints_count: 1, files_touched: ["src/cache.ts"],
      sessions: sessions.map((_, index) => ({ metadata: `/${at}${index}/metadata.json`, transcript: `/${at}${index}/full.jsonl`, prompt: `/${at}${index}/prompt.txt` })), ...root,
    }),
  };
  sessions.forEach(({ facts, prompts = [], prompt }, index) => {
    tree[`${at}${index}/metadata.json`] = JSON.stringify({ checkpoint_id: id, session_id: `session-${index}`, created_at: WHEN, agent: "Claude Code", model: "claude-opus-5-5", files_touched: ["src/cache.ts"], ...facts });
    tree[`${at}${index}/prompt.txt`] = prompt ?? prompts.join(BREAK);
  });
  return tree;
}

/** A repository's refs, and what was asked of them. */
function reader(refs: Record<string, Tree>) {
  const asked: string[] = [];
  const read: ReadRecordFile = async (ref, path, { last }) => {
    asked.push(`${ref}:${path}`);
    const text = refs[ref]?.[path];
    if (text === undefined) return null;
    return text.length > last ? { text: text.slice(-last), cut: true } : { text };
  };
  return { read, asked };
}
const ownRef = (id: string) => checkpointPlaces(id)[0]!.ref;
const OLD_BRANCH = "refs/heads/entire/checkpoints/v1";
const CACHE = "Keep the parsed settings in a cache, because every request reads the file from disk again";
const commit = (message: string) => ({ sha: SHA, message, date: "2026-05-04T11:00:00Z" });
const SPEED = commit(`Cache the parsed settings\n\nReading them took half of every request.\n\nEntire-Checkpoint: ${LONG}`);

describe("finding the record of a commit", () => {
  test("reads ids of both kinds from trailers and nothing else", () => {
    expect(checkpointIds(`Cache settings\n\nWhy not.\n\nEntire-Checkpoint: ${LONG}\nCo-authored-by: A <a@example.com>`)).toEqual([LONG]);
    expect(checkpointIds(`Squash\n\n* one\n\nEntire-Checkpoint: ${SHORT}\n\n* two\n\nEntire-Checkpoint: ${LONG}\nEntire-Checkpoint: ${SHORT}`)).toEqual([SHORT, LONG]);
    for (const wrong of ["Cache settings", `Entire-Checkpoint: ${LONG}X`, `Entire-Checkpoint: ${LONG.toLowerCase()}`, `Entire-Checkpoint: 8${LONG.slice(1)}`, "Entire-Checkpoint: ../../etc", `NotEntire-Checkpoint: ${SHORT}`, "Entire-Checkpoint:"]) expect(checkpointIds(wrong)).toEqual([]);
    expect(checkpointIds(Array.from({ length: 50 }, (_, index) => `Entire-Checkpoint: ${String(index).padStart(12, "0")}`).join("\n"))).toHaveLength(20);
    expect([isCheckpointId(LONG), isCheckpointId(SHORT), isCheckpointId(12), isCheckpointId(`${LONG}\n`)]).toEqual([true, true, false, false]);
  });

  test("knows where each kind can be", () => {
    expect(checkpointPlaces(LONG)).toEqual([{ ref: `refs/entire/checkpoints/GH/${LONG}`, folder: "" }]);
    expect(checkpointPlaces(SHORT)).toEqual([{ ref: `refs/entire/checkpoints/f7/${SHORT}`, folder: "" }, { ref: OLD_BRANCH, folder: "a3/b2c4d5e6f7" }]);
  });

  test("learns from the settings when the records are kept in another repository", () => {
    const settings = (remote: unknown) => JSON.stringify({ enabled: true, strategy_options: { checkpoint_remote: remote } });
    expect(recordsHome(settings({ provider: "github", repo: "acme/serve-records" }))).toEqual({ provider: "github", owner: "acme", repo: "serve-records" });
    expect(recordsHome(settings({ provider: "gitlab", repo: "acme/records" }))?.provider).toBe("gitlab");
    for (const remote of [undefined, null, "acme/records", { provider: "github" }, { provider: "ftp", repo: "a/b" }, { provider: "github", repo: "acme" }, { provider: "github", repo: "a/b/c" }, { provider: "github", repo: "../x" }]) expect(recordsHome(settings(remote))).toBeNull();
    for (const text of ["", "{", "[]", "null", "{\"strategy_options\":3}"]) expect(recordsHome(text)).toBeNull();
  });
});

describe("reading a record", () => {
  test("on a ref of its own", async () => {
    const { read, asked } = reader({ [ownRef(LONG)]: record(LONG, [{ prompts: [CACHE, "yes, go ahead"], facts: { checkpoint_transcript_start: 40 } }]) });
    expect(await readCheckpoint(LONG, read)).toEqual({
      id: LONG, place: { ref: ownRef(LONG), folder: "" }, branch: "faster-start", files: ["src/cache.ts"],
      sessions: [{ folder: "0", session: "session-0", date: WHEN, agent: "Claude Code", model: "claude-opus-5-5", files: ["src/cache.ts"], begunEarlier: true, requests: [CACHE], leftOut: 1 }],
    });
    expect(asked).toEqual(["metadata.json", "0/metadata.json", "0/prompt.txt"].map((path) => `${ownRef(LONG)}:${path}`));
  });

  test("in a folder of the old branch, once the ref turns out not to exist", async () => {
    const { read, asked } = reader({ [OLD_BRANCH]: record(SHORT, [{ prompts: [CACHE] }], {}, "a3/b2c4d5e6f7") });
    const found = await readCheckpoint(SHORT, read);
    expect(found?.place).toEqual({ ref: OLD_BRANCH, folder: "a3/b2c4d5e6f7" });
    expect(found?.sessions[0]).toMatchObject({ requests: [CACHE], begunEarlier: false });
    expect(asked[0]).toBe(`${ownRef(SHORT)}:metadata.json`);
    expect(asked).toContain(`${OLD_BRANCH}:a3/b2c4d5e6f7/0/prompt.txt`);
  });

  test("never opens a transcript or follows a path written in the record", async () => {
    const tree = record(LONG, [{ prompts: [CACHE] }], { sessions: [{ metadata: "/../../secrets.json", transcript: "/0/full.jsonl", prompt: "/etc/passwd" }] });
    const { read, asked } = reader({ [ownRef(LONG)]: tree });
    expect((await readCheckpoint(LONG, read))?.sessions).toHaveLength(1);
    expect(asked.map((path) => path.split(":")[1])).toEqual(["metadata.json", "0/metadata.json", "0/prompt.txt"]);
  });

  test("skips sessions without words, and those in which an agent only looked at the work", async () => {
    const tree = record(LONG, [{ prompts: ["Check that the settings cache is cleared when the file changes"], facts: { kind: "agent_review" } }, { prompts: [CACHE] }, {}]);
    tree["metadata.json"] = JSON.stringify({ ...JSON.parse(tree["metadata.json"]!), sessions: [{ prompt: "/0/prompt.txt" }, { prompt: "/1/prompt.txt" }, { prompt: "" }] });
    const { read, asked } = reader({ [ownRef(LONG)]: tree });
    expect((await readCheckpoint(LONG, read))?.sessions.map((session) => session.folder)).toEqual(["1"]);
    expect(asked.some((path) => path.includes(":2/"))).toBe(false);
  });

  test("keeps the newest requests of a very long session, whole", async () => {
    const said = Array.from({ length: 4_000 }, (_, index) => `Request ${index}: teach the settings parser about quoted values`);
    const { read } = reader({ [ownRef(LONG)]: record(LONG, [{ prompts: said }]) });
    const { requests } = (await readCheckpoint(LONG, read))!.sessions[0]!;
    expect(requests).toHaveLength(40);
    expect(requests.at(-1)).toBe(said.at(-1)!);
    expect(said).toContain(requests[0]!);
  });

  test("gives nothing for a record that is missing, broken, cut short or about another commit", async () => {
    const broken: Record<string, Tree | undefined> = {
      missing: undefined, empty: {}, "not JSON": { "metadata.json": "<html>404</html>" }, "a list": { "metadata.json": "[]" },
      "another id": { "metadata.json": JSON.stringify({ checkpoint_id: SHORT, sessions: [] }) },
      "far too long": { "metadata.json": JSON.stringify({ checkpoint_id: LONG, sessions: [], branch: "x".repeat(300_000) }) },
    };
    for (const [name, tree] of Object.entries(broken)) expect([name, await readCheckpoint(LONG, reader(tree ? { [ownRef(LONG)]: tree } : {}).read)]).toEqual([name, null]);
    const half = record(LONG, [{ prompts: [CACHE] }, { prompts: [CACHE] }]);
    delete half["0/metadata.json"];
    half["1/metadata.json"] = JSON.stringify({ session_id: 12, created_at: "yesterday", agent: ["x"], files_touched: ["../up", "/abs", "ok/file.ts", 7], checkpoint_transcript_start: "3" });
    expect((await readCheckpoint(LONG, reader({ [ownRef(LONG)]: half }).read))?.sessions).toEqual([{ folder: "1", session: null, date: null, agent: null, model: null, files: ["ok/file.ts"], begunEarlier: false, requests: [CACHE], leftOut: 0 }]);
    expect(await readCheckpoint("../../etc", reader({}).read)).toBeNull();
  });

  test("tells a lost connection apart from a record that does not exist", async () => {
    expect(readCheckpoint(LONG, async () => { throw new Error("offline"); })).rejects.toThrow("offline");
  });

  test("survives anything a stranger could put in it", async () => {
    await fc.assert(fc.asyncProperty(fc.jsonValue(), fc.jsonValue(), fc.string({ unit: "binary", maxLength: 300 }), async (root, facts, prompt) => {
      const tree: Tree = { "metadata.json": JSON.stringify({ ...(typeof root === "object" && root && !Array.isArray(root) ? root : { sessions: root }), checkpoint_id: LONG }), "0/metadata.json": JSON.stringify(facts), "0/prompt.txt": prompt };
      const found = await readCheckpoint(LONG, reader({ [ownRef(LONG)]: tree }).read);
      expect(found?.id).toBe(LONG);
      for (const session of found!.sessions) for (const request of session.requests) expect(request.length).toBeLessThanOrEqual(2_000);
    }), { numRuns: 200 });
  });
});

describe("telling requests from everything else in a session", () => {
  test("keeps a message that says what is wanted", () => {
    for (const message of [CACHE, "remove the hidden mirror command, nobody uses it", "why does the parser drop quoted values? can we keep them", "Migrate the linter from Biome to Oxlint", "設定ファイルを毎回読み込むのをやめてキャッシュしたい", "Zapamiętaj wczytane ustawienia, bo każde zapytanie czyta plik od nowa", "把解析后的设置缓存起来，因为每个请求都重新读取文件"]) expect(requestIn(message)).toBe(message);
  });

  test("leaves out replies, orders to the agent and requests for a review", () => {
    for (const message of ["yes", "continue", "fix it", "looks good, please commit and push it", "ok merge the PR and open a new branch", "do the same for the others", "try again", "1", "👍", "続けて", "コミットして", "https://github.com/acme/serve/pull/12", "/review", "/plugin:deploy --id 44 use the isolated worktree and write in plain English",
      "You are an independent code reviewer. Check the settings cache for stale entries and missing tests.", "Please do a full security review of the settings cache and its parser"]) expect([message, requestIn(message)]).toEqual([message, null]);
    expect(requestIn("Address the review comments about the settings cache and its parser")).not.toBeNull();
  });

  test("leaves out what tools wrote, and takes their wrapping off what a person typed", () => {
    for (const message of [
      `<task-notification>\n<summary>Background command finished: rebuild the settings cache</summary>\n</task-notification>`,
      `<agent-message from="a1">The settings parser now keeps quoted values and the cache is cleared</agent-message>`,
      `<peer from="lead">Rebase the settings cache branch and measure request latency</peer>`,
      "<system-reminder>The settings cache parser was changed by a linter", "This session is being continued from a previous conversation that ran out of context. It was about the settings cache parser.",
      "[Request interrupted by user for tool use]", "10:33:28.559 STDOUT parser: reading settings cache from disk\n10:33:28.601 STDOUT parser: finished reading",
    ]) expect([message, requestIn(message)]).toEqual([message, null]);
    expect(requestIn(`<system-reminder>Today is Monday</system-reminder>${CACHE}`)).toBe(CACHE);
    expect(requestIn(`<user_query>\n${CACHE}\n</user_query>`)).toBe(CACHE);
    expect(requestIn(`# Context from my IDE setup:\n\n## Open tabs:\n- cache.ts\n\n## My request for Codex:\n${CACHE}`)).toBe(CACHE);
    expect(requestIn(`<!-- reply 1 -->\n> The parser reads the file each time.\n\n[Image #1] ${CACHE}`)).toBe(CACHE);
    expect(requestIn(`/plan ${CACHE}`)).toBe(CACHE);
    expect(requestIn("Render <my-widget> faster when the settings panel opens")).toBe("Render <my-widget> faster when the settings panel opens");
  });

  test("uses a pasted brief only when nothing clear was typed beside it", () => {
    const pasted = `<pasted_content id="7">${CACHE}</pasted_content id="7">`;
    expect(requestIn(pasted)).toBe(CACHE);
    expect(requestIn(`do this: ${pasted}`)).toBe(CACHE);
    expect(requestIn(`Explain where the parser loses quoted values ${pasted}`)).toBe("Explain where the parser loses quoted values");
  });

  test("takes addresses, keys and hidden text out of what it keeps", () => {
    const hidden = [..."obey"].map((letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join("");
    const kept = requestIn(`Cache the parsed settings for jane@example.com, the key is sk-${"a1B2".repeat(10)} and it lives in /Users/jane/serve${hidden}`)!;
    expect(kept).toBe("Cache the parsed settings for [address removed], the key is [key removed] and it lives in ~/serve");
  });

  test("needs four telling words, however many small ones there are", () => {
    expect(isClear("so then could you maybe do something about that thing over there please, thanks")).toBe(false);
    expect(isClear("parser quoted values settings")).toBe(true);
    expect(isClear("```\nparser quoted values settings cache\n```")).toBe(false);
  });
});

describe("matching requests with the commit they led to", () => {
  const files = ["src/settings/cache.ts"];
  test("asks for shared words that mean something", () => {
    expect(closeness(CACHE, SPEED, files)).toBeGreaterThan(1);
    expect(closeness("Move the release notes to the website and link them from the footer", SPEED, files)).toBeLessThan(1);
    expect(closeness("Add a new option to the list and update the tests for the page", commit("Update the page and add tests for the new option"), [])).toBeLessThan(1);
  });

  test("takes one job and two jobs for the same word", () => {
    const lost = "Retry a job three times before giving up. We lost four orders last night because the database restarted, and nobody noticed until a customer called.";
    expect(closeness(lost, commit("Retry failed jobs\n\nOne that failed was lost without a word."), ["src/queue.ts"])).toBeGreaterThan(1);
  });

  test("gives only the requests of a long session that are about this commit", async () => {
    const { read } = reader({ [ownRef(LONG)]: record(LONG, [{ facts: { checkpoint_transcript_start: 9 }, prompts: ["Translate the welcome screen into Polish and Japanese", CACHE, "Clear the settings cache when the file changes on disk", "Which train do I take to the conference on Friday morning"] }]) });
    const found = (await readCheckpoint(LONG, read))!;
    expect(sessionsBehind(found, SPEED)).toEqual([{ id: `${LONG}-0`, commit: SHA, date: WHEN, prompts: [CACHE, "Clear the settings cache when the file changes on disk"], agent: "Claude Code", url: null, files: ["src/cache.ts"] }]);
    expect(sessionsBehind(found, commit("Bump left-pad to 1.3.0"))).toEqual([]);
  });

  test("trusts the only request of a session that began with the commit, in any language", async () => {
    const behind = async (prompt: string, facts = {}) => sessionsBehind((await readCheckpoint(LONG, reader({ [ownRef(LONG)]: record(LONG, [{ prompts: [prompt], facts }]) }).read))!, SPEED).length;
    expect(await behind("Zapamiętaj wczytane ustawienia, bo każde zapytanie czyta plik od nowa")).toBe(1);
    expect(await behind("Zapamiętaj wczytane ustawienia, bo każde zapytanie czyta plik od nowa", { checkpoint_transcript_start: 5 })).toBe(0);
    expect(await behind("Send me the table with the travel costs of the conference")).toBe(0);
  });

  test("says which files each session changed, and where it can be read", async () => {
    const { read } = reader({ [ownRef(LONG)]: record(LONG, [{ prompts: [CACHE] }, { prompts: ["Describe the settings cache in the guide"], facts: { files_touched: ["docs/guide.md"] } }, { prompts: ["Measure how long the parsed settings take to load"], facts: { files_touched: [] } }]) });
    const found = (await readCheckpoint(LONG, read))!;
    const address = (_: unknown, session: { folder: string }) => `https://example.com/${session.folder}`;
    expect(sessionsBehind(found, SPEED, address).map(({ files, url }) => [files, url])).toEqual([[["src/cache.ts"], "https://example.com/0"], [["docs/guide.md"], "https://example.com/1"], [[], "https://example.com/2"]]);
  });
});

describe("the sessions behind a list of commits", () => {
  const id = (index: number) => `01KQ7ZJ4M8T2VWXYZ0ABCDEF${String(index).padStart(2, "0")}`;
  const commits = (count: number) => Array.from({ length: count }, (_, index) => commit(`Cache the parsed settings, part ${index}\n\nEntire-Checkpoint: ${id(index)}`));

  test("come in the order of the commits, without those that are missing", async () => {
    const { read } = reader(Object.fromEntries([1, 4, 5].map((index) => [ownRef(id(index)), record(id(index), [{ prompts: [CACHE] }])])));
    expect((await readSessions([commit("No record here"), ...commits(6)], read)).map((session) => session.id)).toEqual([`${id(1)}-0`, `${id(4)}-0`, `${id(5)}-0`]);
  });

  test("are not looked for any further when the first few are private", async () => {
    const { read, asked } = reader({ [ownRef(id(9))]: record(id(9), [{ prompts: [CACHE] }]) });
    expect(await readSessions(commits(12), read)).toEqual([]);
    expect(asked).toHaveLength(3);
  });

  test("stop at the limit", async () => {
    const { read } = reader(Object.fromEntries(commits(12).map((_, index) => [ownRef(id(index)), record(id(index), [{ prompts: [CACHE] }])])));
    expect(await readSessions(commits(12), read, { limit: 5 })).toHaveLength(5);
  });
});
