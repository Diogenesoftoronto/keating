/** Saved state on disk: written in one step, by one writer at a time, and never erased for being unreadable. */
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const LOCK_RETRY_MS = 20;
/** Far longer than any single save, so a lock this old guards nothing. */
const ABANDONED_SAVE_LOCK_MS = 60_000;

function hasCode(error: unknown, ...codes: string[]): boolean {
  return codes.includes((error as NodeJS.ErrnoException).code ?? "");
}

async function publish(path: string, contents: string, mode: number | undefined, place: (temporary: string) => Promise<void>): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    const file = await open(temporary, "wx", mode);
    try { await file.writeFile(contents, "utf8"); await file.sync(); }
    finally { await file.close(); }
    await place(temporary);
  } finally { await rm(temporary, { force: true }); }
}

/**
 * Replace a file in one step: a crash leaves the previous version, and a reader
 * never sees half of the new one. A linked file is replaced where it really is,
 * and an existing file keeps its permissions unless a mode is given.
 */
export async function replaceFile(path: string, contents: string, mode?: number): Promise<void> {
  const target = await realpath(path).catch(() => path);
  const kept = mode ?? await stat(target).then((metadata) => metadata.mode & 0o777, () => undefined);
  await publish(target, contents, kept, (temporary) => rename(temporary, target));
}

/** Create a complete file in one step, or report false when one is already there. */
export async function createFile(path: string, contents: string, mode?: number): Promise<boolean> {
  let created = true;
  await publish(path, contents, mode, async (temporary) => {
    try { await link(temporary, path); }
    catch (error) {
      created = !hasCode(error, "EEXIST") && !await stat(path).catch(() => null);
      // Some file systems have no hard links.
      if (created) await rename(temporary, path);
    }
  });
  return created;
}

/**
 * Save JSON over something the learner may not be able to recreate. When the
 * version on disk fails `read`, it is first renamed, so starting afresh never
 * destroys it.
 */
export async function saveJsonState(path: string, value: unknown, read: (saved: unknown) => unknown, mode?: number): Promise<void> {
  try { read(JSON.parse(await readFile(path, "utf8"))); }
  catch (error) {
    if (!hasCode(error, "ENOENT")) await rename(path, `${path}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  }
  await replaceFile(path, `${JSON.stringify(value, null, 2)}\n`, mode);
}

async function removeLockOwner(lockPath: string, ownerName: string): Promise<void> {
  try { await unlink(join(lockPath, ownerName)); }
  catch (error) { if (!hasCode(error, "ENOENT")) throw error; }
  // Another contender may already have published its nonempty directory here.
  // Never remove recursively: its distinct owner file must protect its lock.
  try { await rmdir(lockPath); }
  catch (error) { if (!hasCode(error, "ENOENT", "ENOTEMPTY", "EEXIST")) throw error; }
}

async function lockOwnerIsGone(ownerPath: string): Promise<boolean> {
  let owner: { schemaVersion?: number; pid?: number; host?: string; startedAt?: string };
  try { owner = JSON.parse(await readFile(ownerPath, "utf8")); }
  catch (error) { return hasCode(error, "ENOENT"); }
  if (!owner || owner.schemaVersion !== 1 || !Number.isInteger(owner.pid) || owner.pid! < 1
    || owner.host !== hostname() || typeof owner.startedAt !== "string" || !Number.isFinite(Date.parse(owner.startedAt))) return false;
  try {
    process.kill(owner.pid!, 0);
    // A live PID may have been reused; never infer staleness of long work from age alone.
    return false;
  } catch (error) { return hasCode(error, "ESRCH"); }
}

async function reapAbandonedLock(lockPath: string, savesOnly: boolean): Promise<boolean> {
  const metadata = await lstat(lockPath).catch(() => null);
  if (!metadata) return true;
  const expired = savesOnly && Date.now() - metadata.mtimeMs > ABANDONED_SAVE_LOCK_MS;
  if (!metadata.isDirectory()) {
    // Earlier versions locked with an empty file, which names no owner.
    if (expired) await unlink(lockPath).catch(() => undefined);
    return expired;
  }
  const names = await readdir(lockPath).catch(() => [] as string[]);
  if (names.length === 0) return true;
  if (names.length !== 1 || !/^owner-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/.test(names[0]!)) return false;
  if (!expired && !await lockOwnerIsGone(join(lockPath, names[0]!))) return false;
  await removeLockOwner(lockPath, names[0]!);
  return true;
}

/**
 * Run one operation at a time, across processes. The lock is a directory that
 * names its owner, so one left by a crashed process is recognised and removed.
 * A held lock fails at once with `busy`; pass `waitMs` where holders only save
 * a file, and the operation waits its turn instead.
 */
export async function withLock<T>(lockPath: string, busy: string, operation: () => Promise<T>, waitMs = 0): Promise<T> {
  await mkdir(dirname(lockPath), { recursive: true });
  const token = randomUUID();
  const ownerName = `owner-${token}.json`;
  const prepared = join(dirname(lockPath), `.${basename(lockPath)}-${token}`);
  await mkdir(prepared, { mode: 0o700 });
  let acquired = false;
  try {
    await writeFile(join(prepared, ownerName), JSON.stringify({
      schemaVersion: 1, pid: process.pid, host: hostname(), startedAt: new Date().toISOString(),
    }), { flag: "wx", mode: 0o600 });
    const deadline = Date.now() + waitMs;
    // Publish owner metadata and the lock atomically, without an empty-owner
    // window. Concurrent reapers can unlink only the old unique owner name.
    for (let attempt = 1; !acquired; attempt += 1) {
      try { await rename(prepared, lockPath); acquired = true; }
      catch (error) {
        if (!hasCode(error, "EEXIST", "ENOTEMPTY", "ENOTDIR", "EISDIR")) throw error;
        if (await reapAbandonedLock(lockPath, waitMs > 0) && attempt < 3) continue;
        if (Date.now() >= deadline) throw new Error(busy);
        await pause(LOCK_RETRY_MS);
        attempt = 0;
      }
    }
    return await operation();
  } finally {
    try { if (acquired) await removeLockOwner(lockPath, ownerName); }
    finally { await rm(prepared, { recursive: true, force: true }); }
  }
}
