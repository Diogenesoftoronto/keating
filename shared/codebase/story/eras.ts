/** Stretches of time in which the work had one character. */
import { compareText } from "../hash.js";
import { sentenceList } from "../modules.js";
import { stepStart } from "../story-time.js";
import type { StoryEra, StoryMoment, StoryPulse, StoryReasonKind } from "../story-types.js";
import type { ModuleInfo } from "../types.js";
import { classifyPath } from "../classify.js";
import { DAY, mostCommon, type Change, type Material } from "./changes.js";
import type { Someone } from "./people.js";
import { counted } from "./reasons.js";
import type { ReleaseRecord } from "./releases.js";

/** One stretch, by steps of the record, end exclusive. */
export interface Stretch {
  from: number;
  to: number;
}

const KINDS: readonly StoryReasonKind[] = ["bug", "need", "speed", "security", "design", "simplify", "upkeep", "docs", "undo"];

/**
 * Cut a record where the character of the work changes: which modules it was
 * in, what it was for and how much of it there was. The cuts are the ones that
 * leave every stretch as much of one piece as possible.
 */
export function findStretches({ changes, index, stepOf, to }: Material, pulse: StoryPulse): Stretch[] {
  const steps = pulse.all.length;
  const total = pulse.all.reduce((sum, count) => sum + count, 0);
  const active = pulse.all.filter(Boolean).length;
  const most = active < 4 || total < 25 ? 1 : active < 10 || total < 90 ? 2 : Math.min(7, 3 + Math.floor(Math.log2(Math.min(steps, active * 1.5) / 10)) + (total > 1500 ? 1 : 0));
  if (most === 1 || steps < 4) return [{ from: 0, to: steps }];

  const modules = index.modules.length;
  const width = modules + KINDS.length;
  /** Running sums of what each step held, so that any stretch can be weighed at once. */
  const sums: Float64Array[] = [new Float64Array(width + 1)];
  const rows = Array.from({ length: steps }, () => new Float64Array(width + 1));
  for (const change of changes) {
    const row = rows[Math.min(steps - 1, stepOf(change.time))]!;
    const lines = [...change.modules.values()].reduce((sum, { files }) => sum + files, 0);
    // A change that touches everything says little about any one part.
    for (const [module, { files }] of change.modules) row[module]! += Math.sqrt(files / lines);
    if (change.kind) row[modules + KINDS.indexOf(change.kind)]! += 0.35;
  }
  for (let step = 0; step < steps; step += 1) {
    const sum = Float64Array.from(sums[step]!);
    for (let at = 0; at < width; at += 1) sum[at]! += rows[step]![at]!;
    sum[width]! += pulse.all[step]!;
    sums.push(sum);
  }
  /** How badly one description fits every step of a stretch: less is better. */
  const misfit = (from: number, upTo: number): number => {
    const [first, last] = [sums[from]!, sums[upTo]!];
    let cost = 0;
    for (const [start, end] of [[0, modules], [modules, width]] as const) {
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
      const cost = before + misfit(cut, end);
      if (cost < row[end]!.cost) row[end] = { cost, cut };
    }
    best.push(row);
  }
  /** As few stretches as explain most of what the largest number of them would. */
  const least = most > 2 ? 3 : 1;
  const gain = best[1]![steps]!.cost - best[most]![steps]!.cost;
  let count = most;
  for (let fewer = least; fewer < most; fewer += 1) if (best[1]![steps]!.cost - best[fewer]![steps]!.cost >= gain * 0.82) { count = fewer; break; }
  if (most === 2 && gain < total * 0.08) count = 1;
  const found: Stretch[] = [];
  for (let end = steps, left = count; left > 0; left -= 1) { const { cut } = best[left]![end]!; found.unshift({ from: cut, to: end }); end = cut; }
  return found;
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

/** What each kind of work is called in a title, and what such a change did. */
const WORK: Readonly<Record<StoryReasonKind, { title: string; did: string }>> = {
  need: { title: "Building", did: "added something new" }, bug: { title: "Mending", did: "mended something" }, design: { title: "Reshaping", did: "changed how parts fit together" },
  simplify: { title: "Tidying", did: "simplified or removed something" }, upkeep: { title: "Upkeep of", did: "kept tools, tests and packages in order" }, docs: { title: "Explaining", did: "explained something" },
  speed: { title: "Speeding up", did: "made something faster" }, security: { title: "Securing", did: "made something safer" }, undo: { title: "Rethinking", did: "took something back" },
};

/** Say of each stretch what the work was about, from what was changed and what the changes were called. */
export function nameEras(material: Material, pulse: StoryPulse, stretches: readonly Stretch[], moments: readonly StoryMoment[], releases: readonly ReleaseRecord[]): NamedEras {
  const { changes, index, history } = material;
  const bounds = boundsOf(material, stretches);
  const named = new Set<Someone>();
  const inside = bounds.map(({ from, to }, at) => changes.filter(({ time }) => time >= from && (time < to || at === bounds.length - 1)));
  const topic = topicWords(material);
  const everywhere = weigh(changes, index.modules, topic.of);
  const starts = pulse.modules.map((steps) => steps.findIndex((count) => count > 0));
  const born = bornIn(material, bounds);
  const gone = goneIn(material, bounds);
  const taken = new Set<string>();
  const eras = bounds.map(({ from, to }, at): StoryEra => {
    const own = inside[at]!;
    const here = weigh(own, index.modules, topic.of);
    const commits = pulse.all.slice(stretches[at]!.from, stretches[at]!.to).reduce((sum, count) => sum + count, 0);
    const path = (module: number) => index.modules[module]!.path;
    const byWork = [...here.modules].filter(([module]) => path(module) !== ".").sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const busiest = byWork.filter(([, share]) => share >= Math.max(0.05, (byWork[0]?.[1] ?? 0) * 0.3)).slice(0, 4).map(([module]) => module);
    // The parts that had more than their usual share of the work say what was special about this time.
    const special = byWork.filter(([module, share]) => share >= 0.08 && index.modules[module]!.kind !== "test").map(([module, share]) => ({ module, worth: share * Math.log(1.6 * share / (everywhere.modules.get(module) || 1e-9)) })).filter(({ worth }) => worth > 0.02).sort((a, b) => b.worth - a.worth || a.module - b.module).map(({ module }) => module);
    const appeared = starts.length ? [...new Set([...index.modules.keys()].filter((module) => path(module) !== "." && starts[module]! >= stretches[at]!.from && starts[module]! < stretches[at]!.to))].sort((a, b) => (here.modules.get(b) ?? 0) - (here.modules.get(a) ?? 0) || a - b).slice(0, 8).map(path) : [];
    const newcomers = born[at]!.slice(0, 8);
    for (const one of newcomers) named.add(one);
    const kinds = [...here.kinds].sort((a, b) => b[1] - a[1] || KINDS.indexOf(a[0]) - KINDS.indexOf(b[0]));
    const lead = kinds.filter(([, share]) => share >= 0.12).map(([kind, share]) => ({ kind, worth: share * Math.log(1.9 * share / (everywhere.kinds.get(kind) || 1e-9)) })).sort((a, b) => b.worth - a.worth)[0]?.kind ?? null;
    const topics = [...here.words].flatMap(([word, count]) => {
      const share = count / Math.max(1, own.length);
      const usual = (everywhere.words.get(word) ?? 0) / Math.max(1, changes.length);
      return count >= Math.max(3, own.length * 0.012) && share > usual * 1.35 ? [{ word, worth: count * Math.log(share / usual) }] : [];
    }).sort((a, b) => b.worth - a.worth || compareText(a.word, b.word)).slice(0, 5).map(({ word }) => topic.shown(word, own));
    const versions = releases.filter(({ time }) => time >= from && (time < to || at === bounds.length - 1));
    // Documents and examples name a time only when hardly any code was worked on.
    const telling = (special.length ? special : busiest).filter((module) => index.modules[module]!.kind === "source");
    const title = titleOf(at, telling.length ? telling : byWork.filter(([module, share]) => share >= 0.12 && index.modules[module]!.kind === "source").slice(0, 2).map(([module]) => module), topics, lead, index.modules, taken, bounds.length, history.complete, versions);
    taken.add(title);
    return {
      id: `era-${at + 1}`, from: new Date(from).toISOString(), to: new Date(to).toISOString(), title,
      summary: summaryOf({ commits, from, to, own, kinds, busiest: byWork.slice(0, 3), modules: index.modules, appeared, gone: gone[at]!, versions }),
      busiest: busiest.map(path), appeared, removed: gone[at]!.slice(0, 8), joined: newcomers.map(({ id }) => id),
      moments: moments.filter(({ date }) => { const time = Date.parse(date); return time >= from && (time < to || at === bounds.length - 1); }).map(({ id }) => id),
    };
  });
  return { eras, people: named };
}

interface Weights {
  /** Share of the changes that touched each module. */
  modules: Map<number, number>;
  /** Share of the changes of each kind, among those whose kind is known. */
  kinds: Map<StoryReasonKind, number>;
  /** How many changes name each word. */
  words: Map<string, number>;
}

function weigh(changes: readonly Change[], modules: readonly ModuleInfo[], wordsOf: (change: Change) => ReadonlySet<string>): Weights {
  const weights: Weights = { modules: new Map(), kinds: new Map(), words: new Map() };
  const add = <T>(map: Map<T, number>, key: T, by: number) => map.set(key, (map.get(key) ?? 0) + by);
  const known = changes.filter(({ kind }) => kind !== null).length || 1;
  const reaching = changes.filter(({ modules: touched }) => touched.size).length || 1;
  for (const change of changes) {
    for (const module of change.modules.keys()) if (module < modules.length) add(weights.modules, module, 1 / reaching);
    if (change.kind) add(weights.kinds, change.kind, 1 / known);
    if (!change.isRoutine) for (const word of wordsOf(change)) add(weights.words, word, 1);
  }
  return weights;
}

/** Words of titles that say how a change was made and not what it was about. */
const PLAIN = new Set(("a about above add added adding adds after again all allow allows also always an and any api app are args argument arguments as at available avoid back base based basic be because been before being better between big bit both branch bug bugs build but by call called calls can cannot case cases change changed changes check class clean cleanup clear close closes code comment comments commit common complete core correct correctly could create created current data date deal debug default delete dev different disable do doc docs documentation does doing done don dont down drop each early easier easy edit else empty enable end ensure entry error errors even every everything example examples existing explicit extra fail failing feature few field file files final find first fix fixed fixes fixing flag flags follow for format found from full function functions further general get gets github give given go good group had handle handling has have help here hidden how however i if ignore implement implementation import important improve improved improvements in include included index info information init initial inside instead into invalid is issue issues it item items its just keep key keys kind know last latest left less let level lib library like line lines link links list little load local log long look lot made main make makes making many master may merge message messages method methods minor misc missing mode module modules more most move moved much multiple must my name named names need needed needs new next no non not note nothing now number object of off old on once one only open option optional options or order other our out output over own package packages page param parameter parameters part pass path paths place plus point possible pr previous print process project proper properly property public pull put python quick rather re readme really reason refactor reference regression related release remove removed removes rename renamed request require required requires result return returns revert rewrite right root rule run running same save second section see set sets setting settings setup several shared should show simple simplify since single size small so some something source space specific split standard start state static still stop string structure stuff style such support supported supports sure switch system take tag temp test tested testing tests than that the their them then there these they thing things this those through time tiny title to todo too top two type types typo typos under unit unneeded unnecessary unused up update updated updates updating upgrade usage use used useful user users uses using v valid value values various version versions very via view want warning was way we well were what when where which while who whole why will with without work working works would wrong yet you your bump pre finding findings creating review reviews reviewed dependabot dependency dependencies lint linter linting travis workflow badge badges dir design read reading write writing written say says saying start started keep keeps kept pin pinned dep deps wip step steps stage prepare prepared receipt receipts commit commits meta core author authors license copyright news blog site sites website web".split(" ")));

/** What the changes were about in the words of their titles, held to words that also name something in the code: a file, a part, a symbol or a package. */
function topicWords({ index, changes }: Material): { of: (change: Change) => ReadonlySet<string>; shown: (word: string, among: readonly Change[]) => string } {
  const cut = (text: string) => text.replace(/([a-z\d])([A-Z])/g, "$1 $2").match(/[A-Za-z][A-Za-z\d]{2,}/g) ?? [];
  const split = (text: string) => cut(text).map((word) => word.toLowerCase());
  const uses = new Map<string, number>();
  const vote = (text: string) => { for (const word of new Set(split(text))) uses.set(word, (uses.get(word) ?? 0) + 1); };
  for (const { path, symbols } of index.files) { vote(path.slice(path.lastIndexOf("/") + 1).replace(/\.\w+$/, "")); for (const { name, kind } of symbols) if (kind !== "variable") vote(name); }
  for (const { path } of index.modules) for (const part of path.split("/")) vote(part);
  for (const { name } of index.dependencies) vote(name);
  const own = new Set(split(index.repo.name));
  const single = (word: string) => word.length > 4 && word.endsWith("s") && !/(?:ss|us|is)$/.test(word) ? (uses.has(word.slice(0, -1)) ? word.slice(0, -1) : word) : word;
  const known = new Map(changes.map((change) => [change, new Set(split(change.title.replace(/\b[\w-]+\.\w{1,5}\b/g, " ")).map(single).filter((word) => !PLAIN.has(word) && !own.has(word) && uses.has(word)))]));
  return {
    of: (change) => known.get(change)!,
    // As people mostly write it, "JSON" or "hyperlinks", with a capital only when it has one inside a title.
    shown: (word, among) => mostCommon(among.flatMap((change) => cut(change.title).flatMap((one, at) => single(one.toLowerCase()) === word ? [at === 0 && /^[A-Z][a-z]+$/.test(one) ? one.toLowerCase() : one] : []))) ?? word,
  };
}

function titleOf(at: number, parts: readonly number[], topics: readonly string[], lead: StoryReasonKind | null, modules: readonly ModuleInfo[], taken: ReadonlySet<string>, eras: number, isComplete: boolean, versions: readonly ReleaseRecord[]): string {
  const names = [...new Set(parts.slice(0, 3).map((module) => shownName(modules[module]!, modules)))];
  const said = names.join(" ").toLowerCase();
  const about = topics.filter((word) => !said.includes(word)).slice(0, 3);
  const isStart = at === 0 && isComplete;
  const verb = isStart ? "The beginnings of" : lead ? WORK[lead].title : "Work on";
  if (!names.length && isStart && about.length) return `The beginnings: ${sentenceList(about)}`;
  const choices = [
    ...(names.length ? [[names.slice(0, 2), about], [names.slice(0, 1), about], [names.slice(0, 1), about.slice(0, 2)], [names.slice(0, 2), []], [names.slice(0, 1), []]] as const : []),
    ...(about.length ? [[about, []], [about.slice(0, 2), []]] as const : []),
  ].filter(([one]) => one.length).map(([one, two]) => `${verb} ${sentenceList([...one])}${two.length ? `: ${sentenceList([...two])}` : ""}`);
  const fitting = choices.find((title) => title.length <= 60 && !taken.has(title));
  if (fitting) return fitting;
  const [first, last] = [versions[0]?.label, versions.at(-1)?.label];
  return first && last ? (first === last ? `Version ${first}` : `Versions ${first} to ${last}`) : eras === 1 ? "The whole record so far" : at === 0 ? "The beginnings" : "Smaller changes all over";
}

/** The name of a part as people would say it, with the folder above it when another part has the same one. */
function shownName(module: ModuleInfo, modules: readonly ModuleInfo[]): string {
  if (module.path === ".") return "the top level";
  const short = module.path.split("/").at(-1)!;
  return modules.some((other) => other !== module && other.path.split("/").at(-1) === short) ? module.path.split("/").slice(-2).join("/") : short;
}

const TENTHS = ["", "one in ten", "two in ten", "three in ten", "four in ten", "half", "six in ten", "seven in ten", "eight in ten", "nine in ten", "nearly all"];
/** A share in words that can be checked against a chart. */
export const shareInWords = (share: number) => share >= 0.96 ? "nearly all" : share < 0.075 ? "a few" : TENTHS[Math.max(1, Math.min(10, Math.round(share * 10)))]!;
const upper = (text: string) => text[0]!.toUpperCase() + text.slice(1);
const tick = (path: string) => path === "." ? "the top level" : `\`${path.replaceAll("`", "'")}\``;

function summaryOf({ commits, from, to, own, kinds, busiest, modules, appeared, gone, versions }: {
  commits: number; from: number; to: number; own: readonly Change[]; kinds: ReadonlyArray<readonly [StoryReasonKind, number]>; busiest: ReadonlyArray<readonly [number, number]>; modules: readonly ModuleInfo[];
  appeared: readonly string[]; gone: readonly string[]; versions: readonly ReleaseRecord[];
}): string {
  const sentences: string[] = [];
  const parts = busiest.filter(([, share]) => share >= 0.075);
  const lead = `${upper(counted(commits, "commit"))} in ${span(to - from)}`;
  if (parts.length) {
    const [[first, share], ...rest] = parts as [readonly [number, number], ...Array<readonly [number, number]>];
    sentences.push(`${lead}: ${shareInWords(share)} of the changes touched ${tick(modules[first]!.path)}${rest.length ? `, ${sentenceList(rest.map(([module, part]) => `${shareInWords(part)} ${tick(modules[module]!.path)}`))}` : ""}.`);
  } else sentences.push(`${lead}.`);
  // Only what the titles say; many of them do not say what they were for.
  const told = own.filter(({ kind }) => kind !== null).length;
  const aims = kinds.filter(([, share]) => share >= 0.15).slice(0, 2);
  if (told >= 5 && aims.length) sentences.push(`Where a title says what the change was for, ${sentenceList(aims.map(([kind, share]) => `${shareInWords(share)} ${WORK[kind].did}`))}.`);
  if (appeared.length) sentences.push(`New here: ${sentenceList(appeared.slice(0, 3).map(tick))}${appeared.length > 3 ? ` and ${counted(appeared.length - 3, "more part")}` : ""}.`.replace(/ and (\S+) and /, ", $1 and "));
  if (gone.length) sentences.push(`${upper(sentenceList(gone.slice(0, 3).map(tick)))} went away.`);
  const [first, last] = [versions[0]?.label, versions.at(-1)?.label];
  if (first && last) sentences.push(first === last ? `Version ${first} came out.` : `Versions ${first} to ${last} came out.`);
  return sentences.join(" ");
}

function span(length: number): string {
  const days = Math.max(1, Math.round(length / DAY));
  if (days < 14) return counted(days, "day");
  if (days < 75) return counted(Math.round(days / 7), "week");
  if (days < 700) return counted(Math.round(days / 30.4), "month");
  const years = days / 365.25;
  return Math.abs(years - Math.round(years)) < 0.17 ? counted(Math.round(years), "year") : `${counted(Math.floor(years), "year")} and ${counted(Math.max(1, Math.min(11, Math.round((years % 1) * 12))), "month")}`;
}

/** Who did their first work here in each stretch: those who stayed longest, in the order they came. */
function bornIn({ changes, history, commits, people }: Material, bounds: ReadonlyArray<{ from: number; to: number }>): Someone[][] {
  const makers = new Set<Someone>();
  for (const change of changes) for (const maker of change.makers) if (maker.kind === "person") makers.add(maker);
  for (const { author, handle } of commits) { const one = people.find(author, handle); if (one?.kind === "person") makers.add(one); }
  return bounds.map(({ from, to }, at) => {
    // In a record that begins in the middle, the first ones seen are not the first who came.
    if (at === 0 && !history.complete) return [];
    const came = [...makers].filter(({ first }) => first >= from && (first < to || at === bounds.length - 1));
    return came.sort((a, b) => (b.latest - b.first) - (a.latest - a.first) || compareText(a.id, b.id)).slice(0, 8).filter(({ first, latest }, position) => position < 3 || latest - first > 60 * DAY).sort((a, b) => a.first - b.first || compareText(a.id, b.id));
  });
}

/** Folders of code whose last files were deleted in each stretch, the largest first. One that was only moved is still here. */
function goneIn({ commits, today, index, timeOf }: Material, bounds: ReadonlyArray<{ from: number; to: number }>): string[][] {
  const above = (path: string) => path.split("/").map((_, at, parts) => parts.slice(0, at).join("/"));
  const alive = new Set([...index.files.map(({ path }) => path), ...index.skipped.flatMap(({ paths }) => paths)].flatMap(above));
  const folders = new Map<string, { last: number; files: Set<string>; moved: Set<string>; lines: number; commits: number }>();
  commits.forEach((commit, at) => commit.files?.forEach(({ path, additions }, file) => {
    const directory = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    if (!directory || alive.has(directory) || classifyPath(path).category !== "source") return;
    const known = folders.get(directory) ?? { last: timeOf(commit), files: new Set<string>(), moved: new Set<string>(), lines: 0, commits: 0 };
    folders.set(directory, known);
    if (today[at]![file] !== null) { known.moved.add(path); return; }
    known.files.add(path); known.lines += additions; known.commits += 1;
  }));
  const real = [...folders].filter(([path, { files, moved, lines, commits: count }]) => files.size >= 3 && files.size > moved.size * 2 && lines >= 300 && count >= 5 && !/(?:^|\/)(?:node_modules|vendor|_vendor|dist|build|target|__pycache__|\.[^/]+)(?:\/|$)/.test(path));
  return bounds.map(({ from, to }, at) => real.filter(([, { last }]) => last >= from && (last < to || at === bounds.length - 1))
    // A folder inside another one that went at the same time is part of it.
    .filter(([path], _, all) => !all.some(([other]) => path.startsWith(`${other}/`)))
    .sort((a, b) => b[1].lines - a[1].lines || compareText(a[0], b[0])).map(([path]) => path));
}
