/**
 * The older side of a change, made from the newer one. A forge that shows a
 * change sends the lines that went and the lines that came, so a repository
 * that was read as it is after a change need not be read again as it was before.
 */
import type { BuiltIndex } from "./build.js";
import { utf8Length } from "./hash.js";
import { undoPatch } from "./lines.js";
import { SkipLog, triage } from "./select.js";
import type { RepoChange, RepoDiffFile, RepoFileEntry, RepoSource } from "./source.js";

/** Asking for more files than this one by one is worse, for everyone, than one download of the whole repository. */
const FEW_FILES = 6;
const READS_AT_ONCE = 6;

/** What the patch of a file says about its two versions: how many lines, and how many bytes the older one had more. Null without a whole patch. */
function patchFacts({ patch, additions, deletions }: RepoDiffFile): { more: number } | null {
  if (!patch || !/^@@ /m.test(patch)) return null;
  let [left, newLeft, came, went, more] = [0, 0, 0, 0, 0];
  let last = "";
  for (const row of patch.replace(/\n$/, "").split("\n")) {
    const head = left || newLeft ? null : /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(row);
    if (head) { [left, newLeft] = [Number(head[1] ?? 1), Number(head[2] ?? 1)]; continue; }
    // The line before this one has no line break.
    if (row.startsWith("\\")) { more += last === "+" ? 1 : last === "-" ? -1 : 0; continue; }
    if (!left && !newLeft) continue;
    last = row[0] ?? " ";
    if (last === "+") { came += 1; newLeft -= 1; more -= utf8Length(row); }
    else if (last === "-") { went += 1; left -= 1; more += utf8Length(row); }
    else { left -= 1; newLeft -= 1; }
  }
  return !left && !newLeft && came === additions && went === deletions ? { more } : null;
}

/** Whether a file that is gone was a link: git writes one as a single open line that names a file beside it, or as the commit of a submodule. */
function wasLink({ path, patch = "" }: RepoDiffFile, exists: (path: string) => boolean): boolean {
  const target = /^@@ -1 \+0,0 @@[^\n]*\n-([^\n]+)(\n\\[^\n]*)?\n?$/m.exec(patch);
  if (!target) return false;
  if (/^Subproject commit [0-9a-f]{40,64}$/.test(target[1]!)) return true;
  if (!target[2] || target[1]!.startsWith("/")) return false;
  const parts = path.split("/").slice(0, -1);
  for (const part of target[1]!.split("/")) if (part === "..") parts.pop(); else if (part !== "." && part) parts.push(part);
  return exists(parts.join("/"));
}

/**
 * The repository at `change.from`, from `newer`, which was read at `change.to`.
 * `older` is the same commit as the forge has it. It is asked only for a file
 * that cannot be made from what is here, because the forge left out its patch
 * or its text was not kept. It is what comes back when the forge did not list
 * the whole change, or too much of it is missing.
 */
export function sourceBefore(change: RepoChange, newer: BuiltIndex, older: RepoSource): RepoSource {
  if (!change.from || change.incomplete || !newer.entries.length || newer.index.repo.sha !== change.to) return older;
  const entries = new Map(newer.entries.map((entry) => [entry.path, entry]));
  const texts = new Map(newer.files);
  /** Paths without a text, and whether their size is only that of the newer version. */
  const unknown = new Map<string, boolean>();
  const before: Array<{ entry: RepoFileEntry; text: string | null; isGuess: boolean }> = [];
  for (const file of change.files) {
    const { path, previousPath, status } = file;
    const now = entries.get(path);
    // What the change says is there is not there: these are not its two sides.
    if (status !== "removed" && !now) return older;
    if (status === "added") continue;
    const facts = patchFacts(file);
    const size = Math.max(0, (now?.size ?? 0) + (facts?.more ?? 0));
    const text = now?.link ? null
      : facts ? status === "removed" ? undoPatch("", file.patch!) : newer.files.has(path) ? undoPatch(newer.files.get(path)!, file.patch!) : null
        // Moved, and not a line of it changed.
        : status === "renamed" && !file.additions && !file.deletions ? newer.files.get(path) ?? null : null;
    const link = now?.link || (status === "removed" && wasLink(file, (target) => entries.has(target) || newer.entries.some((entry) => entry.path.startsWith(`${target}/`))));
    before.push({ entry: { path: status === "renamed" ? previousPath ?? path : path, size, ...(link ? { link: true as const } : {}), ...(now?.runs ? { runs: true as const } : {}) }, text, isGuess: !facts });
  }
  for (const { path, status } of change.files) if (status !== "removed") { entries.delete(path); texts.delete(path); }
  for (const { entry, text, isGuess } of before) {
    entries.set(entry.path, entry);
    if (text === null) unknown.set(entry.path, isGuess); else texts.set(entry.path, text);
  }
  const missing = triage([...entries.values()], newer.index.limits, new SkipLog(), newer.index.repo.subpath).filter(({ path }) => unknown.has(path));
  if (older.bringsText && missing.length > FEW_FILES) return older;
  const readText: RepoSource["readText"] = async (path, signal) => texts.get(path) ?? older.readText(path, signal);
  return {
    // When the older commit was made is the one thing that a change does not say.
    describe: async () => ({ ...newer.repository, sha: change.from!, committedAt: null, ref: change.from }),
    async listFiles(signal) {
      const guessed = missing.filter(({ path }) => unknown.get(path) && !texts.has(path));
      const next = async (): Promise<void> => {
        for (let one = guessed.pop(); one; one = guessed.pop()) {
          const { path } = one;
          // A file that cannot be read now is asked for once more by the index, which then leaves it out.
          const text = await readText(path, signal).catch(() => signal?.throwIfAborted());
          if (typeof text !== "string") continue;
          texts.set(path, text);
          entries.set(path, { path, size: utf8Length(text), ...(entries.get(path)?.runs ? { runs: true as const } : {}) });
        }
      };
      await Promise.all(Array.from({ length: READS_AT_ONCE }, next));
      return [...entries.values()];
    },
    readText,
  };
}
