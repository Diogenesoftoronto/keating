/** Stretches of time in which the work had one character. */
import { compareText } from "../hash.js";
import { sentenceList } from "../modules.js";
import { isSafeRepoPath, isUnderSubpath } from "../source.js";
import { stepStart } from "../story-time.js";
import type { StoryEra, StoryMoment, StoryPulse, StoryReasonKind } from "../story-types.js";
import type { ModuleInfo, ModuleKind } from "../types.js";
import { classifyPath } from "../classify.js";
import type { Change, Material } from "./changes.js";
import { kindFromLabels, kindOfTitle } from "./messages.js";
import type { Someone } from "./people.js";
import { isTop } from "./places.js";
import type { ReleaseRecord } from "./releases.js";
import { counted, DAY, endOfPath, MIDWEEK, shareInWords, span, tick, upper } from "./words.js";

/** One stretch, by steps of the record, end exclusive. */
export interface Stretch {
  from: number;
  to: number;
}

const KINDS: readonly StoryReasonKind[] = ["bug", "need", "speed", "security", "design", "simplify", "upkeep", "docs", "undo"];

/** What each step held: a number for every column, and the groups of columns that are shares of one whole. */
interface Character {
  rows: Float64Array[];
  groups: ReadonlyArray<readonly [from: number, to: number]>;
}

/** What the work of each step was in and what it was for. */
function workBySteps({ changes, index, stepOf }: Material, steps: number): Character {
  const modules = index.modules.length;
  const width = modules + KINDS.length;
  const rows = Array.from({ length: steps }, () => new Float64Array(width));
  for (const change of changes) {
    const row = rows[Math.min(steps - 1, stepOf(change.time))]!;
    const lines = [...change.modules.values()].reduce((sum, { files }) => sum + files, 0);
    // A change that touches everything says little about any one part.
    for (const [module, { files }] of change.modules) row[module]! += Math.sqrt(files / lines);
    if (change.kind) row[modules + KINDS.indexOf(change.kind)]! += 0.35;
  }
  return { rows, groups: [[0, modules], [modules, width]] };
}

/** Who was at work in each step, which is all that a record can tell of a time that was only counted. */
function peopleBySteps({ activity, people, stepOf }: Material, steps: number): Character {
  const accounts = activity.filter(({ handle }) => people.find(null, handle)?.kind !== "bot");
  const rows = Array.from({ length: steps }, () => new Float64Array(accounts.length));
  accounts.forEach(({ weeks }, account) => { for (const [start, count] of weeks) { const row = rows[stepOf(Date.parse(start) + MIDWEEK)]; if (row && count > 0) row[account]! += count; } });
  return { rows, groups: [[0, accounts.length]] };
}

/**
 * Cut a record where the character of the work changes: which modules it was
 * in, what it was for and how much of it there was. The cuts are the ones that
 * leave every stretch as much of one piece as possible.
 */
export function findStretches(material: Material, pulse: StoryPulse, releases: readonly ReleaseRecord[]): Stretch[] {
  const steps = pulse.all.length;
  const total = pulse.all.reduce((sum, count) => sum + count, 0);
  const active = pulse.all.filter(Boolean).length;
  const most = active < 4 || total < 25 ? 1 : active < 10 || total < 90 ? 2 : Math.min(7, 3 + Math.floor(Math.log2(Math.min(steps, active * 1.5) / 10)) + (total > 1500 ? 1 : 0));
  if (most === 1 || steps < 4) return [{ from: 0, to: steps }];

  const { rows, groups } = material.activity.length ? peopleBySteps(material, steps) : workBySteps(material, steps);
  const width = groups.at(-1)![1];
  /** Running sums of what each step held, so that any stretch can be weighed at once. */
  const sums: Float64Array[] = [new Float64Array(width + 1)];
  for (let step = 0; step < steps; step += 1) {
    const sum = Float64Array.from(sums[step]!);
    for (let at = 0; at < width; at += 1) sum[at]! += rows[step]![at]!;
    sum[width]! += pulse.all[step]!;
    sums.push(sum);
  }
  /** Major versions that came out before each step. Where nothing is known of the work itself, each is worth a chapter of its own. */
  const majors = new Array<number>(steps + 1).fill(0);
  if (material.activity.length) for (const { weight, isFirst, time } of releases) if (weight === "major" && !isFirst) majors[Math.min(steps, material.stepOf(time) + 1)]! += 1;
  for (let step = 1; step <= steps; step += 1) majors[step]! += majors[step - 1]!;
  const crowd = (from: number, upTo: number) => Math.max(0, majors[upTo]! - majors[from]! - 1);
  /** How badly one description fits every step of a stretch: less is better. */
  const misfit = (from: number, upTo: number): number => {
    const [first, last] = [sums[from]!, sums[upTo]!];
    let cost = 0;
    for (const [start, end] of groups) {
      let all = 0;
      for (let at = start; at < end; at += 1) all += last[at]! - first[at]!;
      if (all > 0) for (let at = start; at < end; at += 1) { const count = last[at]! - first[at]!; if (count > 0) cost -= count * Math.log(count / all); }
    }
    const work = last[width]! - first[width]!;
    // How much was done matters too, but a busy month alone does not make a new chapter.
    return cost - 0.25 * (work > 0 ? work * Math.log(work / (upTo - from)) : 0);
  };
  const shortest = Math.max(1, Math.floor(steps / (most * 3.5)));
  const best: Array<Array<{ cost: number; cut: number }>> = [[{ cost: 0, cut: 0 }, ...Array.from({ length: steps }, () => ({ cost: Infinity, cut: 0 }))]];
  for (let count = 1; count <= most; count += 1) {
    const row = Array.from({ length: steps + 1 }, () => ({ cost: Infinity, cut: 0 }));
    for (let end = shortest; end <= steps; end += 1) for (let cut = 0; cut <= end - shortest; cut += 1) {
      const before = best[count - 1]![cut]!.cost;
      if (before === Infinity) continue;
      const cost = before + misfit(cut, end) + crowd(cut, end) * total * 0.2;
      if (cost < row[end]!.cost) row[end] = { cost, cut };
    }
    best.push(row);
  }
  const cutInto = (count: number): Stretch[] => {
    const found: Stretch[] = [];
    for (let end = steps, left = count; left > 0; left -= 1) { const { cut } = best[left]![end]!; found.unshift({ from: cut, to: end }); end = cut; }
    return found;
  };
  /** As few stretches as explain most of what the largest number of them would, and none that is most of the record. */
  const finest = cutInto(most);
  const gainOf = (found: readonly Stretch[]) => misfit(0, steps) - found.reduce((sum, { from, to }) => sum + misfit(from, to), 0);
  const crowdIn = (found: readonly Stretch[]) => found.reduce((sum, { from, to }) => sum + crowd(from, to), 0);
  if (most === 2) return cutInto(gainOf(finest) < total * 0.08 ? 1 : 2);
  for (let fewer = 3; fewer < most; fewer += 1) {
    const found = cutInto(fewer);
    if (gainOf(found) >= gainOf(finest) * 0.82 && crowdIn(found) <= crowdIn(finest) && found.every((one) => one.to - one.from <= steps * 0.6)) return found;
  }
  return finest;
}

/** The time a stretch begins and ends, so that each begins where the one before it ends and all of them cover the record. */
export function boundsOf({ clock, from, to }: Material, stretches: readonly Stretch[]): Array<{ from: number; to: number }> {
  return stretches.map((stretch, at) => ({
    from: at === 0 ? from : Math.min(to, stepStart(clock, stretch.from)),
    to: at === stretches.length - 1 ? to : Math.min(to, stepStart(clock, stretch.to)),
  }));
}

export interface NamedEras {
  eras: StoryEra[];
  /** Everyone an era names. */
  people: Set<Someone>;
}

/** What a stretch is called when most of its changes were of one kind, and what one such change did. */
const WORK: Readonly<Record<StoryReasonKind, { title: string; did: string }>> = {
  need: { title: "new features", did: "added something new" }, bug: { title: "mending", did: "mended something" }, design: { title: "reshaping", did: "changed how parts fit together" },
  simplify: { title: "tidying up", did: "simplified or removed something" }, upkeep: { title: "upkeep", did: "kept tools, tests and packages in order" }, docs: { title: "writing things down", did: "explained something" },
  speed: { title: "speed work", did: "made something faster" }, security: { title: "security work", did: "made something safer" }, undo: { title: "second thoughts", did: "took something back" },
};

/** Say of each stretch what the work was about, from what was changed and what came out of it. */
export function nameEras(material: Material, pulse: StoryPulse, stretches: readonly Stretch[], moments: readonly StoryMoment[], releases: readonly ReleaseRecord[]): NamedEras {
  const { activity, changes, index, history } = material;
  const bounds = boundsOf(material, stretches);
  const named = new Set<Someone>();
  const isIn = (at: number) => (time: number) => time >= bounds[at]!.from && (time < bounds[at]!.to || at === bounds.length - 1);
  // What a program does by itself, such as raising a version every night, says nothing about what people were working on.
  const byPeople = ({ makers }: Change) => !makers.length || makers.some(({ kind }) => kind !== "bot");
  /** The commits of a time that was only counted are told by what the changelog lists for its versions. */
  const listed = releases.map(({ items }) => items.map(({ text, under }) => kindFromLabels([under]) ?? kindOfTitle(under) ?? kindOfTitle(text)));
  const listedIn = (at: number) => releases.flatMap(({ time }, release) => isIn(at)(time) ? listed[release]! : []);
  const everywhere = weigh(changes, index.modules, byPeople);
  if (activity.length) everywhere.kinds = sharesOf(listed.flat());
  const starts = startsOf(material, pulse);
  const born = bornIn(material, bounds);
  const gone = goneIn(material, bounds);
  const facts = bounds.map(({ from, to }, at): Facts => {
    const own = changes.filter(({ time }) => isIn(at)(time));
    const here = weigh(own, index.modules, byPeople);
    const { from: first, to: end } = stretches[at]!;
    const commits = pulse.all.slice(first, end).reduce((sum, count) => sum + count, 0);
    // The few commits read of a time do not speak for the many that were only counted.
    const isRead = !activity.length || own.reduce((sum, { messages }) => sum + messages.filter(({ commit }) => commit.parents < 2).length, 0) >= commits * 0.9;
    if (!isRead) { here.modules.clear(); here.kinds = sharesOf(listedIn(at)); }
    return {
      at, from, to, isRead, gone: gone[at]!, commits, automatic: own.length && isRead ? 1 - own.filter(byPeople).length / own.length : 0,
      told: isRead ? own.filter(byPeople).map(({ kind }) => kind) : listedIn(at),
      modules: [...here.modules].filter(([module]) => !isTop(index, index.modules[module]!.path)).sort((a, b) => b[1] - a[1] || a[0] - b[0]),
      kinds: [...here.kinds].sort((a, b) => b[1] - a[1] || KINDS.indexOf(a[0]) - KINDS.indexOf(b[0])),
      appeared: [...index.modules.keys()].filter((module) => !isTop(index, index.modules[module]!.path) && starts.length > 0 && starts[module]! >= first && starts[module]! < end).sort((a, b) => (here.modules.get(b) ?? 0) - (here.modules.get(a) ?? 0) || a - b),
      known: [...index.modules.keys()].filter((module) => starts.length > 0 && starts[module]! < first && (starts[module]! >= 0 || !history.complete)),
      versions: releases.filter(({ time }) => isIn(at)(time)),
    };
  });
  const titles = nameAll(facts, { index, everywhere, isComplete: history.complete || activity.length > 0, whole: { commits: pulse.all.reduce((sum, count) => sum + count, 0), length: material.to - material.from } });
  const eras = facts.map((era, at): StoryEra => {
    const { from, to, modules, appeared } = era;
    const path = (module: number) => index.modules[module]!.path;
    const newcomers = born[at]!.slice(0, 8);
    for (const one of newcomers) named.add(one);
    return {
      id: `era-${at + 1}`, from: new Date(from).toISOString(), to: new Date(to).toISOString(), title: titles[at]!, summary: summaryOf(era, index.modules),
      busiest: modules.filter(([, share]) => share >= Math.max(0.05, (modules[0]?.[1] ?? 0) * 0.3)).slice(0, 4).map(([module]) => path(module)),
      appeared: appeared.slice(0, 8).map(path), removed: era.gone.slice(0, 5).map(({ path: folder }) => folder), joined: newcomers.map(({ id }) => id),
      moments: moments.filter(({ date }) => isIn(at)(Date.parse(date))).map(({ id }) => id),
    };
  });
  return { eras, people: named };
}

/** What is known about one stretch before it is put into words. */
interface Facts {
  at: number;
  from: number;
  to: number;
  /** Its commits were read, and not only counted. */
  isRead: boolean;
  /** What each change that people made was for, by its title, or by the changelog where the commits were only counted; null when that does not say. */
  told: ReadonlyArray<StoryReasonKind | null>;
  /** Share of the changes that a program made by itself. */
  automatic: number;
  commits: number;
  /** Modules with their share of the changes, the busiest first; without the top level of the repository. */
  modules: ReadonlyArray<readonly [number, number]>;
  kinds: ReadonlyArray<readonly [StoryReasonKind, number]>;
  /** Modules whose first change falls in it, the busiest first, and those that were there before. */
  appeared: readonly number[];
  known: readonly number[];
  gone: readonly Gone[];
  versions: readonly ReleaseRecord[];
}

interface Weights {
  /** Share of the changes that touched each module. */
  modules: Map<number, number>;
  /** Share of the changes of each kind, among those that people made and whose kind is known. */
  kinds: Map<StoryReasonKind, number>;
}

function weigh(changes: readonly Change[], modules: readonly ModuleInfo[], byPeople: (change: Change) => boolean): Weights {
  const weights: Weights = { modules: new Map(), kinds: new Map() };
  const add = <T>(map: Map<T, number>, key: T, by: number) => map.set(key, (map.get(key) ?? 0) + by);
  const known = changes.filter((change) => change.kind !== null && byPeople(change)).length || 1;
  const reaching = changes.filter(({ modules: touched }) => touched.size).length || 1;
  for (const change of changes) {
    for (const module of change.modules.keys()) if (module < modules.length) add(weights.modules, module, 1 / reaching);
    if (change.kind && byPeople(change)) add(weights.kinds, change.kind, 1 / known);
  }
  return weights;
}

/** The share of each kind, among those that are known. */
function sharesOf(kinds: ReadonlyArray<StoryReasonKind | null>): Weights["kinds"] {
  const shares: Weights["kinds"] = new Map();
  const known = kinds.filter((kind) => kind !== null);
  for (const kind of known) shares.set(kind, (shares.get(kind) ?? 0) + 1 / known.length);
  return shares;
}

/** The step in which each part was new, -1 where nobody can tell. In a record that begins in the middle, a part is new only when all of its files were made there. */
export function startsOf({ created, history, index, stepOf }: Material, pulse: StoryPulse): number[] {
  if (history.complete || !pulse.modules.length) return pulse.modules.map((steps) => steps.findIndex((count) => count > 0));
  const starts = index.modules.map(() => Infinity);
  for (const { path, module } of index.files) { const change = created.get(path); starts[module] = change ? Math.min(starts[module]!, stepOf(change.time)) : -1; }
  return starts.map((step) => step === Infinity ? -1 : step);
}

interface Whole {
  index: Material["index"];
  everywhere: Weights;
  /** The record goes back to the beginning. */
  isComplete: boolean;
  whole: { commits: number; length: number };
}

/**
 * A title for each stretch that says one true thing about it: what arrived, the
 * version that came out, or what most of the work was. The strongest claim
 * anywhere is given first, so that two stretches never share a title and a weak
 * claim is made only where there is no better one.
 */
function nameAll(facts: readonly Facts[], known: Whole): string[] {
  const claims = facts.flatMap((era) => claimsOf(era, facts.length, known).map((claim) => ({ ...claim, at: era.at }))).sort((a, b) => b.worth - a.worth || a.at - b.at || compareText(a.title, b.title));
  const titles = new Map<number, string>();
  const taken = new Set<string>();
  for (const { at, title } of claims) if (!titles.has(at) && !taken.has(title)) { titles.set(at, title); taken.add(title); }
  return facts.map(({ at }) => titles.get(at)!);
}

function claimsOf({ at, from, to, commits, modules, kinds, appeared, known, gone, versions, told, automatic, isRead }: Facts, eras: number, { index, everywhere, isComplete, whole }: Whole): Array<{ title: string; worth: number }> {
  const claims: Array<{ title: string; worth: number }> = [];
  const time = span(to - from, true);
  // A path keeps its own spelling at the start of a title.
  const claim = (worth: number, title: string) => { if (title.length <= 60) claims.push({ title: /^\S*[/_.-]/.test(title) ? title : upper(title), worth }); };
  const lines = index.modules.filter(({ kind }) => kind === "source").reduce((sum, module) => sum + module.lines, 0) || 1;
  const isBeginning = at === 0 && isComplete;

  const majors = versions.filter(({ weight, isFirst }) => weight === "major" && !isFirst);
  const [oldest, newest] = [versions[0]?.label, versions.at(-1)?.label];
  if (isBeginning && eras === 1 && to - from > 700 * DAY) claim(4, "from the first commit to the latest");
  else if (isBeginning) {
    claim(4, newest ? `the beginnings, up to version ${newest}` : "the beginnings");
    claim(3.9, "the beginnings");
  } else {
    /* What arrived, when it matters to the code of today and was worked on then. */
    const shares = new Map(modules);
    for (const module of appeared) {
      const { path, kind } = index.modules[module]!;
      const isIn = (one: number, other: number) => index.modules[one]!.path.startsWith(`${index.modules[other]!.path}/`);
      // A folder inside one that arrived at the same time is part of it.
      if (appeared.some((other) => isIn(module, other))) continue;
      const whole = appeared.filter((other) => other === module || isIn(other, module));
      const work = Math.max(...whole.map((one) => shares.get(one) ?? 0));
      if (kind === "source") {
        const today = whole.reduce((sum, one) => sum + (index.modules[one]!.kind === "source" ? index.modules[one]!.lines : 0), 0) / lines;
        if (work >= 0.06 || today >= 0.15) claim(1.6 + Math.min(1.6, work * 4) + Math.min(1.4, today * 8), `${shortPath(path)} arrives`);
      } else if (work >= 0.1 && kind in FIRST_OF && !known.some((other) => index.modules[other]!.kind === kind)) claim(0.4 + Math.min(1, work * 3), FIRST_OF[kind]!);
    }
    if (majors.length) claim(2.6 + (majors.length > 1 ? 0.2 : 0), majors.length === 1 ? `version ${major(majors[0]!)} comes out` : `versions ${major(majors[0]!)} ${majors.length === 2 ? "and" : "to"} ${major(majors.at(-1)!)} come out`);
    // Only a large part leaves a gap that anyone would remember a time by.
    if (gone[0] && gone[0].lines > lines * 0.08) claim(1.2, `${shortPath(gone[0].path)} goes away`);
    // Compared with the rest of the record, since every project has its own pace.
    const pace = (commits / Math.max(DAY, to - from)) / ((whole.commits - commits) / Math.max(DAY, whole.length - (to - from)));
    if (eras > 1 && to - from > 300 * DAY && pace < 0.4 && commits / ((to - from) / DAY) < (isRead ? 0.12 : 0.15)) claim(1.9 + Math.min(1, 0.4 / Math.max(0.1, pace) * 0.3), `${time.replace(/^one year$/, "a year").replace(/ /, " quiet ")}`);
  }
  /* What most of the changes were, when their titles say so often enough. */
  const count = told.filter((kind) => kind !== null).length;
  const [first, second] = kinds;
  const during = time.replace(/^one (\w+)$/, "a $1");
  if (count >= 8 && count >= told.length * 0.3 && first && automatic < 0.5) {
    const usual = everywhere.kinds.get(first[0]) ?? 0;
    if (first[1] >= 0.5) claim(1.5 + Math.min(1, (first[1] - 0.5) * 3) + (first[1] > usual * 1.3 ? 0.5 : 0), `${during} of ${WORK[first[0]].title}`);
    else if (second && first[1] + second[1] >= 0.55) claim(1 + (first[1] > usual * 1.3 ? 0.4 : 0), `${during} of ${WORK[first[0]].title} and ${WORK[second[0]].title}`);
  }
  const [busiest] = modules.filter(([module]) => index.modules[module]!.kind === "source");
  if (busiest && busiest[1] >= 0.5) claim(0.9, `${during} of work on ${shortPath(index.modules[busiest[0]]!.path)}`);
  if (oldest && newest) claim(0.7, oldest === newest ? `version ${oldest} comes out` : `from version ${oldest} to ${newest}`);
  if (!isRead) claim(0.3, yearsOf(from, to));
  claim(0.1, eras === 1 ? "the whole record so far" : at === 0 ? "the first part of the record" : `${during} of smaller changes`);
  claim(0, `${during} of work, part ${at + 1}`);
  return claims;
}

/** "2013 to 2017", or the months of a single year. */
function yearsOf(from: number, to: number): string {
  const [first, last] = [new Date(from), new Date(to - 1)];
  if (first.getUTCFullYear() !== last.getUTCFullYear()) return `${first.getUTCFullYear()} to ${last.getUTCFullYear()}`;
  const [start, end] = [first, last].map((date) => date.toLocaleString("en-GB", { month: "long", timeZone: "UTC" }));
  return `${start === end ? start : `${start} to ${end}`} ${first.getUTCFullYear()}`;
}

/** The first part of a kind, which says more than its path does. */
const FIRST_OF: Readonly<Partial<Record<ModuleKind, string>>> = { test: "the tests arrive", docs: "the documents arrive", example: "the examples arrive" };

/** A new major version by the number people call it: "4.0", and "2" when the first one read of it is 2.1.864. */
const major = ({ label, numbers }: ReleaseRecord) => numbers.slice(1).every((part) => part === 0) ? label : String(numbers[0]);

/** A part as it is called on the map, and with only its last two folders when that would be long. */
const shortPath = (path: string) => endOfPath(path.length <= 32 ? path : path.split("/").slice(-2).join("/"), 40);

function summaryOf({ commits, from, to, isRead, told, automatic, kinds, modules: work, appeared, gone, versions }: Facts, modules: readonly ModuleInfo[]): string {
  const sentences: string[] = [];
  const parts = work.slice(0, 3).filter(([, share]) => share >= 0.075);
  const path = (module: number) => tick(modules[module]!.path);
  // A count that leaves some of them out is the least there can have been.
  const lead = `${isRead ? upper(counted(commits, "commit")) : `At least ${counted(commits, "commit")}`} in ${span(to - from)}`;
  if (parts.length) {
    const [[first, share], ...rest] = parts as [readonly [number, number], ...Array<readonly [number, number]>];
    sentences.push(`${lead}: ${shareInWords(share)} of the changes touched ${path(first)}${rest.length ? `, ${sentenceList(rest.map(([module, part]) => `${shareInWords(part)} ${path(module)}`))}` : ""}.`);
  } else sentences.push(`${lead}.`);
  // Only what the titles say; many of them do not say what they were for.
  const aims = kinds.filter(([, share]) => share >= 0.15).slice(0, 2);
  if (told.filter((kind) => kind !== null).length >= 5 && aims.length) sentences.push(`${automatic >= 0.1 ? `${upper(shareInWords(automatic))} were automatic updates. Among the rest, where` : "Where"} ${isRead ? "a title says what the" : "the changelog says what a"} change was for, ${sentenceList(aims.map(([kind, share]) => `${shareInWords(share)} ${WORK[kind].did}`))}.`);
  if (appeared.length) sentences.push(`New here: ${appeared.length > 4 ? `${appeared.slice(0, 3).map(path).join(", ")} and ${counted(appeared.length - 3, "more part")}` : sentenceList(appeared.map(path))}.`);
  if (gone.length) sentences.push(`${upper(sentenceList(gone.slice(0, 3).map((one) => tick(one.path))))} went away.`);
  const [first, last] = [versions[0]?.label, versions.at(-1)?.label];
  if (first && last) sentences.push(first === last ? `Version ${first} came out.` : `Versions ${first} to ${last} came out.`);
  return sentences.join(" ");
}

/** Who did their first work here in each stretch: those who stayed longest, in the order they came. */
function bornIn({ from: start, history, people }: Material, bounds: ReadonlyArray<{ from: number; to: number }>): Someone[][] {
  // A wrong clock can put somebody before the first commit. In a record that begins in the middle, they came before it.
  const makers = [...people.all].flatMap((one) => one.kind === "person" && one.began !== null && (one.began >= start || history.complete) ? [{ one, began: Math.max(start, one.began), stayed: one.latest - one.began }] : []);
  return bounds.map(({ from, to }, at) => makers.filter(({ began }) => began >= from && (began < to || at === bounds.length - 1))
    .sort((a, b) => b.stayed - a.stayed || compareText(a.one.id, b.one.id)).slice(0, 8).filter(({ stayed }, position) => position < 3 || stayed > 60 * DAY)
    .sort((a, b) => a.began - b.began || compareText(a.one.id, b.one.id)).map(({ one }) => one));
}

/** A folder that is no longer here, and how many lines were ever written in it. */
interface Gone { path: string; lines: number }

/** Folders of code whose last files were deleted in each stretch, the largest first: the highest folder that went, not every folder in it. One that was only moved is still here. */
function goneIn({ commits, history, today, index, timeOf }: Material, bounds: ReadonlyArray<{ from: number; to: number }>): Gone[][] {
  const above = (path: string) => path.split("/").map((_, at, parts) => parts.slice(0, at).join("/"));
  const alive = new Set([...index.files.map(({ path }) => path), ...index.skipped.flatMap(({ paths }) => paths)].flatMap(above));
  const folders = new Map<string, { last: number; files: Set<string>; moved: Set<string>; lines: number; taken: number; commits: number }>();
  commits.forEach((commit, at) => commit.files?.forEach(({ path, additions, deletions }, file) => {
    // What was moved into the folder that is told about says nothing of the place it is from.
    if (!isUnderSubpath(path, index.repo.subpath)) return;
    const highest = above(path).find((folder) => folder && !alive.has(folder));
    if (!isSafeRepoPath(highest) || classifyPath(path).category !== "source") return;
    // The log is newest first, so the first commit seen is the last that touched it.
    const known = folders.get(highest) ?? { last: timeOf(commit), files: new Set<string>(), moved: new Set<string>(), lines: 0, taken: 0, commits: 0 };
    folders.set(highest, known);
    if (today[at]![file] !== null) { known.moved.add(path); return; }
    known.files.add(path); known.lines += additions; known.taken += deletions; known.commits += 1;
  }));
  // A record that begins in the middle saw most of the lines only when they were taken out.
  if (!history.complete) for (const known of folders.values()) known.lines = Math.max(known.lines, known.taken);
  const real = [...folders].filter(([path, { files, moved, lines, commits: count }]) => files.size >= 3 && files.size > moved.size * 2 && lines >= 300 && count >= 5 && !/(?:^|\/)(?:node_modules|vendor|_vendor|dist|build|target|__pycache__|\.[^/]+)(?:\/|$)/.test(path));
  return bounds.map(({ from, to }, at) => real.filter(([, { last }]) => last >= from && (last < to || at === bounds.length - 1)).sort((a, b) => b[1].lines - a[1].lines || compareText(a[0], b[0])).map(([path, { lines }]) => ({ path, lines })));
}
