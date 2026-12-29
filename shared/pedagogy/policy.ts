/** The teaching policy every tutor starts from, and the bounds each saved or generated one is held to. */
import type { SimulationWeights, TeacherPolicy } from "./types.js";

export const DEFAULT_POLICY: TeacherPolicy = {
  name: "keating-default",
  analogyDensity: 0.72,
  socraticRatio: 0.66,
  formalism: 0.64,
  retrievalPractice: 0.74,
  exerciseCount: 3,
  diagramBias: 0.7,
  reflectionBias: 0.68,
  interdisciplinaryBias: 0.62,
  challengeRate: 0.58,
};

export const DEFAULT_WEIGHTS: SimulationWeights = {
  masteryGain: 0.34,
  retention: 0.20,
  engagement: 0.16,
  transfer: 0.16,
  confusion: 0.14,
};

const WEIGHT_NAMES = Object.keys(DEFAULT_WEIGHTS) as Array<keyof SimulationWeights>;

function mapWeights(weights: SimulationWeights, change: (value: number) => number): SimulationWeights {
  return Object.fromEntries(WEIGHT_NAMES.map((name) => [name, change(weights[name])])) as unknown as SimulationWeights;
}

/** Weights that add up to one, each at least 0.01 where that needs a correction. */
export function clampWeights(weights: SimulationWeights): SimulationWeights {
  const total = (values: SimulationWeights) => WEIGHT_NAMES.reduce((sum, name) => sum + values[name], 0);
  const sum = total(weights);
  if (!Number.isFinite(sum) || sum === 0) return { ...DEFAULT_WEIGHTS };
  if (Math.abs(sum - 1) < 0.001 && WEIGHT_NAMES.every((name) => weights[name] >= 0 && weights[name] <= 1)) return { ...weights };
  const normalized = mapWeights(weights, (value) => value / sum);
  if (WEIGHT_NAMES.every((name) => normalized[name] >= 0.01 && normalized[name] <= 1)) return normalized;
  const clamped = mapWeights(normalized, (value) => Math.min(1, Math.max(0.01, value)));
  const clampedSum = total(clamped);
  return mapWeights(clamped, (value) => value / clampedSum);
}

/** Scalars in [0, 1] and one to five whole exercises. A setting that is missing or not a number becomes the default. */
export function clampPolicy(policy: TeacherPolicy): TeacherPolicy {
  const setting = (name: Exclude<keyof TeacherPolicy, "name">, low = 0, high = 1): number => {
    const value = policy[name];
    return Math.min(high, Math.max(low, typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_POLICY[name]));
  };
  return {
    ...policy,
    analogyDensity: setting("analogyDensity"),
    socraticRatio: setting("socraticRatio"),
    formalism: setting("formalism"),
    retrievalPractice: setting("retrievalPractice"),
    exerciseCount: Math.round(setting("exerciseCount", 1, 5)),
    diagramBias: setting("diagramBias"),
    reflectionBias: setting("reflectionBias"),
    interdisciplinaryBias: setting("interdisciplinaryBias"),
    challengeRate: setting("challengeRate"),
  };
}

/** Read a saved policy. Throws unless it is an object, so damage is never mistaken for a choice. */
export function parsePolicy(saved: unknown): TeacherPolicy {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error("A teaching policy must be an object.");
  const name = (saved as Partial<TeacherPolicy>).name;
  return clampPolicy({ ...saved, name: typeof name === "string" && name.trim() ? name : DEFAULT_POLICY.name } as TeacherPolicy);
}
