/** Git's configuration and hooks are executable. Give read commands a private
 * Git directory containing only the data needed to interpret this checkout.
 * Never run discovery, or a command that reads the index, with its own config. */
import { execFileSync, type ChildProcess } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const invalid = () => new Error("Keating cannot read this folder's Git metadata.");

function line(path: string): string {
  const file = entry(path);
  if (!file?.isFile() || file.size > 8192) throw invalid();
  return readFileSync(path, "utf8").replace(/[\r\n]+$/, "");
}

function checkout(directory: string) {
  const here = realpathSync(directory);
  for (let root = here; ; root = dirname(root)) {
    const dot = join(root, ".git");
    const file = entry(dot);
    if (file) {
      let git = dot;
      if (file.isFile()) {
        const target = /^gitdir: (.+)$/.exec(line(dot))?.[1];
        if (!target) throw invalid();
        git = realpathSync(resolve(root, target));
      } else if (!file.isDirectory()) throw invalid();
      const link = join(git, "commondir");
      const common = entry(link) ? realpathSync(resolve(git, line(link))) : git;
      if (common !== git) {
        // A linked worktree has a reciprocal pointer in the main repository.
        if (dirname(git) !== join(common, "worktrees") || realpathSync(resolve(git, line(join(git, "gitdir")))) !== dot) throw invalid();
      } else if (git !== dot && !git.includes(sep + ".git" + sep + "modules" + sep)) {
        throw invalid();
      }
      const index = entry(join(git, "index"));
      if (index && !index.isFile()) throw invalid();
      if (!entry(join(common, "objects"))?.isDirectory() || !entry(join(common, "refs"))?.isDirectory()) throw invalid();
      const path = relative(root, here).split(sep).join("/");
      return { root, git, common, prefix: path ? path + "/" : "" };
    }
    if (root === dirname(root)) throw new Error("Not a git repository.");
  }
}

function environment(): NodeJS.ProcessEnv {
  // In particular, a command run by a parent Git process can inherit a
  // different GIT_DIR, index, config parameters or object database.
  const { PATH, HOME, USERPROFILE, SystemRoot, SYSTEMROOT, TMPDIR, TEMP, TMP, XDG_CONFIG_HOME } = process.env;
  return {
    PATH, HOME, USERPROFILE, SystemRoot, SYSTEMROOT, TMPDIR, TEMP, TMP, XDG_CONFIG_HOME,
    LC_ALL: "C", GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1",
    GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "",
  };
}

/** Ask Git only to parse this file as data, without following includes.
 * Remote addresses stay out of both the child command line and the temporary directory. */
function settings(common: string) {
  const file = join(common, "config");
  const remotes = new Map<string, string>();
  const options = new Map<string, string>();
  let partial = false;
  if (entry(file)?.isFile()) {
    let raw: string;
    try {
      raw = execFileSync("git", ["config", "--no-includes", "--null", "--file", file, "--list"], {
        env: { ...environment(), GIT_DIR: devNull }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 5000,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Keating reads the history with git, and could not find it. Install git and try again.");
      throw invalid();
    }
    for (const row of raw.split("\0")) {
      const i = row.indexOf("\n");
      const name = i < 0 ? row : row.slice(0, i);
      const value = i < 0 ? "true" : row.slice(i + 1);
      const remote = /^remote\.(.+)\.url$/.exec(name)?.[1];
      if (remote && !remotes.has(remote)) remotes.set(remote, value);
      if (/^remote\..+\.promisor$/.test(name) && /^(true|yes|on|1)$/i.test(value)) partial = true;
      if (/^(?:core\.(?:filemode|ignorecase|symlinks|autocrlf)|extensions\.(?:objectformat|refstorage))$/.test(name)) options.set(name, value);
      if (name === "core.excludesfile" && value) options.set(name, value);
    }
  }
  const remote = remotes.has("origin") ? "origin" : [...remotes.keys()].sort()[0] ?? null;
  return { remote, address: remote && remotes.get(remote), partial, options };
}

/** The original refs and objects can be large. Share them read-only and
 * discard the private metadata as soon as the last child closes. */
export function gitReading(directory: string) {
  const { root, prefix, git, common } = checkout(directory);
  const { remote, address, partial, options } = settings(common);
  const shallow = join(common, "shallow");
  const args = ["-C", root, "--no-pager", "--literal-pathspecs", "-c", "core.quotePath=false"];
  for (const [key, value] of options) if (key.startsWith("core.")) args.push("-c", key + "=" + value);
  let active = 0;
  let view: string | undefined;
  const release = () => {
    if (--active || !view) return;
    const old = view;
    view = undefined;
    rmSync(old, { recursive: true, force: true, maxRetries: 3 });
  };
  const acquire = () => {
    active++;
    if (!view) {
      view = mkdtempSync(join(tmpdir(), "keating-git-"));
      const link = (name: string) => {
        const file = join(common, name);
        if (!entry(file)?.isFile()) return;
        if (process.platform === "win32") copyFileSync(file, join(view!, name));
        else symlinkSync(file, join(view!, name));
      };
      writeFileSync(join(view, "HEAD"), line(join(git, "HEAD")) + "\n");
      symlinkSync(join(common, "refs"), join(view, "refs"), "junction");
      mkdirSync(join(view, "info"));
      link("info/exclude");
      link("packed-refs");
      link("shallow");
      const sha256 = options.get("extensions.objectformat") === "sha256";
      const table = options.get("extensions.refstorage") === "reftable";
      if (table) symlinkSync(join(common, "reftable"), join(view, "reftable"), "junction");
      if (sha256 || table) writeFileSync(join(view, "config"),
        "[core]\nrepositoryFormatVersion = 1\n[extensions]\n" + (sha256 ? "objectFormat = sha256\n" : "") + (table ? "refStorage = reftable\n" : ""));
    }
    return { ...environment(), GIT_DIR: view, GIT_WORK_TREE: root, GIT_INDEX_FILE: join(git, "index"), GIT_OBJECT_DIRECTORY: join(common, "objects") };
  };
  return {
    root, prefix, remote, address, partial, shallow,
    start<T extends ChildProcess>(words: readonly string[], launch: (args: string[], env: NodeJS.ProcessEnv) => T): T {
      try { return launch([...args, ...words], acquire()).once("close", release); }
      catch (error) { release(); throw error; }
    },
    blob(revision: string, path: string, maxBuffer: number): string {
      try {
        return execFileSync("git", [...args, "cat-file", "blob", revision + ":" + prefix + path],
          { env: acquire(), encoding: "utf8", maxBuffer, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
      } finally { release(); }
    },
  };
}

export type GitReading = ReturnType<typeof gitReading>;
