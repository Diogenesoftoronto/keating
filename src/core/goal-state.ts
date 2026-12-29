import { readFile } from "node:fs/promises";
import type { LearnerGoal } from "./goals.js";
import { saveJsonState, withLock } from "./state-file.js";

function parseGoals(saved: unknown): LearnerGoal[] {
  if (!Array.isArray(saved)) throw new Error("Saved goals must be a list.");
  return saved as LearnerGoal[];
}

export async function loadGoals(filePath: string): Promise<LearnerGoal[]> {
  try { return parseGoals(JSON.parse(await readFile(filePath, "utf8"))); }
  catch { return []; }
}

export async function saveGoals(filePath: string, goals: LearnerGoal[]): Promise<void> {
  await saveJsonState(filePath, goals, parseGoals);
}

/** One writer at a time, so steps finished together are all kept. */
async function updateGoals<T>(filePath: string, change: (goals: LearnerGoal[]) => T): Promise<T> {
  return withLock(`${filePath}.lock`, "Goals are being saved elsewhere. Try again in a moment.", async () => {
    const goals = await loadGoals(filePath);
    const result = change(goals);
    await saveGoals(filePath, goals);
    return result;
  }, 5_000);
}

export async function upsertGoal(filePath: string, goal: LearnerGoal): Promise<LearnerGoal[]> {
  return updateGoals(filePath, (goals) => {
    const index = goals.findIndex((g) => g.id === goal.id);
    if (index >= 0) goals[index] = goal;
    else goals.push(goal);
    return goals;
  });
}

/** Change one saved goal as it is now, not as it was when a tool first read it. */
export async function updateGoal(filePath: string, id: string, change: (goal: LearnerGoal) => LearnerGoal): Promise<LearnerGoal | undefined> {
  return updateGoals(filePath, (goals) => {
    const index = goals.findIndex((goal) => goal.id === id);
    if (index < 0) return undefined;
    goals[index] = change(goals[index]!);
    return goals[index];
  });
}
