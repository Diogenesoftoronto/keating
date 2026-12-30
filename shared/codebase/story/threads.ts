/** What is being worked on: recent changes that belong together, because they answer the same issue, came with the same branch, or did the same kind of thing in the same place. */
import { baseName } from "../classify.js";
import { compareText } from "../hash.js";
import { sentenceList } from "../modules.js";
import type { StoryQuote, StoryReason, StoryReasonKind, StoryThread } from "../story-types.js";
import { changeOfPage, type Change, type Material } from "./changes.js";
import { codeShare } from "./cues.js";
import { shortTitle } from "./messages.js";
import { reasonsOf } from "./moments.js";
import type { Someone } from "./people.js";
import { isTop } from "./places.js";
import type { Note } from "./reasons.js";
import { isSameQuote, type Sources } from "./sources.js";
import { topics } from "./topics.js";
import { counted, DAY, span, tick, upper } from "./words.js";

/** How far back work is still called current, and how far when little happened. */
const RECENT = 120 * DAY;
const LONG = 365 * DAY;
/** Below this many changes the longer time is looked at. */
const FEW = 12;
/** A repository without a change for this long is not being worked on. */
const ASLEEP = 120 * DAY;
/** The latest changes that are compared with each other. */
const MOST_COMPARED = 260;

/** What one change can have in common with another. */
interface Traits {
  time: number;
  words: ReadonlyMap<string, number>;
  files: ReadonlyMap<string, number>;
  numbers: ReadonlySet<string>;
  /** The merge that brought it in with a few others, when it was no pull request: the branch it was made on. */
  branch: string | null;
}

/** Give everything that a change mentions a weight: what many others mention too says little. The weights of one change make a vector of length one. */
function weighed(lists: ReadonlyArray<ReadonlySet<string>>): Array<ReadonlyMap<string, number>> {
  const often = new Map<string, number>();
  for (const list of lists) for (const one of list) often.set(one, (often.get(one) ?? 0) + 1);
  return lists.map((list) => {
    const weights = [...list].map((one) => [one, Math.log(1 + lists.length / often.get(one)!)] as const);
    const length = Math.hypot(...weights.map(([, weight]) => weight)) || 1;
    return new Map(weights.map(([one, weight]) => [one, weight / length]));
  });
}

/** How far two such vectors point the same way, from 0 to 1. */
function alike(one: ReadonlyMap<string, number>, other: ReadonlyMap<string, number>): number {
  let sum = 0;
  const [small, large] = one.size < other.size ? [one, other] : [other, one];
  for (const [key, weight] of small) sum += weight * (large.get(key) ?? 0);
  return sum;
}

const isByPeople = ({ makers }: Change) => !makers.length || makers.some(({ kind }) => kind !== "bot");

/** The changes that say what is going on now, with the open pull requests of a project that is being worked on. Oldest first. */
function currentChanges(material: Material): Change[] {
  const { changes, history, to } = material;
  const own = changes.filter((change) => !change.isRoutine && change.kind !== "undo" && change.messages.length > 0 && isByPeople(change) && (!change.undoneBy || change.undoneBy.undoneBy));
  const since = (length: number) => own.filter(({ time }) => time > to - length);
  const recent = since(RECENT);
  const readAt = readTime(material);
  const offers = isAsleep(material) ? [] : history.discussions.filter(({ kind, state }) => kind === "pull" && state === "open").map((discussion) => changeOfPage(discussion, material))
    .filter((change) => !change.isRoutine && isByPeople(change) && change.time > to - RECENT && change.time <= readAt + DAY);
  return [...recent.length >= FEW ? recent : since(LONG), ...offers].sort((a, b) => a.time - b.time).slice(-MOST_COMPARED);
}

const readTime = ({ history, to }: Material) => Date.parse(history.readAt) || to;
const isAsleep = (material: Material) => readTime(material) - material.to > ASLEEP;
const isOffer = ({ discussion }: Change) => discussion?.state === "open";

/** A branch with more commits than this held more than one piece of work. */
const ONE_PIECE = 14;

function traitsOf(changes: readonly Change[]): Traits[] {
  const words = weighed(changes.map(({ title, messages }) => topics(`${title} ${messages[0]?.read.scope ?? ""}`)));
  const files = weighed(changes.map((change) => new Set(change.files.keys())));
  const count = (keys: Iterable<string>) => { const often = new Map<string, number>(); for (const key of keys) often.set(key, (often.get(key) ?? 0) + 1); return often; };
  const named = changes.map(({ pull, closes, mentions }) => new Set([...(pull ? [pull] : []), ...closes, ...mentions]));
  // A number that many changes mention is a list, and ties nothing together.
  const numbers = count(named.flatMap((list) => [...list]));
  const branches = count(changes.flatMap(({ commit }) => commit?.mergedIn ?? []));
  return changes.map(({ time, commit }, at) => ({
    time, words: words[at]!, files: files[at]!, numbers: new Set([...named[at]!].filter((number) => numbers.get(number)! <= 12)),
    branch: commit?.mergedIn && branches.get(commit.mergedIn)! <= ONE_PIECE ? commit.mergedIn : null,
  }));
}

/** How much two changes belong together: nothing at 0, one piece of work from about a third on. */
function nearness(one: Traits, other: Traits): number {
  const days = Math.abs(one.time - other.time) / DAY;
  const isLinked = [...one.numbers].some((number) => other.numbers.has(number));
  const value = alike(one.words, other.words) * 0.9 + alike(one.files, other.files) * 0.7 + (isLinked ? 0.9 : 0) + (one.branch !== null && one.branch === other.branch ? 0.25 : 0);
  return value * Math.exp(-Math.max(0, days - 7) / 45);
}

const ENOUGH = 0.32;

/** Join the changes that are nearest to each other, group by group, for as long as each group stays of one piece. Newest first, inside a group too. */
export function groupChanges(material: Material): Change[][] {
  const changes = currentChanges(material);
  const traits = traitsOf(changes);
  const groups = traits.map((_, at) => [at]);
  const near = traits.map((one, at) => traits.map((other, position) => at === position ? 0 : nearness(one, other)));
  const alive = new Set(groups.keys());
  for (;;) {
    let [best, first, second] = [ENOUGH, -1, -1];
    for (const a of alive) for (const b of alive) if (a < b && near[a]![b]! > best) [best, first, second] = [near[a]![b]!, a, b];
    if (first < 0) break;
    const [m, n] = [groups[first]!.length, groups[second]!.length];
    // The nearness of two groups is the mean of that of all their pairs.
    for (const other of alive) if (other !== first && other !== second) near[first]![other] = near[other]![first] = (near[first]![other]! * m + near[second]![other]! * n) / (m + n);
    groups[first]!.push(...groups[second]!);
    alive.delete(second);
  }
  return [...alive].map((at) => groups[at]!.sort((a, b) => b - a).map((position) => changes[position]!)).sort((a, b) => b[0]!.time - a[0]!.time);
}

/* ── From a group of changes to a thread ─────────────────────────────────── */

const MOST_THREADS = 12;
/** A calm project has few runs of work, and then its latest changes speak for themselves, up to this many. */
const MOST_SINGLE = 5;
/** Lines a single change has to touch, and what else it has to be, to say anything about where a project is. */
const LEAST_LINES = 15;
const TELLING: ReadonlySet<StoryReasonKind | null> = new Set<StoryReasonKind | null>(["need", "design", "speed", "security", "bug", "simplify"]);

export interface FoundThreads {
  threads: StoryThread[];
  /** Everyone a thread names. */
  people: Set<Someone>;
}

/** What a group of changes is worth and what it was about. */
interface Work {
  members: readonly Change[];
  worth: number;
  /** What most of them were for; null when they were for different things. */
  kind: StoryReasonKind | null;
}

export function readThreads(material: Material, sources: Sources, noted: ReadonlyMap<string, Note[]>): FoundThreads {
  const { index, to } = material;
  const code = new Set(index.files.filter(({ category }) => category === "source").map(({ path }) => path));
  const isInCode = ({ files }: Change) => [...files.keys()].some((path) => code.has(path));
  const groups = groupChanges(material);
  const recent = groups.flat();

  const works = groups.map((members): Work => {
    // What changes the program counts in full; its documents, its tests and its tools count a little.
    const worth = members.reduce((all, change) => all + (isInCode(change) || isOffer(change) ? change.kind === "docs" ? 0.5 : 1 : 0.3), 0);
    const kinds = new Map<StoryReasonKind, number>();
    for (const { kind } of members) if (kind) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    const [most] = [...kinds].sort((a, b) => b[1] - a[1]);
    return { members, worth, kind: most && most[1] > members.length / 2 ? most[0] : null };
  });
  const runs = works.filter(({ members, worth }) => members.length >= 3 && worth >= 2).sort((a, b) => weightOf(b) - weightOf(a)).slice(0, MOST_THREADS);
  function weightOf({ members, worth }: Work): number { return Math.sqrt(worth) * Math.exp(-(to - members[0]!.time) / (60 * DAY)); }

  const named = new Set<Someone>();
  const titles = new Set<string>();
  const threads: StoryThread[] = [];
  const tell = ({ members }: Work, { title: own, reasons }: Pick<StoryThread, "title" | "reasons">): void => {
    const latest = members[0]!;
    const from = Math.min(...members.flatMap(({ time, messages }) => [time, ...messages.map(({ commit }) => material.timeOf(commit))]));
    const makers = [...new Set([...members].reverse().flatMap((change) => change.makers))].filter((one) => one.kind !== "bot").sort((a, b) => Number(a.kind !== "person") - Number(b.kind !== "person")).slice(0, 6);
    for (const one of makers) named.add(one);
    const title = [own, shortTitle(members.at(-1)!.title)].find((one) => !titles.has(one)) ?? shortTitle(latest.title);
    titles.add(title);
    const changes = members.map(({ discussion, commit }) => discussion ? sources.discussion(discussion) : sources.commit(commit!));
    // One number can stand on several commits, as when a change is brought to another version or lands a second time.
    const called = `thread-${latest.pull ? `pull-${latest.pull}` : latest.commit!.sha.slice(0, 12)}`;
    let id = called;
    for (let count = 2; threads.some((one) => one.id === id); count += 1) id = `${called}-${count}`;
    threads.push({
      id, title, from: new Date(from).toISOString(), to: new Date(latest.time).toISOString(),
      open: !isAsleep(material) && (latest.time > to - 30 * DAY || members.some(isOffer)), people: makers.map(({ id }) => id), modules: partsOf(members, index), reasons, changes: [...new Set(changes)].slice(0, 40),
    });
  };
  for (const work of runs) tell(work, about(work));
  /* The latest changes to the program of a project where little runs on, those whose makers said why before the others. */
  const single = threads.length >= MOST_SINGLE ? [] : works.filter(({ members, worth }) => members.length < 3 && worth >= 1).flatMap((work) => {
    const { members } = work;
    const told = members.length > 1 ? about(work) : { title: shortTitle(members[0]!.title), reasons: reasonsOf(members[0]!, material, sources, noted).reasons.filter(({ basis }) => basis !== "inferred").slice(0, 1) };
    const isTalkedAbout = members.some((change) => isOffer(change) && change.discussion!.comments + change.discussion!.support >= 4);
    const isSizeable = members.reduce((all, { added, removed }) => all + added + removed, 0) >= LEAST_LINES && members.some(({ kind, title }) => TELLING.has(kind) && title.split(/\s+/).length >= 3);
    return isTalkedAbout || (isSizeable && !members.every(isOffer)) ? [{ work, told }] : [];
  });
  for (const { work, told } of single.sort((a, b) => b.told.reasons.length - a.told.reasons.length || b.work.members[0]!.time - a.work.members[0]!.time).slice(0, MOST_SINGLE - threads.length)) tell(work, told);
  threads.sort((a, b) => a.to < b.to ? 1 : a.to > b.to ? -1 : compareText(a.id, b.id));
  return { threads, people: named };

  /** What a run of changes is called, and up to two of them in the words of whoever made them, under one line that says what all of them were. */
  function about({ members, kind }: Work): Pick<StoryThread, "title" | "reasons"> {
    const { title, lead } = titleOf(members, kind, recent, code);
    const told = [...members].map((change) => ({ change, weight: (change === lead ? 3 : 0) + (isInCode(change) ? 1 : 0) + (change.kind === kind ? 0.5 : 0) + Math.min(1, (change.added + change.removed) / 300) + (change.discussion ? 0.5 : 0) + (change.closes.length ? 0.4 : 0) }))
      .sort((a, b) => b.weight - a.weight).slice(0, 14).flatMap(({ change }) => {
        const [first] = reasonsOf(change, material, sources, noted).reasons;
        return first && first.basis !== "inferred" && first.quotes[0] ? [{ quote: first.quotes[0], basis: first.basis, kind: first.kind }] : [];
      });
    const quotes: StoryQuote[] = [];
    let isStated = true;
    for (const { quote, basis } of told) if (quotes.length < 2 && !quotes.some((one) => isSameQuote(one, quote))) { quotes.push(quote); isStated &&= basis === "stated"; }
    return { title, reasons: quotes.length ? [{ kind: kind ?? told[0]!.kind, basis: isStated ? "stated" : "linked", text: summaryOf(members), quotes }] : [] };
  }
}

/** One change of each kind, and several. */
const COUNTED: Readonly<Partial<Record<StoryReasonKind, readonly [one: string, many: string]>>> = {
  bug: ["fix", "fixes"], need: ["addition", "additions"], speed: ["change for speed", "changes for speed"], security: ["change for safety", "changes for safety"], simplify: ["clean-up", "clean-ups"], docs: ["change to documents", "changes to documents"], upkeep: ["bit of upkeep", "bits of upkeep"],
};

/** "Eight changes in five weeks, among them five fixes and two additions." */
function summaryOf(members: readonly Change[]): string {
  const [latest, first] = [members[0]!, members.at(-1)!];
  const kinds = new Map<StoryReasonKind, number>();
  for (const { kind } of members) if (kind && COUNTED[kind]) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  const listed = [...kinds].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const isAll = listed.reduce((all, [, count]) => all + count, 0) === members.length;
  const what = sentenceList(listed.map(([kind, count]) => counted(count, ...COUNTED[kind]!)));
  return `${upper(counted(members.length, "change"))} ${latest.time - first.time < DAY ? "in a day" : `in ${span(latest.time - first.time)}`}${!what ? "" : isAll ? listed.length === 1 ? `, all of them ${COUNTED[listed[0]![0]]![1]}` : `: ${what}` : `, among them ${what}`}.`;
}

/** What to call the work on a place. */
const WORK: Readonly<Record<StoryReasonKind, string>> = {
  bug: "Fixes in @", security: "Making @ safer", need: "Additions to @", speed: "Making @ faster", design: "Reshaping @", simplify: "Tidying @", upkeep: "Upkeep of @", docs: "Explaining @", undo: "Second thoughts about @",
};
/** File names that say nothing without their folder. */
const FRONT = /^(?:index|main|mod|lib|init|__init__|__main__|types|utils?|helpers?|constants|config|package-info|app)\.\w+$/i;

/**
 * What a run of changes is called: by the one that did most of it, by the thing
 * their titles speak of, or by the place they have in common. A title taken from
 * one of many equal changes would pass a part off as the whole.
 */
function titleOf(members: readonly Change[], kind: StoryReasonKind | null, recent: readonly Change[], code: ReadonlySet<string>): { title: string; lead?: Change } {
  const size = ({ added, removed }: Change) => added + removed;
  const total = members.reduce((all, change) => all + size(change), 0) || 1;
  const [lead, next] = [...members].sort((a, b) => size(b) - size(a)) as [Change, Change?];
  const reads = (title: string) => title.split(/\s+/).length >= 3 && codeShare(title) <= 0.34;
  const own = shortTitle(lead.title);
  // The one that began it and did more than any other, or the one next to which the others are small.
  const isLead = size(lead) >= 60 && (lead === members.at(-1) ? size(lead) > total * 0.35 : size(lead) > total * 0.55 && size(next!) < total * 0.2);
  if (members.length < 3 || (isLead && reads(own))) return { title: own, lead };
  const name = nameIn(members);
  const place = name ? null : placeOf(members, recent, code);
  if (name || place) return { title: WORK_ON(kind).replace("@", () => name ?? tick(place!)) };
  const readable = members.map(({ title }) => shortTitle(title)).filter((title) => reads(title) && !title.endsWith("…"));
  return { title: readable[0] ?? own };
}

const WORK_ON = (kind: StoryReasonKind | null) => kind ? WORK[kind] : "Work on @";

/** What is longer is no name that a title could hold. */
const MOST_OF_A_NAME = 60;

/** The name of a thing that most of the titles speak of: "Tangled and Radicle", "Metadata API", "Windows". */
function nameIn(members: readonly Change[]): string | null {
  const titles = members.map(({ title }) => title.replace(/`[^`]*`/g, "`"));
  // Where every word of a title has a capital letter, a capital letter says nothing.
  if (titles.filter((title) => (title.match(/\s[A-Z]/g)?.length ?? 0) > title.split(/\s+/).length * 0.5).length > titles.length / 2) return null;
  const names = new Set(titles.flatMap((title) => [...title.matchAll(/(?<![\w'’.-])[A-Z][\w+#]*(?:\s+(?:(?:and|of|for)\s+)?[A-Z][\w+#]*){0,3}/g)].filter(({ index, 0: name }) => index > 0 || (/\s/.test(name) && title[name.length] === ":")).map(([name]) => name)));
  const known = [...names].filter((name) => name.length >= 3 && name.length <= MOST_OF_A_NAME).map((name) => ({ name, count: titles.filter((title) => title.includes(name)).length })).filter(({ count }) => count >= 3 && count >= members.length * 0.6);
  return known.sort((a, b) => b.name.length - a.name.length || b.count - a.count || compareText(a.name, b.name))[0]?.name ?? null;
}

/** The file that most of the changes have in common, or the innermost folder. Null when that is no particular place. */
function placeOf(members: readonly Change[], recent: readonly Change[], code: ReadonlySet<string>): string | null {
  const touched = (change: Change) => { const all = [...change.files.keys()]; const own = all.filter((path) => code.has(path)); return own.length ? own : all; };
  const share = (changes: readonly Change[], isThere: (path: string) => boolean) => changes.filter((change) => touched(change).some(isThere)).length / Math.max(1, changes.length);
  const files = [...new Set(members.flatMap(touched))].map((path) => ({ path, here: share(members, (one) => one === path) })).filter(({ here }) => here >= 0.6)
    .map((one) => ({ ...one, everywhere: share(recent, (path) => path === one.path) })).filter(({ everywhere, here }) => everywhere <= Math.max(0.25, here * 0.5)).sort((a, b) => b.here - a.here || a.everywhere - b.everywhere || compareText(a.path, b.path));
  const short = (path: string, parts: number) => { const name = path.split("/").slice(-parts).join("/"); return name.length <= 42 ? name : null; };
  if (files[0]) { const { path } = files[0]; return short(path, FRONT.test(baseName(path)) ? 2 : 1); }
  const folders = new Set(members.flatMap(touched).flatMap((path) => path.split("/").slice(0, -1).map((_, at, parts) => parts.slice(0, at + 1).join("/"))));
  const inside = [...folders].map((path) => ({ path, depth: path.split("/").length, here: share(members, (one) => one.startsWith(`${path}/`)) })).filter(({ here, path, depth }) => here >= 0.75 && (depth > 1 || !/^(?:src|lib|app|source|packages|crates)$/i.test(path)))
    .sort((a, b) => b.depth - a.depth || b.here - a.here || compareText(a.path, b.path))[0];
  if (!inside || share(recent, (path) => path.startsWith(`${inside.path}/`)) > 0.6) return null;
  return short(inside.path, inside.path.length <= 34 ? Infinity : 2);
}

/** The parts that most of the changes touched, those of code first. */
function partsOf(members: readonly Change[], index: Material["index"]): string[] {
  const counts = new Map<number, number>();
  for (const { modules } of members) for (const module of modules.keys()) counts.set(module, (counts.get(module) ?? 0) + 1);
  const listed = [...counts].map(([module, count]) => ({ module, count, order: isTop(index, index.modules[module]!.path) ? 2 : index.modules[module]!.kind === "source" ? 0 : 1 }));
  return listed.filter(({ count }) => count >= members.length * 0.34).sort((a, b) => a.order - b.order || b.count - a.count || a.module - b.module).slice(0, 4).map(({ module }) => index.modules[module]!.path);
}
