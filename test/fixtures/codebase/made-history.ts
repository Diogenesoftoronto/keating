/** A made-up history that the test servers of several forges answer from: which commit was made on which, and what every file held after it. */
import fc from "fast-check";

export interface MadeCommit {
  sha: string;
  /** Counted from 1, the oldest. */
  number: number;
  parents: string[];
  message: string;
  date: string;
  /** Every file as it left them, by path. */
  files: ReadonlyMap<string, string>;
}

export interface Step {
  message?: string;
  /** Numbers of the commits it was made on: the one before it when left out, and two for a merge, which brings what the second has changed. */
  on?: readonly number[];
  /** What it wrote, by path. Null takes a file away. */
  write?: Readonly<Record<string, string | null>>;
  move?: readonly [from: string, to: string];
}

export const idOf = (number: number) => number.toString(16).padStart(8, "0").repeat(5);
/** A commit for every hour of 2026. */
export const hourOf = (number: number) => new Date(Date.UTC(2026, 0, 1, number)).toISOString().replace(".000Z", "Z");

export type MadeHistory = ReturnType<typeof madeHistory>;

export function madeHistory(steps: readonly Step[]) {
  const commits = new Map<string, MadeCommit>();
  const before = (sha: string) => commits.get(commits.get(sha)!.parents[0] ?? "");
  /** Everything up to a commit, newest first. */
  const log = (from: string): MadeCommit[] => {
    const found = new Set<string>();
    for (const stack = [from]; stack.length;) { const at = stack.pop()!; if (!found.has(at)) { found.add(at); stack.push(...commits.get(at)?.parents ?? []); } }
    return [...found].flatMap((sha) => commits.get(sha) ?? []).sort((a, b) => b.number - a.number);
  };
  /** Whether a commit left a file otherwise than its first parent did, which is how both forges look at merges. */
  const isChange = ({ sha, files }: MadeCommit, path: string) => files.get(path) !== before(sha)?.files.get(path);

  for (const [at, { on, write = {}, move, message }] of steps.entries()) {
    const number = at + 1;
    const parents = (on ?? (number > 1 ? [number - 1] : [])).map(idOf);
    const [main, side] = parents.map((sha) => commits.get(sha)!);
    const files = new Map(main?.files);
    const put = (path: string, text: string | null | undefined) => { if (typeof text === "string") files.set(path, text); else files.delete(path); };
    if (main && side) {
      const known = new Set(log(main.sha));
      for (const one of log(side.sha)) if (!known.has(one)) for (const path of new Set([...one.files.keys(), ...before(one.sha)?.files.keys() ?? []])) if (isChange(one, path)) put(path, side.files.get(path));
    }
    if (move) { put(move[1], files.get(move[0])); put(move[0], null); }
    for (const [path, text] of Object.entries(write)) put(path, text);
    commits.set(idOf(number), { sha: idOf(number), number, parents, message: message ?? `Change number ${number}`, date: hourOf(number), files });
  }
  return {
    log,
    at: (sha: string) => commits.get(sha),
    text: (path: string, sha: string) => commits.get(sha)?.files.get(path),
    /** The commits up to `from` that changed a file, newest first. */
    changes: (path: string, from: string) => log(from).filter((commit) => isChange(commit, path)),
    /** Everything that two commits hold differently, by path: what a file was called before, or null for a new one. */
    renames(from: string, to: string): Map<string, string | null> {
      const [old, now] = [from, to].map((sha) => commits.get(sha)!.files);
      const gone = [...old!].filter(([path]) => !now!.has(path));
      return new Map([...now!].filter(([path, text]) => old!.get(path) !== text).map(([path, text]) => [path, old!.has(path) ? path : gone.find(([, was]) => was === text)?.[0] ?? null]));
    },
  };
}

/** Histories of one file among others, with branches that were merged back. The file is never taken away, and no two commits leave it alike. */
export const histories = (most: number) => fc.array(fc.record({ touches: fc.boolean(), side: fc.nat(6) }), { minLength: 1, maxLength: most }).map((plan) => {
  const steps: Step[] = [];
  /** The latest commit of the main line, and that of a branch that is still open. */
  let [main, branch, left] = [0, 0, 0];
  for (const { touches, side } of plan) {
    const number = steps.length + 1;
    const write = { [touches ? "a.ts" : "other.ts"]: `text ${number}` };
    if (branch && !left) { steps.push({ on: [main, branch] }); [main, branch] = [number, 0]; continue; }
    if (branch && number % 2) { steps.push({ on: [branch], write }); branch = number; left -= 1; continue; }
    if (!branch && main && side > 4) { steps.push({ on: [main], write }); branch = number; left = side - 4; continue; }
    steps.push({ ...(main ? { on: [main] } : {}), write });
    main = number;
  }
  return { steps, head: idOf(main) };
});
