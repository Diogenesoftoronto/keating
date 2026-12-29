import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cliCommandSpecs } from "../src/core/commands.js";
import { recordFeedback, recordQuizResult, updateLearnerState } from "../src/core/learner-state.js";
import { learnerStatePath, stateDir } from "../src/core/paths.js";
import { improveAccept, improveArtifact, improveHistory, improveReject } from "../src/core/project.js";
import { improvementArchivePath } from "../src/core/self-improve.js";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

/** A checkout whose learner failed a quiz on derivatives and was lost on entropy. */
async function checkout() {
  const cwd = await mkdtemp(join(tmpdir(), "keating-improve-"));
  directories.push(cwd);
  for (const name of ["topics", "lesson-plan", "mutation"]) await source(cwd, name, `// ${name} as committed\n`);
  await updateLearnerState(learnerStatePath(cwd), (state) => {
    recordQuizResult(state, "derivative", 1, 5);
    for (let index = 0; index < 3; index += 1) recordFeedback(state, "entropy", "confused");
  });
  return cwd;
}
async function source(cwd: string, name: string, text: string) {
  const file = join(cwd, "src/core", `${name}.ts`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}
const read = (cwd: string, name: string) => readFile(join(cwd, "src/core", `${name}.ts`), "utf8");

describe("a self-improvement proposal", () => {
  test("names measured weak spots, the furthest from its target first, and no unmeasured one", async () => {
    const { proposal } = await improveArtifact(await checkout());
    expect(proposal.targets.map(({ metric, currentValue }) => [metric, Number(currentValue.toFixed(2))])).toEqual([
      ["meanConfusion", 1], ["meanScore", 20], ["meanEngagement", 0.35],
    ]);
  });

  test("is not written when no evidence shows a weak spot", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-improve-"));
    directories.push(cwd);
    await expect(improveArtifact(cwd)).rejects.toThrow("Nothing to propose");
    expect(await improveHistory(cwd)).toContain("No proposals yet");
  });

  test("sends the reader only to files and commands that exist, and to fresh episodes for the comparison", async () => {
    const { proposal } = await improveArtifact(await checkout());
    const files = proposal.instructions.match(/(?:src|\.keating)\/[\w./-]+\.\w+/g)!;
    expect(files.filter((file) => !existsSync(join(import.meta.dir, "..", file)))).toEqual([]);
    const commands = [...proposal.instructions.matchAll(/(?:main\.ts|keating) ([a-z-]+)/g)].map((match) => match[1]);
    expect(commands.filter((name) => !cliCommandSpecs.some((spec) => spec.name === name))).toEqual([]);
    expect(commands).toContain("teaching-bench");
  });

  test("is accepted or rejected once, by its own ID", async () => {
    const cwd = await checkout(), { proposal } = await improveArtifact(cwd);
    expect(await improveHistory(cwd)).toContain(`${proposal.id} — PENDING`);
    await expect(improveAccept(cwd, "improve-typo")).rejects.toThrow("improve-typo");
    await expect(improveReject(cwd, "improve-typo")).rejects.toThrow("improve-typo");
    await improveAccept(cwd, proposal.id);
    await expect(improveAccept(cwd, proposal.id)).rejects.toThrow("already accepted");
    await expect(improveReject(cwd, proposal.id)).rejects.toThrow("already accepted");
    const history = await improveHistory(cwd);
    expect(history).toContain("- Proposals: 1 (0 pending, 1 accepted, 0 rejected)");
    expect(history).toContain(`${proposal.id} — ACCEPTED`);
  });

  test("puts back only its own files when rejected, and keeps the version it replaces", async () => {
    const cwd = await checkout(), { proposal } = await improveArtifact(cwd);
    await source(cwd, "topics", "// topics, changed for the proposal\n");
    await source(cwd, "mutation", "// mutation, somebody's own work\n");
    const { restored, keptIn } = await improveReject(cwd, proposal.id);
    expect(restored).toEqual(["src/core/topics.ts"]);
    expect(await read(cwd, "topics")).toBe("// topics as committed\n");
    expect(await read(cwd, "mutation")).toBe("// mutation, somebody's own work\n");
    expect(await readFile(join(keptIn!, "src__core__topics.ts"), "utf8")).toBe("// topics, changed for the proposal\n");
  });

  test("keeps source copies out of its archive, and still undoes a proposal from an archive that holds them", async () => {
    const cwd = await checkout(), path = improvementArchivePath(cwd);
    await improveArtifact(cwd);
    expect(await readFile(path, "utf8")).not.toContain("as committed");
    const older = { id: "improve-older-1", timestamp: "2026-01-01T00:00:00.000Z", targets: [{ file: "src/core/topics.ts", region: "r", weakness: "w", metric: "m", currentValue: 0, rationale: "" }],
      hypothesis: "h", instructions: "", baselineScore: 12, status: "pending" };
    const copy = (name: string) => ({ file: `/elsewhere/src/core/${name}.ts`, relativePath: `src/core/${name}.ts`, content: `// ${name}, older\n`, snapshotAt: older.timestamp });
    await writeFile(path, JSON.stringify({ attempts: [{ proposal: older, snapshots: [copy("topics"), copy("mutation")], baselineScore: 12, afterScore: null, scoreDelta: null,
      accepted: false, rollbackPerformed: false, completedAt: null }], totalAccepted: 0, totalRejected: 0, cumulativeImprovement: 0 }));
    expect((await improveReject(cwd, older.id)).restored).toEqual(["src/core/topics.ts"]);
    expect([await read(cwd, "topics"), await read(cwd, "mutation")]).toEqual(["// topics, older\n", "// mutation as committed\n"]);
  });

  test("does not erase an archive it cannot read, or a proposal written at the same moment", async () => {
    const cwd = await checkout();
    await mkdir(stateDir(cwd), { recursive: true });
    await writeFile(improvementArchivePath(cwd), "{ damaged");
    await Promise.all([improveArtifact(cwd), improveArtifact(cwd)]);
    expect((await readdir(stateDir(cwd))).filter((name) => name.startsWith("improvement-archive.json.unreadable-"))).toHaveLength(1);
    expect(await improveHistory(cwd)).toContain("- Proposals: 2 (2 pending");
  });
});
