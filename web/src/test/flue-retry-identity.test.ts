import { expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type AssistantMessage, type AssistantMessageEvent } from "@earendil-works/pi-ai";
import { Hono } from "hono";
import { setProvider, useModel, useTool } from "../../../spikes/flue-host/node_modules/@flue/runtime/dist/index.mjs";
import { start } from "../../../spikes/flue-host/node_modules/@flue/runtime/dist/node/index.mjs";
import { createAgentRouter } from "../../../spikes/flue-host/node_modules/@flue/runtime/dist/routing.mjs";
import { projectThreadMessages } from "../components/AssistantChatPanel";
import { makeUserTextMessage } from "../components/chat/user-message";
import { learningMessageId } from "../keating/learning-intelligence/source-navigation";
import { retryLastTurn } from "../hooks/agent/panel-callbacks";
import { FlueConversation } from "../keating/flue/conversation";
import { attachmentText } from "../keating/attachment-text";
import { readCheckpoint, writeCheckpoint } from "../keating/flue/persistence";
import type { FlueTransport } from "../keating/flue/transport";
import { hostedFailureMarker } from "../notorganic-provider/gateway-failure";

type LocalTransport = Pick<FlueTransport, "legacyMessages" | "configure" | "beginTurn" | "checkpointSettled" | "close" | "fetch">;
type FixtureConversation = {
  bridge?: LocalTransport;
  bridgeReady?: Promise<void>;
  modelTurn(send: (event: unknown) => void, signal: AbortSignal): Promise<void>;
  executeTool(value: { name: string; args: unknown; toolCallId: string }, signal: AbortSignal): Promise<unknown>;
};

type FixtureReply = { text: string; stopReason: "stop" | "error"; errorMessage?: string } | { tool: "lookup"; text?: string };

async function openRetryFixture(replies: readonly FixtureReply[]) {
  const name = `retry-preflight-${crypto.randomUUID()}`;
  const fixture = fauxProvider({ provider: name, models: [{ id: "teacher" }] });
  const model = fixture.getModel();
  let responseIndex = 0;
  let toolExecutions = 0;
  const response = (text: string, stopReason: "error" | "stop"): AssistantMessage => ({
    ...fauxAssistantMessage(text), provider: model.provider, model: model.id, api: model.api, stopReason,
    ...(stopReason === "error" ? { errorMessage: "Fixture interruption." } : {}),
  });
  const streamReply = () => {
    const reply = replies[responseIndex++]!;
    const stream = createAssistantMessageEventStream();
    if ("tool" in reply) {
      const call = fauxToolCall(reply.tool, {}, { id: "fixture-lookup" });
      const text = reply.text ? [fauxText(reply.text)] : [];
      const message: AssistantMessage = { ...response("", "stop"), content: [...text, call], stopReason: "toolUse" };
      stream.push({ type: "start", partial: { ...message, content: [] } });
      if (reply.text) {
        stream.push({ type: "text_start", contentIndex: 0, partial: { ...message, content: [fauxText("")] } });
        stream.push({ type: "text_delta", contentIndex: 0, delta: reply.text, partial: { ...message, content: text } });
        stream.push({ type: "text_end", contentIndex: 0, content: reply.text, partial: { ...message, content: text } });
      }
      stream.push({ type: "toolcall_start", contentIndex: text.length, partial: message });
      stream.push({ type: "toolcall_end", contentIndex: text.length, toolCall: call, partial: message });
      stream.push({ type: "done", reason: "toolUse", message });
      stream.end(message);
      return stream;
    }
    const message = response(reply.text, reply.stopReason);
    if (reply.errorMessage) message.errorMessage = reply.errorMessage;
    stream.push({ type: "start", partial: { ...message, content: [] } });
    if (reply.text) {
      stream.push({ type: "text_start", contentIndex: 0, partial: { ...message, content: [fauxText("")] } });
      stream.push({ type: "text_delta", contentIndex: 0, delta: reply.text, partial: message });
    }
    if (reply.stopReason === "error") {
      stream.push({ type: "error", reason: "error", error: message });
    } else {
      if (reply.text) stream.push({ type: "text_end", contentIndex: 0, content: reply.text, partial: message });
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
  function Teacher() {
    useModel(`${name}/teacher`, { compaction: false });
    useTool({ name: "lookup", description: "Fixture read-only lookup.", input: undefined, output: undefined, async run({ toolCallId, signal }) {
      const result = await active.executeTool({ name: "lookup", toolCallId, args: {} }, signal ?? new AbortController().signal) as {
        isError: boolean; result: { content: { type: "text"; text: string }[] };
      };
      if (result.isError) throw new Error("Fixture lookup failed.");
      return { output: result.result.content[0]!.text };
    } });
    return "Teach accurately.";
  }
  Teacher.agentName = name;
  const runtime = await start({ agents: [Teacher], providers: [provider] });
  const router = new Hono().route("/agents/teacher", createAgentRouter(Teacher));
  const sessionId = crypto.randomUUID();
  const chat = (messages: AgentMessage[] = []) => new FlueConversation({
    sessionId, initialState: { model, messages, tools: [{ name: "lookup", label: "Lookup", description: "Read-only lookup.",
      parameters: { type: "object", properties: {} }, async execute() {
        toolExecutions++;
        return { content: [fauxText("found")], details: {} };
      } }] }, streamFn: streamReply,
  }, "fixture");
  const ready = (conversation: FlueConversation, legacyMessages: AgentMessage[] = []) => {
    // Run the actual SDK, agent and its durable history against the in-process transport.
    active = conversation as unknown as FixtureConversation;
    active.bridge ??= {
      legacyMessages, configure() {}, async beginTurn() {}, async checkpointSettled() {}, async close() {},
      fetch: ((input, init) => router.fetch(new Request(input, init))) as typeof fetch,
    };
    active.bridgeReady = Promise.resolve();
  };
  const reload = async (conversation: FlueConversation) => {
    const messages = structuredClone(conversation.context.messages);
    await conversation.dispose();
    return chat(messages);
  };
  return { runtime, chat, ready, reload, get responseIndex() { return responseIndex; }, get toolExecutions() { return toolExecutions; } };
}

test("Flue shows learner attachments and only saved matching previews before and after reopening", async () => {
  const fixture = await openRetryFixture([
    { text: "First answer", stopReason: "stop" },
    { text: "Second answer", stopReason: "stop" },
  ]);
  const first = attachmentText("notes.pdf", "application/pdf", '<page number="1">Evidence</page>', "xml");
  const second = attachmentText("scan.pdf", "application/pdf", '<page number="1">Other evidence</page>', "xml");
  const preview = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";
  const contents = [
    fauxText("Read these pages."),
    { ...fauxText(first), keatingPreview: preview },
    fauxText(second),
  ];
  let conversation = fixture.chat();
  try {
    fixture.ready(conversation);
    await conversation.sendPrepared({ role: "user", content: contents, timestamp: Date.now() }, async () => {});
    const check = () => {
      const rows = projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
      expect(rows.find(row => row.role === "user")?.content).toEqual([
        { type: "text", text: "Read these pages." },
        { type: "file", filename: "notes.pdf", mimeType: "application/pdf;keating-detail=PDF%2C%201%20page", data: preview },
        { type: "file", filename: "scan.pdf", mimeType: "application/pdf;keating-detail=PDF%2C%201%20page", data: "" },
      ]);
    };
    check();
    conversation = await fixture.reload(conversation);
    fixture.ready(conversation);
    await conversation.send("What does it say?");
    check();
  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
  }
});

test.each([
  { example: '<attachment name="notes.txt" type="text/plain">', form: "incomplete" },
  { example: '<attachment name="notes.txt" type="text/plain">example</attachment>', form: "complete" },
])("Flue links an attachment-only learner source and preserves $form typed markup", async ({ example }) => {
  const fixture = await openRetryFixture([
    { text: "First answer", stopReason: "stop" },
    { text: "Second answer", stopReason: "stop" },
    { text: "Third answer", stopReason: "stop" },
  ]);
  let conversation = fixture.chat();
  try {
    fixture.ready(conversation);
    const original: AgentMessage = { role: "user", timestamp: Date.now(),
      content: [fauxText(attachmentText("notes.pdf", "application/pdf", '<page number="1">Evidence</page>', "xml"))] };
    await conversation.sendPrepared(original, async () => {});
    const plainText = `Explain this literal tag: ${example} and keep these words.`;
    const typed = makeUserTextMessage(plainText);
    await conversation.sendPrepared(typed, async () => {});
    const check = () => {
      const rows = projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
      const [first, second] = rows.filter(row => row.role === "user");
      expect(first?.content).toMatchObject([{ type: "file", filename: "notes.pdf" }]);
      expect(first?.metadata?.custom?.keatingLearningSourceIds).toEqual([learningMessageId(original, 0)]);
      expect(second?.content).toEqual([{ type: "text", text: plainText }]);
      expect(second?.metadata?.custom?.keatingLiteralAttachmentText).toBe(true);
    };
    check();
    conversation = await fixture.reload(conversation);
    fixture.ready(conversation);
    await conversation.send("Can you check both earlier turns?");
    check();
  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
  }
});

const retryRefs = () => ({ untrustedSearchProvenanceRef: { current: false }, analyticsTurnIndexRef: { current: 0 } }) as Parameters<typeof retryLastTurn>[0];

test.each([
  { reloadBeforeRetry: false, scenario: "Retry from the current chat" },
  { reloadBeforeRetry: true, scenario: "Retry after reload" },
])("Flue retains each learner and reply after a preflight failure and $scenario", async ({ reloadBeforeRetry }) => {
  const fixture = await openRetryFixture([
    { text: "First partial", stopReason: "error" },
    { text: "Second answer", stopReason: "stop" },
    { text: "Third answer", stopReason: "stop" },
  ]);
  let conversation = fixture.chat();
  try {
    fixture.ready(conversation);
    await conversation.send("First question");
    await conversation.sendPrepared({ role: "user", content: "Second question", timestamp: Date.now() }, async () => {
      throw new Error("Fixture credentials unavailable before dispatch.");
    });
    expect(fixture.responseIndex).toBe(1);
    if (reloadBeforeRetry) {
      conversation = await fixture.reload(conversation);
      const reopened = projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
      expect(reopened.filter(row => row.role === "user")).toHaveLength(2);
      expect(reopened.at(-1)?.status).toMatchObject({ type: "incomplete", reason: "error" });
      expect(reopened.at(-1)?.metadata?.custom?.keatingRetryable).toBe(true);
    }
    const refs = retryRefs();
    const retry = (prepare: () => Promise<void>) => retryLastTurn(
      refs, conversation, prepare,
    );
    if (!reloadBeforeRetry) {
      await retry(async () => { throw new Error("Fixture credentials still unavailable."); });
      const afterFailedRetry = projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
      expect(afterFailedRetry.filter(row => row.role === "user")).toHaveLength(2);
      expect(fixture.responseIndex).toBe(1);
    }
    // Enter Retry with no bridge, as happens after failed preparation. The
    // fixture only substitutes transport once preparation succeeds.
    await retry(async () => { fixture.ready(conversation); });
    const nativeBeforeReload = conversation.getSnapshot().conversation;
    expect(nativeBeforeReload?.messages.filter(message => message.role === "user")).toHaveLength(2);

    conversation = await fixture.reload(conversation);
    fixture.ready(conversation);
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
    expect(fixture.responseIndex).toBe(3);
  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
  }
}, 15_000);

test.each([
  { next: "retry", preamble: "" }, { next: "later turn", preamble: "" },
  { next: "retry", preamble: "Here are the recorded facts." }, { next: "later turn", preamble: "Here are the recorded facts." },
] as const)("Flue keeps completed tool evidence before a $next (preamble: $preamble)", async ({ next, preamble }) => {
  const fixture = await openRetryFixture([
    { tool: "lookup", text: preamble }, { text: "PART", stopReason: "error" },
    next === "retry" ? { text: "", stopReason: "error" } : { text: "Second answer", stopReason: "stop" },
  ]);
  let conversation = fixture.chat();
  const rows = () => projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
  const byPart = (type: string, text?: string) => rows().filter(row => Array.isArray(row.content)
    && row.content.some(part => part.type === type && (text === undefined || part.type === "text" && part.text === text)));
  try {
    fixture.ready(conversation);
    await conversation.send("First question");
    expect(byPart("tool-call")).toHaveLength(1);
    expect(byPart("text", "PART")).toHaveLength(1);
    expect(byPart("text", "PART")[0]?.status).toMatchObject({ type: "incomplete", reason: "error" });
    if (next === "retry") {
      await retryLastTurn(retryRefs(), conversation, async () => { fixture.ready(conversation); });
      expect(byPart("text", "PART")).toHaveLength(0);
      const failures = rows().filter(row => row.status?.type === "incomplete");
      expect(failures).toHaveLength(1);
      expect(failures[0]?.metadata?.custom?.keatingRetryable).toBe(true);
    } else {
      conversation = await fixture.reload(conversation);
      fixture.ready(conversation);
      await conversation.send("Second question");
      expect(byPart("text", "PART")).toHaveLength(1);
      expect(byPart("text", "PART")[0]?.status).toMatchObject({ type: "incomplete", reason: "error" });
      expect(byPart("text", "PART")[0]?.metadata?.custom?.keatingRetryable).not.toBe(true);
      expect(byPart("text", "Second answer")[0]?.status).toEqual({ type: "complete", reason: "stop" });
    }
    expect(byPart("tool-call")).toHaveLength(1);
    expect(byPart("tool-call")[0]?.content).toContainEqual(expect.objectContaining({ toolName: "lookup", result: "found" }));
    if (preamble) expect(byPart("text", preamble)).toHaveLength(1);
    expect(fixture.toolExecutions).toBe(1);
  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
  }
}, 15_000);

test.each([
  { second: "stop", third: "stop" }, { second: "stop", third: "error" }, { second: "error", third: "stop" },
] as const)("Flue keeps separate empty failures when later turns finish with $second and $third", async ({ second, third }) => {
  const fixture = await openRetryFixture([
    { text: "", stopReason: "error" },
    { text: second === "stop" ? "Second answer" : "", stopReason: second },
    { text: third === "stop" ? "Third answer" : "", stopReason: third },
  ]);
  let conversation = fixture.chat();
  try {
    fixture.ready(conversation);
    await conversation.send("First question");
    fixture.ready(conversation);
    await conversation.send("Second question");
    conversation = await fixture.reload(conversation);
    fixture.ready(conversation);
    await conversation.send("Third question");
    const rows = projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
    expect(rows.map(row => [row.role, row.status?.type])).toEqual([
      ["user", undefined], ["assistant", "incomplete"], ["user", undefined], ["assistant", second === "stop" ? "complete" : "incomplete"],
      ["user", undefined], ["assistant", third === "stop" ? "complete" : "incomplete"],
    ]);
    expect(rows[1]?.status).toMatchObject({ reason: "error" });
    expect(rows[1]?.metadata?.custom?.keatingRetryable).not.toBe(true);
    if (second === "stop") expect(rows[3]?.content).toContainEqual({ type: "text", text: "Second answer" });
    else expect(rows[3]?.metadata?.custom?.keatingRetryable).not.toBe(true);
    if (third === "stop") expect(rows[5]?.content).toContainEqual({ type: "text", text: "Third answer" });
    else expect(rows[5]?.metadata?.custom?.keatingRetryable).toBe(true);
  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
  }
}, 15_000);

test("Flue restores an undelivered learner and failure between the correct turns after reload", async () => {
  const fixture = await openRetryFixture([
    { text: "First partial", stopReason: "error" }, { text: "Third answer", stopReason: "stop" }, { text: "Fourth answer", stopReason: "stop" },
  ]);
  let conversation = fixture.chat();
  try {
    fixture.ready(conversation);
    await conversation.send("First question");
    await conversation.sendPrepared({ role: "user", content: "Undelivered question", timestamp: Date.now() }, async () => {
      throw new Error("Fixture preflight failure belongs only to the undelivered question.");
    });
    fixture.ready(conversation);
    await conversation.send("Third question");
    conversation = await fixture.reload(conversation);
    fixture.ready(conversation);
    await conversation.send("Fourth question");
    const rows = projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
    expect(rows.map(row => [row.role, row.status?.type])).toEqual([
      ["user", undefined], ["assistant", "incomplete"], ["user", undefined], ["assistant", "incomplete"],
      ["user", undefined], ["assistant", "complete"], ["user", undefined], ["assistant", "complete"],
    ]);
    expect(rows[1]?.content).toEqual([{ type: "text", text: "First partial" }]);
    expect(rows[2]?.content).toEqual([{ type: "text", text: "Undelivered question" }]);
    expect(rows[3]?.metadata?.custom?.keatingFailureMessage).toBe("Fixture preflight failure belongs only to the undelivered question.");
    expect(rows[3]?.metadata?.custom?.keatingRetryable).not.toBe(true);
    expect(rows[4]?.content).toEqual([{ type: "text", text: "Third question" }]);
    expect(rows[6]?.content).toEqual([{ type: "text", text: "Fourth question" }]);
    expect(fixture.responseIndex).toBe(3);
  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
  }
}, 15_000);


test("Flue renders a legacy preparation failure once alongside the first native turn", async () => {
  const fixture = await openRetryFixture([{ text: "Native lesson", stopReason: "stop" }]);
  let conversation = fixture.chat();
  try {
    await conversation.sendPrepared({ role: "user", content: "Legacy question", timestamp: Date.now() }, async () => {
      throw new Error("Legacy preparation failed.");
    });
    conversation = await fixture.reload(conversation);
    fixture.ready(conversation, conversation.legacyMessages);
    await conversation.send("Native question");
    const rows = projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
    expect(rows.map(row => [row.role, row.status?.type])).toEqual([
      ["user", undefined], ["assistant", "incomplete"], ["user", undefined], ["assistant", "complete"],
    ]);
    expect(rows[0]?.content).toEqual([{ type: "text", text: "Legacy question" }]);
    expect(rows[1]?.metadata?.custom?.keatingFailureMessage).toBe("Legacy preparation failed.");
    expect(rows[2]?.content).toEqual([{ type: "text", text: "Native question" }]);
  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
  }
}, 15_000);

test.each([{ followUp: false }, { followUp: true }])("Flue only offers learner Retry for an eligible wallet failure (follow-up: $followUp)", async ({ followUp }) => {
  const denied = { text: "", stopReason: "error", errorMessage: hostedFailureMarker("insufficient_funds") } as const;
  const fixture = await openRetryFixture([
    ...(followUp ? [{ text: "Complete original lesson", stopReason: "stop" } as const] : []),
    denied, { text: "Recovered lesson", stopReason: "stop" },
  ]);
  const conversation = fixture.chat();
  try {
    fixture.ready(conversation);
    await conversation.send("Learner question");
    if (followUp) await conversation.continueAfterReply();
    const rows = () => projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
    const failure = rows().at(-1);
    expect(failure?.status).toMatchObject({ type: "incomplete", reason: "error" });
    expect(failure?.metadata?.custom?.keatingProvider).toBe("notorganic");
    expect(failure?.metadata?.custom?.keatingRetryable).toBe(!followUp);
    await retryLastTurn(retryRefs(), conversation, async () => { fixture.ready(conversation); });
    expect(rows().filter(row => row.role === "user")).toHaveLength(1);
    if (followUp) {
      expect(fixture.responseIndex).toBe(2);
      expect(rows().at(-2)?.content).toEqual([{ type: "text", text: "Complete original lesson" }]);
      expect(rows().at(-1)).toEqual(failure);
    } else {
      expect(fixture.responseIndex).toBe(2);
      expect(rows().at(-1)?.status).toEqual({ type: "complete", reason: "stop" });
      expect(rows().at(-1)?.content).toEqual([{ type: "text", text: "Recovered lesson" }]);
    }
  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
  }
}, 15_000);

for (const [label, lastFailure] of [
  ["nonretryable transport error", "Fixture transport failed."],
  ["wallet denial", hostedFailureMarker("insufficient_funds")!],
] as const) {
  test(`Flue Retry follows the learner after an automatic error and ${label}`, async () => {
    const fixture = await openRetryFixture([
      { text: "", stopReason: "error", errorMessage: "429 rate limit: try again" },
      { text: "", stopReason: "error", errorMessage: lastFailure },
      { text: "Lesson after explicit Retry", stopReason: "stop" },
    ]);
    const conversation = fixture.chat();
    try {
      fixture.ready(conversation);
      await conversation.send("Retry this learner");
      const failures = conversation.context.messages.filter(message => message.role === "assistant" && message.stopReason === "error");
      expect(failures).toHaveLength(2);
      expect(fixture.responseIndex).toBe(2);
      const rows = () => projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
      expect(rows().at(-1)?.metadata?.custom?.keatingRetryable).toBe(true);
      await retryLastTurn(retryRefs(), conversation, async () => { fixture.ready(conversation); });
      expect(rows().map(row => [row.role, row.status?.type])).toEqual([["user", undefined], ["assistant", "complete"]]);
      expect(rows().at(-1)?.content).toEqual([{ type: "text", text: "Lesson after explicit Retry" }]);
      expect(fixture.responseIndex).toBe(3);
    } finally {
      await conversation.dispose();
      await fixture.runtime.stop();
    }
  }, 15_000);
}

test("Flue replaces a copied legacy failure with a new native failure", async () => {
  const fixture = await openRetryFixture([{ text: "", stopReason: "error", errorMessage: "Retry reached the tutor and failed." }]);
  let conversation = fixture.chat();
  try {
    await conversation.sendPrepared({ role: "user", content: "Legacy question", timestamp: Date.now() }, async () => {
      throw new Error("Old legacy preparation failure.");
    });
    conversation = await fixture.reload(conversation);
    fixture.ready(conversation, conversation.legacyMessages);
    await retryLastTurn(retryRefs(), conversation, async () => {});
    const rows = projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
    expect(rows.map(row => [row.role, row.status?.type])).toEqual([["user", undefined], ["assistant", "incomplete"]]);
    expect(rows[0]?.content).toEqual([{ type: "text", text: "Legacy question" }]);
    expect(rows[1]?.metadata?.custom).toMatchObject({
      keatingFailureMessage: "Retry reached the tutor and failed.", keatingRetryable: true,
    });
    expect(fixture.responseIndex).toBe(1);
  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
  }
}, 15_000);


test.each(["stop", "error"] as const)("Flue retires the copied preflight turn after reopening a persisted %s retry", async stopReason => {
  const oldIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
  const fixture = await openRetryFixture([
    stopReason === "stop" ? { text: "Original recovered answer", stopReason }
      : { text: "", stopReason, errorMessage: "Latest native failure." },
    { text: "Later native answer", stopReason: "stop" },
  ]);
  let conversation = fixture.chat();
  try {
    await conversation.sendPrepared({ role: "user", content: "Original preflight question", timestamp: Date.now() }, async () => {
      throw new Error("Superseded preflight error.");
    });
    conversation = await fixture.reload(conversation);
    const legacy = conversation.legacyMessages;
    await writeCheckpoint(conversation.sessionId, { bytes: new Uint8Array(), savedAt: Date.now(), interrupted: false, legacyMessages: legacy });
    fixture.ready(conversation, legacy);
    await retryLastTurn(retryRefs(), conversation, async () => {});
    conversation = await fixture.reload(conversation);
    const checkpoint = await readCheckpoint(conversation.sessionId);
    expect(checkpoint?.legacyMessages).toHaveLength(2);
    fixture.ready(conversation, checkpoint?.legacyMessages as AgentMessage[]);
    await conversation.send("Later native question");
    const rows = projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
    expect(rows.map(row => [row.role, row.status?.type])).toEqual([
      ["user", undefined], ["assistant", stopReason === "stop" ? "complete" : "incomplete"], ["user", undefined], ["assistant", "complete"],
    ]);
    expect(rows[0]?.content).toContainEqual({ type: "text", text: "Original preflight question" });
    expect(JSON.stringify(rows)).not.toContain("Superseded preflight error.");
    if (stopReason === "stop") expect(rows[1]?.content).toContainEqual({ type: "text", text: "Original recovered answer" });
    else expect(rows[1]?.metadata?.custom?.keatingFailureMessage).toBe("Latest native failure.");
    expect(rows[3]?.content).toContainEqual({ type: "text", text: "Later native answer" });
  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
    if (oldIndexedDb) Object.defineProperty(globalThis, "indexedDB", oldIndexedDb);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
}, 15_000);

test.each([
  { failures: 1, final: "stop" }, { failures: 1, final: "error" }, { failures: 2, final: "stop" },
] as const)("Flue reopens a copied $failures-error suffix after a $final retry without retagging later audio", async ({ failures, final }) => {
  const oldIndexedDb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
  const fixture = await openRetryFixture([
    final === "stop" ? { text: "Restored first answer", stopReason: final }
      : { text: "", stopReason: final, errorMessage: "Restored first attempt failed." },
    { text: "Answer to the second question", stopReason: "stop" }, { text: "Answer to the third question", stopReason: "stop" },
  ]);
  const first = { role: "user", content: "First saved question", timestamp: Date.now() - 60_000 } as const;
  const oldFailures = Array.from({ length: failures }, (_, index): AssistantMessage => ({ ...fauxAssistantMessage(""),
    stopReason: "error", errorMessage: `Superseded failure ${index + 1}.`, timestamp: first.timestamp + index + 1,
  }));
  let conversation = fixture.chat([first, ...oldFailures]);
  const record = (text: string, audio: string, timestamp: number): AgentMessage => ({ role: "user", timestamp,
    content: [fauxText(text), { type: "audio", mimeType: "audio/webm", data: audio, filename: "question.webm", sendToModel: false }],
  } as AgentMessage);
  const second = record("Recorded second question", "AQ==", first.timestamp + 1_000);
  const third = record("Recorded third question", "Ag==", first.timestamp + 2_000);
  try {
    const legacy = conversation.legacyMessages;
    await writeCheckpoint(conversation.sessionId, { bytes: new Uint8Array(), savedAt: Date.now(), interrupted: false, legacyMessages: legacy });
    fixture.ready(conversation, legacy);
    await retryLastTurn(retryRefs(), conversation, async () => {});
    fixture.ready(conversation, legacy);
    await conversation.send(second);
    conversation = await fixture.reload(conversation);
    const checkpoint = await readCheckpoint(conversation.sessionId);
    expect(checkpoint?.legacyMessages).toHaveLength(failures + 1);
    fixture.ready(conversation, checkpoint?.legacyMessages as AgentMessage[]);
    await conversation.send(third);
    const nativeUsers = conversation.getSnapshot().conversation?.messages.filter(row => row.role === "user");
    expect(nativeUsers).toHaveLength(2);
    expect(nativeUsers?.map(row => [row.metadata?.timestamp, row.parts.find(part => part.type === "file")?.url])).toEqual([
      [first.timestamp + 1_000, "data:audio/webm;base64,AQ=="], [first.timestamp + 2_000, "data:audio/webm;base64,Ag=="],
    ]);
    const projected = () => projectThreadMessages(conversation, conversation.context.messages, false, false, undefined);
    expect(projected().map(row => [row.role, row.status?.type])).toEqual([
      ["user", undefined], ["assistant", final === "stop" ? "complete" : "incomplete"],
      ["user", undefined], ["assistant", "complete"], ["user", undefined], ["assistant", "complete"],
    ]);
    expect(JSON.stringify(projected())).not.toContain("Superseded failure");

  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
    if (oldIndexedDb) Object.defineProperty(globalThis, "indexedDB", oldIndexedDb);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
}, 15_000);

test("a lesson keeps the id its answers are kept under while it is written, when it is done and on the next visit", async () => {
  const lesson = "Look first.\n\n```openui lifecycle=workspace id=tides\nroot = LearningSurface([q])\nq = Question(\"Why two bulges?\")\n```";
  const fixture = await openRetryFixture([{ text: lesson, stopReason: "stop" }]);
  let conversation = fixture.chat();
  const lessonIds = () => projectThreadMessages(conversation, conversation.context.messages, conversation.getSnapshot().running, false, undefined)
    .filter(row => row.role === "assistant" && JSON.stringify(row.content).includes("Look first.")).map(row => row.metadata?.custom?.keatingLessonMessageId);
  const seen = new Set<unknown>();
  let running = 0;
  try {
    fixture.ready(conversation);
    const stop = conversation.subscribe(() => { for (const id of lessonIds()) { seen.add(id); if (conversation.getSnapshot().running) running++; } });
    await conversation.sendPrepared({ role: "user", content: [fauxText("Teach me tides")], timestamp: Date.now() }, async () => {});
    stop();
    expect(running).toBeGreaterThan(0);
    const done = lessonIds();
    expect(done).toEqual([`assistant-1-${(conversation.context.messages[1] as { timestamp: number }).timestamp}`]);
    expect([...seen]).toEqual(done);
    conversation = await fixture.reload(conversation);
    expect(conversation.getSnapshot().conversation).toBeUndefined();
    expect(lessonIds()).toEqual(done);
  } finally {
    await conversation.dispose();
    await fixture.runtime.stop();
  }
}, 15_000);
