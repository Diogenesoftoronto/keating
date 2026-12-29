/** How much changed where, step by step. */
import { classifyPath } from "../classify.js";
import type { StoryFilePulse, StoryPulse } from "../story-types.js";
import type { Material } from "./changes.js";
import { DAY } from "./words.js";

/** Files that programs write say nothing about where people worked. */
const isWork = (path: string) => !/^(?:generated|vendored|lockfile|binary|asset)$/.test(classifyPath(path).category);

export function buildPulse(material: Material): StoryPulse {
  const { index, commits, read, today, placeOf, clock, to, timeOf, stepOf } = material;
  const length = stepOf(to) + 1;
  const all = new Array<number>(length).fill(0);
  const knowsFiles = commits.some(({ files }) => files?.length);
  const modules = knowsFiles ? index.modules.map(() => new Array<number>(length).fill(0)) : [];
  const files = new Map<string, { steps: Map<number, number>; recent: number; fixes: number }>();
  commits.forEach((commit, at) => {
    const time = timeOf(commit);
    const step = stepOf(time);
    all[step]! += 1;
    const touched = new Set<number>();
    const seen = new Set<string>();
    commit.files?.forEach(({ path }, file) => {
      const name = today[at]![file] ?? null;
      if (name === null && !isWork(path)) return;
      const module = placeOf(name ?? path);
      if (module !== null) touched.add(module);
      if (name === null || seen.has(name)) return;
      seen.add(name);
      const known = files.get(name) ?? { steps: new Map<number, number>(), recent: 0, fixes: 0 };
      files.set(name, known);
      known.steps.set(step, (known.steps.get(step) ?? 0) + 1);
      if (time > to - 90 * DAY) known.recent += 1;
      if (read[at]!.kind === "bug" || read[at]!.kind === "security") known.fixes += 1;
    });
    for (const module of touched) modules[module]![step]! += 1;
  });
  return {
    ...clock, all, modules,
    files: index.files.map(({ path }): StoryFilePulse | null => {
      const known = files.get(path);
      return known ? { changes: [...known.steps].sort((a, b) => a[0] - b[0]).flat(), recent: known.recent, fixes: known.fixes } : null;
    }),
  };
}
