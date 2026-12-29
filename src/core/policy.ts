import { readFile } from "node:fs/promises";

import { clampPolicy, DEFAULT_POLICY, parsePolicy } from "../../shared/pedagogy/policy.js";
import { saveJsonState } from "./state-file.js";
import { TeacherPolicy } from "./types.js";

export { clampPolicy, clampWeights, DEFAULT_POLICY, DEFAULT_WEIGHTS } from "../../shared/pedagogy/policy.js";

export function policySignature(policy: TeacherPolicy): string {
  return [
    policy.analogyDensity.toFixed(2),
    policy.socraticRatio.toFixed(2),
    policy.formalism.toFixed(2),
    policy.retrievalPractice.toFixed(2),
    String(policy.exerciseCount),
    policy.diagramBias.toFixed(2),
    policy.reflectionBias.toFixed(2),
    policy.interdisciplinaryBias.toFixed(2),
    policy.challengeRate.toFixed(2)
  ].join("|");
}

export async function loadPolicy(filePath: string): Promise<TeacherPolicy> {
  try {
    return parsePolicy(JSON.parse(await readFile(filePath, "utf8")));
  } catch {
    return DEFAULT_POLICY;
  }
}

export async function savePolicy(filePath: string, policy: TeacherPolicy): Promise<void> {
  await saveJsonState(filePath, clampPolicy(policy), parsePolicy);
}
