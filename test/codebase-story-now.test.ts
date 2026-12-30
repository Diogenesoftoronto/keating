/** Where a repository is going and how to join in, for a made-up project whose record says so. */
import { describe, expect, test } from "bun:test";
import { buildCodebaseIndex, buildStory, createMemorySource, type HistoryCommit, type HistoryDiscussion, type RepositoryHistory } from "../shared/codebase/index.js";
import { sha } from "./fixtures/codebase/story-repository.js";

const code = (name: string, from: string[] = []) => `/** ${name} */\n${from.map((other) => `import { ${other.split("/").at(-1)}0 } from "../${other}.js";`).join("\n")}\n${Array.from({ length: 60 }, (_, at) => `export function ${name}${at}(boats: string[]) { return boats.slice(${at})${from.length && at < 9 ? `.concat(${from[at % from.length]!.split("/").at(-1)}0(boats))` : ""}; }`).join("\n")}\n`;
const FILES: Record<string, string> = {
  "README.md": "# Harbour\n\nHarbour keeps a timetable of boats, so that nobody waits on a cold quay.\n",
  "CONTRIBUTING.md": "# Contributing\n\nThanks for helping. Run the tests before you send anything.\n\n## How we decide\n\nPlease open an issue before you start on a new feature. Two of us have to agree that the problem is real.\n",
  "docs/CODE_OF_CONDUCT.md": "# Code of conduct\n\nBe kind.\n",
  ".github/CODEOWNERS": "# Who to ask\n*            @mira\n/src/tides/  @mira @jon-o @harbour/water\n/src/quay/   someone@example.com\n",
  "ROADMAP.md": "# Roadmap\n\nThis document is a plan and no promise.\n\n## Next\n\n- [x] Tides for the north coast\n- [ ] Show delays on the board before anybody has to ask\n- A timetable that can be printed\n\n## Done\n\n- The first quay\n",
  "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n- Boats can now carry bicycles, because people kept asking at the quay\n\n## 1.0 - 2024-02-01\n\n- The first timetable\n",
  "package.json": JSON.stringify({ name: "harbour", version: "1.0.0", main: "src/quay/board.ts" }),
  "src/time/clock.ts": code("clock"), "src/time/zone.ts": code("zone", ["time/clock"]), "src/time/span.ts": code("span", ["time/clock"]),
  "src/tides/moon.ts": code("moon", ["time/clock", "time/zone"]), "src/tides/depth.ts": code("depth", ["time/clock", "tides/moon"]), "src/tides/coast.ts": code("coast", ["time/span", "tides/depth"]),
  "src/quay/board.ts": code("board", ["time/clock", "tides/moon"]), "src/quay/gate.ts": code("gate", ["quay/board", "time/zone"]), "src/quay/queue.ts": code("queue", ["quay/gate", "time/clock"]),
  "src/fares/price.ts": code("price", ["time/clock"]), "src/fares/ticket.ts": code("ticket", ["fares/price", "time/zone"]), "src/fares/season.ts": code("season", ["fares/ticket"]),
};
const built = await buildCodebaseIndex(createMemorySource({ name: "harbour", files: FILES, sha: sha(9999), committedAt: "2025-12-20T10:00:00Z" }));

/** One commit for each of these files, a day apart, from a date on. */
let count = 0;
const work = (from: string, messages: readonly string[], paths: readonly string[], every = 1): HistoryCommit[] => messages.map((message, at) => ({
  sha: sha(count += 1), message, author: "Mira Sand", handle: null, coAuthors: [], parents: 1, date: new Date(Date.parse(`${from}T10:00:00Z`) + at * every * 86_400_000).toISOString(),
  files: [{ path: paths[at % paths.length]!, additions: 12, deletions: 3 }],
}));
const many = (length: number, ...messages: string[]) => Array.from({ length }, (_, at) => messages[at % messages.length]!);
const TIME = ["src/time/clock.ts", "src/time/zone.ts", "src/time/span.ts"], TIDES = ["src/tides/moon.ts", "src/tides/depth.ts", "src/tides/coast.ts"], QUAY = ["src/quay/board.ts", "src/quay/gate.ts", "src/quay/queue.ts"], FARES = ["src/fares/price.ts", "src/fares/ticket.ts", "src/fares/season.ts"];
const commits = [
  ...work("2023-01-10", many(6, "Read the clock", "Know summer time"), TIME),
  ...work("2023-02-01", many(40, "Draw the board", "Open the gate earlier"), QUAY, 5),
  ...work("2024-01-10", many(14, "Fix the moon on leap days", "Correct the depth at low water", "Add the south coast"), TIDES, 40),
  ...work("2025-09-20", many(8, "Fix wrong tides near the bridge"), TIDES, 9),
  ...work("2025-10-02", many(12, "Add season tickets", "Add prices for children"), FARES, 6),
  // It comes by every part and says nothing about any of them.
  { ...work("2025-11-01", ["Run prettier"], TIME)[0]!, files: [...TIME, ...TIDES, ...QUAY, ...FARES].map((path) => ({ path, additions: 1, deletions: 1 })) },
].sort((a, b) => a.date < b.date ? 1 : -1);
const issue = (number: number, title: string, more: Partial<HistoryDiscussion> = {}): HistoryDiscussion => ({ kind: "issue", number, title, body: "", author: "guest", url: `https://github.com/acme/harbour/issues/${number}`, openedAt: `2025-0${number % 9 + 1}-01T10:00:00Z`, closedAt: null, state: "open", labels: [], comments: 0, support: 0, ...more });
const history = (more: Partial<RepositoryHistory> = {}): RepositoryHistory => ({ commits, complete: true, discussions: [], releases: [], sessions: [], readAt: "2025-12-21T00:00:00Z", gaps: [], accounts: "https://github.com/", ...more });
const tell = (more?: Partial<RepositoryHistory>) => buildStory(built.index, built.files, history(more));

describe("where the parts are going", () => {
  const { direction, pulse } = tell();
  const of = (module: string) => direction.parts.find((part) => part.module === module);
  const bars = (module: string) => pulse.modules[built.index.modules.findIndex(({ path }) => path === module)]!;
  const sum = (counts: readonly number[]) => counts.reduce((all, one) => all + one, 0);

  test("tells what is new, busy, being mended, settling and settled, with the numbers of the chart", () => {
    expect(built.index.modules.map(({ path }) => path)).toEqual(expect.arrayContaining(["src/time", "src/tides", "src/quay", "src/fares"]));
    expect(pulse.step).toBe("month");
    expect(of("src/fares")).toEqual({ module: "src/fares", trend: "new", text: "It arrived in October 2025, and 13 commits have changed it so far." });
    expect(sum(bars("src/fares"))).toBe(13);
    expect(of("src/quay")).toEqual({ module: "src/quay", trend: "settling", text: `It changed 40 times in 2023, and only once since ${"July 2025"}.` });
    expect(sum(bars("src/quay").slice(0, 12))).toBe(40);
    // The one commit that has touched it since only formatted everything.
    expect(of("src/time")).toEqual({ module: "src/time", trend: "settled", text: "Three parts lean on it, and since January 2023 only upkeep and changes made everywhere at once have touched it." });
    expect(of("src/tides")!.trend).toBe("mending");
    expect(of("src/tides")!.text).toMatch(/^(?:At least \w+|\w+) of its \S+ changes since January 2025 mended something\.$/);
  });

  test("names the day of the last change in a project young enough to be counted in weeks", () => {
    // A Thursday. Its week began on 31 March, when the clock still changed.
    const young = [...work("2025-03-03", many(4, "Draw the board"), QUAY, 7), ...work("2025-04-03", ["Know summer time"], TIME)].reverse();
    const { pulse, direction: { parts } } = tell({ commits: young, readAt: "2026-03-01T00:00:00Z" });
    expect(pulse.step).toBe("week");
    expect(parts.find(({ module }) => module === "src/time")!.text).toBe("Three parts lean on it, and it has not changed since 3 April 2025.");
  });

  test("calls nothing busy that nobody has touched for months", () => {
    const asleep = tell({ readAt: "2026-12-01T00:00:00Z" }).direction.parts;
    expect(asleep.map(({ trend }) => trend)).not.toContain("busy");
    expect(asleep.map(({ trend }) => trend)).not.toContain("new");
    expect(asleep.map(({ trend }) => trend)).not.toContain("mending");
    expect(asleep.length).toBeGreaterThan(0);
  });

  test("speaks only of the time it knows when the older changes were not read", () => {
    const latest = commits.slice(0, 22);
    const partly = tell({ commits: latest, complete: false, beginnings: commits.slice(-2).map(({ files, ...commit }) => { void files; return { ...commit, parents: 0 }; }), activity: [{ handle: "mira", weeks: [["2023-01-08", 3], ["2023-06-04", 9], ["2024-06-02", 9]] }] });
    const known = partly.pulse.filesFrom!;
    expect(known).toBeGreaterThan(0);
    for (const { module, text } of partly.direction.parts) {
      expect(text).not.toContain("2023");
      expect(partly.pulse.modules[built.index.modules.findIndex(({ path }) => path === module)]!.slice(0, known).some(Boolean)).toBe(false);
    }
  });
});

describe("what is being worked on", () => {
  const change = (date: string, message: string, paths: readonly string[], more: Partial<HistoryCommit> & { size?: number } = {}): HistoryCommit => {
    const { size = 40, ...rest } = more;
    return { ...work(date, [message], paths)[0]!, files: paths.map((path) => ({ path, additions: size, deletions: 4 })), ...rest };
  };
  const cards = [
    change("2025-12-01", "Take cards at the gate (#41)\n\nChildren kept arriving without coins, so the gate has to take cards.\n\nCloses #40", ["src/fares/price.ts", "src/quay/gate.ts"], { size: 120, author: "Jon Oar" }),
    change("2025-12-04", "Say why a card was refused (#43)\n\nFollows #41.", ["src/fares/price.ts"]),
    change("2025-12-09", "Fix the change given after a card payment (#44)", ["src/fares/price.ts"]),
  ];
  const bridge = [["2025-10-23", "Fix the tide under the old bridge"], ["2025-11-01", "Correct the tide at the new bridge"], ["2025-11-03", "Fix the bridge tide on leap days"]].map(([date, message]) => change(date!, message!, ["src/tides/depth.ts"]));
  const others = [change("2025-10-20", "Remember which boat came last", ["src/quay/queue.ts"]), change("2025-12-10", "Bump version to 1.4.0", ["package.json"]), change("2025-12-11", "Update dependencies", ["package.json"], { author: "dependabot[bot]" })];
  const newest = (list: readonly HistoryCommit[]) => [...list].sort((a, b) => a.date < b.date ? 1 : -1);
  const older = commits.filter(({ date }) => date < "2025-01-01");
  const now = (more: Partial<RepositoryHistory> = {}) => tell({ commits: newest([...older, ...cards, ...bridge, ...others]), readAt: "2025-12-21T00:00:00Z", ...more }).threads;

  test("puts changes together that go on with each other, and names them by the one that began it or by their place", () => {
    const [first, second] = now();
    expect(first).toMatchObject({
      id: "thread-pull-44", title: "Take cards at the gate", from: "2025-12-01T10:00:00.000Z", to: "2025-12-09T10:00:00.000Z", open: true, people: ["jon-oar", "mira-sand"], modules: ["src/fares"],
      reasons: [{ basis: "stated", text: "Three changes in eight days, among them one fix.", quotes: [{ text: "Children kept arriving without coins, so the gate has to take cards." }] }],
    });
    expect(first!.changes).toEqual([...cards].reverse().map(({ sha: id }) => `commit:${id}`));
    expect(second).toMatchObject({ title: "Fixes in `depth.ts`", open: false, modules: ["src/tides"], reasons: [] });
  });

  test("lets the latest single changes of a calm project speak, and leaves out versions, updates and bots", () => {
    expect(now().map(({ title }) => title)).toEqual(["Take cards at the gate", "Fixes in `depth.ts`"]);
    const calm = now({ commits: newest([...older, change("2025-09-20", "Add a bell to the gate\n\nNobody heard the last boat because the horn is on the other side.", ["src/quay/gate.ts"]), change("2025-10-20", "Add a lamp to the board", ["src/quay/board.ts"]), change("2025-11-01", "Add a comma", ["src/quay/board.ts"], { size: 1 }), ...others.slice(1)]) });
    expect(calm.map(({ title }) => title)).toEqual(["Add a lamp to the board", "Add a bell to the gate"]);
    expect(calm.map(({ reasons }) => reasons.length)).toEqual([0, 1]);
  });

  test("counts an open pull request as work that goes on, but not in a project that has gone to sleep", () => {
    const offer = (number: number, title: string, body: string, comments = 0): HistoryDiscussion => ({ ...issue(number, title, { body, comments }), kind: "pull", openedAt: "2025-11-20T00:00:00Z", url: `https://github.com/acme/harbour/pull/${number}` });
    const discussions = [offer(50, "Correct the tide under the low bridge", "Goes on with the bridge tide."), offer(51, "Print the timetable", "People without a phone cannot see the board, so it should also hang on the wall.", 9), offer(52, "Something quite different", "")];
    const threads = now({ discussions });
    expect(threads.find(({ changes }) => changes.includes("pull:50"))).toMatchObject({ open: true, to: "2025-11-20T00:00:00.000Z" });
    expect(threads.find(({ changes }) => changes.includes("pull:50"))!.changes).toHaveLength(4);
    expect(threads.find(({ changes }) => changes.includes("pull:51"))).toMatchObject({ title: "Print the timetable", open: true, reasons: [{ basis: "stated" }] });
    expect(threads.some(({ changes }) => changes.includes("pull:52"))).toBe(false);
    const asleep = now({ discussions, readAt: "2026-12-01T00:00:00Z" });
    expect(asleep.some(({ open, changes }) => open || changes.some((id) => id.startsWith("pull:")))).toBe(false);
  });
});

describe("what comes next", () => {
  const story = tell({
    discussions: [
      issue(1, "Tell me when a boat is late", { support: 31, comments: 12 }), issue(2, "How do I install this?", { labels: ["question"], support: 9, comments: 40 }), issue(3, "Dependency Dashboard", { author: "renovate[bot]", comments: 60 }),
      issue(4, "Dark board", { support: 5 }), issue(5, "One more thing", { comments: 1 }), issue(6, "Old wish", { support: 90, state: "closed", closedAt: "2025-01-01T00:00:00Z" }),
      issue(7, "A typo on the gate", { labels: ["good first issue"] }), issue(8, "Write down the fares", { labels: ["help wanted"] }),
    ],
  });

  test("names the open issues with most people behind them, and none that is settled or a question", () => {
    expect(story.direction.wanted).toEqual(["issue:1", "issue:4"]);
    expect(story.takingPart.firstIssues).toEqual(["issue:7", "issue:8"]);
    expect(story.sources.map(({ id }) => id)).toEqual(expect.arrayContaining(["issue:1", "issue:4", "issue:7", "issue:8"]));
  });

  test("quotes the plans of a roadmap that are still open, then what the changelog has ready", () => {
    expect(story.direction.planned.map(({ text }) => text)).toEqual(["Show delays on the board before anybody has to ask", "A timetable that can be printed", "Boats can now carry bicycles, because people kept asking at the quay"]);
    const [first] = story.direction.planned;
    expect(story.sources.find(({ id }) => id === first!.source)).toMatchObject({ kind: "document", title: "Next", citation: { path: "ROADMAP.md", startLine: 8, endLine: 8 } });
  });
});

describe("joining in", () => {
  const { takingPart, people, sources } = tell();

  test("finds the guides, and says in the project's own words how it decides", () => {
    expect(takingPart).toMatchObject({ guide: "CONTRIBUTING.md", conduct: "docs/CODE_OF_CONDUCT.md" });
    expect(takingPart.decisions!.text).toBe("Please open an issue before you start on a new feature. Two of us have to agree that the problem is real.");
    expect(sources.find(({ id }) => id === takingPart.decisions!.source)).toMatchObject({ title: "How we decide", citation: { path: "CONTRIBUTING.md", startLine: 7 } });
  });

  test("names who looks after what, without teams and addresses, and joins no names on a guess", () => {
    expect(takingPart.owners).toEqual([{ paths: "everything else", people: ["mira"] }, { paths: "src/tides/", people: ["mira", "jon-o"] }]);
    expect(people.find(({ id }) => id === "jon-o")).toEqual({ id: "jon-o", name: "jon-o", handle: "jon-o", url: "https://github.com/jon-o", kind: "person", roles: ["maintains"], areas: [], since: null, latest: null });
    // Nothing says that "Mira Sand", who wrote the commits, has the account "mira".
    expect(people.find(({ id }) => id === "mira-sand")).toMatchObject({ handle: null });
    expect(JSON.stringify(takingPart)).not.toContain("example.com");
  });

  test("takes the account of a name from a list of maintainers, and leaves out those who have left", async () => {
    const { ".github/CODEOWNERS": _rules, ...files } = FILES;
    const listed = await buildCodebaseIndex(createMemorySource({ name: "harbour", files: { ...files, MAINTAINERS: "Maintainers:\n\n  Mira Sand\n    Email: mira@example.com\n    GitHub username: @mirasand\n\n  Jon Oar\n    GitHub username: @jon-o\n\nEmeritus:\n\n  Old Hand @oldhand\n" }, sha: sha(9999), committedAt: "2025-12-20T10:00:00Z" }));
    const story = buildStory(listed.index, listed.files, history());
    expect(story.takingPart.owners).toEqual([{ paths: "everything", people: ["mira-sand", "jon-o"] }]);
    expect(story.people.find(({ id }) => id === "mira-sand")).toMatchObject({ name: "Mira Sand", handle: "mirasand", url: "https://github.com/mirasand", roles: expect.arrayContaining(["maintains", "writes"]) });
    expect(JSON.stringify(story)).not.toMatch(/oldhand|example\.com/);
  });
});
