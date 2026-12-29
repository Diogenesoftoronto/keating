import { describe, expect, test } from "bun:test";

import { formatModelContextWindow, modelChoices, modelKey, modelName, modelPickerTitle } from "../src/tui/model-picker.js";
import type { KeatingPiModel } from "../src/runtime/pty-rpc-client.js";

const models: KeatingPiModel[] = [
  { provider: "openai-codex", id: "gpt-5.5", name: "GPT-5.5", contextWindow: 272_000, reasoning: true },
  { provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
  { provider: "anthropic", id: "claude-haiku-4-5", name: "Claude Haiku 4.5", contextWindow: 200_000, reasoning: true },
];

describe("TUI model picker", () => {
  test("formats model metadata and marks the model in use", () => {
    expect(modelKey(models[0]!)).toBe("openai-codex/gpt-5.5");
    expect(modelName({ provider: "local", id: "llama" })).toBe("llama");
    expect(formatModelContextWindow(1_000_000)).toBe("1M ctx");
    expect(formatModelContextWindow(272_000)).toBe("272k ctx");
    const choices = modelChoices(models, models[1]);
    expect(choices.map(({ key, row }) => [key, row])).toEqual([
      ["anthropic/claude-sonnet-4-6", { group: "anthropic", label: "Claude Sonnet 4.6", detail: "1M ctx · reasoning · vision", current: true }],
      ["anthropic/claude-haiku-4-5", { group: "anthropic", label: "Claude Haiku 4.5", detail: "200k ctx · reasoning", current: false }],
      ["openai-codex/gpt-5.5", { group: "openai-codex", label: "GPT-5.5", detail: "272k ctx · reasoning", current: false }],
    ]);
  });

  test("describes the configured provider scope without inventing catalog entries", () => {
    expect(modelPickerTitle(models)).toBe("Models · 3 configured across 2 providers");
    expect(modelChoices(models).map((choice) => choice.key)).toEqual([
      "anthropic/claude-haiku-4-5",
      "anthropic/claude-sonnet-4-6",
      "openai-codex/gpt-5.5",
    ]);
  });

  test("groups the complete configured catalog by provider with the current provider first", () => {
    expect(modelChoices(models, models[0]).map((choice) => choice.row.group)).toEqual(["openai-codex", "anthropic", "anthropic"]);
    // A provider whose current model is gone still comes first.
    expect(modelChoices(models, { provider: "openai-codex", id: "retired" }).map((choice) => choice.row.current)).toEqual([false, false, false]);
  });

  test("does not truncate a large provider catalog", () => {
    const catalog = Array.from({ length: 25 }, (_, index) => ({
      provider: "anthropic",
      id: `claude-${index + 1}`,
      name: `Claude ${index + 1}`,
      contextWindow: 200_000,
    }));
    expect(modelChoices(catalog)).toHaveLength(25);
  });
});
