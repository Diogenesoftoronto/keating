import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { blameLines, openRepository } from "../src/core/codebase-git.js";
import { createLocalSource } from "../src/core/codebase-source.js";
import { readFolderHistory } from "../src/core/codebase-story.js";
import { gitReading } from "../src/core/git-reading.js";
import { git, makeRepository } from "./fixtures/codebase-repository.js";

let home: string;
let root: string;
let first: string;
const source = "export const answer = 42;\n";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "keating-read-"));
  root = join(home, "example");
  [first] = makeRepository(root, [
    { on: "2025-01-01T00:00:00Z", message: "An answer", files: { "src/a.ts": source } },
    { on: "2025-01-02T00:00:00Z", message: "A reader", files: { "src/b.ts": "import './a';\n" } },
  ]);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("the index, history, blame and film reader do not load a project's commands", async () => {
  const marker = join(home, "called");
  const command = join(home, "helper");
  writeFileSync(command, '#!/bin/sh\ntouch "$(dirname "$0")/called"\ncat\n', { mode: 0o755 });
  writeFileSync(join(root, ".gitattributes"), "*.ts filter=example diff=example\n");
  writeFileSync(join(root, "src/a.ts"), source + "// still here\n");
  writeFileSync(join(root, ".git/info/exclude"), "private.txt\n");
  writeFileSync(join(root, "private.txt"), "local\n");
  for (const key of ["core.fsmonitor", "filter.example.clean", "diff.example.command", "diff.example.textconv", "hook.example.command"]) {
    git(root, ["config", key, command]);
  }
  git(root, ["config", "hook.example.event", "post-index-change"]);
  git(root, ["config", "filter.example.required", "true"]);
  git(root, ["config", "core.worktree", home]);
  const original = readFileSync(join(root, ".git/index"));
  const repo = await openRepository(root);
  const now = createLocalSource(root);
  expect((await now.describe()).dirty).toBe(true);
  expect((await now.listFiles()).map(({ path }) => path).sort()).toEqual([".gitattributes", "src/a.ts", "src/b.ts"]);
  expect((await readFolderHistory(root, { now: Date.now })).history.commits).toHaveLength(2);
  expect((await blameLines(repo, "src/a.ts", { startLine: 1, endLine: 1 }))[0]?.commit).toBe(first);
  expect(await createLocalSource(root, { ref: first }).readText("src/a.ts")).toBe(source);
  expect(gitReading(join(root, "src")).blob("HEAD", "a.ts", 4096)).toBe(source);
  expect(existsSync(marker)).toBe(false);
  expect(readFileSync(join(root, ".git/index"))).toEqual(original);
});

test("packed refs and a linked worktree keep their own HEAD, prefix and index", async () => {
  const other = join(home, "other");
  git(root, ["tag", "start", first]);
  git(root, ["pack-refs", "--all"]);
  git(root, ["worktree", "add", "-q", "--detach", other, "start"]);
  const [main, old] = await Promise.all([openRepository(root), openRepository(join(other, "src"))]);
  expect(main.head).not.toBe(first);
  expect(old).toMatchObject({ head: first, prefix: "src/" });
  expect((await createLocalSource(other).describe()).sha).toBe(first);
  expect(await createLocalSource(root, { ref: "start" }).readText("src/a.ts")).toBe(source);
  expect(await main.run(["rev-parse", "HEAD"])).toBe(main.head + "\n");
});

test("inherited Git overrides cannot redirect one reading to another checkout", async () => {
  const saved = process.env.GIT_DIR;
  try {
    process.env.GIT_DIR = join(home, "not-the-project");
    const repository = await openRepository(root);
    expect(repository.head).toBeTruthy();
    expect(await repository.run(["ls-files"])).toBe("src/a.ts\nsrc/b.ts\n");
    expect(process.env.GIT_DIR).toBe(join(home, "not-the-project"));
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
  }
});
