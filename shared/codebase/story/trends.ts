/**
 * Which parts of the code are moving and which have come to rest. Every number
 * in a sentence is one that the chart beside it shows: the changes of a part,
 * step by step.
 */
import { compareText } from "../hash.js";
import { sentenceList } from "../modules.js";
import { stepStart } from "../story-time.js";
import type { StoryDirection, StoryPulse, StoryReasonKind, StoryTrend } from "../story-types.js";
import type { ModuleInfo } from "../types.js";
import type { Change, Material } from "./changes.js";
import { startsOf } from "./eras.js";
import { partsTouched } from "./pulse.js";
import { DAY, dayOf, inWords, monthOf, tick, times, upper } from "./words.js";

/** What is said of one part, before the most telling of all of them are chosen. */
interface Found {
  module: number;
  trend: StoryTrend;
  text: string;
  worth: number;
}

/** At most this many of each kind, so that the list says something different with every line. */
const MOST: Readonly<Record<StoryTrend, number>> = { busy: 3, new: 2, mending: 2, settling: 2, settled: 3 };
/** The order they are told in. */
const ORDER: readonly StoryTrend[] = ["busy", "new", "mending", "settling", "settled"];
const MOST_PARTS = 9;

/** A repository without a change for this long is not on its way anywhere. */
const ASLEEP = 120 * DAY;

/** What most changes of a time were for, to follow "mostly". */
const MOSTLY: Readonly<Partial<Record<StoryReasonKind, string>>> = {
  need: "to add something new", bug: "to mend something", design: "to change how its parts fit together", simplify: "to simplify or remove something",
  upkeep: "for tools, tests and packages", docs: "to explain something", speed: "to make it faster", security: "to make it safer",
};

const sum = (counts: readonly number[], from = 0, to = counts.length) => { let all = 0; for (let at = Math.max(0, from); at < Math.min(to, counts.length); at += 1) all += counts[at]!; return all; };

/** One commit as a part saw it. */
interface Touch {
  step: number;
  time: number;
  kind: StoryReasonKind | null;
  /** It came by this part on its way: an upkeep commit, or one that changed most parts at once. */
  isPassing: boolean;
}

export function readTrends(material: Material, pulse: StoryPulse): StoryDirection["parts"] {
  const { clock, history, index, from, to } = material;
  const steps = pulse.all.length;
  if (!pulse.modules.length || steps < 2) return [];
  const isMonthly = clock.step === "month";
  /** The first step in which it is known what a commit changed. */
  const known = pulse.filesFrom ?? 0;
  const life = to - from;
  const now = Math.max(to, Date.parse(history.readAt) || to);
  const isAsleep = now - to > ASLEEP;
  /** A step as the beginning of a time: "October 2026", or the first day of a week. */
  const since = (step: number) => isMonthly ? monthOf(stepStart(clock, step)) : dayOf(stepStart(clock, step));
  /** When something happened, as exactly as is kept: its month, or its own day. The first day of its week may lie before it. */
  const on = (time: number) => isMonthly ? monthOf(time) : dayOf(time);
  const starts = startsOf(material, pulse);

  const hasCode = index.modules.some(({ kind }) => kind === "source");
  const isPart = ({ kind }: ModuleInfo) => kind === "source" || !hasCode;
  const touches = touchesOf(material, index.modules.filter(isPart).length);
  const size = index.modules.filter(isPart).reduce((all, { lines }) => all + lines, 0) || 1;
  /** Large enough that what happens to it says something about the whole. */
  const isLarge = ({ lines }: ModuleInfo) => lines >= size * 0.015;
  const parts = index.modules.flatMap((module, at) => isPart(module) && sum(pulse.modules[at]!) > 0 ? [at] : []);
  /** The three latest months, or as many weeks. */
  const lately = Math.max(known, steps - (isMonthly ? 3 : 13));
  const busiest = Math.max(1, ...parts.map((module) => sum(pulse.modules[module]!, lately)));
  const found: Found[] = [];
  const say = (module: number, trend: StoryTrend, worth: number, text: string) => found.push({ module, trend, worth, text });

  for (const module of parts) {
    const counts = pulse.modules[module]!;
    const own = touches[module]!;
    const recent = sum(counts, lately);
    const last = own.reduce((late, { time }) => Math.max(late, time), -Infinity);
    const first = counts.findIndex(Boolean);

    /* New: it came late in the life of the project, and not long ago. */
    const born = starts[module]!;
    const youth = Math.min(365 * DAY, Math.max(60 * DAY, life * 0.15));
    const total = sum(counts);
    const isNew = !isAsleep && born >= known && stepStart(clock, born) - from > life * 0.2 && now - stepStart(clock, born) < youth && total >= 3;
    if (isNew) {
      say(module, "new", Math.min(3, total / 8) + Math.min(1, index.modules[module]!.lines / size * 5), `It arrived in ${isMonthly ? "" : "the week of "}${since(born)}, and ${inWords(total)} commits have changed it so far.`);
    }

    /* Busy: people change it more than most parts, or much more than they used to. Of a new part that goes without saying. */
    const worked = own.filter(({ step, isPassing }) => step >= lately && !isPassing);
    const usual = first < lately ? sum(counts, known, lately) / (lately - Math.max(first, known)) : 0;
    const isFaster = lately - Math.max(first, known) >= 6 && sum(counts, known, lately) >= 6 && recent / (steps - lately) >= usual * 2;
    if (!isAsleep && !isNew && worked.length >= 5 && worked.length >= recent / 2 && (recent >= busiest * 0.4 || (isFaster && recent >= 8))) {
      const aim = (Object.keys(MOSTLY) as StoryReasonKind[]).find((kind) => worked.filter((one) => one.kind === kind).length > recent / 2);
      const isMost = recent === busiest && parts.length > 1;
      say(module, "busy", recent / busiest * 3 + (isFaster ? 0.5 : 0), `${isMost ? `It changes more than any other part of the code: ${times(recent)}` : `It has changed ${times(recent)}`} since ${since(lately)}${isFaster ? ", more than twice as often as before" : ""}${aim ? `, mostly ${MOSTLY[aim]}` : ""}.`);
    }

    /* Being mended: most of a year's changes put something right, and that is still going on. */
    const year = Math.max(known, steps - (isMonthly ? 12 : 52));
    const yearly = own.filter(({ step }) => step >= year);
    const told = yearly.filter(({ kind }) => kind !== null).length;
    const mended = yearly.filter(({ kind }) => kind === "bug" || kind === "security").length;
    if (!isAsleep && worked.length >= 2 && mended >= 6 && mended >= told * 0.5 && told >= yearly.length * 0.5) {
      const isAll = told === yearly.length;
      say(module, "mending", 1 + mended / told + Math.min(1, mended / 20), `${isAll ? upper(inWords(mended)) : `At least ${inWords(mended)}`} of its ${inWords(yearly.length)} changes since ${since(year)} mended something.`);
    }

    /* Settling: it was busy, and has gone quiet. */
    const calm = Math.max(known + 1, steps - (isMonthly ? Math.min(18, Math.max(6, Math.round(steps * 0.12))) : Math.max(8, Math.round(steps * 0.15))));
    const before = sum(counts, known, calm);
    const after = sum(counts, calm);
    const quiet = steps - calm + (isAsleep ? (now - to) / ((isMonthly ? 30.4 : 7) * DAY) : 0);
    if (isLarge(index.modules[module]!) && first < calm && before >= 12 && after / quiet <= before / (calm - Math.max(first, known)) * 0.2) {
      const best = isMonthly ? bestYear(counts, clock, known, calm) : null;
      const isLongAgo = best !== null && best.year < new Date(stepStart(clock, calm)).getUTCFullYear();
      const was = isLongAgo ? `It changed ${times(best.count)} in ${best.year}` : `It changed ${times(before)} ${known ? `from ${since(known)} ` : ""}before ${since(calm)}`;
      say(module, "settling", 1 + Math.min(1.5, before / 60), after ? `${was}, and only ${times(after)} since${isLongAgo ? ` ${since(calm)}` : ""}.` : `${was}, and has not changed since ${on(last)}.`);
    }

    /* Settled: others lean on it, and nothing had to be changed for a long time. */
    const { weight, words } = leaningOn(index.modules, module, isPart);
    const rest = Math.min(365 * DAY, Math.max(180 * DAY, life * 0.15));
    const real = own.reduce((last, { time, isPassing }) => isPassing ? last : Math.max(last, time), -Infinity);
    if (weight >= 3 && isLarge(index.modules[module]!) && real > -Infinity && now - real > rest) {
      say(module, "settled", 1.2 + Math.min(1.5, Math.log2(1 + weight) / 4) + Math.min(0.5, (now - real) / (1500 * DAY)), `${words} on it, and ${on(last) === on(real) ? `it has not changed since ${on(real)}` : `since ${on(real)} only upkeep and changes made everywhere at once have touched it`}.`);
    }
  }

  /* A part of which nobody read a change can still be known to have rested, when the record reaches far enough back. */
  if (known && now - stepStart(clock, known) > 180 * DAY) for (const [module, info] of index.modules.entries()) {
    const { weight, words } = leaningOn(index.modules, module, isPart);
    if (isPart(info) && isLarge(info) && !parts.includes(module) && weight >= 3) say(module, "settled", 1.2 + Math.min(1.5, Math.log2(1 + weight) / 4), `${words} on it, and none of the commits since ${since(known)} changed it.`);
  }

  found.sort((a, b) => b.worth - a.worth || a.module - b.module);
  const chosen: Found[] = [];
  for (const one of found) if (chosen.length < MOST_PARTS && !chosen.some(({ module }) => module === one.module) && chosen.filter(({ trend }) => trend === one.trend).length < MOST[one.trend]) chosen.push(one);
  return chosen.sort((a, b) => ORDER.indexOf(a.trend) - ORDER.indexOf(b.trend) || b.worth - a.worth || a.module - b.module).map(({ module, trend, text }) => ({ module: index.modules[module]!.path, trend, text }));
}

/** The commits that changed each part. */
function touchesOf(material: Material, parts: number): Touch[][] {
  const { changes, commits, index, read, stepOf, timeOf } = material;
  /** What each commit was for: what its pull request was for, when it came with one. */
  const whole = new Map<string, Change>();
  for (const change of changes) for (const { commit } of change.messages) whole.set(commit.sha, change);
  const found = index.modules.map((): Touch[] => []);
  partsTouched(material).forEach((modules, at) => {
    const commit = commits[at]!;
    const { kind, isRoutine } = read[at]!;
    const own = whole.get(commit.sha);
    const isPassing = isRoutine || (own?.isRoutine ?? false) || own?.kind === "upkeep" || modules.size >= Math.max(5, parts * 0.6) || (own?.makers.length ?? 0) > 0 && own!.makers.every((maker) => maker.kind === "bot");
    for (const module of modules) found[module]!.push({ step: stepOf(timeOf(commit)), time: timeOf(commit), kind: own?.kind ?? kind, isPassing });
  });
  return found;
}

/** Who leans on a part, and how firmly: "`src/cli` and `src/web` both lean", "Six parts lean". */
function leaningOn(modules: readonly ModuleInfo[], module: number, isPart: (other: ModuleInfo) => boolean): { weight: number; words: string } {
  const others = modules.flatMap((other, at) => { const edge = at === module || !isPart(other) ? undefined : other.dependsOn.find(({ to }) => to === module); return edge ? [{ path: other.path, edges: edge.edges }] : []; })
    .sort((a, b) => b.edges - a.edges || compareText(a.path, b.path));
  return {
    weight: others.reduce((all, { edges }) => all + edges, 0),
    words: others.length > 2 ? `${upper(inWords(others.length))} parts lean` : `${upper(sentenceList(others.map(({ path }) => tick(path))))} ${others.length === 1 ? "leans" : "both lean"}`,
  };
}

/** The calendar year with the most changes, among the whole years that were read. */
function bestYear(counts: readonly number[], clock: Material["clock"], from: number, to: number): { year: number; count: number } | null {
  const years = new Map<number, number>();
  for (let step = from; step < to; step += 1) if (counts[step]) { const year = new Date(stepStart(clock, step)).getUTCFullYear(); years.set(year, (years.get(year) ?? 0) + counts[step]!); }
  const best = [...years].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  return best ? { year: best[0], count: best[1] } : null;
}
