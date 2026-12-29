/** How much changed where, step by step. */
import { classifyPath } from "../classify.js";
import type { StoryFilePulse, StoryPulse } from "../story-types.js";
import type { Material } from "./changes.js";
import { DAY, MIDWEEK } from "./words.js";

/** Files that programs write say nothing about where people worked. */
const isWork = (path: string) => !/^(?:generated|vendored|lockfile|binary|asset)$/.test(classifyPath(path).category);

/** The parts that each commit changed, by its position. */
export function partsTouched({ commits, today, placeOf }: Material): Array<ReadonlySet<number>> {
  return commits.map(({ files = [] }, at) => new Set(files.flatMap(({ path }, file) => {
    const name = today[at]![file] ?? null;
    const module = name === null && !isWork(path) ? null : placeOf(name ?? path);
    return module === null ? [] : [module];
  })));
}

export function buildPulse(material: Material): StoryPulse {
  const { index, activity, commits, read, today, clock, seam, to, timeOf, stepOf } = material;
  const length = stepOf(to) + 1;
  const all = new Array<number>(length).fill(0);
  const knowsFiles = commits.some(({ files }) => files?.length);
  const modules = knowsFiles ? index.modules.map(() => new Array<number>(length).fill(0)) : [];
  const files = new Map<string, { steps: Map<number, number>; recent: number; fixes: number }>();
  /** The first step in which it is known what a commit changed. */
  let filesFrom = length;
  commits.forEach((commit, at) => {
    const time = timeOf(commit);
    const step = stepOf(time);
    // A source that only counts leaves out merges, so they are left out of the whole record.
    if (!activity.length || commit.parents < 2) all[step]! += 1;
    if (commit.files) filesFrom = Math.min(filesFrom, step);
    const seen = new Set<string>();
    commit.files?.forEach((_, file) => {
      const name = today[at]![file] ?? null;
      if (name === null || seen.has(name)) return;
      seen.add(name);
      const known = files.get(name) ?? { steps: new Map<number, number>(), recent: 0, fixes: 0 };
      files.set(name, known);
      known.steps.set(step, (known.steps.get(step) ?? 0) + 1);
      if (time > to - 90 * DAY) known.recent += 1;
      if (read[at]!.kind === "bug" || read[at]!.kind === "security") known.fixes += 1;
    });
  });
  if (knowsFiles) partsTouched(material).forEach((touched, at) => { const step = stepOf(timeOf(commits[at]!)); for (const module of touched) modules[module]![step]! += 1; });
  /* The time that nobody read commit by commit. */
  const counted = new Array<number>(length).fill(0);
  for (const { weeks } of activity) for (const [start, count] of weeks) { const step = stepOf(Date.parse(start) + MIDWEEK); if (step < length && count > 0) counted[step]! += Math.floor(count); }
  for (let step = 0; step <= stepOf(seam) && step < length; step += 1) all[step] = Math.max(all[step]!, counted[step]!);
  return {
    ...clock, all, modules,
    ...(knowsFiles && all.slice(0, filesFrom).some(Boolean) ? { filesFrom } : {}),
    files: index.files.map(({ path }): StoryFilePulse | null => {
      const known = files.get(path);
      return known ? { changes: [...known.steps].sort((a, b) => a[0] - b[0]).flat(), recent: known.recent, fixes: known.fixes } : null;
    }),
  };
}
