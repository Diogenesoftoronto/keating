import { describe, expect, it } from "bun:test";
import type { SessionMetadata } from "../types/session";
import { buildSessionTree } from "../components/session-tree";
import {
  buildSessionSections,
  EARLIER_AFTER_MS,
  emptySessionPlacement,
  pageEarlierSessions,
  pinnedSessionOrder,
  readSessionPlacement,
  reduceSessionPlacement,
  resolveSessionDropTarget,
  sessionDropVerb,
  SESSION_PLACEMENT_STORAGE_KEY,
  writeSessionPlacement,
  type SessionPlacementAction,
  type SessionPlacementState,
} from "../components/session-placement";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-19T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function session(id: string, lastModified: string, parentSessionId?: string): SessionMetadata {
  return {
    id,
    title: id,
    parentSessionId,
    preview: "",
    messageCount: 2,
    createdAt: lastModified,
    lastModified,
    thinkingLevel: "off",
    usage: {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function memoryStorage(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set(SESSION_PLACEMENT_STORAGE_KEY, initial);
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

const apply = (state: SessionPlacementState, ...actions: SessionPlacementAction[]) =>
  actions.reduce((current, action) => reduceSessionPlacement(current, action, NOW), state);

const ids = (roots: { session: { id: string } }[]) => roots.map((root) => root.session.id);

describe("session placement", () => {
  it("pins and unpins a family", () => {
    const roots = buildSessionTree([session("a", ago(DAY)), session("b", ago(2 * DAY))]);
    const pinned = apply(emptySessionPlacement(), { type: "pin", id: "b" });
    expect(ids(buildSessionSections(roots, pinned, NOW).pinned)).toEqual(["b"]);
    expect(ids(buildSessionSections(roots, pinned, NOW).recent)).toEqual(["a"]);
    const unpinned = apply(pinned, { type: "unpin", id: "b" });
    expect(buildSessionSections(roots, unpinned, NOW).pinned).toEqual([]);
  });

  it("keeps a pinned session out of Earlier however old it is", () => {
    const roots = buildSessionTree([session("old", ago(90 * DAY))]);
    const state = apply(emptySessionPlacement(), { type: "pin", id: "old" });
    expect(ids(buildSessionSections(roots, state, NOW).pinned)).toEqual(["old"]);
  });

  it("moves a session to Earlier by hand and back to Recent", () => {
    const roots = buildSessionTree([session("a", ago(DAY))]);
    const moved = apply(emptySessionPlacement(), { type: "moveToEarlier", id: "a" });
    expect(ids(buildSessionSections(roots, moved, NOW).earlier)).toEqual(["a"]);
    const back = apply(moved, { type: "moveToRecent", id: "a" });
    expect(ids(buildSessionSections(roots, back, NOW).recent)).toEqual(["a"]);
  });

  it("moves a family to Earlier after 14 days without activity", () => {
    const roots = buildSessionTree([
      session("fresh", ago(EARLIER_AFTER_MS - 60_000)),
      session("stale", ago(EARLIER_AFTER_MS)),
    ]);
    const sections = buildSessionSections(roots, emptySessionPlacement(), NOW);
    expect(ids(sections.recent)).toEqual(["fresh"]);
    expect(ids(sections.earlier)).toEqual(["stale"]);
  });

  it("lets a session kept in Recent ignore the 14-day rule", () => {
    const roots = buildSessionTree([session("stale", ago(30 * DAY))]);
    const state = apply(emptySessionPlacement(), { type: "moveToRecent", id: "stale" });
    expect(ids(buildSessionSections(roots, state, NOW).recent)).toEqual(["stale"]);
  });

  it("returns a session moved to Earlier when it is used again", () => {
    const moved = apply(emptySessionPlacement(), { type: "moveToEarlier", id: "a" });
    const before = buildSessionTree([session("a", ago(DAY))]);
    expect(ids(buildSessionSections(before, moved, NOW).earlier)).toEqual(["a"]);
    const used = buildSessionTree([session("a", new Date(NOW + 1000).toISOString())]);
    expect(ids(buildSessionSections(used, moved, NOW + 2000).recent)).toEqual(["a"]);
  });

  it("never moves the open session to Earlier on its own", () => {
    const roots = buildSessionTree([session("root", ago(40 * DAY)), session("fork", ago(40 * DAY), "root")]);
    const state = emptySessionPlacement();
    expect(ids(buildSessionSections(roots, state, NOW).earlier)).toEqual(["root"]);
    expect(ids(buildSessionSections(roots, state, NOW, "fork").recent)).toEqual(["root"]);
  });

  it("places a fork family by its root and its latest activity", () => {
    const roots = buildSessionTree([
      session("root", ago(60 * DAY)),
      session("fork", ago(DAY), "root"),
      session("deep", ago(50 * DAY), "fork"),
    ]);
    const auto = buildSessionSections(roots, emptySessionPlacement(), NOW);
    expect(ids(auto.recent)).toEqual(["root"]);
    expect(auto.earlier).toEqual([]);
    const pinned = buildSessionSections(roots, apply(emptySessionPlacement(), { type: "pin", id: "root" }), NOW);
    expect(ids(pinned.pinned)).toEqual(["root"]);
    expect(pinned.pinned[0]!.children[0]!.children[0]!.session.id).toBe("deep");
  });

  it("tolerates missing, corrupt and foreign storage", () => {
    expect(readSessionPlacement(undefined)).toEqual(emptySessionPlacement());
    expect(readSessionPlacement(memoryStorage())).toEqual(emptySessionPlacement());
    expect(readSessionPlacement(memoryStorage("{not json"))).toEqual(emptySessionPlacement());
    expect(readSessionPlacement(memoryStorage(JSON.stringify({ version: 9, pinned: { a: ago(0) } })))).toEqual(
      emptySessionPlacement(),
    );
    const partial = readSessionPlacement(
      memoryStorage(JSON.stringify({ version: 1, pinned: { a: ago(0), b: 4, c: "nope" }, earlier: [], earlierOpen: "yes" })),
    );
    expect(partial).toEqual({ ...emptySessionPlacement(), pinned: { a: ago(0) }, pinnedOrder: ["a"] });
    const throwing = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    };
    expect(readSessionPlacement(throwing)).toEqual(emptySessionPlacement());
    expect(() => writeSessionPlacement(throwing, emptySessionPlacement())).not.toThrow();
  });

  it("round-trips through storage under one versioned key", () => {
    const storage = memoryStorage();
    const state = apply(
      emptySessionPlacement(),
      { type: "pin", id: "a" },
      { type: "pin", id: "z", index: 0 },
      { type: "moveToEarlier", id: "b" },
      { type: "setEarlierOpen", open: true },
    );
    expect(state.pinnedOrder).toEqual(["z", "a"]);
    writeSessionPlacement(storage, state);
    expect([...storage.values.keys()]).toEqual([SESSION_PLACEMENT_STORAGE_KEY]);
    expect(readSessionPlacement(storage)).toEqual(state);
  });

  it("drops every entry for a deleted session", () => {
    const state = apply(
      emptySessionPlacement(),
      { type: "pin", id: "a" },
      { type: "moveToEarlier", id: "b" },
      { type: "moveToRecent", id: "c" },
    );
    const cleaned = apply(state, { type: "forget", id: "a" }, { type: "forget", id: "b" }, { type: "forget", id: "c" });
    expect(cleaned).toEqual(emptySessionPlacement());
  });
});

describe("pinned order", () => {
  // Recency would list these c, b, a; the learner's order must win.
  const roots = buildSessionTree([session("a", ago(3 * DAY)), session("b", ago(2 * DAY)), session("c", ago(DAY))]);
  const pinnedIds = (state: SessionPlacementState) => ids(buildSessionSections(roots, state, NOW).pinned);

  it("adds a new pin at the end and keeps the learner's order over recency", () => {
    const state = apply(emptySessionPlacement(), { type: "pin", id: "a" }, { type: "pin", id: "c" }, { type: "pin", id: "b" });
    expect(pinnedIds(state)).toEqual(["a", "c", "b"]);
  });

  it("pins at a chosen position and moves a pin without unpinning it", () => {
    const pinned = apply(emptySessionPlacement(), { type: "pin", id: "a" }, { type: "pin", id: "b" }, { type: "pin", id: "c", index: 0 });
    expect(pinnedIds(pinned)).toEqual(["c", "a", "b"]);
    const moved = apply(pinned, { type: "pin", id: "b", index: 0 });
    expect(pinnedIds(moved)).toEqual(["b", "c", "a"]);
    expect(moved.pinned.b).toBe(pinned.pinned.b);
    expect(pinnedIds(apply(moved, { type: "pin", id: "b", index: 99 }))).toEqual(["c", "a", "b"]);
    expect(pinnedIds(apply(moved, { type: "pin", id: "c", index: -4 }))).toEqual(["c", "b", "a"]);
  });

  it("changes nothing when a pin is repeated or dropped where it already sits", () => {
    const pinned = apply(emptySessionPlacement(), { type: "pin", id: "a" }, { type: "pin", id: "b" });
    expect(apply(pinned, { type: "pin", id: "a" })).toBe(pinned);
    expect(apply(pinned, { type: "pin", id: "b", index: 1 })).toBe(pinned);
  });

  it("forgets the position of a family that leaves Pinned", () => {
    const pinned = apply(emptySessionPlacement(), { type: "pin", id: "a" }, { type: "pin", id: "b" }, { type: "pin", id: "c" });
    expect(apply(pinned, { type: "unpin", id: "b" }).pinnedOrder).toEqual(["a", "c"]);
    expect(apply(pinned, { type: "moveToEarlier", id: "a" }).pinnedOrder).toEqual(["b", "c"]);
    expect(apply(pinned, { type: "forget", id: "c" }).pinnedOrder).toEqual(["a", "b"]);
  });

  it("orders pins saved before ordering existed by when they were pinned", () => {
    const stored = JSON.stringify({ version: 1, pinned: { c: ago(DAY), a: ago(3 * DAY), b: ago(2 * DAY) }, earlier: {}, kept: {}, earlierOpen: false });
    const state = readSessionPlacement(memoryStorage(stored));
    expect(state.pinnedOrder).toEqual(["a", "b", "c"]);
    expect(pinnedIds(state)).toEqual(["a", "b", "c"]);
  });

  it("ignores stale and repeated ids in a stored order", () => {
    const pinned = { a: ago(DAY), b: ago(2 * DAY) };
    expect(pinnedSessionOrder({ pinned, pinnedOrder: ["gone", "a", "a"] })).toEqual(["a", "b"]);
    const stored = JSON.stringify({ version: 1, pinned, pinnedOrder: ["gone", 7, "a"], earlier: {}, kept: {}, earlierOpen: false });
    expect(readSessionPlacement(memoryStorage(stored)).pinnedOrder).toEqual(["a", "b"]);
  });
});

describe("dropping a session", () => {
  it("takes a family out of Pinned, and keeps a quiet one out of Earlier only when asked", () => {
    const roots = buildSessionTree([session("quiet", ago(40 * DAY))]);
    const pinned = apply(emptySessionPlacement(), { type: "pin", id: "quiet" });
    const kept = apply(pinned, { type: "placeInRecent", id: "quiet", keep: true });
    expect(ids(buildSessionSections(roots, kept, NOW).recent)).toEqual(["quiet"]);
    expect(kept.pinnedOrder).toEqual([]);
    const left = apply(pinned, { type: "placeInRecent", id: "quiet", keep: false });
    expect(ids(buildSessionSections(roots, left, NOW).earlier)).toEqual(["quiet"]);
    const back = apply(apply(emptySessionPlacement(), { type: "moveToEarlier", id: "quiet" }), { type: "placeInRecent", id: "quiet", keep: true });
    expect(ids(buildSessionSections(roots, back, NOW).recent)).toEqual(["quiet"]);
  });

  it("names the move a drop would make, and nothing for a drop that changes nothing", () => {
    expect(sessionDropVerb("recent", { section: "pinned", index: 0 })).toBe("pin");
    expect(sessionDropVerb("earlier", { section: "pinned", index: 2 })).toBe("pin");
    expect(sessionDropVerb("pinned", { section: "pinned", index: 0 }, 1)).toBe("reorder");
    expect(sessionDropVerb("pinned", { section: "pinned", index: 1 }, 1)).toBeNull();
    expect(sessionDropVerb("pinned", { section: "recent" }, 0)).toBe("unpin");
    expect(sessionDropVerb("earlier", { section: "recent" })).toBe("toRecent");
    expect(sessionDropVerb("recent", { section: "earlier" })).toBe("toEarlier");
    expect(sessionDropVerb("pinned", { section: "earlier" }, 0)).toBe("toEarlier");
    expect(sessionDropVerb("recent", { section: "recent" })).toBeNull();
    expect(sessionDropVerb("earlier", { section: "earlier" })).toBeNull();
  });

  // Pinned holds a (0–60), b with one fork (60–180) and c (180–240); Recent follows with a 20px label gap.
  const zones = [
    { section: "pinned" as const, top: 0, bottom: 240 },
    { section: "recent" as const, top: 260, bottom: 600 },
    { section: "earlier" as const, top: 600, bottom: 640 },
  ];
  const families = [
    { id: "a", top: 0, bottom: 60 },
    { id: "b", top: 60, bottom: 180 },
    { id: "c", top: 180, bottom: 240 },
  ];

  it("finds the position among the other pins from the pointer", () => {
    expect(resolveSessionDropTarget(10, zones, families, "new")).toEqual({ section: "pinned", index: 0 });
    expect(resolveSessionDropTarget(50, zones, families, "new")).toEqual({ section: "pinned", index: 1 });
    // A family with forks is one block: its midpoint, not its root row's, decides.
    expect(resolveSessionDropTarget(100, zones, families, "new")).toEqual({ section: "pinned", index: 1 });
    expect(resolveSessionDropTarget(130, zones, families, "new")).toEqual({ section: "pinned", index: 2 });
    expect(resolveSessionDropTarget(235, zones, families, "new")).toEqual({ section: "pinned", index: 3 });
    // The dragged family does not count toward its own position.
    expect(resolveSessionDropTarget(235, zones, families, "a")).toEqual({ section: "pinned", index: 2 });
    expect(resolveSessionDropTarget(10, zones, families, "c")).toEqual({ section: "pinned", index: 0 });
  });

  it("takes the nearest section between and beyond them", () => {
    expect(resolveSessionDropTarget(-80, zones, families, "new")).toEqual({ section: "pinned", index: 0 });
    expect(resolveSessionDropTarget(248, zones, families, "new")).toEqual({ section: "pinned", index: 3 });
    expect(resolveSessionDropTarget(254, zones, families, "new")).toEqual({ section: "recent" });
    expect(resolveSessionDropTarget(400, zones, families, "a")).toEqual({ section: "recent" });
    expect(resolveSessionDropTarget(620, zones, families, "a")).toEqual({ section: "earlier" });
    expect(resolveSessionDropTarget(9000, zones, families, "a")).toEqual({ section: "earlier" });
    expect(resolveSessionDropTarget(100, [], [], "a")).toBeNull();
  });
});

describe("Earlier paging", () => {
  const earlier = buildSessionTree(
    Array.from({ length: 40 }, (_, index) => session(`s${String(index).padStart(2, "0")}`, ago((20 + index) * DAY))),
  );

  it("shows nothing when closed, except the open session", () => {
    expect(pageEarlierSessions(earlier, { open: false, limit: 10 }).roots).toEqual([]);
    expect(ids(pageEarlierSessions(earlier, { open: false, limit: 10, activeSessionId: "s33" }).roots)).toEqual(["s33"]);
  });

  it("shows 10, then pages by 25 up to the rest", () => {
    const first = pageEarlierSessions(earlier, { open: true, limit: 10 });
    expect(first.roots).toHaveLength(10);
    expect(first.nextCount).toBe(25);
    const second = pageEarlierSessions(earlier, { open: true, limit: 35 });
    expect(second.nextCount).toBe(5);
    expect(pageEarlierSessions(earlier, { open: true, limit: 60 }).nextCount).toBe(0);
  });

  it("keeps the open session visible beyond the first page", () => {
    const page = pageEarlierSessions(earlier, { open: true, limit: 10, activeSessionId: "s39" });
    expect(ids(page.roots).at(-1)).toBe("s39");
    expect(page.remaining).toBe(29);
  });
});
