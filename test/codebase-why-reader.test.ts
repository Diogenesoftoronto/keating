/** Reading why one place in a repository is the way it is, over hand-made replies. Never touches the network. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { createGitHubAsk, gitHubCommit, gitHubDiscussion } from "../shared/codebase/github-history.js";
import { RepoSourceError, type RepoChange } from "../shared/codebase/source.js";
import { declaredAt } from "../shared/codebase/why/declaration.js";
import { isTelling, matchLines, traceLines, type LineRange, type LineTrace, type Step } from "../shared/codebase/why/lines.js";
import { createWhyReader, readEvidence, type Discussion, type FetchFile, type WhyReader } from "../shared/codebase/why/reader.js";

const sha = (seed: number | string) => String(seed).padStart(40, "0");
const REPO = { kind: "github", owner: "acme", name: "tool" } as const;
const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";

/* ── Lines ───────────────────────────────────────────────────────────────── */

const lineNumbers = (ranges: readonly LineRange[]) => ranges.flatMap(({ startLine, endLine }) => Array.from({ length: endLine - startLine + 1 }, (_, at) => startLine + at));

/** A file's versions, oldest first, each made on top of the one before. */
function straight(versions: readonly string[][]) {
  const commits: Step[] = versions.map((_, at) => ({ sha: sha(at + 1), parent: at ? sha(at) : null, parents: at ? 1 : 0 })).reverse();
  const asked: string[] = [];
  const read = async (id: string) => { asked.push(id); return versions[Number(id) - 1]?.join("\n") ?? null; };
  const text = versions.at(-1)!.join("\n");
  return { text, commits, read, asked, all: { startLine: 1, endLine: text.split("\n").length } };
}

describe("matching the lines of two versions", () => {
  const lines = fc.array(fc.constantFrom("alpha one", "beta two", "gamma three", "}", "", "return delta", "epsilon four"), { maxLength: 40 });

  test("pairs only equal lines, each at most once, and the same text with itself", () => {
    fc.assert(fc.property(lines, lines, (newer, older) => {
      const found = [...matchLines(newer, older)];
      found.forEach((was, line) => { if (was >= 0) expect(older[was]).toBe(newer[line]!); });
      const used = found.filter((was) => was >= 0);
      expect(new Set(used).size).toBe(used.length);
      expect([...matchLines(newer, newer)]).toEqual(newer.map((_, line) => line));
    }), { numRuns: 400 });
  });

  test("keeps a function that was moved", () => {
    const part = ["function open() {", "const file = find();", "return file;", "}"];
    const rest = ["function close() {", "stop();", "}", "function wait() {", "sleep(10);", "}"];
    expect([...matchLines([...rest, ...part], [...part, ...rest])].slice(6, 9)).toEqual([0, 1, 2]);
  });

  test("takes brackets and bare words for lines that tell nothing", () => {
    for (const line of ["}", "});", "", "else:", "} else {", "end", "return;", "//", "pass"]) expect(isTelling(line)).toBe(false);
    for (const line of ["return total;", "import os", "x = 10"]) expect(isTelling(line)).toBe(true);
  });
});

describe("finding the change that wrote a line", () => {
  test("agrees with a history in which every line is known, however it was edited", async () => {
    const edit = fc.record({ at: fc.nat(60), remove: fc.nat(4), add: fc.integer({ min: 0, max: 4 }) });
    await fc.assert(fc.asyncProperty(fc.array(fc.array(edit, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 45 }), async (changes) => {
      const origin = new Map<string, number>();
      let next = 0;
      let current: string[] = [];
      const write = (change: number) => { const line = `line number ${next += 1}`; origin.set(line, change); return line; };
      const versions = changes.map((edits, at) => {
        const lines = at ? [...current] : [write(1)];
        for (const { at: place, remove, add } of edits) lines.splice(place % (lines.length + 1), remove, ...Array.from({ length: add }, () => write(at + 1)));
        return current = lines;
      });
      const { text, commits, read, all } = straight(versions);
      const trace = await traceLines({ text, range: all, commits, read });
      const told = new Map(trace.changes.flatMap(({ commit, lines }) => lineNumbers(lines).map((line) => [line, Number(commit)] as const)));
      text.split("\n").forEach((line, at) => { if (line) expect(told.get(at + 1)).toBe(origin.get(line)!); });
      expect([trace.older, trace.unsure]).toEqual([[], []]);
    }), { numRuns: 150 });
  });

  test("asks for few versions, and for none twice", async () => {
    const versions = Array.from({ length: 90 }, (_, at) => ["import a", ...Array.from({ length: at }, (_, line) => `call(${line}, true)`)]);
    const { commits, read, asked, text } = straight(versions);
    const trace = await traceLines({ text, range: { startLine: 40, endLine: 41 }, commits, read });
    expect(trace.changes.map(({ commit, lines }) => [Number(commit), lines])).toEqual([[41, [{ startLine: 41, endLine: 41 }]], [40, [{ startLine: 40, endLine: 40 }]]]);
    expect(asked.length).toBeLessThan(20);
    expect(new Set(asked).size).toBe(asked.length);
  });

  test("sees through indentation, quote marks and moves", async () => {
    const { text, commits, read, all } = straight([["def area(size):", "    return size * 'x'"], ["def area(size):", "    return size * 'x'", "", "def twice(size):", "    return size * 2"], ["def twice(size):", "\treturn size * 2", "", "def area(size):", "\treturn size * \"x\""]]);
    const trace = await traceLines({ text, range: all, commits, read });
    expect(trace.changes.map(({ commit, lines }) => [Number(commit), lineNumbers(lines).filter((line) => line !== 3)])).toEqual([[2, [1, 2]], [1, [4, 5]]]);
  });

  test("says when the file came with a change, and when the list does not reach far enough", async () => {
    const { text, commits, read, all } = straight([["first line"], ["first line", "second line"], ["first line", "second line", "third line"]]);
    expect(await traceLines({ text, range: all, commits, read })).toEqual({
      changes: [{ commit: sha(3), lines: [{ startLine: 3, endLine: 3 }] }, { commit: sha(2), lines: [{ startLine: 2, endLine: 2 }] }, { commit: sha(1), lines: [{ startLine: 1, endLine: 1 }], began: true }], older: [], unsure: [],
    });
    const short = await traceLines({ text, range: all, commits: commits.slice(0, 1), read });
    expect(short).toEqual({ changes: [{ commit: sha(3), lines: [{ startLine: 3, endLine: 3 }] }], older: [{ startLine: 1, endLine: 2 }], unsure: [] });
    const renamed = await traceLines({ text, range: all, commits: [{ sha: sha(3), parent: sha("a"), parents: 1 }], read });
    expect(renamed.changes).toEqual([{ commit: sha(3), lines: [{ startLine: 1, endLine: 3 }], began: true }]);
  });

  test("is not misled by branches that ran side by side, and never names a merge", async () => {
    // 1 ─ 2 (left) ─ 4 (merge) ─ 5, with 3 made on top of 1 at the same time.
    const files: Record<string, string> = {
      [sha(1)]: "base line", [sha(2)]: "base line\nleft line", [sha(3)]: "right line\nbase line", [sha(4)]: "right line\nbase line\nleft line", [sha(5)]: "right line\nbase line\nleft line\nlast line",
    };
    const step = (id: number, ...parents: number[]): Step => ({ sha: sha(id), parent: parents.length ? sha(parents[0]!) : null, parents: parents.length });
    const trace = await traceLines({ text: files[sha(5)]!, range: { startLine: 1, endLine: 4 }, commits: [step(5, 4), step(4, 2, 3), step(3, 1), step(2, 1), step(1)], read: async (id) => files[id] ?? null });
    expect(trace.changes.map(({ commit, lines }) => [Number(commit), lineNumbers(lines)])).toEqual([[5, [4]], [3, [1]], [2, [3]], [1, [2]]]);
    expect(trace.unsure).toEqual([]);
  });

  test("gives up on what would take too many versions, and says so", async () => {
    const versions = Array.from({ length: 100 }, (_, at) => Array.from({ length: at + 1 }, (_, line) => `call(${line}, true)`));
    const { commits, read, asked, text, all } = straight(versions);
    const trace = await traceLines({ text, range: all, commits, read });
    expect(asked.length).toBeLessThanOrEqual(60);
    expect(trace.unsure.length).toBeGreaterThan(0);
    for (const { commit, lines } of trace.changes) expect(lineNumbers(lines)).toEqual([Number(commit)]);
    // A small server is asked for fewer, and for a third more when there is a declaration to find.
    asked.length = 0;
    await traceLines({ text, range: all, commits, read, most: 12 });
    expect(asked.length).toBeLessThanOrEqual(12);
    asked.length = 0;
    await traceLines({ text, range: all, declaration: { isIn: (earlier) => earlier.includes("call(70, true)") }, commits, read, most: 12 });
    expect(asked.length).toBeLessThanOrEqual(16);
  });

  test("stops when it is told to, and passes on a lost connection", async () => {
    const { text, commits, all } = straight([["one line"], ["one line", "two lines"]]);
    const stop = new AbortController();
    const reason = new Error("left the page");
    await expect(traceLines({ text, range: all, commits, read: async () => { stop.abort(reason); return "one line"; }, signal: stop.signal })).rejects.toBe(reason);
    await expect(traceLines({ text, range: all, commits, read: () => Promise.reject(new Error("offline")) })).rejects.toThrow("offline");
    expect(await traceLines({ text: "}\n\n}", range: { startLine: 1, endLine: 3 }, commits, read: async () => null })).toEqual({ changes: [], older: [], unsure: [] });
  });
});

/* ── Declarations ────────────────────────────────────────────────────────── */

describe("what some lines declare", () => {
  const text = `import { find } from "./find.js";

/** Opens a file. */
export function open(path) {
  const file = find(path);
  return file;
}

export const LIMIT = 20;

export class Shelf {
  @cached
  open(path) {
    return open(path);
  }
  close() {
    this.isOpen = false;
  }
}
`;
  const at = (startLine: number, endLine = startLine) => { const { name, parent } = declaredAt("shelf.ts", text, { startLine, endLine }) ?? {}; return parent ? `${parent}.${name}` : name; };

  test("is the one declaration that they are, with the comment and the decorators above it", () => {
    expect([at(4, 7), at(3, 7), at(3, 8), at(9), at(11, 19), at(12, 15), at(16, 18)]).toEqual(["open", "open", "open", "LIMIT", "Shelf", "Shelf.open", "Shelf.close"]);
    // The first screen of a long class is still about that class.
    expect(at(11, 16)).toBe("Shelf");
  });

  test("is nothing for other lines: one of them, two declarations, what stands above, or the middle", () => {
    expect([at(4), at(4, 9), at(1, 7), at(3, 5), at(5, 6), at(10, 14), at(1), at(1, 20)]).toEqual(Array(8).fill(undefined));
    expect(declaredAt("notes.txt", "one\ntwo", { startLine: 1, endLine: 2 })).toBeUndefined();
  });

  test("is recognised in an earlier version however it was written there, and in the right class", () => {
    const open = declaredAt("shelf.ts", text, { startLine: 4, endLine: 7 })!;
    expect(open.isIn("const open = (path, mode) => find(path, mode);")).toBe(true);
    expect(open.isIn("// open(path) will come later\nexport const shut = () => {};")).toBe(false);
    // Two things have this name, so a method cannot stand in for the function.
    expect(open.isIn("class Shelf {\n  open(path) {\n    return path;\n  }\n}")).toBe(false);
    const close = declaredAt("shelf.ts", text, { startLine: 16, endLine: 18 })!;
    expect(close.isIn("class Rack {\n  close(force) {\n    this.isOpen = force;\n  }\n}")).toBe(true);
    expect(close.isIn("")).toBe(false);
  });
});

describe("finding the change a declaration came with", () => {
  test("goes past every change that has rewritten it since", async () => {
    const other = ["export function shut() {", "  stop();", "}"];
    const { text, commits, read, all } = straight([
      other, [...other, "function open(path) {", "  return find(path);", "}"], [...other, "export function open(path, mode) {", "  return find(path);", "}"], [...other, "export function open(path, mode) {", "  return find(path, mode);", "}"],
    ]);
    const range = { startLine: 4, endLine: 6 };
    const declaration = declaredAt("shelf.ts", text, range);
    const trace = await traceLines({ text, range, declaration, commits, read });
    // None of what it came with is left.
    expect(trace).toEqual({ changes: [{ commit: sha(4), lines: [{ startLine: 5, endLine: 5 }] }, { commit: sha(3), lines: [{ startLine: 4, endLine: 4 }] }], older: [], unsure: [], came: { commit: sha(2) } });
    expect(await traceLines({ text, range: null, declaration, commits, read })).toEqual({ changes: [], older: [], unsure: [], came: { commit: sha(2) } });
    expect((await traceLines({ text, range, declaration, commits: commits.slice(0, 1), read })).came).toBeNull();
    expect((await traceLines({ text, range: { startLine: 1, endLine: 3 }, declaration: declaredAt("shelf.ts", text, { startLine: 1, endLine: 3 }), commits, read })).came).toEqual({ commit: sha(1), began: true });
    expect(await traceLines({ text, range: all, commits, read })).not.toHaveProperty("came");
  });

  test("looks at few versions, whenever it came", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 400 }), fc.nat(), async (count, seed) => {
      const born = seed % count + 1;
      const { text, commits, read, asked } = straight(Array.from({ length: count }, (_, at) => [`version ${at + 1}`, ...(at + 1 >= born ? ["here it is"] : [])]));
      const { came } = await traceLines({ text, range: null, declaration: { isIn: (earlier) => earlier.includes("here it is") }, commits, read });
      expect(came).toEqual({ commit: sha(born), ...(born === 1 ? { began: true } : {}) });
      expect(asked.length).toBeLessThanOrEqual(18);
    }), { numRuns: 200 });
  });

  test("is not given up when its lines alone take all the versions there are to spend", async () => {
    // Every change adds one line to it, and it came after thirty others.
    const versions = Array.from({ length: 300 }, (_, at) => at < 30 ? [`before(${at}, true)`] : ["here it is", ...Array.from({ length: at - 29 }, (_, line) => `call(${line}, true)`)]);
    const { text, commits, read, asked, all } = straight(versions);
    const trace = await traceLines({ text, range: all, declaration: { isIn: (earlier) => earlier.startsWith("here it is") }, commits, read });
    expect(trace.came).toEqual({ commit: sha(31) });
    expect(trace.unsure.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThanOrEqual(80);
  });
});

/* ── GitHub ──────────────────────────────────────────────────────────────── */

type Reply = { status?: number; headers?: Record<string, string>; body?: unknown };

/** GitHub's API from a table, and its file host over a set of files, with parts and sizes the way the real one gives them. */
function gitHub(api: Record<string, Reply | Reply[]>, files: Record<string, string> = {}) {
  const asked: string[] = [];
  const fetch: FetchFile = async (url, init) => {
    init?.signal?.throwIfAborted();
    const { method, headers = {} } = init ?? {};
    asked.push(`${method ? `${method} ` : ""}${decodeURIComponent(url.replace(`${API}/`, "").replace(`${RAW}/`, "raw:"))}${headers.Range ? ` ${headers.Range}` : ""}`);
    if (url.startsWith(RAW)) {
      expect(Object.keys(headers).filter((name) => name !== "Range")).toEqual([]);
      const text = files[decodeURIComponent(url.slice(RAW.length + 1))];
      const bytes = text === undefined ? null : new TextEncoder().encode(text);
      const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(headers.Range ?? "bytes=0-")!;
      if (bytes && bytes.length && Number(from) >= bytes.length || bytes?.length === 0 && headers.Range) return new Response(null, { status: 416 });
      const part = bytes?.slice(Number(from), to ? Number(to) + 1 : undefined);
      return new Response(method === "HEAD" || !part ? null : part, { status: part ? headers.Range ? 206 : 200 : 404, headers: { "content-length": String(part?.length ?? 0) } });
    }
    const listed = api[decodeURIComponent(url.slice(API.length + 1))];
    const { status = listed ? 200 : 404, headers: given, body = {} } = (Array.isArray(listed) ? listed.shift() : listed) ?? {};
    return new Response(JSON.stringify(body), { status, headers: given });
  };
  return { fetch, asked, reader: createWhyReader(REPO, { fetch })! };
}

const person = (name: string, email: string, date: string) => ({ name, email, date });
const listed = (seed: number, message: string, more: Record<string, unknown> = {}) => ({
  sha: sha(seed), html_url: `https://github.com/acme/tool/commit/${sha(seed)}`, author: { login: "mira" }, committer: { login: "web-flow" }, parents: [{ sha: sha(seed - 1) }],
  commit: { message, author: person("Mira Lund", "mira@example.org", "2026-03-04T10:00:00Z"), committer: person("GitHub", "noreply@github.com", "2026-03-04T11:00:00Z") }, ...more,
});
const issue = (number: number, title: string, more: Record<string, unknown> = {}) => ({
  number, title, body: "Every request waits for the disk.", user: { login: "omar" }, html_url: `https://github.com/acme/tool/issues/${number}`, created_at: "2026-02-01T09:00:00Z", closed_at: "2026-03-05T09:00:00Z", state: "closed",
  labels: [{ name: "bug" }], comments: 4, reactions: { "+1": 3, "-1": 1, heart: 2 }, ...more,
});
const pull = (number: number, title: string, body: string, mergedAt: string | null = "2026-03-05T08:00:00Z") => issue(number, title, { body, html_url: `https://github.com/acme/tool/pull/${number}`, pull_request: { merged_at: mergedAt } });
const usedUp = (resource: string): Reply => ({ status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1900000000", "x-ratelimit-resource": resource } });

describe("GitHub's records", () => {
  test("become commits and discussions without an address in them", () => {
    const message = "Cache the settings (#12)\n\nAsk mira@example.org why.\n\nCo-authored-by: Omar Haddad <omar@example.org>\nCo-authored-by: Claude Opus 5 <noreply@anthropic.com>";
    const commit = gitHubCommit(listed(2, message))!;
    expect(commit).toMatchObject({ sha: sha(2), author: "Mira Lund", handle: "mira", coAuthors: ["Omar Haddad", "Claude"], date: "2026-03-04T10:00:00Z", parents: 1, parent: sha(1), url: `https://github.com/acme/tool/commit/${sha(2)}` });
    expect(commit).not.toHaveProperty("appliedBy");
    expect(gitHubDiscussion(issue(7, "Slow start"))).toEqual({
      kind: "issue", number: 7, title: "Slow start", body: "Every request waits for the disk.", author: "omar", url: "https://github.com/acme/tool/issues/7", openedAt: "2026-02-01T09:00:00Z", closedAt: "2026-03-05T09:00:00Z", state: "closed", labels: ["bug"], comments: 4, support: 5,
    });
    expect(gitHubDiscussion(pull(12, "Cache", "Write to omar@example.org"))).toMatchObject({ kind: "pull", state: "merged", closedAt: "2026-03-05T08:00:00Z", body: "Write to [address removed]" });
    expect(gitHubDiscussion({ ...issue(13, "Cache"), html_url: "https://github.com/acme/tool/pull/13", merged_at: "2026-03-05T08:00:00Z", merge_commit_sha: sha(4) })).toMatchObject({ kind: "pull", state: "merged", mergeCommit: sha(4) });
    expect(JSON.stringify([commit, gitHubDiscussion(pull(12, "Cache", "Write to omar@example.org"))])).not.toContain("example.org");
  });

  test("name who put in somebody else's work, and the author's time unless their clock was wrong", () => {
    const patch = listed(3, "Fix it", { committer: { login: "jun" }, commit: { message: "Fix it", author: person("Mira Lund", "m@example.org", "2031-01-01T00:00:00Z"), committer: person("Jun Seo", "j@example.org", "2026-03-04T11:00:00Z") } });
    expect(gitHubCommit(patch)).toMatchObject({ appliedBy: "Jun Seo", date: "2026-03-04T11:00:00Z" });
  });

  test("are passed over when they are not what they should be", () => {
    fc.assert(fc.property(fc.anything(), fc.anything(), (value, inner) => {
      expect(() => [gitHubCommit(value), gitHubDiscussion(value), gitHubCommit({ sha: sha(1), commit: inner, parents: inner, author: inner }), gitHubDiscussion({ number: 1, labels: inner, reactions: inner, user: inner, pull_request: inner, title: inner, body: inner, created_at: inner, html_url: inner })]).not.toThrow();
    }), { numRuns: 300 });
    expect(gitHubDiscussion(issue(1, "x", { html_url: "javascript:alert(1)" }))).toBeNull();
  });

  test("are asked for once, with the reason when GitHub will not answer", async () => {
    const { fetch } = gitHub({ gone: { status: 410 }, limit: usedUp("core"), busy: [{ status: 502 }, { body: { ok: true } }], odd: { status: 200, body: undefined }, secret: { status: 451 } });
    const ask = createGitHubAsk({ fetch });
    expect(await ask("gone")).toBeNull();
    expect((await ask("busy"))!.value).toEqual({ ok: true });
    const failure = await ask("limit").catch((error: unknown) => error) as RepoSourceError;
    expect(failure.detail).toEqual({ code: "rate_limited", resetAt: 1_900_000_000_000, authenticated: false });
    expect((await ask("secret").catch((error: unknown) => error) as RepoSourceError).detail.code).toBe("forbidden");
  });
});

describe("the reader for one place", () => {
  test("lists the commits of a file for one question, and says how many pages there are", async () => {
    const path = `repos/acme/tool/commits?sha=${sha(9)}&path=src/a b.ts&per_page=100`;
    const { reader, asked } = gitHub({
      [path]: { body: [listed(2, "Second"), { broken: true }, listed(1, "First")], headers: { link: `<${API}/x?page=2>; rel="next", <${API}/x?per_page=100&page=7>; rel="last"` } },
      [`${path}&page=7`]: { body: [listed(1, "First")], headers: { link: `<${API}/x?page=6>; rel="prev", <${API}/x?page=1>; rel="first"` } },
    });
    const { commits, pages } = await reader.commits("src/a b.ts", sha(9));
    expect([commits.map(({ message }) => message), pages]).toEqual([["Second", "First"], 7]);
    expect((await reader.commits("src/a b.ts", sha(9), { page: 7 })).pages).toBe(7);
    expect(asked).toHaveLength(2);
    expect((await reader.commits("nothing", sha(9)).catch((error: unknown) => error) as RepoSourceError).detail).toEqual({ code: "not_found", what: "ref" });
    expect(createWhyReader({ kind: "local", owner: null, name: "tool" })).toBeNull();
  });

  test("says what a file was called before a commit moved it, for one question unless the commit is very large", async () => {
    const file = (filename: string, more: Record<string, unknown> = {}) => ({ filename, status: "added", ...more });
    const files = [file("src/new.ts"), file("src/copy.ts", { status: "copied", previous_filename: "src/new.ts" }), file("src/tool.ts", { status: "renamed", previous_filename: "tool.ts" }), file("src/odd.ts", { status: "renamed", previous_filename: "../odd.ts" })];
    const large = `repos/acme/tool/commits/${sha(5)}`;
    const { reader, asked } = gitHub({
      [`repos/acme/tool/commits/${sha(4)}`]: { body: { ...listed(4, "Move it all"), files } },
      [large]: { body: { files: [file("a.ts")] }, headers: { link: `<${API}/x?page=2>; rel="next", <${API}/x?page=9>; rel="last"` } },
      ...Object.fromEntries([2, 3, 4, 5].map((page) => [`${large}?page=${page}`, { body: { files: [file(`${page}.ts`, { status: "renamed", previous_filename: `old/${page}.ts` })] }, headers: { link: `<${API}/x?page=9>; rel="last"` } }])),
    });
    expect(await Promise.all(["src/tool.ts", "src/new.ts", "src/copy.ts", "src/odd.ts", "elsewhere.ts"].map((path) => reader.nameBefore(path, sha(4))))).toEqual(["tool.ts", null, null, null, null]);
    expect(asked).toHaveLength(5);
    expect(await reader.nameBefore("3.ts", sha(5))).toBe("old/3.ts");
    expect(asked).toHaveLength(8);
    // It is not looked for forever.
    expect(await reader.nameBefore("5.ts", sha(5))).toBeNull();
    expect(asked).toHaveLength(12);
    // Not knowing is not the same as being new.
    expect((await reader.nameBefore("src/new.ts", sha(6)).catch((error: unknown) => error) as RepoSourceError).detail.code).toBe("invalid_response");
  });

  const squashed = { sha: sha(2), message: "Cache the settings (#12)" };
  const search = `search/issues?q=repo:acme/tool type:pr is:merged ${sha(2)}`;

  test("finds a numbered pull request with a search, which leaves the sixty questions alone, and then the issue it settles", async () => {
    const { reader, asked } = gitHub({ [search]: { body: { items: [pull(30, "Merge stable", ""), pull(12, "Cache the settings", "Fixes #7, see #8")] } }, "repos/acme/tool/issues/7": { body: issue(7, "Slow start") } });
    const { pull: found, issues } = await reader.discussion(squashed);
    expect([found!.number, issues.map(({ number }) => number)]).toEqual([12, [7]]);
    expect(asked).toEqual([search, "repos/acme/tool/issues/7"]);
  });

  test("asks nothing about an issue of another repository", async () => {
    const { reader, asked } = gitHub({ [search]: { body: { items: [pull(12, "Cache the settings", "Fixes https://github.com/nodejs/node/issues/7")] } }, "repos/acme/tool/issues/7": { body: issue(7, "Slow start") } });
    expect((await reader.discussion(squashed)).issues).toEqual([]);
    expect(await reader.issues("Fixes https://github.com/nodejs/node/issues/7")).toEqual([]);
    expect(asked).toEqual([search]);
    expect((await reader.issues("Fixes https://github.com/acme/tool/issues/7")).map(({ number }) => number)).toEqual([7]);
  });

  test("asks for the number itself when searches are used up or find something else", async () => {
    for (const reply of [usedUp("search"), { body: { items: [pull(30, "Merge stable", "")] } }]) {
      const { reader } = gitHub({ [search]: reply, "repos/acme/tool/issues/12": { body: pull(12, "Cache the settings", "Because.") } });
      expect((await reader.discussion(squashed)).pull!.number).toBe(12);
    }
    // The number in a title can also be that of an issue.
    const { reader } = gitHub({ [search]: { body: { items: [] } }, "repos/acme/tool/issues/12": { body: issue(12, "Slow start") } });
    expect(await reader.discussion(squashed)).toEqual({ pull: null, issues: [] });
  });

  test("asks exactly when the message names no pull request, and takes the one that came first", async () => {
    const at = (number: number, mergedAt: string | null) => ({ ...issue(number, `Pull ${number}`), merged_at: mergedAt });
    const { reader, asked } = gitHub({ [`repos/acme/tool/commits/${sha(2)}/pulls?per_page=10`]: { body: [at(40, "2026-05-01T00:00:00Z"), at(12, "2026-03-05T00:00:00Z"), at(9, null)] } });
    expect((await reader.discussion({ sha: sha(2), message: "Cache the settings" })).pull!.number).toBe(12);
    expect(asked).toHaveLength(1);
    expect(await gitHub({}).reader.discussion({ sha: sha(3), message: "Cache the settings" })).toEqual({ pull: null, issues: [] });
  });

  test("reads a file as a commit left it, and tells a missing file from a lost connection", async () => {
    const { reader, asked } = gitHub({}, { [`acme/tool/${sha(2)}/src/a b.ts`]: "one\ntwo" });
    expect(await reader.text("src/a b.ts", sha(2))).toBe("one\ntwo");
    expect(await reader.text("src/a b.ts", sha(1))).toBeNull();
    expect(asked.every((address) => address.startsWith("raw:"))).toBe(true);
  });
});

describe("what else tells why a change under review was made", () => {
  const made = Array.from({ length: 20 }, (_, at) => ({ sha: sha(at + 1), message: `Step ${at + 1}`, author: "Mira Olsen", handle: null, coAuthors: [], date: "2026-03-01T00:00:00Z", parents: 1, url: null }));
  const pull: RepoChange = { kind: "pull", number: 12, title: "Cache the settings", body: "Fixes #7", author: "mira", date: null, url: "https://github.com/acme/tool/pull/12", state: "open", from: sha(0), to: sha(20), files: [], commits: made };
  const talk: Discussion = { pull: null, issues: [] };
  function source(more: Partial<WhyReader> = {}) {
    const asked: string[] = [];
    const note = (what: string) => { asked.push(what.replace(/\s+/g, " ")); };
    return { asked, reader: {
      discussion: async ({ sha: id, message }: { sha: string; message: string }) => { note(`discussion ${Number(id)} ${message}`); return talk; },
      issues: async (text: string) => { note(`issues ${text}`); return []; },
      sessions: async (commits: readonly unknown[]) => { note(`sessions ${commits.length}`); return []; }, ...more,
    } };
  }

  test("is asked of the issues it names, or of what was said about a commit, and of the latest records", async () => {
    const { asked, reader } = source();
    expect(await readEvidence(pull, reader)).toEqual({ discussion: talk, sessions: [] });
    expect(asked).toEqual([expect.stringMatching(/^issues Cache the settings Fixes #7 Step 1 .*Step 20$/) as unknown as string, "sessions 12"]);
    asked.length = 0;
    await readEvidence({ ...pull, kind: "commit", number: null, state: null, commits: [made[19]!] }, reader);
    expect(asked).toEqual(["discussion 20 Step 20", "sessions 1"]);
    asked.length = 0;
    expect(await readEvidence(pull, reader, { discussion: talk, sessions: [] })).toEqual({ discussion: talk, sessions: [] });
    expect(asked).toEqual([]);
  });

  test("can be missing in part, and says why", async () => {
    const limit = new Error("limit");
    expect(await readEvidence(pull, source({ issues: async () => { throw limit; } }).reader)).toEqual({ sessions: [], failure: limit });
    expect(await readEvidence(pull, source({ sessions: async () => { throw limit; } }).reader)).toEqual({ discussion: talk });
  });
});

describe("recorded sessions on GitHub's file host", () => {
  const ID = "01KQ7ZJ4M8T2VWXYZ0ABCDEFGH";
  const OLD = "a3b2c4d5e6f7";
  const ASKED = "Keep the parsed settings in a cache, because every request reads the file from disk again";
  const commit = (seed: number, message: string) => gitHubCommit(listed(seed, message))!;
  const record = (id: string, prompt: string, at: string) => ({
    [`${at}metadata.json`]: JSON.stringify({ checkpoint_id: id, sessions: [{ prompt: "/0/prompt.txt" }], files_touched: ["src/settings.ts"] }),
    [`${at}0/metadata.json`]: JSON.stringify({ created_at: "2026-03-04T09:00:00Z", agent: "Claude Code", files_touched: ["src/settings.ts"] }),
    [`${at}0/prompt.txt`]: prompt,
  });
  const own = `refs/entire/checkpoints/GH/${ID}/`;

  test("are looked for only behind a commit that names one", async () => {
    const { reader, asked } = gitHub({});
    expect(await reader.sessions([commit(1, "Cache the settings")])).toEqual([]);
    expect(asked).toEqual([]);
  });

  test("are read from the repository that holds them, whole or from the end", async () => {
    const long = `${"Earlier talk about nothing much. ".repeat(3000)}\n\n---\n\n${ASKED}`;
    for (const [home, settings] of [["acme/tool", undefined], ["acme/records", JSON.stringify({ strategy_options: { checkpoint_remote: { provider: "github", repo: "acme/records" } } })]] as const) {
      const files = { ...record(ID, long, `${home}/${own}`), ...(settings ? { "acme/tool/HEAD/.entire/settings.json": settings } : {}) };
      const { reader, asked } = gitHub({}, files);
      const [session] = await reader.sessions([commit(2, `Cache the parsed settings\n\nEntire-Checkpoint: ${ID}`)]);
      expect(session).toMatchObject({ files: ["src/settings.ts"], commit: sha(2), prompts: [ASKED], agent: "Claude Code", url: `${RAW}/${home}/${own}0/prompt.txt` });
      expect(asked.filter((address) => address.includes("prompt.txt")).map((address) => address.split(" ").at(-1))).toEqual(["bytes=0-65535", "bytes=0-", `bytes=${long.length - 65_536}-`]);
      expect(asked.filter((address) => address.includes("settings.json"))).toHaveLength(1);
    }
  });

  test("on the older branch are linked to a page", async () => {
    const { reader } = gitHub({}, record(OLD, ASKED, "acme/tool/refs/heads/entire/checkpoints/v1/a3/b2c4d5e6f7/"));
    const [session] = await reader.sessions([commit(2, `Cache the parsed settings\n\nEntire-Checkpoint: ${OLD}`)]);
    expect(session!.url).toBe("https://github.com/acme/tool/blob/entire/checkpoints/v1/a3/b2c4d5e6f7/0/prompt.txt");
  });

  test("that are kept private cost a few looks and say nothing", async () => {
    const { reader, asked } = gitHub({});
    const commits = Array.from({ length: 30 }, (_, at) => commit(at + 1, `Change ${at}\n\nEntire-Checkpoint: 01KQ7ZJ4M8T2VWXYZ0ABCDEF${String(at).padStart(2, "0")}`));
    expect(await reader.sessions(commits)).toEqual([]);
    expect(asked.length).toBeLessThanOrEqual(4);
  });
});
