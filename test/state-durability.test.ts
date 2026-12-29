import { afterEach, expect, test } from "bun:test";
import { chmod, lstat, mkdtemp, readdir, readFile, rm, stat, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadGoals, upsertGoal } from "../src/core/goal-state.js";
import { buildGoal } from "../src/core/goals.js";
import { loadLearnerMemory, rememberLearnerMemory } from "../src/core/learner-memory.js";
import { loadLearnerState, saveLearnerState } from "../src/core/learner-state.js";
import { startLearningCheck, submitLearningCheck } from "../src/core/learning-checks.js";
import { goalsStatePath, learnerMemoryPath, learnerStatePath, stateDir } from "../src/core/paths.js";
import { ensureProjectScaffold } from "../src/core/project.js";
import { activeTeachingPrompt } from "../src/core/teaching-evolution.js";
import { FileEvolutionStore } from "../src/core/teaching-evolution-store.js";
import { feedbackTools } from "../src/pi/hyper-teacher/tools/feedback.js";
import { goalTools } from "../src/pi/hyper-teacher/tools/goals.js";
import { setActiveCtx } from "../src/pi/hyper-teacher/tools/shared.js";

const directories: string[] = [];
afterEach(async () => {
  setActiveCtx(null);
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function project(): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "keating-state-"));
  directories.push(cwd);
  await ensureProjectScaffold(cwd);
  setActiveCtx({ cwd });
  return cwd;
}

const call = (name: string, params: Record<string, unknown>) =>
  [...feedbackTools, ...goalTools].find((tool) => tool.name === name)!.execute(name, params, undefined, undefined, undefined);

/** Everything the learner could still open by hand next to a state file. */
const beside = async (path: string) => Promise.all((await readdir(dirname(path))).map(async (name) => {
  const file = join(dirname(path), name);
  return (await stat(file)).isFile() ? readFile(file, "utf8") : "";
}));

test("a learner file that cannot be read is set aside, not erased by the next save", async () => {
  for (const damaged of ['{"feedback":[{"topic":"fractions","signal":"conf', '{"feedback":"three thumbs up"}', "[]"]) {
    const path = learnerStatePath(await project());
    await writeFile(path, damaged);
    await call("feedback", { signal: "up", topic: "ratios" });
    expect((await loadLearnerState(path)).feedback.map(({ topic }) => topic)).toEqual(["ratios"]);
    expect(await beside(path)).toContain(damaged);
  }
});

test("goals that cannot be read are set aside too", async () => {
  const path = goalsStatePath(await project());
  const damaged = '[{"id":"goal-1","title":"Bake bread","steps":[';
  await writeFile(path, damaged);
  await call("set_learner_goal", { title: "Repair a bicycle" });
  expect((await loadGoals(path)).map(({ title }) => title)).toEqual(["Repair a bicycle"]);
  expect(await beside(path)).toContain(damaged);
});

test("tools that finish together all keep their change", async () => {
  const cwd = await project();
  await Promise.all(["ratios", "angles", "levers", "tides"].map((topic) => call("feedback", { signal: "up", topic })));
  expect((await loadLearnerState(learnerStatePath(cwd))).feedback.map(({ topic }) => topic).sort()).toEqual(["angles", "levers", "ratios", "tides"]);

  const goal = buildGoal({ title: "Bake bread", steps: [{ title: "Weigh flour" }, { title: "Shape a loaf" }] });
  await Promise.all([upsertGoal(goalsStatePath(cwd), goal), call("set_learner_goal", { title: "Repair a bicycle" })]);
  await Promise.all(goal.steps.map((step) => call("update_goal_step", { goal_id: goal.id, step_id: step.id, status: "done" })));
  const goals = await loadGoals(goalsStatePath(cwd));
  expect(goals.map(({ title }) => title).sort()).toEqual(["Bake bread", "Repair a bicycle"]);
  expect(goals.find(({ id }) => id === goal.id)!.steps.map(({ status }) => status)).toEqual(["done", "done"]);
});

test("a save keeps the file's permissions and follows a link to where the learner keeps it", async () => {
  const cwd = await project();
  const path = learnerStatePath(cwd);
  const state = await loadLearnerState(path);
  await saveLearnerState(path, state);
  await chmod(path, 0o600);
  await saveLearnerState(path, state);
  expect((await stat(path)).mode & 0o777).toBe(0o600);

  const elsewhere = join(cwd, "synced.json");
  await rm(path);
  await writeFile(elsewhere, JSON.stringify(state));
  await symlink(elsewhere, path);
  await call("feedback", { signal: "up", topic: "ratios" });
  expect((await lstat(path)).isSymbolicLink()).toBe(true);
  expect(JSON.parse(await readFile(elsewhere, "utf8")).feedback).toHaveLength(1);
});

/** What a killed process of an earlier version leaves behind: an empty lock file nobody will remove. */
async function abandonLock(path: string): Promise<void> {
  await writeFile(path, "");
  const crashed = new Date(Date.now() - 10 * 60_000);
  await utimes(path, crashed, crashed);
}

test("a lock left by a crash does not end learner memory for good", async () => {
  const cwd = await project();
  const session = { getSessionId: () => "session", getBranch: () => [{ type: "message", id: "said", message: { role: "user", content: "I prefer diagrams." } }] };
  const remember = () => rememberLearnerMemory(cwd, { category: "learning-preference", value: "Prefers diagrams", source: "explicit", evidence: "I prefer diagrams." }, session);
  await remember();
  await abandonLock(`${learnerMemoryPath(cwd)}.lock`);
  await remember();
  expect(await loadLearnerMemory(cwd)).toHaveLength(1);
});

test("a lock left by a crash does not close a learning check for good", async () => {
  const cwd = await project();
  const check = await startLearningCheck(cwd, { topic: "fractions", revisionId: "rev-1" });
  await abandonLock(join(stateDir(cwd), "learning-checks", `${check.id}.json.lock`));
  const answers = Object.fromEntries(check.stages.find(({ stage }) => stage === "precheck")!.items.map(({ id }) => [id, "1/5"]));
  expect((await submitLearningCheck(cwd, check.id, { stage: "precheck", answers, assistance: "none" })).id).toBe(check.id);
});

test("a teaching revision cut short by a crash is written again, not treated as a conflict", async () => {
  const cwd = await project();
  const { revisionId } = await activeTeachingPrompt(cwd);
  const store = new FileEvolutionStore(cwd);
  const key = `revisions/${revisionId.slice("sha256:".length)}`;
  const saved = await store.read<Record<string, unknown>>(key);
  await truncate(join(store.directory, `${key}.json`), 40);
  expect((await activeTeachingPrompt(cwd)).revisionId).toBe(revisionId);
  expect(await store.read<Record<string, unknown>>(key)).toMatchObject({ id: revisionId, basePrompt: saved!.basePrompt });
  await expect(store.put(key, { ...saved, basePrompt: "another prompt" })).rejects.toThrow("immutable_evolution_record_conflict");
});
