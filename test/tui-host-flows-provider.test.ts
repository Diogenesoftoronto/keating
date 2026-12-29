import { afterEach, describe, expect, test } from "bun:test";
import { showModelPicker, showProviderLogin } from "../src/tui/host/flows/provider.js";
import { choose, createFlowHarness, type FlowHarness } from "./tui-host-harness.js";

let harness: FlowHarness | undefined;
afterEach(async () => { await harness?.destroy(); harness = undefined; });

const models = [
  { provider: "anthropic", id: "claude-a", name: "Claude A", contextWindow: 200_000, reasoning: true },
  { provider: "anthropic", id: "claude-b", name: "Claude B", contextWindow: 200_000, reasoning: false },
  { provider: "openai", id: "gpt-x", name: "GPT X", contextWindow: 128_000, reasoning: true },
];

describe("showModelPicker", () => {
  test("lists every model under its provider, the one in use first and marked, then selects the chosen one", async () => {
    harness = await createFlowHarness({ client: { getAvailableModels: async () => models } });
    harness.state.headerState = { ...harness.state.headerState, model: "openai/gpt-x" };
    harness.script("anthropic/claude-b");
    await showModelPicker(harness.ctx);

    expect(harness.dialogs).toHaveLength(1);
    const dialog = harness.dialogs[0]!;
    if (dialog.kind !== "select") throw new Error("expected a list");
    expect(dialog.title).toBe("Models · 3 configured across 2 providers");
    expect(dialog.options).toEqual(["openai/gpt-x", "anthropic/claude-a", "anthropic/claude-b", "+ Connect or repair a provider"]);
    expect([...dialog.presentation.rows!.values()].map(({ group, label, current }) => [group, label, current])).toEqual([
      ["openai", "GPT X", true], ["anthropic", "Claude A", false], ["anthropic", "Claude B", false], ["More", "Connect or repair a provider", undefined],
    ]);
    expect(harness.calls.controller).toEqual([["setModel", "anthropic", "claude-b"]]);
  });

  test("the last row leads to connecting a provider", async () => {
    harness = await createFlowHarness({ client: { getAvailableModels: async () => models } });
    harness.script(choose("+ Connect"), undefined);
    await showModelPicker(harness.ctx);
    expect(harness.dialogs[1]!.title).toBe("Connect or repair a provider");
    expect(harness.calls.controller).toEqual([]);
  });

  test("cancelling the list changes nothing and restores the idle status", async () => {
    harness = await createFlowHarness({ client: { getAvailableModels: async () => models } });
    harness.script(undefined);
    await showModelPicker(harness.ctx);
    expect(harness.calls.controller.filter(([name]) => name === "setModel")).toEqual([]);
    expect(harness.status()).toBe(harness.ctx.view.idleStatus());
  });

  test("with nothing to pick from it goes to connecting a provider, and says why above the list", async () => {
    harness = await createFlowHarness();
    harness.script(undefined);
    await showModelPicker(harness.ctx);
    const dialog = harness.dialogs[0]!;
    expect(dialog.title).toBe("Connect or repair a provider");
    expect(dialog.kind === "select" && dialog.presentation.message).toContain("No provider is connected yet");
    expect(harness.entries()).toEqual([]);
  });

  test("a failing catalog is reported without changing the model", async () => {
    harness = await createFlowHarness({ client: { getAvailableModels: async () => { throw new Error("rpc down"); } } });
    await showModelPicker(harness.ctx);
    expect(harness.entryTitles()).toContain("Model picker unavailable");
    expect(harness.calls.controller).toEqual([]);
  });

  test("refuses while a response is streaming", async () => {
    harness = await createFlowHarness();
    harness.state.busy = true;
    await showModelPicker(harness.ctx);
    expect(harness.dialogs).toEqual([]);
    expect(harness.entryTitles()).toEqual(["Model selection unavailable while responding"]);
  });
});

describe("showProviderLogin", () => {
  test("lists providers with their login methods and returns false when cancelled", async () => {
    harness = await createFlowHarness();
    harness.script(undefined);
    expect(await showProviderLogin(harness.ctx)).toBe(false);
    const dialog = harness.dialogs[0]!;
    expect(dialog.title).toBe("Connect or repair a provider");
    expect(dialog.kind === "select" && dialog.options.length).toBeGreaterThan(0);
    expect(harness.state.activeProviderLoginAbort).toBeNull();
  });

  test("refuses while busy", async () => {
    harness = await createFlowHarness();
    harness.state.busy = true;
    expect(await showProviderLogin(harness.ctx)).toBe(false);
    expect(harness.dialogs).toEqual([]);
    expect(harness.entryTitles()).toEqual(["Provider connection unavailable while responding"]);
  });
});
