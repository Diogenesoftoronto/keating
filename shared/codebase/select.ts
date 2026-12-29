/** Decides which files are worth reading, and in what order when a repository is larger than the budget. */
import { baseName, classifyPath, directoryOf, isExamplePath } from "./classify.js";
import { compareText } from "./hash.js";
import type { RepoFileEntry } from "./source.js";
import { ANALYSED_CATEGORIES, SKIP_REASONS, type AnalysedCategory, type IndexLimits, type SkippedGroup, type SkipReason } from "./types.js";

/**
 * 1,500 files is about where a browser can fetch and analyse a repository in
 * under a minute, and more than a learner can take in. Hand-written files stay
 * well below 300 KB; larger ones are data or bundles.
 */
export const DEFAULT_LIMITS: Readonly<IndexLimits> = { maxFiles: 1500, maxFileBytes: 300_000, maxTotalBytes: 30_000_000, maxIndexBytes: 1_500_000 };

export interface Candidate {
  path: string;
  size: number;
  blob?: string;
  category: AnalysedCategory;
}

const MAX_SKIPPED_PATHS = 40;

/** What was left out, collected as the build goes along. */
export class SkipLog {
  private readonly groups = new Map<SkipReason, Array<{ path: string; size: number }>>();

  add(reason: SkipReason, { path, size }: { path: string; size: number }): void {
    const group = this.groups.get(reason);
    if (group) group.push({ path, size }); else this.groups.set(reason, [{ path, size }]);
  }

  list(): SkippedGroup[] {
    return SKIP_REASONS.flatMap((reason) => {
      const group = this.groups.get(reason);
      if (!group) return [];
      return [{ reason, count: group.length, bytes: group.reduce((sum, { size }) => sum + size, 0), paths: group.map(({ path }) => path).sort(compareText).slice(0, MAX_SKIPPED_PATHS) }];
    });
  }
}

/** Sort the listing into files to consider and files never read, by path. */
export function triage(entries: readonly RepoFileEntry[], limits: IndexLimits, skipped: SkipLog): Candidate[] {
  const candidates: Candidate[] = [];
  for (const { path, size, blob, link } of [...entries].sort((a, b) => compareText(a.path, b.path))) {
    if (link) { skipped.add("link", { path, size }); continue; }
    const { category } = classifyPath(path);
    if (!(ANALYSED_CATEGORIES as readonly string[]).includes(category)) { skipped.add(category as SkipReason, { path, size }); continue; }
    if (size > limits.maxFileBytes) { skipped.add("too-large", { path, size }); continue; }
    candidates.push({ path, size, ...(blob ? { blob } : {}), category: category as AnalysedCategory });
  }
  return candidates;
}

const MANIFEST = /(?:^|\/)(?:package\.json|cargo\.toml|go\.mod|pyproject\.toml|setup\.(?:py|cfg)|pom\.xml|(?:settings|build)\.gradle(?:\.kts)?|composer\.json|package\.swift|[^/]+\.(?:gemspec|csproj)|[jt]sconfig(?:\.\w+)?\.json)$/i;
const FRONT = /^(?:index|main|app|application|cli|server|mod|lib|core|__init__|__main__|program)\.\w+$/i;

/** Which budget a file draws on, and the part of all files each may use. What the others leave goes to source. */
type Share = "source" | "test" | "example" | "support";
const SHARES: Readonly<Record<Share, number>> = { source: 0.75, test: 0.15, example: 0.03, support: 0.12 };

function shareOf({ path, category }: Candidate): Share {
  if (isExamplePath(path) && category !== "docs") return "example";
  return category === "source" || category === "test" ? category : "support";
}

/** How much a reader would miss a file. `importers` is how many of the files read so far use it. */
function importance({ path, category, size }: Candidate, base: number, importers: number): number {
  const depth = path.split("/").length - 1 - base;
  const name = baseName(path);
  if (depth === 0 && (category === "docs" || MANIFEST.test(path))) return 1000;
  let value = category === "source" ? 100 : category === "test" ? 45 : category === "docs" ? 25 : 20;
  if (MANIFEST.test(path)) value += 90;
  // A README in a directory says what the directory is for.
  if (/^readme\b/i.test(name)) value += 80;
  if (category === "source" && (FRONT.test(name) || name.replace(/\.\w+$/, "") === baseName(directoryOf(path)))) value += 25;
  if (isExamplePath(path)) value -= 40;
  if (size > 100_000) value -= 10;
  return value - 6 * Math.min(depth, 10) + 15 * Math.min(importers, 20);
}

/** Chooses files round by round. What the files read so far import moves up the queue. */
export class Budget {
  private count = 0;
  private bytes = 0;
  private readonly used: Record<Share, number> = { source: 0, test: 0, example: 0, support: 0 };
  private readonly waiting: Map<string, Candidate>;
  private readonly base: number;
  private isFull = false;

  constructor(candidates: readonly Candidate[], private readonly limits: IndexLimits, subpath: string) {
    this.waiting = new Map(candidates.map((candidate) => [candidate.path, candidate]));
    this.base = subpath ? subpath.split("/").length : 0;
  }

  /** The next files to read, until this part of the budget (1 for all of it) is used. */
  next(part: number, importers: ReadonlyMap<string, number>): Candidate[] {
    const [mostFiles, mostBytes] = [Math.ceil(part * this.limits.maxFiles), part * this.limits.maxTotalBytes];
    const queue = [...this.waiting.values()].map((candidate) => ({ candidate, value: importance(candidate, this.base, importers.get(candidate.path) ?? 0) }))
      .sort((a, b) => b.value - a.value || compareText(a.candidate.path, b.candidate.path));
    const chosen: Candidate[] = [];
    const take = (isAllowed: (share: Share) => boolean) => {
      for (const { candidate } of queue) {
        if (this.count >= mostFiles) break;
        const share = shareOf(candidate);
        if (!this.waiting.has(candidate.path) || !isAllowed(share)) continue;
        if (this.bytes + candidate.size > mostBytes) { this.isFull ||= part >= 1; continue; }
        this.count += 1;
        this.bytes += candidate.size;
        this.used[share] += 1;
        this.waiting.delete(candidate.path);
        chosen.push(candidate);
      }
    };
    take((share) => this.used[share] < Math.ceil(SHARES[share] * this.limits.maxFiles));
    take((share) => share === "source");
    return chosen;
  }

  /** Whatever was never chosen, with the budget that ran out first. */
  rest(skipped: SkipLog): void {
    const reason = this.isFull && this.count < this.limits.maxFiles ? "over-byte-budget" : "over-file-budget";
    for (const candidate of this.waiting.values()) skipped.add(reason, candidate);
  }
}
