/** What the record shows each person doing here: their part in the work, and the parts of the code they know. */
import { compareText } from "../hash.js";
import type { StoryPerson, StoryRole } from "../story-types.js";
import type { Material } from "./changes.js";
import { DAY } from "./words.js";
import type { Someone } from "./people.js";

interface Work {
  changes: number;
  documents: number;
  /** Times they took in what someone else had made. */
  took: number;
  reported: number;
  /** How often they changed each module in the last year of the record. */
  areas: Map<number, number>;
  /** Changes in each year, with all of that year's beside them, to see who carried the project. */
  years: Map<number, number>;
}

export interface Roles {
  /** The person as the story shows them. `isNamed`: a document of the project says that they look after a part of it. */
  describe(one: Someone, isNamed?: boolean): StoryPerson;
  /** Who did most in the last half year of the record, and whoever the forge names as looking after the repository, in the order they came. */
  active: Someone[];
}

const MOST_ACTIVE = 12;

export function readRoles({ activity, changes, history, index, people, root, seam, to }: Material): Roles {
  const work = new Map<Someone, Work>();
  const of = (one: Someone): Work => { const known = work.get(one) ?? { changes: 0, documents: 0, took: 0, reported: 0, areas: new Map<number, number>(), years: new Map<number, number>() }; work.set(one, known); return known; };
  const yearly = new Map<number, number>();
  const lately = new Map<Someone, number>();
  for (const change of changes) {
    const year = new Date(change.time).getUTCFullYear();
    yearly.set(year, (yearly.get(year) ?? 0) + 1);
    const touched = [...change.modules.keys()];
    const isDocument = touched.length > 0 && [...change.files.keys()].every((path) => /\.(?:md|markdown|rst|adoc|txt|html)$/i.test(path));
    for (const maker of change.makers) {
      const own = of(maker);
      own.changes += 1;
      own.years.set(year, (own.years.get(year) ?? 0) + 1);
      if (isDocument || change.kind === "docs") own.documents += 1;
      if (change.time > to - 365 * DAY) for (const module of touched) own.areas.set(module, (own.areas.get(module) ?? 0) + 1);
      if (change.time > to - 180 * DAY && maker.kind === "person") lately.set(maker, (lately.get(maker) ?? 0) + 1);
    }
    for (const reviewer of change.reviewers) of(reviewer).took += 1;
  }
  for (const { kind, author } of history.discussions) { const one = kind === "issue" && author ? people.find(null, author) : null; if (one) of(one).reported += 1; }
  /* Where only the source counted, its count says who carried a year and who is at work now. */
  if (activity.length) {
    yearly.clear();
    for (const { years } of work.values()) years.clear();
    if (seam > to - 180 * DAY) lately.clear();
    for (const { handle, weeks } of activity) {
      const one = people.find(null, handle);
      if (!one) continue;
      const own = of(one);
      own.changes = Math.max(own.changes, 1);
      for (const [start, count] of weeks) {
        const time = Date.parse(start);
        if (Number.isNaN(time)) continue;
        const year = new Date(time).getUTCFullYear();
        yearly.set(year, (yearly.get(year) ?? 0) + count);
        own.years.set(year, (own.years.get(year) ?? 0) + count);
        if (seam > to - 180 * DAY && time > to - 180 * DAY && one.kind === "person") lately.set(one, (lately.get(one) ?? 0) + count);
      }
    }
  }
  const releasers = new Map<Someone, number>();
  for (const { author } of history.releases) { const one = author ? people.find(author, author) ?? people.find(author) : null; if (one) releasers.set(one, (releasers.get(one) ?? 0) + 1); }
  const starters = root ? [people.find(root.author, root.handle), ...root.coAuthors.map((name) => people.find(name))] : [];
  /** Who looks after it, when that is on record and does not have to be judged from what people did. */
  const keepers = history.keepers && new Set(history.keepers.flatMap((account) => people.find(null, account) ?? []).filter(({ kind }) => kind === "person"));
  const most = [...lately].sort((a, b) => b[1] - a[1] || a[0].first - b[0].first || compareText(a[0].id, b[0].id)).slice(0, MOST_ACTIVE).map(([one]) => one);

  return {
    active: [...new Set([...most, ...keepers ?? []])].sort((a, b) => a.first - b.first || compareText(a.id, b.id)),
    describe(one, isNamed = false) {
      const own = of(one);
      const roles: StoryRole[] = [];
      if (one.kind === "person") {
        // Where nobody is named, whoever makes most of a year's changes, puts out its versions or takes in the work of others looks after it.
        const carried = [...own.years].some(([year, count]) => count >= 8 && count >= yearly.get(year)! * 0.3);
        const isKeeper = isNamed || (keepers ? keepers.has(one) : carried || own.took >= 10 || (releasers.get(one) ?? 0) >= 2);
        if (starters.includes(one)) roles.push("started");
        if (isKeeper) roles.push("maintains");
        if (own.took >= 3) roles.push("reviews");
        const writes = own.changes - own.documents;
        const both: StoryRole[] = [...(writes > 0 ? ["writes" as const] : []), ...(own.documents >= 3 || (own.documents > 0 && !writes) ? ["documents" as const] : [])];
        roles.push(...(own.documents > writes ? both.reverse() : both));
        if (own.reported) roles.push("reports");
      } else if (one.kind === "agent" && own.changes) roles.push("writes");
      const { id, name, handle, url, kind } = one;
      return {
        id, name, handle, url, kind, roles,
        // Everybody here knows the folder that all of it is about.
        areas: [...own.areas].filter(([module]) => module < index.modules.length && index.modules[module]!.path !== index.repo.subpath).map(([module, count]) => ({ path: index.modules[module]!.path, count })).sort((a, b) => (a.path === "." ? 1 : 0) - (b.path === "." ? 1 : 0) || b.count - a.count || compareText(a.path, b.path)).slice(0, 4).map(({ path }) => path),
        since: Number.isFinite(one.first) ? new Date(one.first).toISOString() : null, latest: Number.isFinite(one.latest) ? new Date(one.latest).toISOString() : null,
      };
    },
  };
}
