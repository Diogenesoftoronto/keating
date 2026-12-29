import { test, expect } from "bun:test";
import * as fc from "fast-check";
import { optimizePolicy } from "../src/core/ax-optimizer.js";
import { optimize, PolicyTrial, trialToPolicy, trialToWeights } from "../src/core/ax-trial.js";
import { DEFAULT_POLICY, clampPolicy } from "../src/core/policy.js";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ensureProjectScaffold } from "../src/core/project.js";
import { policyIsBounded, benchmarkScoresAreBounded, weightsAreBounded } from "./helpers.js";

for (const direction of ["maximize", "minimize"] as const) {
  test(`the search tries different policies and weights, and returns the ones that scored best (${direction})`, async () => {
    const tried: Array<{ formalism: number; policy: object; weights: object }> = [];
    const study = await optimize(async (trial) => {
      const policy = trialToPolicy(trial, "tried");
      const weights = trialToWeights(trial);
      expect(policyIsBounded(policy)).toBe(true);
      expect(weightsAreBounded(weights)).toBe(true);
      tried.push({ formalism: policy.formalism, policy, weights });
      // Two objectives that pull apart leave several trials on the frontier, so the best of them has to be chosen.
      return { formalism: policy.formalism, informality: (1 - policy.formalism) / 2 };
    }, { nTrials: 12, direction, seed: 7 });

    expect(new Set(tried.map(({ formalism }) => formalism)).size).toBe(12);
    expect(new Set(tried.map(({ weights }) => JSON.stringify(weights))).size).toBe(12);
    const best = [...tried].sort((a, b) => direction === "maximize" ? b.formalism - a.formalism : a.formalism - b.formalism)[0]!;
    const returned = new PolicyTrial(study.bestParams);
    expect(trialToPolicy(returned, "tried")).toEqual(best.policy as ReturnType<typeof trialToPolicy>);
    expect(trialToWeights(returned)).toEqual(best.weights as ReturnType<typeof trialToWeights>);
  });
}

test("GEPA policy optimizer runs and returns an evolution run", async () => {
  const origError = console.error;
  console.error = () => {};
  try {
    const workdir = await mkdtemp(join(tmpdir(), "keating-ax-opt-"));
    await ensureProjectScaffold(workdir);

    const result = await optimizePolicy(workdir, DEFAULT_POLICY, {
      nTrials: 2,
      objectives: ["score"]
    });

    expect(result.baseline).toBeDefined();
    expect(result.best).toBeDefined();
    expect(result.archive).toBeDefined();
    expect(typeof result.baseline.overallScore).toBe("number");
    expect(benchmarkScoresAreBounded(result.baseline)).toBe(true);
    expect(benchmarkScoresAreBounded(result.best)).toBe(true);
    expect(policyIsBounded(result.best.policy)).toBe(true);
    expect(policyIsBounded(result.archive.currentPolicy)).toBe(true);
  } finally {
    console.error = origError;
  }
}, 60000);

test("ALWAYS: GEPA optimizer result has non-negative candidate counts", async () => {
  const origError = console.error;
  console.error = () => {};
  try {
    const workdir = await mkdtemp(join(tmpdir(), "keating-ax-opt-"));
    await ensureProjectScaffold(workdir);

    const result = await optimizePolicy(workdir, DEFAULT_POLICY, {
      nTrials: 2,
      objectives: ["score"]
    });

    expect(result.exploredCandidates.length).toBeGreaterThanOrEqual(0);
    expect(result.acceptedCandidates.length).toBeGreaterThanOrEqual(0);
    expect(result.exploredCandidates.length).toBeGreaterThanOrEqual(result.acceptedCandidates.length);

    for (const candidate of result.exploredCandidates) {
      expect(policyIsBounded(candidate.policy)).toBe(true);
      expect(candidate.novelty).toBeGreaterThanOrEqual(0);
    }
  } finally {
    console.error = origError;
  }
}, 60000);
