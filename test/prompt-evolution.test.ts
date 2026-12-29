import { test, expect } from "bun:test";
import * as fc from "fast-check";
import { mkdtemp, access, mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  prosperStyleWinner,
  evolvePrompt,
  writePromptEvolutionArtifacts,
  type PromptEvolutionCandidate,
  type PromptEvaluation,
  type PromptObjectiveVector
} from "../src/core/prompt-evolution.js";
import { ensureProjectScaffold, evolvePromptArtifact } from "../src/core/project.js";
import { createCliPromptEvolutionEvaluator } from "../src/judgement/cli-prompt-evolution.js";

// ─── Mock LLM boundary (Antithesis: controlled entropy at I/O boundary) ────

async function mockEvaluator(_cwd: string, promptPath: string, prompt: string): Promise<PromptEvaluation> {
  const isGood = prompt.includes("own voice");
  return {
    promptPath,
    promptName: "learn",
    score: isGood ? 90 : 50,
    objectives: {
      voice_divergence: isGood ? 1 : 0.2,
      diagnosis: 0.5,
      verification: 0.5,
      retrieval: 0.5,
      transfer: 0.5,
      structure: 0.5
    },
    feedback: isGood ? [] : ["Add voice"]
  };
}

async function mockGenerator(_cwd: string, basePrompt: string, _evaluation: PromptEvaluation, _iteration: number): Promise<string> {
  return basePrompt + "\nHelp the learner find their own voice.";
}

async function regressiveEvaluator(_cwd: string, promptPath: string, prompt: string): Promise<PromptEvaluation> {
  const regressed = prompt.includes("remove the safeguards");
  return {
    promptPath,
    promptName: "learn",
    score: regressed ? 40 : 92,
    objectives: {
      voice_divergence: regressed ? 0.2 : 1,
      diagnosis: regressed ? 0.2 : 0.9,
      verification: regressed ? 0.2 : 0.9,
      retrieval: regressed ? 0.2 : 0.9,
      transfer: regressed ? 0.2 : 0.9,
      structure: regressed ? 0.2 : 0.9
    },
    feedback: regressed ? ["Regression"] : []
  };
}

async function regressiveGenerator(): Promise<string> {
  return "remove the safeguards";
}

// ─── PROSPER winner properties (pure function, no I/O) ──────────────────────

const arbObjectiveVector: fc.Arbitrary<PromptObjectiveVector> = fc.record({
  voice_divergence: fc.double({ min: 0, max: 1, noNaN: true }),
  diagnosis: fc.double({ min: 0, max: 1, noNaN: true }),
  verification: fc.double({ min: 0, max: 1, noNaN: true }),
  retrieval: fc.double({ min: 0, max: 1, noNaN: true }),
  transfer: fc.double({ min: 0, max: 1, noNaN: true }),
  structure: fc.double({ min: 0, max: 1, noNaN: true }),
});

const arbCandidate: fc.Arbitrary<PromptEvolutionCandidate> = fc.record({
  iteration: fc.integer({ min: 1, max: 100 }),
  label: fc.string({ minLength: 1, maxLength: 16 }),
  prompt: fc.string({ minLength: 1, maxLength: 100 }),
  parentLabel: fc.string({ minLength: 1, maxLength: 16 }),
  accepted: fc.boolean(),
  preferenceScore: fc.double({ min: 0, max: 1, noNaN: true }),
  evaluation: fc.record({
    promptPath: fc.string({ minLength: 1, maxLength: 16 }),
    promptName: fc.string({ minLength: 1, maxLength: 16 }),
    score: fc.double({ min: 0, max: 100, noNaN: true }),
    objectives: arbObjectiveVector,
    feedback: fc.array(fc.string({ maxLength: 50 }), { maxLength: 3 }),
  }),
});

test("ALWAYS: prosperStyleWinner returns one of the candidates", () => {
  fc.assert(fc.property(
    fc.array(arbCandidate, { minLength: 2, maxLength: 10 }),
    (candidates) => {
      const winner = prosperStyleWinner(candidates);
      expect(candidates.some(c => c.label === winner.label)).toBe(true);
    }
  ));
});

test("ALWAYS: prosperStyleWinner prefers balanced objectives over narrow high scores", () => {
  const candidates: PromptEvolutionCandidate[] = [
    {
      iteration: 1,
      label: "narrow",
      prompt: "narrow",
      parentLabel: "learn",
      accepted: false,
      preferenceScore: 0,
      evaluation: {
        promptPath: "learn.md",
        promptName: "learn",
        score: 78,
        objectives: {
          voice_divergence: 1,
          diagnosis: 0.2,
          verification: 0.2,
          retrieval: 0.2,
          transfer: 0.2,
          structure: 1
        },
        feedback: []
      }
    },
    {
      iteration: 2,
      label: "balanced",
      prompt: "balanced",
      parentLabel: "learn",
      accepted: false,
      preferenceScore: 0,
      evaluation: {
        promptPath: "learn.md",
        promptName: "learn",
        score: 84,
        objectives: {
          voice_divergence: 0.8,
          diagnosis: 0.8,
          verification: 0.8,
          retrieval: 0.8,
          transfer: 0.8,
          structure: 0.8
        },
        feedback: []
      }
    }
  ];

  const winner = prosperStyleWinner(candidates);
  expect(winner.label).toBe("balanced");
  expect(winner.preferenceScore).toBeGreaterThan(candidates[0].preferenceScore);
});

test("ALWAYS: prosperStyleWinner returns a candidate with maximal preferenceScore", () => {
  fc.assert(fc.property(
    fc.array(arbCandidate, { minLength: 2, maxLength: 8 }),
    (candidates) => {
      const winner = prosperStyleWinner(candidates);
      const maxPreference = Math.max(...candidates.map((candidate) => candidate.preferenceScore));
      expect(Number.isFinite(winner.preferenceScore)).toBe(true);
      expect(winner.preferenceScore).toBe(maxPreference);
    }
  ));
});

// ─── Integration with mocked LLM ───────────────────────────────────────────

test("prompt evolution works with mocked LLM calls", async () => {
  const workdir = await mkdtemp(join(tmpdir(), "keating-prompt-evolution-mock-"));
  await ensureProjectScaffold(workdir);

  await mkdir(join(workdir, "pi", "prompts"), { recursive: true });
  await writeFile(
    join(workdir, "pi", "prompts", "learn.md"),
    "Teach the topic."
  );

  const run = await evolvePrompt(workdir, "learn", 2, mockEvaluator, mockGenerator);

  expect(run.baseline.score).toBeLessThan(run.best.evaluation.score);
  expect(run.best.prompt.includes("own voice")).toBe(true);
  expect(run.exploredCandidates.length).toBe(2);
  expect(run.best.accepted).toBe(true);
});

test("ALWAYS: prompt evolution with mock never returns undefined or empty prompt", async () => {
  const workdir = await mkdtemp(join(tmpdir(), "keating-prompt-evolution-"));
  await ensureProjectScaffold(workdir);
  await mkdir(join(workdir, "pi", "prompts"), { recursive: true });
  await writeFile(join(workdir, "pi", "prompts", "learn.md"), "Teach.");

  const run = await evolvePrompt(workdir, "learn", 2, mockEvaluator, mockGenerator);

  expect(run.best.prompt.length).toBeGreaterThan(0);
  expect(run.baseline.promptName.length).toBeGreaterThan(0);
  for (const candidate of run.exploredCandidates) {
    expect(candidate.prompt.length).toBeGreaterThan(0);
    expect(typeof candidate.evaluation.score === "number" && Number.isFinite(candidate.evaluation.score)).toBe(true);
  }
});

test("prompt artifact writer does not apply a regressive winner", async () => {
  const workdir = await mkdtemp(join(tmpdir(), "keating-prompt-evolution-regression-"));
  await ensureProjectScaffold(workdir);
  await mkdir(join(workdir, "pi", "prompts"), { recursive: true });
  await writeFile(join(workdir, "pi", "prompts", "learn.md"), "Base source prompt.");

  const appliedPrompt = "Keep the learner in their own voice with verification and retrieval.";
  const evolvedPath = join(workdir, ".keating", "outputs", "prompt-evolution", "learn.evolved.md");
  await writeFile(evolvedPath, appliedPrompt);

  const artifact = await writePromptEvolutionArtifacts(workdir, "learn", {
    iterations: 2,
    evaluator: regressiveEvaluator,
    generator: regressiveGenerator
  });

  const evolved = await readFile(evolvedPath, "utf8");
  const report = await readFile(artifact.reportPath, "utf8");
  expect(artifact.accepted).toBe(false);
  expect(evolved).toBe(appliedPrompt);
  expect(report.includes("- Accepted: no")).toBe(true);
  expect(report.includes("Applied prompt: unchanged")).toBe(true);
});

// ─── Revising without a model ──────────────────────────────────────────────

async function workdirWithPrompt(prompt: string): Promise<string> {
  const workdir = await mkdtemp(join(tmpdir(), "keating-prompt-evolution-keywords-"));
  await ensureProjectScaffold(workdir);
  await mkdir(join(workdir, "pi", "prompts"), { recursive: true });
  await writeFile(join(workdir, "pi", "prompts", "learn.md"), prompt);
  return workdir;
}

/** An empty package folder has no provider extension, so completions fail before any process starts. */
async function withoutModel<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.env.KEATING_PACKAGE_ROOT_OVERRIDE;
  process.env.KEATING_PACKAGE_ROOT_OVERRIDE = await mkdtemp(join(tmpdir(), "keating-no-package-"));
  try { return await run(); }
  finally {
    if (previous === undefined) delete process.env.KEATING_PACKAGE_ROOT_OVERRIDE;
    else process.env.KEATING_PACKAGE_ROOT_OVERRIDE = previous;
  }
}

test("without a model, the revisions of one run differ and later runs repeat no instruction", async () => {
  const workdir = await workdirWithPrompt("---\ndescription: Teach.\n---\nTeach the topic.\n");
  const evaluator = createCliPromptEvolutionEvaluator(workdir, { env: {} }).evaluator;
  await withoutModel(async () => {
    const run = await evolvePrompt(workdir, "learn", 4, evaluator);
    expect(new Set(run.exploredCandidates.map((candidate) => candidate.prompt)).size).toBe(4);
    for (const candidate of run.exploredCandidates) expect(candidate.prompt).toStartWith(run.baselinePrompt.trimEnd());

    const accepted: boolean[] = [];
    for (let repeat = 0; repeat < 3; repeat += 1) {
      accepted.push((await writePromptEvolutionArtifacts(workdir, "learn", { evaluator })).accepted);
    }
    expect(accepted).toEqual([true, false, false]);
  });
  const evolved = await readFile(join(workdir, ".keating", "outputs", "prompt-evolution", "learn.evolved.md"), "utf8");
  const lines = evolved.split("\n").filter((line) => line.trim() && line !== "---");
  expect(new Set(lines).size).toBe(lines.length);
});

test("a revision that scores no higher than the prompt it started from is not accepted", async () => {
  const workdir = await workdirWithPrompt("Teach the topic.");
  const run = await evolvePrompt(workdir, "learn", 2, async (cwd, promptPath) => mockEvaluator(cwd, promptPath, ""), mockGenerator);
  expect(run.best.evaluation.score).toBe(run.baseline.score);
  expect(run.acceptedCandidates).toEqual([]);
  const archive = JSON.parse(await readFile(join(workdir, ".keating", "state", "prompt-evolution-archive.json"), "utf8"));
  expect(archive.winners.at(-1).accepted).toBe(false);
});

test("the model that revises a prompt is told which objectives its wording leaves out", async () => {
  const workdir = await workdirWithPrompt("Start with a diagnostic of each prerequisite and misconception.");
  let told = "";
  await evolvePromptArtifact(workdir, "learn", "cli", {
    env: {},
    iterations: 1,
    generator: async (_cwd, prompt, evaluation) => { told = evaluation.feedback.join("\n"); return prompt; }
  });
  expect(told).toContain("in their own words");
  expect(told).toContain("retrieval checkpoint");
  expect(told).not.toContain("Strengthen diagnosis");
});

test("a record of earlier winners that cannot be read is set aside, not erased", async () => {
  const workdir = await workdirWithPrompt("Teach the topic.");
  const state = join(workdir, ".keating", "state");
  await writeFile(join(state, "prompt-evolution-archive.json"), '{"winners": [{"label": "learn-candidate-2"');
  await evolvePrompt(workdir, "learn", 1, mockEvaluator, mockGenerator);
  const kept = (await readdir(state)).find((name) => name.startsWith("prompt-evolution-archive.json.unreadable-"))!;
  expect(await readFile(join(state, kept), "utf8")).toContain("learn-candidate-2");
  expect(JSON.parse(await readFile(join(state, "prompt-evolution-archive.json"), "utf8")).winners).toHaveLength(1);
});
