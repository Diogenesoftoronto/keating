/**
 * A folder on this computer as a source for the index: its files as they are
 * now, or as they were at any commit. Nothing is written, links are never
 * followed, and what git ignores is never handed out.
 */
import { isUtf8 } from "node:buffer";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

import { isSafeRepoPath, RepoSourceError, type RepoCommit, type RepoDescription, type RepoFileEntry, type RepoSource } from "../../shared/codebase/index.js";
import { openRepository, type GitRepository } from "./codebase-git.js";
import { isIgnored, readIgnoreFile, type IgnoreFile } from "./codebase-ignore.js";

export interface LocalSourceOptions {
  /** A branch, tag or commit to read instead of the files as they are now. */
  ref?: string | null;
}

/** More than this is no project, but a whole home folder or disk. */
const MOST_FILES = 200_000;
const LARGEST_TEXT = 20 * 1024 * 1024;
/** Files looked at together. */
const AT_ONCE = 64;
/** Folders that hold no work of the project itself. Keating's own is written by these very commands. */
const NEVER = new Set([".git", "node_modules", ".keating"]);
/** Keating's settings, which it puts into any folder it is started in. They belong to a project only once somebody commits them. */
const SETTINGS = "keating.config.json";

/** Opens a folder. Inside a git repository its commit, remote and ignore rules are used; elsewhere the files alone. Nothing is read until the first method call. */
export function createLocalSource(directory: string, { ref = null }: LocalSourceOptions = {}): RepoSource {
  let opened: Promise<Required<Omit<RepoSource, "readChange" | "bringsText">>> | undefined;
  const open = () => opened ??= openFolder(resolve(directory), ref);
  // Asked twice, it says the same, although someone may be at work in the folder.
  let described: Promise<RepoDescription> | undefined;
  const during = async <T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> => {
    signal?.throwIfAborted();
    const result = await work();
    signal?.throwIfAborted();
    return result;
  };
  return {
    describe: (signal) => during(signal, async () => described ??= (await open()).describe()),
    listFiles: (signal) => during(signal, async () => (await open()).listFiles()),
    readText: (path, signal) => during(signal, async () => (await open()).readText(path)),
    listCommits: (limit, signal) => during(signal, async () => (await open()).listCommits(limit)),
  };
}

/** The commit that a name stands for in the repository a folder is in, and the one before it: null for the very first. */
export async function findCommit(directory: string, name: string): Promise<{ commit: string; parent: string | null }> {
  const repository = await openRepository(resolve(directory)).catch((error: Error) => { throw isOutside(error) ? new Error(`${directory} is not in a git repository, so it has no commits to choose from.`) : error; });
  const commit = await commitNamed(repository, name);
  const [, parent = null] = (await repository.run(["rev-list", "--parents", "--max-count=1", commit])).trim().split(" ");
  return { commit, parent };
}

const isOutside = (error: Error) => /not a git repository/i.test(error.message);
const missing = (what: "ref" | "path", message: string) => new RepoSourceError({ code: "not_found", what }, message);

async function commitNamed(repository: GitRepository, name: string): Promise<string> {
  const found = await repository.run(["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`]).catch(() => "");
  if (!found.trim()) throw missing("ref", `This repository has no branch, tag or commit called ${name}.`);
  return found.trim();
}

async function openFolder(folder: string, ref: string | null) {
  const there = await stat(folder).catch(() => null);
  if (!there?.isDirectory()) throw missing("path", there ? `${folder} is a file. Name the folder it is in.` : `There is no folder ${folder}.`);
  // Without git, or outside a repository, there are still files to learn from.
  const repository = await openRepository(folder).catch((error: Error) => {
    if (ref === null && (isOutside(error) || /could not find it/.test(error.message))) return null;
    throw isOutside(error) ? new Error(`${folder} is not in a git repository, so it has no commits to choose from.`) : error;
  });
  if (repository && ref !== null) return commitOf(repository, await commitNamed(repository, ref), ref);
  // A folder that the repository around it ignores is a project of its own.
  const isApart = !repository || (repository.prefix !== "" && await repository.run(["--no-literal-pathspecs", "check-ignore", "--quiet", "--", `./${repository.prefix}`]).then(() => true, () => false));
  return isApart ? filesOf(folder, null) : filesOf(repository.root, repository);
}

/** What the folder is called: by its forge when it was cloned from one. A Radicle repository has an id there and no name. */
function identityOf(root: string, repository: GitRepository | null): Pick<RepoDescription, "kind" | "owner" | "name" | "subpath" | "ref" | "defaultBranch" | "description" | "homepage" | "license"> {
  const home = repository?.home && repository.home.forge !== "radicle" ? repository.home : null;
  return {
    kind: "local", owner: home?.owner ?? null, name: home?.repo ?? (basename(root) || "folder"), subpath: repository?.prefix.replace(/\/$/, "") ?? "",
    ref: null, defaultBranch: null, description: null, homepage: null, license: null,
  };
}

/** Recent commits that touched the folder, newest first. */
async function commitsAt(repository: GitRepository, commit: string, limit: number): Promise<RepoCommit[]> {
  if (limit < 1) return [];
  const { prefix } = repository;
  const output = await repository.run(["log", "-z", "--no-show-signature", "--format=%H%x00%s%x00%aN%x00%cI", `--max-count=${Math.floor(limit)}`, commit, ...(prefix ? ["--", prefix] : [])]);
  const fields = output.split("\0");
  return Array.from({ length: Math.floor(fields.length / 4) }, (_, at) => fields.slice(at * 4, at * 4 + 4) as [string, string, string, string])
    .map(([sha, subject, author, date]) => ({ sha, subject, author: author || null, date: date || null }));
}

const timeOf = async (repository: GitRepository, commit: string) => (await repository.run(["show", "--no-patch", "--no-show-signature", "--format=%cI", commit])).trim() || null;
/** A mark that some editors put before the first letter, which no other source hands on either. */
const withoutMark = (text: string) => text.replace(/^\uFEFF/, "");
/** The text of a file. Where nothing beyond plain letters is UTF-8, and there is little of it, it is from an older editor of the West, and its accents are read as that wrote them. */
function decode(bytes: Buffer): string {
  const text = withoutMark(bytes.toString("utf8"));
  if (!text.includes("\uFFFD") || /[\u0080-\ufffc]/.test(text) || isUtf8(bytes) || bytes.includes(0) || bytes.reduce((sum, byte) => sum + Number(byte > 127), 0) > bytes.length / 10) return text;
  return new TextDecoder("windows-1252").decode(bytes);
}

/* The files at a commit */

function commitOf(repository: GitRepository, commit: string, ref: string) {
  const { root, prefix } = repository;
  const readBlob = blobReader(root);
  let listed: Promise<Map<string, RepoFileEntry>> | undefined;
  const list = () => listed ??= (async () => {
    const rows = (await repository.run(["ls-tree", "-r", "-l", "-z", "--full-tree", commit, ...(prefix ? ["--", prefix] : [])])).split("\0").filter(Boolean);
    if (prefix && !rows.length) throw missing("path", `There is no folder ${prefix.replace(/\/$/, "")} at ${ref}.`);
    return new Map(rows.flatMap((row): Array<[string, RepoFileEntry]> => {
      const [, mode, blob, size, path] = /^(\d+) \w+ (\w+) +(\d+|-)\t(.*)$/s.exec(row) ?? [];
      if (!isSafeRepoPath(path)) return [];
      // 120000 is a symbolic link and 160000 a submodule.
      return [[path, { path, size: Number(size) || 0, blob, ...(mode === "120000" || mode === "160000" ? { link: true as const } : {}), ...(mode === "100755" ? { runs: true as const } : {}) }]];
    }));
  })();
  return {
    describe: async (): Promise<RepoDescription> => ({ ...identityOf(root, repository), sha: commit, committedAt: await timeOf(repository, commit), ref }),
    listFiles: async () => [...(await list()).values()],
    async readText(path: string) {
      const file = (await list()).get(path);
      if (!file || file.link) throw missing("path", `There is no file ${path} at ${ref}.`);
      if (file.size > LARGEST_TEXT) throw new RepoSourceError({ code: "too_large" }, `${path} is too large to read.`);
      return decode(await readBlob(file.blob!));
    },
    listCommits: (limit: number) => commitsAt(repository, commit, limit),
  };
}

/** Reads blobs from one git process, because starting one takes longer than reading a file. It ends when nothing was asked of it for a moment. */
function blobReader(root: string): (id: string) => Promise<Buffer> {
  interface Asked { id: string; resolve(bytes: Buffer): void; reject(error: Error): void }
  let running: { ask(one: Asked): void } | null = null;
  const start = () => {
    const child = spawn("git", ["-C", root, "cat-file", "--batch"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } });
    const waiting: Asked[] = [];
    let held: Buffer[] = [];
    let size = 0;
    /** Bytes of the file being read, with the line break behind it; null while the line that announces it is on its way. */
    let expected: number | null = null;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const me = {
      ask(one: Asked) {
        clearTimeout(idle);
        waiting.push(one);
        child.stdin.write(`${one.id}\n`);
      },
    };
    const stop = () => { if (running === me) running = null; };
    const fail = () => { stop(); for (const { id, reject } of waiting.splice(0)) reject(new Error(`git could not read ${id}.`)); };
    child.on("error", fail).on("close", fail);
    child.stdin.on("error", fail);
    child.stdout.on("data", (chunk: Buffer) => {
      held.push(chunk);
      size += chunk.length;
      while (waiting.length && size >= (expected ?? 1)) {
        const all = held.length === 1 ? held[0]! : Buffer.concat(held);
        const end = expected ?? all.indexOf(10) + 1;
        held = [all.subarray(end)];
        size = all.length - end;
        if (!end) return;
        if (expected !== null) {
          waiting.shift()!.resolve(all.subarray(0, end - 1));
          expected = null;
        } else {
          // "<id> blob <size>", or "<id> missing" in a clone that left some out.
          const [, type, bytes] = all.toString("latin1", 0, end - 1).split(" ");
          if (type === "blob") expected = Number(bytes) + 1;
          else waiting.shift()!.reject(new Error("git does not have every file of this commit here."));
        }
      }
      if (!waiting.length) idle = setTimeout(() => { stop(); child.stdin.end(); }, 100);
    });
    return me;
  };
  return (id) => new Promise((done, reject) => { (running ??= start()).ask({ id, resolve: done, reject }); });
}

/* The files as they are now */

function filesOf(root: string, repository: GitRepository | null) {
  const prefix = repository?.prefix ?? "";
  const head = repository?.head ?? null;
  let listed: Promise<Map<string, RepoFileEntry>> | undefined;
  const list = () => listed ??= (async () => {
    const top = await realpath(root);
    const found = repository ? await listTracked(repository, top) : await walk(top);
    return new Map(found.filter(({ path }) => isSafeRepoPath(path)).map((file) => [file.path, file]));
  })();
  /** An id for contents that no commit has, from every file or from those that differ from the commit. */
  const idOf = async (paths: readonly string[], ...more: string[]) => {
    const lines = await inGroups([...paths].sort(), async (path) => `${path}\0${await fingerprint(join(root, path))}`);
    return createHash("sha256").update([...more, ...lines].join("\n")).digest("hex").slice(0, 40);
  };
  return {
    async describe(): Promise<RepoDescription> {
      const identity = identityOf(root, repository);
      if (!repository || !head) return { ...identity, sha: await idOf([...(await list()).values()].filter(({ link }) => !link).map(({ path }) => path)), committedAt: null };
      const changed = await changedFiles(repository);
      if (changed.length) return { ...identity, sha: await idOf(changed, head), committedAt: null, dirty: true };
      return { ...identity, sha: head, committedAt: await timeOf(repository, head) };
    },
    listFiles: async () => [...(await list()).values()],
    async readText(path: string) {
      const file = (await list()).get(path);
      if (!file || file.link) throw missing("path", `There is no file ${path} in ${prefix || root}.`);
      if (file.size > LARGEST_TEXT) throw new RepoSourceError({ code: "too_large" }, `${path} is too large to read.`);
      return decode(await readFile(join(root, path)).catch(() => { throw new RepoSourceError({ code: "forbidden" }, `${path} cannot be read.`); }));
    },
    listCommits: async (limit: number) => repository && head ? commitsAt(repository, head, limit) : [],
  };
}

async function inGroups<T, R>(all: readonly T[], work: (one: T) => Promise<R>): Promise<R[]> {
  const done: R[] = [];
  for (let at = 0; at < all.length; at += AT_ONCE) done.push(...await Promise.all(all.slice(at, at + AT_ONCE).map(work)));
  return done;
}

const isOurs = (path: string) => path.split("/").some((part) => NEVER.has(part));

/** Paths that differ from the commit, new ones included. */
async function changedFiles({ run, prefix }: GitRepository): Promise<string[]> {
  const output = await run(["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", ...(prefix ? ["--", prefix] : [])]);
  return output.split("\0").filter(Boolean).filter((entry) => !(entry.startsWith("??") && basename(entry.slice(3)) === SETTINGS)).map((entry) => entry.slice(3)).filter((path) => !isOurs(path));
}

async function fingerprint(path: string): Promise<string> {
  const file = await lstat(path).catch(() => null);
  if (!file?.isFile()) return file ? "folder or link" : "gone";
  const hash = createHash("sha256");
  // One that nobody here may read is passed over later, and no reason to refuse the rest.
  return pipeline(createReadStream(path), hash).then(() => hash.digest("hex"), () => "unreadable");
}

/** What git knows of, and new files that it does not ignore. */
async function listTracked({ run, prefix }: GitRepository, top: string): Promise<RepoFileEntry[]> {
  const output = await run(["ls-files", "-z", "--cached", "--others", "--exclude-standard", `--exclude=${SETTINGS}`, ...(prefix ? ["--", prefix] : [])]);
  // A file in conflict is listed once for each side, and another repository inside this one with a slash.
  const paths = [...new Set(output.split("\0"))].filter((path) => path && !path.endsWith("/") && !isOurs(path));
  if (paths.length > MOST_FILES) throw tooMany(top);
  // A folder can have been replaced by a link since its files were added.
  const folders = new Map<string, Promise<boolean>>();
  const isInside = (folder: string) => {
    const known = folders.get(folder) ?? realpath(join(top, folder)).then((real) => { const way = relative(top, real); return !/^\.\.(?:[\\/]|$)/.test(way) && !isAbsolute(way); }, () => false);
    folders.set(folder, known);
    return known;
  };
  return (await inGroups(paths, async (path): Promise<RepoFileEntry[]> => {
    if (!await isInside(dirname(path))) return [];
    const file = await lstat(join(top, path)).catch(() => null);
    if (!file) return [];
    // What git lists as a file and is a folder here is a submodule.
    return [file.isFile() ? { path, size: file.size, ...canRun(file.mode) } : { path, size: 0, link: true }];
  })).flat();
}

/** Git keeps of the rights to a file only whether its owner may run it. */
const canRun = (mode: number): Pick<RepoFileEntry, "runs"> => mode & 0o100 ? { runs: true } : {};

const tooMany = (folder: string) => new RepoSourceError({ code: "too_large" }, `${folder} holds more than ${MOST_FILES.toLocaleString("en-GB")} files. Choose a folder inside it.`);

/** Every file in a folder that no `.gitignore` in it leaves out. */
async function walk(top: string): Promise<RepoFileEntry[]> {
  const found: RepoFileEntry[] = [];
  const visit = async (folder: string, above: readonly IgnoreFile[]): Promise<void> => {
    const entries = await readdir(join(top, folder), { withFileTypes: true }).catch((error: unknown) => { if (folder) return []; throw error; });
    const own = entries.some((entry) => entry.name === ".gitignore" && entry.isFile()) ? await readFile(join(top, folder, ".gitignore"), "utf8").catch(() => "") : "";
    const ignores = own ? [...above, { folder, rules: readIgnoreFile(own) }] : above;
    const inner: string[] = [];
    const files: string[] = [];
    for (const entry of entries) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (NEVER.has(entry.name) || entry.name === SETTINGS || isIgnored(ignores, path, entry.isDirectory())) continue;
      if (entry.isDirectory()) inner.push(path);
      else if (entry.isFile()) files.push(path);
      else if (entry.isSymbolicLink()) found.push({ path, size: 0, link: true });
    }
    found.push(...(await inGroups(files, async (path) => { const file = await lstat(join(top, path)).catch(() => null); return { path, size: file?.size ?? 0, ...canRun(file?.mode ?? 0) }; })));
    if (found.length > MOST_FILES) throw tooMany(top);
    for (const path of inner) await visit(path, ignores);
  };
  await visit("", []);
  return found;
}
