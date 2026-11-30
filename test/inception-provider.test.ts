import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { streamSimpleOpenAICompletions } from "@earendil-works/pi-ai/compat";
import { AuthStorage, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DEFAULT_KEATING_CONFIG } from "../src/core/config.js";
import { configDir } from "../src/core/paths.js";
import { providerIsConfigured } from "../src/core/provider-auth.js";
import registerKeatingProviders from "../src/pi/providers-extension.js";
import { selectAuthenticatedProvider } from "../src/runtime/pi.js";
import { interactiveProviderChoices, loginProvider } from "../src/runtime/provider-login.js";

test("connects Inception from the terminal and resolves Mercury 2 with the saved key", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "keating-inception-"));
  try {
    expect(interactiveProviderChoices().find((p) => p.id === "inception")).toMatchObject({
      name: "Inception", methods: ["api_key"], modelCount: 1,
    });
    await loginProvider(cwd, "inception", "api_key", {
      prompt: async (prompt) => prompt.type === "secret" ? "fixture-inception-key" : undefined,
      notify() {},
    });
    expect(providerIsConfigured(cwd, {}, "inception")).toBe(true);
    expect(selectAuthenticatedProvider(cwd, DEFAULT_KEATING_CONFIG, ["--provider", "inception"]).model).toBe("mercury-2");
    const storage = AuthStorage.create(join(configDir(cwd), "auth.json"));
    const registry = ModelRegistry.inMemory(storage);
    registerKeatingProviders(registry);
    const model = registry.getAvailable().find((m) => m.provider === "inception" && m.id === "mercury-2");
    expect(model).toMatchObject({ api: "openai-completions", input: ["text"], baseUrl: "https://api.inceptionlabs.ai/v1" });
    expect(await registry.getApiKeyAndHeaders(model!)).toMatchObject({ ok: true, apiKey: "fixture-inception-key" });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("Pi sends a Mercury 2 tutor turn and decodes a streamed tool call", async () => {
  const registry = ModelRegistry.inMemory(AuthStorage.inMemory());
  registerKeatingProviders(registry);
  const model = registry.find("inception", "mercury-2");
  if (!model || model.api !== "openai-completions") throw new Error("Missing Mercury 2 chat model");
  let requestBody: unknown;
  let path: string | undefined;
  let bearer: string | null = null;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      path = new URL(request.url).pathname;
      bearer = request.headers.get("authorization");
      requestBody = await request.json();
      const delta = { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function",
        function: { name: "plan", arguments: '{"topic":"gravity"}' } }] };
      const events = [{ delta, finish_reason: null }, { delta: {}, finish_reason: "tool_calls" }];
      return new Response(events.map((event) => `data: ${JSON.stringify({
        id: "fixture-completion", model: "mercury-2", choices: [{ index: 0, ...event }],
      })}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    },
  });
  try {
    const stream = streamSimpleOpenAICompletions({ ...model, api: "openai-completions", baseUrl: new URL("v1", server.url).href }, {
      systemPrompt: "Teach one step at a time.",
      messages: [{ role: "user", content: "Plan a lesson on gravity", timestamp: Date.now() }],
      tools: [{ name: "plan", description: "Plan a lesson", parameters: Type.Object({ topic: Type.String() }) }],
    }, { apiKey: "fixture-inception-key", maxTokens: 128 });
    const result = await stream.result();
    expect(path).toBe("/v1/chat/completions");
    expect(bearer).toBe("Bearer fixture-inception-key");
    expect(requestBody).toMatchObject({ model: "mercury-2", stream: true, max_completion_tokens: 128,
      reasoning_effort: "instant", messages: [{ role: "system" }, { role: "user" }],
      tools: [{ type: "function", function: { name: "plan" } }] });
    expect(requestBody).not.toHaveProperty("store");
    expect(result.stopReason).toBe("toolUse");
    expect(result.content).toContainEqual({ type: "toolCall", id: "call_1", name: "plan", arguments: { topic: "gravity" } });
  } finally {
    server.stop(true);
  }
});
