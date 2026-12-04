import { expect, test } from "bun:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxProvider, fauxText, type AssistantMessage, type AssistantMessageEvent } from "@earendil-works/pi-ai";
import { Hono } from "hono";
import { setProvider, useModel } from "../../../spikes/flue-host/node_modules/@flue/runtime/dist/index.mjs";
import { start } from "../../../spikes/flue-host/node_modules/@flue/runtime/dist/node/index.mjs";
import { createAgentRouter } from "../../../spikes/flue-host/node_modules/@flue/runtime/dist/routing.mjs";
import { projectThreadMessages } from "../components/AssistantChatPanel";
import { retryLastTurn } from "../hooks/agent/panel-callbacks";
import { FlueConversation } from "../keating/flue/conversation";
import type { FlueTransport } from "../keating/flue/transport";

type LocalTransport = Pick<FlueTransport, "legacyMessages" | "configure" | "beginTurn" | "checkpointSettled" | "close" | "fetch">;
type FixtureConversation = {
  bridge?: LocalTransport;
  bridgeReady?: Promise<void>;
  modelTurn(send: (event: unknown) => void, signal: AbortSignal): Promise<void>;
};

test.each([
  { reloadBeforeRetry: false, scenario: "Retry from the current chat" },
  { reloadBeforeRetry: true, scenario: "Retry after reload" },
])("Flue retains each learner and reply after a preflight failure and $scenario", async ({ reloadBeforeRetry }) => {
  const name = `retry-preflight-${crypto.randomUUID()}`;
  const fixture = fauxProvider({ provider: name, models: [{ id: "teacher" }] });
  const model = fixture.getModel();
  const replies = [
    { text: "First partial", stopReason: "error" },
    { text: "Second answer", stopReason: "stop" },
    { text: "Third answer", stopReason: "stop" },
  ] as const;
  let responseIndex = 0;
  const response = (text: string, stopReason: "error" | "stop"): AssistantMessage => ({
    ...fauxAssistantMessage(text), provider: model.provider, model: model.id, api: model.api, stopReason,
    ...(stopReason === "error" ? { errorMessage: "Fixture interruption." } : {}),
  });
  const streamReply = () => {
    const reply = replies[responseIndex++]!;
    const message = response(reply.text, reply.stopReason);
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "start", partial: { ...message, content: [] } });
    stream.push({ type: "text_start", contentIndex: 0, partial: { ...message, content: [fauxText("")] } });
    stream.push({ type: "text_delta", contentIndex: 0, delta: reply.text, partial: message });
    if (reply.stopReason === "error") {
      stream.push({ type: "error", reason: "error", error: message });
    } else {
      stream.push({ type: "text_end", contentIndex: 0, content: reply.text, partial: message });
      stream.push({ type: "done", reason: "stop", message });
    }
    stream.end(message);
    return stream;
  };
  let active: FixtureConversation;
  const stream: typeof fixture.provider.stream = (_model, _context, options) => {
    const output = createAssistantMessageEventStream();
    void active.modelTurn(event => output.push(event as AssistantMessageEvent), options?.signal ?? new AbortController().signal)
      .catch(error => {
        const failed = { ...response("", "error"), errorMessage: String(error) };
        output.push({ type: "error", reason: "error", error: failed });
      });
    return output;
  };
  const provider = { ...fixture.provider, stream, streamSimple: stream } as unknown as Parameters<typeof setProvider>[0];
  setProvider(provider);
  function Teacher() { useModel(`${name}/teacher`, { compaction: false }); return "Teach accurately."; }
  Teacher.agentName = name;
  const runtime = await start({ agents: [Teacher], providers: [provider] });
  const router = new Hono().route("/agents/teacher", createAgentRouter(Teacher));
  const sessionId = crypto.randomUUID();
  const chat = (messages: AgentMessage[] = []) => new FlueConversation({
    sessionId, initialState: { model, messages }, streamFn: streamReply,
  }, "fixture");
  const ready = (conversation: FlueConversation) => {
    // Run the actual SDK, agent and its durable history against the in-process transport.
    active = conversation as unknown as FixtureConversation;
    active.bridge ??= {
      legacyMessages: [], configure() {}, async beginTurn() {}, async checkpointSettled() {}, async close() {},
      fetch: ((input, init) => router.fetch(new Request(input, init))) as typeof fetch,
    };
    active.bridgeReady = Promise.resolve();
  };
  const reload = async (conversation: FlueConversation) => {
    const messages = structuredClone(conversation.context.messages);
    await conversation.dispose();
    return chat(messages);
  };
  let conversation = chat();
  try {
    ready(conversation);
    await conversation.send("First question");
    await conversation.sendPrepared({ role: "user", content: "Second question", timestamp: Date.now() }, async () => {
      throw new Error("Fixture credentials unavailable before dispatch.");
    });
    expect(responseIndex).toBe(1);
    if (reloadBeforeRetry) conversation = await reload(conversation);
    const refs = { untrustedSearchProvenanceRef: { current: false }, analyticsTurnIndexRef: { current: 0 } };
    const retry = (prepare: () => Promise<void>) => retryLastTurn(
      refs as Parameters<typeof retryLastTurn>[0], conversation, prepare,
    );
    if (!reloadBeforeRetry) {
      await retry(async () => { throw new Error("Fixture credentials still unavailable."); });
      const afterFailedRetry = projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
      expect(afterFailedRetry.filter(row => row.role === "user")).toHaveLength(2);
      expect(responseIndex).toBe(1);
    }
    // Enter Retry with no bridge, as happens after failed preparation. The
    // fixture only substitutes transport once preparation succeeds.
    await retry(async () => { ready(conversation); });
    const nativeBeforeReload = conversation.getSnapshot().conversation;
    expect(nativeBeforeReload?.messages.filter(message => message.role === "user")).toHaveLength(2);

    conversation = await reload(conversation);
    ready(conversation);
    const historicalStatuses: unknown[] = [];
    const unsubscribe = conversation.subscribe(() => {
      const snapshot = conversation.getSnapshot();
      if (!snapshot.running || !snapshot.conversation?.messages.length) return;
      const rows = projectThreadMessages(conversation, conversation.context.messages, true, false, undefined);
      const partial = rows.find(row => Array.isArray(row.content) && row.content.some(part => part.type === "text" && part.text === "First partial"));
      if (partial) historicalStatuses.push(partial.status);
    });
    try { await conversation.send("Third question"); }
    finally { unsubscribe(); }
    expect(historicalStatuses.length).toBeGreaterThan(0);
    expect(historicalStatuses.every(status => (status as { type?: string } | undefined)?.type === "incomplete")).toBe(true);
    const rows = projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
    expect(rows.map(row => [row.role, Array.isArray(row.content) ? row.content.map(part => part.type === "text" ? part.text : part.type).join("") : row.content])).toEqual([
      ["user", "First question"], ["assistant", "First partial"],
      ["user", "Second question"], ["assistant", "Second answer"],
      ["user", "Third question"], ["assistant", "Third answer"],
    ]);
    expect(rows[1]?.status).toMatchObject({ type: "incomplete", reason: "error" });
    expect(rows[3]?.status).toEqual({ type: "complete", reason: "stop" });
    expect(responseIndex).toBe(3);
  } finally {
    await conversation.dispose();
    await runtime.stop();
  }
}, 15_000);
