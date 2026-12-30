/** The past of a Tangled repository, read from recorded replies about a small extension for GNOME, and from made-up ones for what it does not have. Never touches the network. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildStory, withTalk, type RepositoryHistory } from "../shared/codebase/index.js";
import { RepoSourceError } from "../shared/codebase/source.js";
import { createTangledHistoryReader, cutIntoSeries } from "../shared/codebase/story/tangled.js";
import { index } from "./fixtures/codebase/story-repository.js";
import { recorded, replay, type Reply } from "./fixtures/codebase/replay.js";

const ID = "did:plc:5b2kxhfjohcb5h53sil4deie";
const SHA = "4a435d6cbcefde778ee0563e25938a3428ee667b";
const NAME = "permadeath.com/gnome-shell-extension-tangled-reviewer";
const NOW = Date.parse("2026-12-29T21:00:00Z");
const KEPT = recorded("tangled-reviewer");
const PAGE = `https://tangled.org/${ID}`;

const { fetch, asked } = replay(KEPT);
const history = await createTangledHistoryReader({ id: ID, name: NAME, sha: SHA }, { fetch, now: () => NOW }).read();
const commit = (start: string, from: RepositoryHistory = history) => from.commits.find(({ sha }) => sha.startsWith(start))!;
const talk = (number: number, from: RepositoryHistory = history) => from.discussions.find((one) => one.number === number)!;
/** The method of a question, and that of the question inside one that asks for names too. */
const method = (question: string) => /"xrpc":"([\w.]+)"/.exec(question)?.[1] ?? /\/xrpc\/([\w.]+)/.exec(question)![1]!;
const counted = (questions: readonly string[]) => questions.reduce<Record<string, number>>((all, one) => ({ ...all, [method(one)]: (all[method(one)] ?? 0) + 1 }), {});

describe("the past of a Tangled repository", () => {
  test("is read in thirteen questions that nobody counts, back to its first commit", async () => {
    expect(counted(asked)).toEqual({
      "org.tangled.temp.git.listCommitsByRef": 1, "org.tangled.search.query": 2, "org.tangled.temp.git.listTags": 1, "org.tangled.repo.getRepoByRepoDid": 1, "org.tangled.org.listMembers": 1, "org.tangled.repo.listCollaborators": 1,
      "org.tangled.temp.git.formatPatch": 2, "org.tangled.temp.git.getArchive": 1, "org.tangled.feed.listComments": 3,
    });
    const reader = createTangledHistoryReader({ id: ID, name: NAME, sha: SHA });
    expect(reader).toMatchObject({ name: "Tangled", cost: 0 });
    expect(await reader.allowance()).toBeNull();
    expect(history).toMatchObject({ complete: true, readAt: "2026-12-29T21:00:00.000Z", sessions: [], gaps: [] });
    expect([history.commits.length, history.discussions.length, history.releases.length]).toEqual([89, 57, 2]);
    expect(history.commits.at(-1)).toMatchObject({ parents: 0, date: "2026-10-28T16:15:15Z", author: "permadeath.com", coAuthors: ["Claude"], url: `${PAGE}/commit/${history.commits.at(-1)!.sha}` });
    expect(history).not.toHaveProperty("beginnings");
  });

  test("is not asked for what whoever has a clone knows already, and both make the story of one repository", async () => {
    const { fetch, asked } = replay(KEPT);
    const talked = await createTangledHistoryReader({ id: ID, name: NAME, sha: SHA, onlyTalk: true }, { fetch, now: () => NOW }).read();
    expect(Object.keys(counted(asked)).filter((one) => /formatPatch|getArchive/.test(one))).toEqual([]);
    expect(talked).toMatchObject({ discussions: history.discussions, keepers: history.keepers, gaps: [] });
    // Git knows the commits and their files, and none of the accounts.
    const { accounts: _pages, keepers: _keepers, ...own } = history;
    const clone: RepositoryHistory = { ...own, commits: history.commits.map((one) => ({ ...one, handle: null })), discussions: [] };
    const [owner, name] = NAME.split("/") as [string, string];
    const whole = withTalk(clone, talked, { kind: "tangled", owner, name });
    expect(whole.commits).toEqual(history.commits);
    const { index: folder, files } = await index();
    const [one, other] = [whole, { ...history, home: whole.home! }].map((past) => buildStory(folder, files, past));
    expect(one).toEqual(other!);
    // A number in a commit there can be one of another forge, which the folder does not know by itself.
    const { home, ...stray }: RepositoryHistory = { ...whole, commits: whole.commits.map((made, at) => at === 5 ? { ...made, message: "Keep the menu open (#49)\n\nIt closed by itself, because its section was made anew each time.", files: [{ path: "src/server.ts", additions: 300, deletions: 20 }] } : made), discussions: whole.discussions.filter(({ number }) => number === 49).map(({ mergeCommit: _became, ...one }) => one) };
    const isTold = (past: RepositoryHistory) => JSON.stringify(buildStory(folder, files, past).moments).includes("pull-49");
    expect([isTold(stray), isTold({ ...stray, home: home! })]).toEqual([true, false]);
  });

  test("everyone goes by their handle, with a page, and programs are told apart by theirs", () => {
    expect([...new Set(history.commits.map(({ author, handle }) => `${author} ${handle}`))]).toEqual(["flint-pika", "lamproite-mongoose", "azurite-frogmouth"].map((bot) => `${bot}.test.pds.did.bot ${bot}.test.pds.did.bot`).concat("permadeath.com permadeath.com"));
    expect((history.accounts as Record<string, string>)["permadeath.com"]).toBe("https://tangled.org/permadeath.com");
    // Of everyone who may change it, only its owner is a person.
    expect(history.keepers).toEqual(["permadeath.com"]);
    // Tangled signs what it takes in on its pages. That says nothing about who did it.
    expect(history.commits.some(({ appliedBy }) => appliedBy !== undefined)).toBe(false);
  });

  test("a merged request is tied to the commit that has its title, and dated by it", () => {
    const merged = history.discussions.filter(({ state }) => state === "merged");
    expect([merged.length, merged.filter(({ mergeCommit }) => mergeCommit).length]).toEqual([46, 36]);
    expect(talk(49)).toMatchObject({ kind: "pull", state: "merged", title: "fix(menu): stop leaking every rebuilt submenu and section", author: "lamproite-mongoose.test.pds.did.bot", url: `${PAGE}/pulls/49`, openedAt: "2026-12-13T13:39:21Z" });
    const became = history.commits.find(({ sha }) => sha === talk(49).mergeCommit)!;
    expect(became.message).toStartWith(talk(49).title);
    expect(Date.parse(talk(49).closedAt!)).toBeGreaterThan(Date.parse(talk(49).openedAt));
    // Several commits came with this one, and none has its title.
    expect(talk(48)).toMatchObject({ state: "merged", closedAt: null });
    expect(talk(48)).not.toHaveProperty("mergeCommit");
    expect(talk(33)).toMatchObject({ state: "closed" });
    expect(talk(11)).toMatchObject({ kind: "issue", state: "open", url: `${PAGE}/issues/11` });
  });

  test("every commit says which files it changed, and the first one what it began with", () => {
    expect(history.commits.filter(({ files }) => files).length).toBe(87);
    expect(history.commits.filter(({ files }) => !files).every(({ parents }) => parents === 2)).toBe(true);
    expect(commit("4a435d6").files).toEqual([{ path: "install.sh", additions: 2, deletions: 1 }]);
    const { files } = history.commits.at(-1)!;
    expect(files).toHaveLength(29);
    expect(files!.every(({ isNew, deletions }) => isNew && !deletions)).toBe(true);
    expect(files!.find(({ path }) => path === "README.md")!.additions).toBeGreaterThan(20);
  });

  test("a tag is a release with a page of its own", () => {
    expect(history.releases).toEqual([
      { tag: "v0.1.1", title: "v0.1.1", body: "", url: `${PAGE}/tags/v0.1.1`, date: "2026-12-20T19:51:11Z", author: "permadeath.com" },
      { tag: "v0.1.0", title: "v0.1.0", body: "", url: `${PAGE}/tags/v0.1.0`, date: "2026-11-04T19:07:39Z", author: "permadeath.com" },
    ]);
  });

  test("keeps no address of anyone's", () => {
    expect(JSON.stringify(KEPT)).toContain("noreply@");
    expect(JSON.stringify(history)).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]/);
    // An id is no name either.
    for (const { author, handle } of [...history.commits, ...history.discussions.map(({ author }) => ({ author, handle: null }))]) expect(`${author} ${handle}`).not.toContain("did:");
  });

  test("a story can be told from it", async () => {
    const built = await index();
    const { coverage, people, moments, sources } = buildStory({ ...built.index, repo: { ...built.index.repo, kind: "tangled", owner: "permadeath.com", id: ID, sha: SHA } }, built.files, history);
    expect(coverage).toMatchObject({ commits: 89, complete: true, issues: 7, pulls: 50, gaps: [] });
    const persons = people.filter(({ kind }) => kind === "person");
    expect(persons).toMatchObject([{ name: "permadeath.com", url: "https://tangled.org/permadeath.com" }]);
    expect(persons[0]!.roles).toEqual(expect.arrayContaining(["started", "maintains", "writes", "documents"]));
    // A change that was asked for is known by its request, whose words say why.
    const leak = moments.find(({ change }) => change && "pull" in change && change.pull === 49)!;
    expect(leak.problem!.text).toStartWith("A desktop logged in for 10 days had 224,000 dead submenus");
    expect(sources.find(({ id }) => id === "pull:49")).toMatchObject({ url: `${PAGE}/pulls/49` });
  });
});

/* A made-up repository, for what the small one does not have. */
interface Person { name: string; email: string }
interface MadeCommit { oid: string; message: string; author: Person & { when: string }; committer: Person & { when: string }; parents: string[] }
interface Made {
  /** Newest first. */
  log: MadeCommit[];
  pulls?: unknown[];
  issues?: unknown[];
  /** How many Tangled says there are. */
  counts?: { pull?: number; issue?: number; commits?: number };
  handles?: Record<string, string>;
  owner?: string;
  members?: unknown[];
  collaborators?: string[];
  tags?: unknown[];
  labels?: unknown[];
  replies?: Record<number, unknown[]>;
  reactions?: Record<number, Record<string, number>>;
  /** Questions that get no answer. */
  silent?: RegExp;
}
const sha = (seed: number) => seed.toString(16).padStart(8, "0").repeat(5);
const day = (number: number, hour = 10) => new Date(Date.UTC(2026, 0, number, hour)).toISOString().replace("Z", "000Z");
const did = (letter: string) => `did:plc:${letter.repeat(24)}`;
const [ANA, BO, CY] = [did("a"), did("b"), did("c")];
const ana = { name: "Ana Lind", email: "ana@work.example.org" };
const made = (seed: number, more: { message?: string; parents?: number[]; by?: Person; via?: Person; date?: string; taken?: string } = {}): MadeCommit => {
  const { message = `Change number ${seed}`, parents = seed > 1 ? [seed - 1] : [], by = ana, date = day(seed), via = by, taken = date } = more;
  return { oid: sha(seed), message, author: { ...by, when: date }, committer: { ...via, when: taken }, parents: parents.map(sha) };
};
const line = (count: number) => Array.from({ length: count }, (_, at) => made(count - at));
const TANGLED = { name: "Tangled", email: "noreply@tangled.sh" };
const hit = (number: number, author: string, title: string, more: { state?: string; body?: string; at?: string; comments?: number; labels?: string[] } = {}) => ({
  uri: `at://${ID}/org.tangled.track.ticket/${number}`, author, state: more.state ?? "completed", commentCount: more.comments ?? 0,
  value: { createdAt: more.at ?? day(3), title: { text: title }, body: { text: more.body ?? "" }, ...(more.labels ? { tangledLabels: more.labels.map((key) => ({ key })) } : {}) },
});

function answering({ log, pulls = [], issues = [], counts = {}, handles = {}, owner = ANA, members = [], collaborators = [], tags = [], labels = [], replies = {}, reactions = {}, silent }: Made) {
  const parents = new Map(log.map((one) => [one.oid, one.parents]));
  const reach = (from: string) => { const found = new Set<string>(); for (const stack = [from]; stack.length;) { const at = stack.pop()!; if (found.has(at)) continue; found.add(at); stack.push(...parents.get(at) ?? []); } return found; };
  const named = (from: string) => Object.fromEntries(Object.entries(handles).map(([key, handle]) => [key, { [from]: { "blue.microcosm.identity.resolveMiniDoc": { did: key, handle } } }]));
  return (question: string): Reply | Error => {
    if (silent?.test(question)) return { status: 502, text: "" };
    const [url = "", ...body] = question.split(" ");
    const sent = body.length ? JSON.parse(body.join(" ")) as { xrpc: string; params: Record<string, string | number>; enrich: Array<{ source: string }> } : null;
    const params = sent?.params ?? Object.fromEntries(new URL(url).searchParams);
    const [limit, skip] = [Number(params.limit), Number(params.skip ?? 0)];
    switch (method(question)) {
      case "org.tangled.temp.git.listCommitsByRef": return { json: { commits: log.slice(skip, skip + limit) } };
      case "org.tangled.temp.git.getRef": return { json: { name: params.ref, totalCommits: counts.commits ?? log.length } };
      case "org.tangled.repo.getRepoByRepoDid": return { json: { defaultBranch: "trunk", uri: `at://${ID}/org.tangled.repo.manifest/self`, value: { declaration: { name: "thing", owner } } } };
      case "org.tangled.org.listMembers": return { json: { items: members } };
      case "org.tangled.repo.listCollaborators": return { json: { items: collaborators.map((subject) => ({ subject })) } };
      case "org.tangled.temp.git.listTags": return { json: { tags, total: tags.length } };
      case "org.tangled.label.listDefinitions": return { json: { items: labels } };
      case "blue.microcosm.identity.resolveMiniDoc": return { json: { did: params.identifier, handle: handles[String(params.identifier)] ?? "handle.invalid" } };
      case "org.tangled.search.query": {
        const [kind, hits] = params.kind === "pull" ? ["pull", pulls] as const : ["issue", issues] as const;
        const liked = Object.fromEntries(Object.entries(reactions).map(([number, signs]) => [`at://${ID}/org.tangled.track.ticket/${number}`, { "org.tangled.feed.reaction:subject": { "org.tangled.query.enrichResponse#reactions": { reactions: Object.entries(signs).map(([reaction, count]) => ({ reaction, count })) } } }]));
        return { json: { data: { ...named(sent!.enrich[0]!.source), ...liked }, output: { hits, total: counts[kind] ?? hits.length } } };
      }
      case "org.tangled.feed.listComments": return { json: { data: named(sent!.enrich[0]!.source), output: { items: replies[Number(String(params.subject).split("/").at(-1))] ?? [] } } };
      case "org.tangled.temp.git.formatPatch": {
        const before = reach(String(params.from));
        const inside = [...reach(String(params.to))].filter((one) => !before.has(one) && parents.has(one) && parents.get(one)!.length < 2);
        // As the real one does.
        if (inside.length > 100) return { status: 400, json: { error: "PatchTooLarge" } };
        return { patches: log.filter(({ oid }) => inside.includes(oid)).reverse().map(({ oid }) => [oid, [[`src/${oid.slice(0, 8)}.ts`, null, 3, 1, 0]]]) };
      }
      case "org.tangled.temp.git.getArchive": return { archive: [["README.md", 12], ["src/main.ts", 40]] };
      default: return new Error(`Nobody should ask ${question}`);
    }
  };
}
const read = async (repository: Made) => {
  const { fetch, asked } = replay({}, answering(repository));
  return { history: await createTangledHistoryReader({ id: ID, name: "ana.example.com/thing", sha: repository.log[0]!.oid }, { fetch, now: () => NOW }).read(), asked };
};

describe("a repository too large to read whole", () => {
  test("of a longer past the latest thousand commits are read, and the first hundred to see who began it", async () => {
    const { history: part, asked: questions } = await read({ log: line(1300) });
    expect([part.complete, part.commits.length, part.beginnings!.length, part.beginnings!.at(-1)!.parents]).toEqual([false, 1000, 100, 0]);
    expect(part.gaps).toEqual([
      "Of 1,300 commits, the latest 1,000 were read, and the first 100 to see who began it. What came between is missing.",
      "Which files a commit changed was read only for the latest 540 commits, so the story cannot say where in the code the earlier work went.",
    ]);
    expect(counted(questions)).toMatchObject({ "org.tangled.temp.git.listCommitsByRef": 11, "org.tangled.temp.git.formatPatch": 9, "org.tangled.repo.getRepoByRepoDid": 1 });
    expect(questions.length).toBeLessThan(32);
    // The latest run of commits has its files, without a hole.
    expect(part.commits.findIndex(({ files }) => !files)).toBe(540);
    expect(part.commits.slice(540).some(({ files }) => files)).toBe(false);
  });

  test("the 999 that stands for not having counted is not taken for a number", async () => {
    const { history: part } = await read({ log: line(1300), counts: { commits: 999 } });
    expect(part).not.toHaveProperty("beginnings");
    expect(part.gaps[0]).toBe("Only the latest 1,000 commits were read, so the beginnings are missing.");
  });

  test("a list that ends early is not the whole record when what a commit was made on is missing", async () => {
    const cut = line(30).slice(0, 20);
    const { history: part } = await read({ log: cut, counts: { commits: 30 } });
    expect(part).toMatchObject({ complete: false, gaps: [expect.stringContaining("of 30 commits were read, so the beginnings are missing")] });
  });

  test("of many issues and requests the latest are read, and how many there are is said", async () => {
    const { history: part } = await read({ log: line(2), pulls: [hit(9, BO, "One")], issues: [hit(8, BO, "Two", { state: "open" })], counts: { pull: 2544, issue: 1008 } });
    expect(part.gaps).toEqual(["Of 1,008 issues, only the latest 1 were read.", "Of 2,544 pull requests, only the latest 1 were read."]);
  });
});

describe("when Tangled does not answer", () => {
  test("without its commits there is nothing to tell, and without the rest what is missing is said", async () => {
    await expect(read({ log: line(3), silent: /listCommitsByRef/ })).rejects.toBeInstanceOf(RepoSourceError);
    const { history: part } = await read({ log: line(150), pulls: [hit(1, BO, "One")], silent: /skip=|search\.query|listTags|listMembers|getArchive/ });
    expect(part.commits).toHaveLength(100);
    expect(part.gaps.at(-1)).toBe("Tangled did not answer when it was asked for its pull requests, its issues, its releases, who looks after it, the older commits and the first commits.");
    expect(part).not.toHaveProperty("keepers");
  });

  test("the files of the commits are known up to the first series that cannot be had", async () => {
    const { history: part, asked: questions } = await read({ log: line(280), silent: new RegExp(`formatPatch.*to=${sha(160)}`) });
    expect(questions.filter((one) => one.includes("formatPatch"))).toHaveLength(3);
    expect(part.commits.findIndex(({ files }) => !files)).toBe(120);
    expect(part.gaps).toEqual(["Which files a commit changed was read only for the latest 120 commits, so the story cannot say where in the code the earlier work went."]);
    const { history: none } = await read({ log: line(20), silent: /formatPatch/ });
    expect(none.commits.some(({ files }) => files)).toBe(false);
    expect(none.gaps).toEqual(["Which files each commit changed was not read, so the story cannot say where in the code the work went."]);
  });

  test("leaving the page ends the reading with its own reason", async () => {
    const leave = new AbortController();
    const { fetch } = replay({}, (question) => { if (question.includes("listTags")) leave.abort(new Error("gone")); return answering({ log: line(3) })(question); });
    await expect(createTangledHistoryReader({ id: ID, name: "thing", sha: sha(3) }, { fetch }).read(leave.signal)).rejects.toThrow("gone");
  });

  test("an id or a commit that is none is refused before anything is asked", () => {
    expect(() => createTangledHistoryReader({ id: "did:key:z6Mk", name: "thing", sha: SHA })).toThrow(TypeError);
    expect(() => createTangledHistoryReader({ id: ID, name: "thing", sha: "main" })).toThrow(TypeError);
  });
});

describe("who wrote a commit", () => {
  const people = async (log: MadeCommit[], more: Partial<Made> = {}) => {
    const { history: part } = await read({ log, handles: { [ANA]: "ana.example.com", [BO]: "bo.dev" }, ...more });
    return part.commits.map(({ author, handle, appliedBy }) => [author, String(handle), ...(appliedBy ? [`by ${appliedBy}`] : [])].join(" / "));
  };

  test("is the account that Tangled wrote into it, by the name that it has today", async () => {
    const old = { name: "@bo.old-home.net", email: BO };
    expect(await people([made(3, { by: { name: "Bo Li", email: BO } }), made(2, { by: old }), made(1, { by: { name: "@cy.example.com", email: CY } })], { pulls: [hit(1, BO, "One")] })).toEqual(["Bo Li / bo.dev", "bo.dev / bo.dev", "cy.example.com / cy.example.com"]);
  });

  test("an account without a handle goes by the start of its id, which is said to be one, and has a page", async () => {
    const { history: part } = await read({ log: [made(1, { by: { name: "", email: CY } })], owner: CY });
    expect(part.commits[0]).toMatchObject({ author: "id cccccccccccc", handle: "id cccccccccccc" });
    expect(part.keepers).toEqual(["id cccccccccccc"]);
    expect((part.accounts as Record<string, string>)["id cccccccccccc"]).toBe(`https://tangled.org/${CY}`);
  });

  test("whoever writes from the domain of an account that takes part here is that account, unless several do", async () => {
    const [bo, other] = [{ name: "Bo Li", email: "mail@bo.dev" }, { name: "Cy", email: "cy@bo.dev" }];
    const pulls = [hit(1, BO, "Something else")];
    expect(await people([made(1, { by: bo })], { pulls })).toEqual(["Bo Li / bo.dev"]);
    expect(await people([made(2, { by: other }), made(1, { by: bo })], { pulls })).toEqual(["Cy / null", "Bo Li / null"]);
    // The domain of an organisation, which opens nothing itself.
    expect(await people([made(1, { by: bo })], { owner: BO, members: [{ subject: ANA, role: ["owner"] }] })).toEqual(["Bo Li / null"]);
  });

  test("whoever sent in what a commit is named after most likely wrote it, when it happens more than once", async () => {
    const titles = ["Sort the mail", "Weigh the mail"];
    const log = [made(3, { message: titles[1]! }), made(2, { message: titles[0]! }), made(1)];
    expect(await people(log, { pulls: titles.map((title, at) => hit(at + 1, BO, title, { at: day(2) })) })).toEqual(["Ana Lind / bo.dev", "Ana Lind / bo.dev", "Ana Lind / bo.dev"]);
    expect(await people(log, { pulls: [hit(1, BO, titles[0]!)] })).toEqual(["Ana Lind / null", "Ana Lind / null", "Ana Lind / null"]);
  });

  test("whoever put it on the main line is named when that was somebody else, and Tangled itself never", async () => {
    const bo = { name: "Bo Li", email: BO };
    expect(await people([made(3, { via: bo }), made(2, { via: TANGLED }), made(1, { by: bo, via: bo })], { pulls: [hit(1, BO, "One")] })).toEqual(["Ana Lind / null / by bo.dev", "Ana Lind / null", "Bo Li / bo.dev"]);
  });
});

describe("a request and the commit it became", () => {
  const web = { via: TANGLED, taken: day(5) };
  const pull = async (log: MadeCommit[], ...pulls: unknown[]) => (await read({ log, pulls, handles: { [BO]: "bo.dev" } })).history;

  test("one commit made of a whole request names its number and title, and is the work of whoever sent it", async () => {
    const log = [made(2, { message: "Merge pull request #7\n\nKeep the queue on disk\n", by: TANGLED, date: day(5) }), made(1)];
    const part = await pull(log, hit(7, BO, "Keep the queue on disk"));
    expect(talk(7, part)).toMatchObject({ mergeCommit: sha(2), closedAt: "2026-01-05T10:00:00.000Z" });
    expect(part.commits[0]).toMatchObject({ author: "bo.dev", handle: "bo.dev" });
    // The same number on another forge is another request. Then nobody is known to have written it.
    const mirror = await pull(log, hit(7, BO, "Something quite different"));
    expect(talk(7, mirror)).not.toHaveProperty("mergeCommit");
    expect(mirror.commits[0]).toMatchObject({ author: "", handle: null });
  });

  test("a title that two commits have, or one from long before, ties nothing", async () => {
    const again = await pull([made(3, { message: "Update the lock file", ...web }), made(2, { message: "Update the lock file", ...web }), made(1)], hit(7, BO, "Update the lock file"));
    expect(talk(7, again)).not.toHaveProperty("mergeCommit");
    const before = await pull([made(1, { message: "Update the lock file", date: "2025-06-01T10:00:00Z" })], hit(7, BO, "Update the lock file"));
    expect(talk(7, before)).not.toHaveProperty("mergeCommit");
    // Work that was finished a day before anybody was asked to take it in is what the request is about.
    const ready = await pull([made(2, { message: "Update the lock file" }), made(1)], hit(7, BO, "Update the lock file"));
    expect(talk(7, ready)).toMatchObject({ mergeCommit: sha(2), closedAt: null });
  });

  test("one that is still open, or was turned down, became nothing", async () => {
    const part = await pull([made(2, { message: "Keep it" }), made(1, { message: "Drop it" })], hit(7, BO, "Keep it", { state: "open" }), hit(8, BO, "Drop it", { state: "closed" }));
    expect(part.discussions.map(({ state, mergeCommit }) => [state, mergeCommit])).toEqual([["open", undefined], ["closed", undefined]]);
  });
});

describe("what was said", () => {
  const comment = (editor: string, text: string, at = day(4)) => ({ editor, body: { text }, createdAt: at });

  test("the replies of the few that say most are read, from people, without the link to the line they are about", async () => {
    const [bot, long] = [did("d"), "It is the lock that is held too long. ".repeat(400)];
    const { history: part, asked: questions } = await read({
      log: line(2), handles: { [ANA]: "ana.example.com", [BO]: "bo.dev", [bot]: "ci.did.bot" },
      pulls: [1, 2, 3, 4, 5, 6].map((number) => hit(number, BO, `Request ${number}`, { comments: number, body: "Why it is needed." })), issues: [hit(9, BO, "Open", { state: "open", comments: 40 })],
      replies: {
        6: [
          comment(ANA, "[`src/main.ts:12`](<https://tangled.org/ana.example.com/thing/pulls/6/1#file-src/main.ts:R12>) could this wait?", day(5)), comment(bot, "All checks passed."), comment(BO, "Why it is needed."),
          comment(CY, "Write to cy@example.com, my key is ghp_abcdefghijklmnopqrstuvwxyz0123456789", day(6)), comment(BO, "  "), comment(BO, long, day(7)),
        ],
      },
    });
    expect(questions.filter((one) => one.includes("listComments")).map((one) => /ticket\/(\d+)/.exec(one)![1])).toEqual(["6", "5", "4", "3"]);
    const { replies, comments } = talk(6, part);
    expect(comments).toBe(6);
    expect(replies!.map(({ author }) => author)).toEqual(["ana.example.com", "id cccccccccccc", "bo.dev"]);
    expect(replies![0]!.body).toBe("could this wait?");
    expect(replies![1]!.body).not.toMatch(/example\.com|ghp_/);
    expect(replies![2]!.body.length).toBeLessThan(6001);
    expect(talk(5, part)).not.toHaveProperty("replies");
  });

  test("labels are called what they are called here, and reactions in favour are counted", async () => {
    const { history: part, asked: questions } = await read({
      log: line(2), pulls: [hit(1, BO, "One", { labels: ["area-web", "good-first-issue", "3n54scrihchh2"] })],
      labels: [{ uri: `at://${ID}/org.tangled.label.definition/area-web`, value: { name: "area: web" } }], reactions: { 1: { "👍": 5, "❤️": 2, "👀": 9, "👎": 1 } },
    });
    expect(talk(1, part)).toMatchObject({ labels: ["area: web", "good-first-issue"], support: 7 });
    expect(counted(questions)["org.tangled.label.listDefinitions"]).toBe(1);
    expect(counted((await read({ log: line(2), pulls: [hit(1, BO, "One")] })).asked)).not.toHaveProperty(["org.tangled.label.listDefinitions"]);
  });

  test("a hit that is not a request or an issue is passed over", async () => {
    const odd = [null, 7, {}, { uri: "at://x/y/abc", state: "open", value: { createdAt: day(1) } }, { ...hit(1, BO, "One"), state: "constructor" }, { ...hit(2, BO, "Two"), value: { title: { text: "Two" } } }];
    const { history: part } = await read({ log: line(2), pulls: [...odd, hit(3, "nobody", "Three")] });
    expect(part.discussions).toMatchObject([{ number: 3, author: null, title: "Three" }]);
  });
});

describe("who looks after it", () => {
  test("everyone who works for the organisation that owns it, and whoever was let in, but no program and nobody who may only look", async () => {
    const bot = "did:web:helper.example.did.bot";
    const { history: part, asked: questions } = await read({
      log: line(2), owner: did("e"), members: [{ subject: ANA, role: ["owner"] }, { subject: CY, role: ["viewer"] }, { subject: BO, role: ["member"] }], collaborators: [BO, bot, did("d")],
      handles: { [ANA]: "ana.example.com", [BO]: "bo.dev", [CY]: "cy.example.com" }, pulls: [hit(1, ANA, "One")],
    });
    expect(part.keepers).toEqual(["ana.example.com", "bo.dev", "id dddddddddddd"]);
    // Everyone in the lists of issues has come with a name, so only one more has to be looked up.
    expect(questions.filter((one) => one.includes("resolveMiniDoc?")).map((one) => /identifier=(.+)$/.exec(one)![1])).toEqual([encodeURIComponent(did("d"))]);
  });
});

describe("cutting a history into series of patches", () => {
  /** A history in which every commit is made on one or two earlier ones. */
  const grown = fc.array(fc.tuple(fc.nat(), fc.nat(), fc.integer({ min: 0, max: 3 })), { minLength: 1, maxLength: 60 }).map((steps) => {
    const parents = new Map<string, string[]>([["0", []]]);
    steps.forEach(([one, other, merges], at) => { const last = at; const side = other % (last + 1); parents.set(String(at + 1), [String(one % 3 ? last : side), ...(merges === 0 ? [String(one % (last + 1))] : [])]); });
    return { parents, head: String(steps.length) };
  });
  const reached = (from: string, parents: ReadonlyMap<string, readonly string[]>) => { const found = new Set<string>(); for (const stack = [from]; stack.length;) { const at = stack.pop()!; if (found.has(at)) continue; found.add(at); stack.push(...parents.get(at) ?? []); } return found; };

  test("each holds what lies between its ends, the latest first, and together they hold everything but the first commit", () => {
    fc.assert(fc.property(grown, fc.integer({ min: 1, max: 12 }), ({ parents, head }, most) => {
      const series = cutIntoSeries(head, parents, most);
      const everything = [...reached(head, parents)].filter((one) => parents.get(one)!.length < 2);
      expect(series.flatMap(({ commits }) => commits).sort()).toEqual(everything.filter((one) => one !== "0").sort());
      series.forEach(({ from, to, commits }, at) => {
        const before = reached(from, parents);
        expect([...commits].sort()).toEqual([...reached(to, parents)].filter((one) => !before.has(one) && parents.get(one)!.length < 2).sort());
        expect(to).toBe(at ? series[at - 1]!.from : head);
      });
    }));
  });

  test("a history that was read in part ends at what its oldest commit was made on", () => {
    const parents = new Map(line(10).slice(0, 6).map(({ oid, parents }) => [oid, parents]));
    expect(cutIntoSeries(sha(10), parents, 4).map(({ from, to, commits }) => [from, to, commits.length])).toEqual([[sha(6), sha(10), 4], [sha(4), sha(6), 2]]);
    expect(cutIntoSeries(sha(1), new Map([[sha(1), []]]), 4)).toEqual([]);
  });
});
