/** A folder on this computer as a source: what is listed, what is never handed out, and which commit or id it goes by. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { buildCodebaseIndex, createMemorySource, RepoSourceError, validateCodebaseIndex, type RepoSource } from "../shared/codebase/index.js";
import { createLocalSource, findCommit } from "../src/core/codebase-source.js";
import { git, GIT_ALONE, makeRepository } from "./fixtures/codebase-repository.js";

let home: string;
let shelf: string;
let ids: string[];
const kept = { ...process.env };
const write = (root: string, files: Readonly<Record<string, string>>) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); } };
const listed = async (source: RepoSource) => (await source.listFiles()).map(({ path, link }) => link ? `${path} (link)` : path).sort();
/** What a rejected call says went wrong. */
const fault = (work: Promise<unknown>) => work.then(() => "nothing", (error: unknown) => error instanceof RepoSourceError ? `${error.detail.code}${"what" in error.detail ? ` ${error.detail.what}` : ""}` : String(error));

const START = {
  "src/shelf.ts": "/** Put a book on the shelf. */\nexport function shelve(title: string): string {\n  return title.trim();\n}\n",
  "src/main.ts": "import { shelve } from \"./shelf.js\";\n\nconsole.log(shelve(\"Emma\"));\n",
  "README.md": "# Shelf\n\nKeeps books in order.\n", ".gitignore": "*.log\n/secrets.env\n",
  "docs/größe.md": "# Größe\n\nWie groß ein Regal ist.\n", "docs/empty.md": "", "docs/windows.md": "\uFEFF# Windows\r\n\r\nLines end in two characters.\r\n",
};

beforeAll(() => {
  Object.assign(process.env, GIT_ALONE);
  home = mkdtempSync(join(tmpdir(), "keating-local-"));
  shelf = join(home, "shelf");
  ids = makeRepository(shelf, [
    { on: "2025-02-03T09:00:00Z", message: "Start a shelf\n\nBooks lay on the floor.\n", files: START },
    { on: "2025-03-01T11:00:00Z", by: "Tomas Reyes", message: "Lend a book", files: { "src/lend.ts": "export const lend = (title: string) => `${title} is out`;\n" } },
    { on: "2025-04-02T08:00:00Z", message: "Shout a title", files: { "src/shelf.ts": START["src/shelf.ts"].replace("trim()", "trim().toUpperCase()") } },
  ]);
  git(shelf, ["remote", "add", "origin", "git@github.com:acme/bookshelf.git"]);
});
afterAll(() => {
  for (const name of Object.keys(GIT_ALONE)) if (kept[name] === undefined) delete process.env[name]; else process.env[name] = kept[name];
  rmSync(home, { recursive: true, force: true });
});

describe("a folder that git looks after", () => {
  test("goes by its commit, and by the name it has on its forge", async () => {
    expect(await createLocalSource(shelf).describe()).toEqual({
      kind: "local", owner: "acme", name: "bookshelf", subpath: "", sha: ids[2]!, committedAt: "2025-04-02T08:00:00Z", ref: null, defaultBranch: null, description: null, homepage: null, license: null,
    });
    expect(await createLocalSource(join(shelf, "src")).describe()).toMatchObject({ subpath: "src", sha: ids[2]!, name: "bookshelf" });
    expect(await listed(createLocalSource(join(shelf, "src")))).toEqual(["src/lend.ts", "src/main.ts", "src/shelf.ts"]);
  });

  test("is read as it was at any commit", async () => {
    const source = createLocalSource(shelf, { ref: ids[0]!.slice(0, 9) });
    expect(await source.describe()).toMatchObject({ sha: ids[0]!, ref: ids[0]!.slice(0, 9), committedAt: "2025-02-03T09:00:00Z" });
    expect(await listed(source)).toEqual(Object.keys(START).sort());
    // All at once, and some more after git has been let go.
    const texts = await Promise.all(Object.keys(START).map((path) => source.readText(path)));
    expect(Object.fromEntries(Object.keys(START).map((path, at) => [path, texts[at]]))).toEqual({ ...START, "docs/windows.md": START["docs/windows.md"].slice(1) });
    await Bun.sleep(150);
    expect(await source.readText("docs/größe.md")).toBe(START["docs/größe.md"]);
    expect((await source.listFiles()).find(({ path }) => path === "README.md")).toEqual({ path: "README.md", size: START["README.md"].length, blob: git(shelf, ["rev-parse", `${ids[0]}:README.md`]) });
    expect(await fault(source.readText("src/lend.ts"))).toBe("not_found path");
    expect(await fault(createLocalSource(shelf, { ref: "no-such-branch" }).describe())).toBe("not_found ref");
    expect(await fault(createLocalSource(shelf, { ref: "--all" }).describe())).toBe("not_found ref");
    expect(await listed(createLocalSource(join(shelf, "src"), { ref: "HEAD~2" }))).toEqual(["src/main.ts", "src/shelf.ts"]);
  });

  test("gives one index, whether its files or its commit is read", async () => {
    const [files, commit] = await Promise.all([buildCodebaseIndex(createLocalSource(shelf)), buildCodebaseIndex(createLocalSource(shelf, { ref: "main" }))]);
    expect(validateCodebaseIndex(files.index)).toBe(true);
    expect(JSON.stringify(files.index)).toBe(JSON.stringify(commit.index));
    expect(files.index.files.map(({ path }) => path)).toContain("docs/größe.md");
    const { index } = await buildCodebaseIndex(createMemorySource({ files: Object.fromEntries(files.files) }));
    expect(index.files.map(({ hash }) => hash)).toEqual(files.index.files.map(({ hash }) => hash));
  });

  test("says which of its files may be run, with git and without", async () => {
    const root = join(home, "tides");
    makeRepository(root, [{ on: "2025-05-01T09:00:00Z", message: "Start", files: { "data/tides": "3 5 8\n", "README.md": "# Tides\n" } }]);
    write(root, { "bin/tides": "#!/bin/sh\necho high\n" });
    chmodSync(join(root, "bin/tides"), 0o755);
    const running = async (source: RepoSource) => (await source.listFiles()).flatMap(({ path, runs }) => runs ? [path] : []);
    expect(await running(createLocalSource(root))).toEqual(["bin/tides"]);
    git(root, ["add", "bin/tides"]);
    git(root, ["-c", "user.name=Mira Olsen", "-c", "user.email=mira@example.org", "commit", "-q", "-m", "Tell the tide"]);
    expect(await running(createLocalSource(root))).toEqual(["bin/tides"]);
    expect(await running(createLocalSource(root, { ref: "HEAD" }))).toEqual(["bin/tides"]);
    const { index } = await buildCodebaseIndex(createLocalSource(root));
    expect(index.files.map(({ path, language }) => `${path} ${language}`)).toEqual(["README.md markdown", "bin/tides shell"]);
    rmSync(join(root, ".git"), { recursive: true });
    expect(await running(createLocalSource(root))).toEqual(["bin/tides"]);
  });

  test("written in the encoding of an older editor keeps its accents, in the folder and at a commit", async () => {
    const root = join(home, "caisse");
    const text = "# Calcule le co\u00fbt d\u00e9j\u00e0 pay\u00e9\ndef cout(lignes):\n    \"\"\"Additionne tout ce que l'\u00e9l\u00e8ve a achet\u00e9 \u00e0 la cantine cette ann\u00e9e.\"\"\"\n    return sum(lignes)\n";
    makeRepository(root, [{ on: "2025-05-01T09:00:00Z", message: "Compter", files: { "README.md": "# Caisse\n" } }]);
    writeFileSync(join(root, "caisse.py"), Buffer.from(text, "latin1"));
    expect(await createLocalSource(root).readText("caisse.py")).toBe(text);
    git(root, ["add", "caisse.py"]);
    git(root, ["-c", "user.name=Mira Olsen", "-c", "user.email=mira@example.org", "commit", "-q", "-m", "Additionner"]);
    expect(await createLocalSource(root, { ref: "HEAD" }).readText("caisse.py")).toBe(text);
    expect((await buildCodebaseIndex(createLocalSource(root))).index.skipped).toEqual([]);
    // A stray byte in what is UTF-8 otherwise changes nothing about the rest.
    writeFileSync(join(root, "mixed.py"), Buffer.concat([Buffer.from("# gr\u00f6\u00dfer als \u20ac 5, und noch viel mehr Text danach\n"), Buffer.from([0xe9, 10])]));
    expect(await createLocalSource(root).readText("mixed.py")).toBe("# gr\u00f6\u00dfer als \u20ac 5, und noch viel mehr Text danach\n\ufffd\n");
  });

  test("tells its recent commits, and which one came before another", async () => {
    const source = createLocalSource(shelf);
    expect(await source.listCommits!(2)).toEqual([{ sha: ids[2]!, subject: "Shout a title", author: "Mira Olsen", date: "2025-04-02T08:00:00Z" }, { sha: ids[1]!, subject: "Lend a book", author: "Tomas Reyes", date: "2025-03-01T11:00:00Z" }]);
    expect((await createLocalSource(join(shelf, "docs")).listCommits!(10)).map(({ sha }) => sha)).toEqual([ids[0]!]);
    expect(await source.listCommits!(0)).toEqual([]);
    expect(await findCommit(shelf, "main~1")).toEqual({ commit: ids[1]!, parent: ids[0]! });
    expect(await findCommit(shelf, ids[0]!)).toEqual({ commit: ids[0]!, parent: null });
  });
});

describe("a folder somebody works in", () => {
  test("is not made another by the settings Keating puts there, until they are committed", async () => {
    const work = join(home, "settled");
    git(home, ["clone", "--quiet", shelf, work]);
    write(work, { "keating.config.json": "{}" });
    expect(await createLocalSource(work).describe()).toMatchObject({ sha: ids[2]! });
    expect(await listed(createLocalSource(work))).not.toContain("keating.config.json");
    git(work, ["add", "keating.config.json"]);
    git(work, ["-c", "user.name=Mira Olsen", "-c", "user.email=mira@example.org", "commit", "-q", "-m", "Settle"]);
    expect(await listed(createLocalSource(work))).toContain("keating.config.json");
    rmSync(join(work, ".git"), { recursive: true });
    expect(await listed(createLocalSource(work))).not.toContain("keating.config.json");
  });

  test("has new files, not ignored ones, and an id of its own until all is committed", async () => {
    const work = join(home, "work");
    git(home, ["clone", "--quiet", shelf, work]);
    const describe = () => createLocalSource(work).describe();
    expect(await describe()).toMatchObject({ sha: ids[2]!, name: "work", owner: null });
    write(work, { "src/new.ts": "export const fresh = 1;\n", "debug.log": "x", "secrets.env": "TOKEN=1", "node_modules/left-pad/index.js": "x", ".keating/outputs/codebases/shelf/index.json": "{}" });
    const source = createLocalSource(work);
    expect(await listed(source)).toEqual([...Object.keys(START), "src/lend.ts", "src/new.ts"].sort());
    const dirty = await source.describe();
    expect(dirty).toMatchObject({ dirty: true, committedAt: null });
    expect(dirty.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(dirty.sha).not.toBe(ids[2]!);
    expect(validateCodebaseIndex((await buildCodebaseIndex(source)).index)).toBe(true);
    // Ignored files are not handed out either, whoever asks.
    for (const path of ["secrets.env", "debug.log", ".git/config", ".keating/outputs/codebases/shelf/index.json", "../shelf/README.md", "/etc/hostname", "src"]) expect([path, await fault(source.readText(path))]).toEqual([path, "not_found path"]);
    appendFileSync(join(work, "src/new.ts"), "export const more = 2;\n");
    const later = await describe();
    expect(later.sha).not.toBe(dirty.sha);
    expect((await describe()).sha).toBe(later.sha);
    rmSync(join(work, "src/lend.ts"));
    expect((await describe()).sha).not.toBe(later.sha);
    expect(await listed(createLocalSource(work))).not.toContain("src/lend.ts");
    // Only what is ignored is left over.
    git(work, ["checkout", "--quiet", "--", "."]);
    rmSync(join(work, "src/new.ts"));
    expect(await describe()).toMatchObject({ sha: ids[2]! });
    expect(await describe()).not.toHaveProperty("dirty");
  });

  test("never reads through a link", async () => {
    const work = join(home, "linked");
    const outside = join(home, "outside");
    write(outside, { "shelf.ts": "export const secret = 1;\n", "main.ts": "", "lend.ts": "" });
    git(home, ["clone", "--quiet", shelf, work]);
    symlinkSync(join(outside, "shelf.ts"), join(work, "linked.ts"));
    git(work, ["update-index", "--add", "--cacheinfo", `160000,${ids[0]},engine`]);
    mkdirSync(join(work, "engine"));
    // The files of `src` are still known to git, and now lie somewhere else.
    renameSync(join(work, "src"), join(work, "old"));
    symlinkSync(outside, join(work, "src"));
    const source = createLocalSource(work);
    expect((await listed(source)).filter((path) => !(path in START))).toEqual(["engine (link)", "linked.ts (link)", "old/lend.ts", "old/main.ts", "old/shelf.ts", "src (link)"]);
    for (const path of ["linked.ts", "src/shelf.ts", "engine"]) expect(await fault(source.readText(path))).toBe("not_found path");
    const { index } = await buildCodebaseIndex(source);
    expect(index.skipped).toEqual([{ reason: "link", count: 3, bytes: 0, paths: ["engine", "linked.ts", "src"] }]);
    git(work, ["add", "linked.ts"]);
    git(work, ["-c", "user.name=Mira", "-c", "user.email=mira@example.org", "commit", "--quiet", "-m", "Link"]);
    expect((await createLocalSource(work, { ref: "HEAD" }).listFiles()).filter(({ link }) => link).map(({ path }) => path)).toEqual(["engine", "linked.ts"]);
  });
});

describe("a folder without git", () => {
  const files = { "tool.py": "def run():\n    return 1\n", "data/big.csv": "a,b\n", "build/out.js": "x", "node_modules/a/index.js": "x", ".gitignore": "build/\n*.tmp\n!keep.tmp\n", "keep.tmp": "", "drop.tmp": "", "data/.gitignore": "*.csv\n" };

  test("goes by its contents, and its own ignore rules hold", async () => {
    const [one, two] = [join(home, "tool"), join(home, "copy", "tool")];
    write(one, files);
    write(two, files);
    const source = createLocalSource(one);
    expect(await listed(source)).toEqual([".gitignore", "data/.gitignore", "keep.tmp", "tool.py"]);
    const { sha, ...rest } = await source.describe();
    expect(rest).toEqual({ kind: "local", owner: null, name: "tool", subpath: "", committedAt: null, ref: null, defaultBranch: null, description: null, homepage: null, license: null });
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    // What is ignored does not count.
    write(two, { "drop.tmp": "other" });
    expect((await createLocalSource(two).describe()).sha).toBe(sha);
    write(two, { "tool.py": "def run():\n    return 2\n" });
    expect((await createLocalSource(two).describe()).sha).not.toBe(sha);
    expect(await source.listCommits!(5)).toEqual([]);
    expect(await fault(createLocalSource(one, { ref: "main" }).describe())).toContain("is not in a git repository");
    expect(await fault(findCommit(one, "main"))).toContain("is not in a git repository");
    expect(await fault(createLocalSource(join(one, "nowhere")).describe())).toBe("not_found path");
    expect(await fault(createLocalSource(join(one, "tool.py")).describe())).toBe("not_found path");
  });

  test("is a project of its own when the repository around it ignores it, and needs no git on this computer", async () => {
    const around = join(home, "around");
    makeRepository(around, [{ on: "2025-02-03T09:00:00Z", message: "Start", files: { ".gitignore": "scratch/\n", "main.c": "int main(void) { return 0; }\n" } }]);
    write(join(around, "scratch", "tool"), files);
    expect(await createLocalSource(join(around, "scratch", "tool")).describe()).toMatchObject({ name: "tool", subpath: "" });
    expect(await listed(createLocalSource(join(around, "scratch", "tool")))).toContain("tool.py");
    const { PATH } = process.env;
    try {
      process.env.PATH = join(home, "nothing-here");
      expect(await listed(createLocalSource(around))).toEqual([".gitignore", "main.c"]);
    } finally { process.env.PATH = PATH; }
  });

  test("leaves out what git would", async () => {
    const name = fc.constantFrom("a", "b", "ab", "a.log", "b.log", "build", "a b", "#a", "!b", "a[1]", ".x");
    const tree = fc.dictionary(fc.array(name, { minLength: 1, maxLength: 4 }).map((parts) => parts.join("/")), fc.constant(""), { minKeys: 1, maxKeys: 9 });
    const part = fc.constantFrom("a", "b", "ab", "*", "**", "***", "?", "*.log", "a*", "*b", "build", "[ab]", "[!a]", "[a-b]*", "[[:alpha:]]", "[]a]", "[a", "\\#a", "\\!b", "a\\[1\\]", "a\\ b", ".*", "!b");
    const line = fc.record({ parts: fc.array(part, { minLength: 1, maxLength: 3 }), lead: fc.constantFrom("", "", "/", "!", "!/"), tail: fc.constantFrom("", "", "/", " ", "\\ ") }).map(({ parts, lead, tail }) => `${lead}${parts.join("/")}${tail}`);
    const lines = fc.array(fc.oneof({ weight: 8, arbitrary: line }, { weight: 1, arbitrary: fc.constantFrom("", "# all of it", "*") }), { maxLength: 5 }).map((all) => all.join("\n"));
    const store = join(home, "store.git");
    git(home, ["init", "--quiet", "--bare", store]);
    let run = 0;
    await fc.assert(fc.asyncProperty(tree, lines, lines, async (paths, top, inner) => {
      const root = join(home, "ignored", String(run += 1));
      // A name cannot be a file and a folder at once.
      const names = Object.keys(paths).filter((path) => !Object.keys(paths).some((other) => other.startsWith(`${path}/`)));
      write(root, { ...Object.fromEntries(names.map((path) => [path, ""])), ".gitignore": top });
      if (names.some((path) => path.startsWith("a/"))) write(root, { "a/.gitignore": inner });
      const says = git(home, ["--git-dir", store, "--work-tree", root, "ls-files", "-z", "--others", "--exclude-standard", "--", root]).split("\0").filter(Boolean).map((path) => path.replace(/^(?:\.\.\/)*ignored\/\d+\//, "")).sort();
      expect(await listed(createLocalSource(root))).toEqual(says);
    }), { numRuns: 120 });
  }, 60_000);
});

test("this project's own code is indexed from its folder, the same every time", async () => {
  const folder = join(import.meta.dir, "..", "src", "core");
  const [first, second] = [await buildCodebaseIndex(createLocalSource(folder)), await buildCodebaseIndex(createLocalSource(folder))];
  const { index } = first;
  expect(validateCodebaseIndex(index)).toBe(true);
  expect(JSON.stringify(second.index)).toBe(JSON.stringify(index));
  const at = (name: string) => index.files.findIndex(({ path }) => path === name || path === `src/core/${name}`);
  expect(index.files.length).toBeGreaterThan(50);
  expect(index.files[at("paths.ts")]!.symbols).toContainEqual(expect.objectContaining({ name: "keatingRoot", kind: "function", exported: true }));
  expect(index.files[at("project.ts")]!.imports.map(({ to }) => to)).toContain(at("paths.ts"));
  expect(index.stats.languages[0]!.language).toBe("typescript");
}, 30_000);
