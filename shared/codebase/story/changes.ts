/** From commits to changes: what was one piece of work, what it did to the code, and how much of it is still here. */
import { classifyPath } from "../classify.js";
import { stepAt, storyClock } from "../story-time.js";
import type { HistoryActivity, HistoryCommit, HistoryDiscussion, RepositoryHistory, StoryPulse, StoryReasonKind } from "../story-types.js";
import type { CodebaseIndex, FileTexts } from "../types.js";
import { homeOf, kindFromLabels, kindOfTitle, numbersIn, readMessage, type ReadMessage } from "./messages.js";
import { readPeople, type People, type Someone } from "./people.js";
import { createPlaces, followFiles, type FollowedFiles } from "./places.js";
import { DAY, isPlausible } from "./words.js";

/** One piece of work: a commit, or a pull request with every commit it brought in. */
export interface Change {
  /** The commit, or the merge that brought the pull request in. Null when only the page of the pull request was read. */
  commit: HistoryCommit | null;
  /** Its number on the forge, when it was a pull request. */
  pull: string | null;
  /** The pull request as the forge has it, when that was read. */
  discussion: HistoryDiscussion | null;
  title: string;
  time: number;
  kind: StoryReasonKind | null;
  isBreaking: boolean;
  isRoutine: boolean;
  /** Every message in it, its own first. */
  messages: Array<{ commit: HistoryCommit; read: ReadMessage }>;
  makers: Someone[];
  /** Whoever took it in, when that was somebody else. */
  reviewers: Someone[];
  /** What it did to each module: files changed, and lines added and removed. */
  modules: Map<number, { files: number; added: number; removed: number }>;
  /** Files it changed that are still here, with how many of its lines are thought to be left in each. */
  files: Map<string, number>;
  /** Lines added and removed in code, tests and documents that people write. */
  added: number;
  removed: number;
  /** Files changed, and those of them that are tests. */
  touched: number;
  tests: number;
  /** Its share of today's code, from 0 to 1, with the files that matter most counting most. */
  share: number;
  /** The largest part of any one module that it replaced, from 0 to 1. */
  replaced: number;
  /** Numbers of the issues it settles, and of what else it mentions. */
  closes: string[];
  mentions: string[];
  /** How many later changes refer back to it. */
  echoes: number;
  /** The change that took it back. */
  undoneBy: Change | null;
}

/** How much a change did to the code of today, from 0 to about 4. */
export const effect = ({ share }: Change) => Math.min(4, 1.3 * Math.log2(1 + share * 100));

/** Everything the parts of the story are built from. */
export interface Material {
  index: CodebaseIndex;
  files: FileTexts;
  history: RepositoryHistory;
  /** Newest first, with what each message says and what its files are called today, by position. The very first ones follow the latest when those between were only counted. */
  commits: readonly HistoryCommit[];
  read: readonly ReadMessage[];
  today: FollowedFiles;
  people: People;
  /** The module a path belongs to, by position in the index. */
  placeOf: (path: string) => number | null;
  clock: Pick<StoryPulse, "step" | "start">;
  /** The first and the last moment of the record. */
  from: number;
  to: number;
  /** Every commit from here on was read. The beginning, for a complete record. */
  seam: number;
  /** Whether every commit between two times was read. */
  isRead: (from: number, to: number) => boolean;
  /** Who committed when, for a record whose middle was only counted; empty for any other. */
  activity: readonly HistoryActivity[];
  /** The very first commit, when it was read. */
  root: HistoryCommit | null;
  /** The time of a commit, held inside the record. */
  timeOf: (commit: HistoryCommit) => number;
  stepOf: (time: number) => number;
  /** Oldest first. */
  changes: Change[];
  /** Merged pull requests from the time that was only counted, known by their own pages. Oldest first. */
  unread: Change[];
  /** The change that created a file, by its name of today, when the record shows that. */
  created: ReadonlyMap<string, Change>;
  /** Discussions by number. */
  issues: ReadonlyMap<string, HistoryDiscussion>;
}

/** What people write: the only files whose lines say how big a change was. */
const isWritten = (path: string) => /^(?:source|test|docs|config|build)$/.test(classifyPath(path).category);

/**
 * When the unbroken part of a record begins, from its times in the order of the
 * log. An old patch can carry a date years before the ones around it: such a
 * date is older than what the log lists below it, or stands far apart from all
 * the others.
 */
function unbrokenSince(times: readonly number[]): number {
  let below = -Infinity;
  const usual: number[] = [];
  for (const time of [...times].reverse()) { if (time >= below - 30 * DAY) usual.push(time); below = Math.max(below, time); }
  usual.sort((a, b) => a - b);
  while (usual.length > 2 && usual[1]! - usual[0]! > Math.max(365 * DAY, usual.at(-1)! - usual[1]!)) usual.shift();
  return usual[0]!;
}

export function gather(index: CodebaseIndex, files: FileTexts, history: RepositoryHistory): Material {
  const { complete } = history;
  const readAt = Date.parse(history.readAt);
  const timesOf = (list: readonly HistoryCommit[]) => list.map(({ date }) => Date.parse(date)).filter((time) => isPlausible(time) && !(time > readAt + DAY));
  const earliest = (times: readonly number[]) => times.reduce((a, b) => Math.min(a, b));
  const latest = (times: readonly number[]) => times.reduce((a, b) => Math.max(a, b));
  // Only a count of every week joins the first commits to the latest ones. Without it the story begins where the unbroken part of the record does.
  const activity = complete ? [] : history.activity ?? [];
  const weeks = activity.flatMap((one) => one.weeks.map(([start]) => Date.parse(start))).filter(isPlausible);
  const listed = new Set(history.commits.map(({ sha }) => sha));
  const beginnings = complete ? [] : (history.beginnings ?? []).filter(({ sha }) => !listed.has(sha));
  const commits = weeks.length ? [...history.commits, ...beginnings] : history.commits;
  const times = timesOf(history.commits);
  const known = Date.parse(index.repo.committedAt ?? history.readAt);
  // A folder can have been left alone while the rest went on.
  const until = Date.parse(history.until ?? "");
  const to = times.length ? Math.max(latest(times), Number.isNaN(until) ? -Infinity : until) : known;
  const first = (complete ? commits : beginnings).filter(({ parents }) => parents === 0);
  const roots = timesOf(first);
  // A wrong clock can date a commit before the first one; the first one knows better. Only a folder can have files that are older than itself.
  const seam = !times.length ? to : complete ? Math.min(to, earliest(roots.length && !index.repo.subpath ? roots : times)) : unbrokenSince(times);
  const from = weeks.length ? Math.min(seam, earliest(roots.length ? roots : weeks)) : seam;
  /** The first commits reach from the beginning up to here. */
  const early = roots.length && weeks.length ? latest(timesOf(beginnings)) : -Infinity;
  const clock = storyClock(new Date(from).toISOString(), new Date(to).toISOString());
  const timeOf = (commit: HistoryCommit) => { const time = Date.parse(commit.date); return Number.isNaN(time) ? from : Math.min(to, Math.max(from, time)); };
  const home = homeOf(history.home ?? index.repo);
  const read = commits.map(({ message }) => readMessage(message, home));
  const material: Material = {
    index, files, history, commits, read, clock, from, to, seam, timeOf,
    activity: weeks.length ? activity : [],
    isRead: (start, end) => start >= seam || end <= early,
    root: first.reduce<HistoryCommit | null>((a, b) => a && Date.parse(a.date) < Date.parse(b.date) ? a : b, null),
    today: followFiles(commits, new Set(index.files.map(({ path }) => path))),
    people: readPeople(history, index.repo.name),
    placeOf: createPlaces(index),
    stepOf: (time) => Math.max(0, stepAt(clock, time)),
    changes: [], unread: [], created: new Map(),
    issues: new Map(history.discussions.map((discussion) => [String(discussion.number), discussion])),
  };
  material.changes = readChanges(material);
  if (weeks.length) material.unread = readPages(material);
  countEchoes(material);
  material.created = creators(material);
  return material;
}

/** A pull request as a change of which only the page is known. */
export function changeOfPage(discussion: HistoryDiscussion, { people, index, history }: Pick<Material, "people" | "index" | "history">): Change {
  const { number, closedAt, openedAt, labels, body, author } = discussion;
  const said = readMessage(discussion.title);
  const { closes, mentions } = numbersIn(body, homeOf(history.home ?? index.repo));
  const maker = people.find(null, author);
  return {
    commit: null, pull: String(number), discussion, title: said.title, time: Date.parse(closedAt ?? openedAt), kind: kindFromLabels(labels) ?? said.kind, isBreaking: said.isBreaking, isRoutine: said.isRoutine,
    messages: [], makers: maker ? [maker] : [], reviewers: [], modules: new Map(), files: new Map(), added: 0, removed: 0, touched: 0, tests: 0, share: 0, replaced: 0,
    closes: closes.filter((one) => one !== String(number)), mentions, echoes: 0, undoneBy: null,
  };
}

/** Pull requests that were merged while nobody was reading. */
function readPages(material: Material): Change[] {
  const { history, changes, from, seam } = material;
  const known = new Set(changes.map(({ pull }) => pull));
  return history.discussions.filter(({ kind, state, number }) => kind === "pull" && state === "merged" && !known.has(String(number))).map((discussion) => changeOfPage(discussion, material))
    .filter(({ time }) => time >= from && time < seam).sort((a, b) => a.time - b.time || Number(a.pull) - Number(b.pull));
}

/** Count for every change how many later ones refer back to it. */
function countEchoes({ changes, unread }: Material): void {
  const all = [...unread, ...changes];
  const byNumber = new Map(all.flatMap((change) => change.pull ? [[change.pull, change] as const] : []));
  for (const change of all) for (const number of [...change.closes, ...change.mentions]) { const earlier = byNumber.get(number); if (earlier && earlier !== change && earlier.time <= change.time) earlier.echoes += 1; }
}

/** The change that created each file of today. A record that begins in the middle knows it only of files whose creation it shows. */
function creators({ changes, commits, today, history }: Material): ReadonlyMap<string, Change> {
  const position = new Map(commits.map(({ sha }, at) => [sha, at]));
  const found = new Map<string, Change>();
  for (const change of changes) for (const { commit } of change.messages) {
    const at = position.get(commit.sha)!;
    commit.files?.forEach(({ isNew }, file) => { const name = today[at]![file]; if (name != null && !found.has(name) && (history.complete || isNew)) found.set(name, change); });
  }
  return found;
}

function readChanges(material: Material): Change[] {
  const { index, history, commits, read, today, people, placeOf, timeOf, issues } = material;
  const position = new Map(commits.map(({ sha }, at) => [sha, at]));
  const became = new Map(history.discussions.flatMap(({ kind, number, mergeCommit }) => kind === "pull" && mergeCommit ? [[mergeCommit, String(number)] as const] : []));
  // A number in a message on Tangled or Radicle is often one of another forge, where the repository came from. There, only the forge's own word counts.
  const { kind: forge } = history.home ?? index.repo;
  const isNumbered = forge !== "tangled" && forge !== "radicle";
  /** The pull request that a commit came from. */
  const pullOf = (at: number): string | null => became.get(commits[at]!.sha) ?? (isNumbered ? read[at]!.pull : null);
  const isRequest = (at: number) => pullOf(at) !== null && commits[at]!.parents > 1;
  /** The commits a merged pull request brought in, by position of the merge. */
  const parts = new Map<number, number[]>();
  commits.forEach(({ mergedIn }, at) => {
    const merge = mergedIn === undefined ? undefined : position.get(mergedIn);
    if (merge !== undefined && isRequest(merge)) { const list = parts.get(merge); if (list) list.push(at); else parts.set(merge, [at]); }
  });

  const alive = survivors(material);
  const changes: Change[] = [];
  commits.forEach((commit, at) => {
    const message = read[at]!;
    const inside = commit.mergedIn === undefined ? undefined : position.get(commit.mergedIn);
    if (inside !== undefined && isRequest(inside)) return;
    if (commit.parents > 1 && !isRequest(at)) return;
    const members = [at, ...parts.get(at) ?? []];
    const pull = pullOf(at);
    const discussion = pull === null ? null : issues.get(pull) ?? null;
    const request = discussion?.kind === "pull" ? discussion : null;
    const modules: Change["modules"] = new Map();
    const files: Change["files"] = new Map();
    const change: Change = {
      commit, pull, discussion: request, title: request ? readMessage(request.title).title || message.title : message.title,
      time: timeOf(commit), kind: message.kind, isBreaking: message.isBreaking, isRoutine: message.isRoutine,
      messages: members.map((member) => ({ commit: commits[member]!, read: read[member]! })),
      makers: [], reviewers: [], modules, files, added: 0, removed: 0, touched: 0, tests: 0, share: 0, replaced: 0, closes: [], mentions: [], echoes: 0, undoneBy: null,
    };
    for (const member of members) {
      commits[member]!.files?.forEach(({ path, additions, deletions }, file) => {
        const name = today[member]![file] ?? null;
        change.touched += 1;
        if (classifyPath(path).category === "test") change.tests += 1;
        if (!isWritten(path)) return;
        change.added += additions;
        change.removed += deletions;
        const module = placeOf(name ?? path);
        if (module !== null) { const known = modules.get(module) ?? { files: 0, added: 0, removed: 0 }; modules.set(module, { files: known.files + 1, added: known.added + additions, removed: known.removed + deletions }); }
        if (name !== null) files.set(name, (files.get(name) ?? 0) + (alive.lines[member]![file] ?? 0));
      });
      change.share += alive.share[member]!;
      if (read[member]!.isBreaking) change.isBreaking = true;
    }
    // A forge that puts a request's commits on the main line as they are leaves its description out of their messages.
    const said = [message, ...members.slice(1).map((member) => read[member]!), ...(request && became.has(commit.sha) ? [numbersIn(`${request.title}\n${request.body}`, homeOf(history.home ?? index.repo))] : [])];
    /** Nothing refers to what was only written later, so such a number is one of another forge. */
    const isKnown = (number: string) => number !== pull && !(Date.parse(issues.get(number)?.openedAt ?? "") > change.time + DAY);
    change.closes = [...new Set(said.flatMap(({ closes }) => closes))].filter(isKnown);
    change.mentions = [...new Set(said.flatMap(({ mentions }) => mentions))].filter((number) => isKnown(number) && !change.closes.includes(number));
    if (request) {
      change.isRoutine &&= readMessage(request.title).isRoutine;
      change.kind = kindFromLabels(request.labels) ?? kindOfTitle(change.title) ?? change.kind;
    }
    // A pull request titled in passing is what its commits are.
    if (change.kind === null && members.length > 1) change.kind = mainKind(members.slice(1).map((member) => ({ kind: read[member]!.kind, lines: (commits[member]!.files ?? []).reduce((sum, { additions, deletions }) => sum + additions + deletions, 1) })));

    const makers = new Set<Someone>();
    for (const member of members.length > 1 ? members.slice(1) : members) {
      const { author, handle, coAuthors } = commits[member]!;
      for (const one of [people.find(author, handle), ...coAuthors.map((name) => people.find(name))]) if (one) makers.add(one);
    }
    if (request?.author) { const author = people.find(null, request.author); if (author) makers.add(author); }
    change.makers = [...makers];
    const merger = members.length > 1 ? people.find(commit.author, commit.handle) : commit.appliedBy ? people.find(commit.appliedBy) : null;
    if (merger && !makers.has(merger) && merger.kind === "person") change.reviewers = [merger];
    changes.push(change);
  });
  changes.reverse();
  // The order of the log, which knows which came first even when two clocks disagree, decides between equal times.
  changes.sort((a, b) => a.time - b.time);

  /** How long each part was when the record begins: nothing, or what it is today without what the record added. */
  const sizes = index.modules.map(() => 0);
  if (!history.complete) {
    for (const { path, module, lines } of index.files) if (isWritten(path)) sizes[module]! += lines;
    for (const change of changes) for (const [module, { added, removed }] of change.modules) sizes[module] = Math.max(0, sizes[module]! - added + removed);
  }
  for (const change of changes) for (const [module, { added, removed }] of change.modules) {
    const size = sizes[module]!;
    if (size >= 150) change.replaced = Math.max(change.replaced, Math.min(1, removed / size));
    sizes[module] = Math.max(0, size + added - removed);
  }

  const byTitle = new Map<string, Change>();
  const bySha = new Map(changes.flatMap((change) => change.messages.map(({ commit: { sha } }) => [sha, change] as const)));
  for (const change of changes) {
    const { reverts } = change.messages[0]!.read;
    if (reverts) {
      const exact = reverts.sha ? bySha.get(reverts.sha) ?? [...bySha].find(([sha]) => sha.startsWith(reverts.sha!))?.[1] : undefined;
      const earlier = exact ?? (reverts.title ? byTitle.get(readMessage(reverts.title).title) : undefined);
      if (earlier && earlier !== change) earlier.undoneBy = change;
    }
    byTitle.set(change.title, change);
  }
  // Lines that were taken back are not in today's code, whatever the count of them says.
  for (const change of changes) if (change.undoneBy && !change.undoneBy.undoneBy) change.share = 0;
  return changes;
}

/** The kind that most of the lines of a pull request belong to; null when no kind has half of them. */
function mainKind(parts: ReadonlyArray<{ kind: StoryReasonKind | null; lines: number }>): StoryReasonKind | null {
  const lines = new Map<StoryReasonKind | null, number>();
  for (const part of parts) lines.set(part.kind, (lines.get(part.kind) ?? 0) + part.lines);
  const total = parts.reduce((sum, part) => sum + part.lines, 0);
  return [...lines].find(([, count]) => count * 2 > total)?.[0] ?? null;
}

/**
 * How much of each commit is thought to be left in today's code. Git can tell
 * line by line, at the price of reading every version; this follows only how
 * many lines each change added and removed, and lets every removal take an equal
 * share of all the lines that were there.
 */
function survivors({ index, history, commits, read, today }: Material): { lines: Array<Array<number | undefined>>; share: number[] } {
  const lines = commits.map(({ files = [] }) => new Array<number | undefined>(files.length));
  const share = new Array<number>(commits.length).fill(0);
  const weights = new Map(index.files.map(({ path, category, rank, lines: count }) => [path, { count, weight: (category === "source" ? 1 : 0.25) * (0.5 + Math.min(1.5, rank * index.files.length / 2_000_000)) }]));
  const total = [...weights.values()].reduce((sum, { count, weight }) => sum + count * weight, 0) || 1;
  const running = new Map<string, { size: number; kept: number; parts: Array<{ commit: number; file: number; added: number; kept: number }> }>();
  if (!history.complete) {
    // What was here before the record begins is as long then as it is today, without what the record added.
    const gained = new Map<string, number>();
    commits.forEach(({ files = [] }, commit) => files.forEach(({ additions, deletions }, file) => { const name = today[commit]![file]; if (name != null) gained.set(name, (gained.get(name) ?? 0) + additions - deletions); }));
    for (const [name, lines] of gained) running.set(name, { size: Math.max(0, (weights.get(name)?.count ?? 0) - lines), kept: 1, parts: [] });
  }
  for (let commit = commits.length - 1; commit >= 0; commit -= 1) {
    const { isRoutine } = read[commit]!;
    commits[commit]!.files?.forEach(({ additions, deletions }, file) => {
      const name = today[commit]![file];
      if (name == null) return;
      const state = running.get(name) ?? { size: 0, kept: 1, parts: [] };
      running.set(name, state);
      // A line that a formatter wrote anew is still the work of whoever wrote it.
      if (isRoutine && state.size > 0 && deletions > 0 && Math.abs(additions - deletions) <= Math.max(2, deletions * 0.15)) { state.size = Math.max(0, state.size + additions - deletions); return; }
      const left = state.size > 0 ? Math.max(0, 1 - deletions / state.size) : 1;
      if (left <= 0.001) { state.parts = []; state.kept = 1; } else state.kept *= left;
      state.size = Math.max(0, state.size - deletions) + additions;
      if (additions) state.parts.push({ commit, file, added: additions, kept: state.kept });
    });
  }
  for (const [name, { size, kept, parts }] of running) {
    const { count, weight } = weights.get(name) ?? { count: 0, weight: 0 };
    // What the record adds up to can miss the length of the file, because merges settle conflicts out of sight.
    const scale = size > 0 ? Math.min(1, count / size) : 0;
    for (const part of parts) {
      const left = part.added * (kept / part.kept) * scale;
      lines[part.commit]![part.file] = left;
      share[part.commit]! += left * weight / total;
    }
  }
  return { lines, share };
}
