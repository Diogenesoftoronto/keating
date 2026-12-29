import { expect, test } from "bun:test";
import { promptHeuristicBaseline } from "../../../shared/pedagogy/prompt-judgement";
import { evolvePromptTemplate, evolvePromptTemplateWithEvaluator } from "../keating/core";
import type { KeatingStorage } from "../keating/storage";

if (typeof (globalThis as { DOMMatrix?: unknown }).DOMMatrix === "undefined") {
  (globalThis as { DOMMatrix: new () => unknown }).DOMMatrix = class DOMMatrix {};
}

const offline = {
  runtime: { settings: { backend: "off" as const, localModelId: "local", gatewayPath: "/api/judgement" }, policy: { calibration: { entries: {} }, tiers: [] } },
  store: { put: async () => {} },
};

test("each revision adds instructions the prompt does not have yet, and says none of them twice", async () => {
  const { KEATING_SYSTEM_PROMPT } = await import("../keating/browser-tools/prompt");
  for (const prompt of [KEATING_SYSTEM_PROMPT, "Teach the topic."]) {
    const prompts = evolvePromptTemplate(prompt).exploredCandidates.map((candidate) => candidate.prompt);
    expect(new Set([prompt, ...prompts]).size).toBe(5);
    for (const revision of prompts) {
      expect(revision).toStartWith(prompt);
      const added = revision.slice(prompt.length).split("\n").filter((line) => line.trim());
      expect(new Set(added).size).toBe(added.length);
    }
  }
});

test("prompt_evolve starts from the score prompt_eval gives the same prompt", async () => {
  const { createImprovementTools } = await import("../keating/browser-tools/improvement");
  const { KEATING_SYSTEM_PROMPT } = await import("../keating/browser-tools/prompt");
  const tools = createImprovementTools({ savePromptEvolution: async () => {} } as unknown as KeatingStorage, {}, async () => [], offline);
  const text = async (name: string, params: Record<string, unknown>) =>
    JSON.stringify(await tools.find((tool) => tool.name === name)!.execute(name, params));
  const evaluated = (await text("prompt_eval", { prompt: KEATING_SYSTEM_PROMPT })).match(/\*\*Score:\*\* ([\d.]+)/)![1];
  expect((await text("prompt_evolve", { name: "learn" })).match(/Baseline score: ([\d.]+)/)![1]).toBe(evaluated);
  expect(evolvePromptTemplate("Verify each source.").baselineScore).toBe(promptHeuristicBaseline("Verify each source.").score);
});

test("a revision that scores no higher is reported as no improvement and never accepted", async () => {
  const level = promptHeuristicBaseline("Teach the topic.");
  const run = await evolvePromptTemplateWithEvaluator("Teach the topic.", "learn", async () => level);
  expect(run.exploredCandidates).toHaveLength(4);
  expect(run.acceptedCandidates).toEqual([]);

  const { promptEvolutionToMarkdown } = await import("../keating/core");
  const report = promptEvolutionToMarkdown(run);
  expect(report).toContain("- Accepted: no");
  expect(report).not.toContain("## Evolved Prompt");
});

test("prompt_evolve says that it proposed a revision and changed nothing", async () => {
  const { createImprovementTools } = await import("../keating/browser-tools/improvement");
  const tool = createImprovementTools({ savePromptEvolution: async () => {} } as unknown as KeatingStorage, {}, async () => [], offline)
    .find((entry) => entry.name === "prompt_evolve")!;
  const result = await tool.execute("evolve", { name: "learn" }) as { content: Array<{ text: string }> };
  const summary = result.content[0]!.text.split("\n")[0]!;
  expect(summary).not.toContain("evolved");
  expect(summary).toContain("proposal");
  expect(summary).toContain("unchanged");
});
