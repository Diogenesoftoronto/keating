import { describe, expect, it } from "bun:test";
import { FlueConversation } from "../keating/flue/conversation";
import { FlueApiError } from "@flue/sdk";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AgentOptions } from "@earendil-works/pi-agent-core";
import { createTool } from "../keating/browser-tools/shared";
import { releaseSubmittedGrade, submittedGradeTarget } from "../keating/judgement/submitted-grade-execution";
import { INTERRUPTED_RESPONSE_MESSAGE, prepareMessagesForRetry } from "../hooks/session-recovery";
import { claimInterruptedChatTurn, noteSentChatTurn } from "../notorganic-provider/pending-chat-turn";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(admissionGate?: Promise<void>, missingHistory = false, modelError?: string, messages: any[] = []) {
  const chat = new FlueConversation({ streamFn: () => {
    const stream = createAssistantMessageEventStream();
    const response = (chat as any).errorMessage("error", modelError);
    stream.push({ type: "error", reason: "error", error: response });
    stream.end(response);
    return stream;
  }, initialState: { model: {
    id: "fixture", provider: "openai", api: "openai-completions",
  } as any, messages } }, "unused");
  const state = chat as any;
  const native = { messages: [] as any[] };
  let calls = 0;
  state.native = native;
  const attach = () => {
    state.bridge = {
      legacyMessages: [], configure() {}, async beginTurn() {},
      async checkpointSettled() {}, async close() {},
    };
    state.bridgeReady = Promise.resolve();
    state.client = {
      async send({ message }: any) {
        calls++;
        await admissionGate;
        if (message.kind === "user") native.messages.push({ id: `user-${calls}`, role: "user", display: "visible", parts: [{ type: "text", text: message.body }] });
        state.acceptNative(native);
        state.notify();
        return {};
      },
      async read() {
        if (modelError) await state.modelTurn(() => {}, new AbortController().signal);
      }, async history() {
        if (missingHistory && calls === 0) throw new FlueApiError(404, { error: { type: "stream_not_found" } });
        return native;
      }, async abort() {},
    };
  };
  attach();
  return { chat, calls: () => calls, attach };
}
const message = (text = "Show this immediately") => ({ role: "user" as const, content: text, timestamp: Date.now() });

describe("immediate learner turns", () => {
  it("carries the reviewed grade through the real Flue model and tool RPCs and discards it for the next ordinary turn", async () => {
    const { chat } = fixture();
    const rpc = chat as any;
    const target = { id: "saved-1", topic: "Socks", question: "Which colour?", answer: "Blue", sessionId: "classroom" };
    const proposal = { type: "toolCall" as const, id: "provider-returned-id", name: "grade_question_checks",
      arguments: { topic: target.topic, results: [{ question: target.question, verdict: "correct" }] } };
    const scopes: unknown[] = [];
    chat.context.tools = [createTool(proposal.name, "Grade a result.", { topic: { type: "string" }, results: { type: "array" } },
      async (args, signal) => { scopes.push(submittedGradeTarget(signal, args)); return "Checked"; }, ["topic", "results"])];
    let scoped = true;
    const stream: NonNullable<AgentOptions["streamFn"]> = (_model, _context, options) => {
      if (scoped) releaseSubmittedGrade(options?.signal, proposal, target);
      const response = { ...rpc.errorMessage("error", ""), errorMessage: undefined, content: [proposal], stopReason: "toolUse" };
      const events = createAssistantMessageEventStream();
      events.push({ type: "done", reason: "toolUse", message: response }); events.end(response);
      return events;
    };
    rpc.streamFunction = stream;
    rpc.client.read = async () => {
      await rpc.modelTurn(() => {}, new AbortController().signal);
      await rpc.executeTool({ name: proposal.name, toolCallId: proposal.id, args: structuredClone(proposal.arguments) }, new AbortController().signal);
    };
    try {
      await chat.send(message("Submit my saved answer."));
      scoped = false;
      await chat.send(message("Ordinary call with a reused provider ID."));
      expect(scopes).toEqual([target, undefined]);
    } finally { await chat.dispose(); }
  });

  it("actually submits a resume after restoring a turn interrupted by sign-in", async () => {
    const { chat, calls } = fixture(undefined, true);
    const sent = message("Preserve this through sign-in");
    chat.context.messages = [sent];
    const gate = deferred();
    const pending = chat.resume(() => gate.promise);
    expect(calls()).toBe(0);
    gate.resolve();
    await pending;
    expect(calls()).toBe(1);
    expect(chat.context.messages.filter(item => item.role === "user")).toEqual([sent]);
    await chat.dispose();
  });
  it("delivers a turn interrupted before admission as a visible learner message", async () => {
    const { chat, calls } = fixture(undefined, true, undefined, [message("Sent before signing in")]);
    expect(chat.localMessages).toEqual([]);
    await chat.sendRestored();
    expect(calls()).toBe(1);
    const users = chat.getSnapshot().conversation?.messages.filter(item => item.role === "user") ?? [];
    expect(users.map(item => item.parts as unknown)).toEqual([[{ type: "text", text: "Sent before signing in" }]]);
    expect(chat.legacyMessages).toEqual([]);
    expect(chat.context.messages.filter(item => item.role === "user")).toHaveLength(1);
    await chat.dispose();
  });
  it("replays one learner row when the old partial is saved without a Flue checkpoint", async () => {
    const earlier = { ...message("Earlier learner question"), timestamp: 1 };
    const sent = message("Resume this learner turn");
    const partial = { role: "assistant", stopReason: "aborted", errorMessage: INTERRUPTED_RESPONSE_MESSAGE,
      timestamp: sent.timestamp + 1, content: [{ type: "text", text: "Old partial" }] } as const;
    const { chat, attach, calls } = fixture(undefined, true, undefined, [earlier, sent, partial]);
    const state = chat as any;
    state.bridge = null;
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, writable: true, value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    } });
    try {
      noteSentChatTurn("restored-chat", sent.timestamp);
      const captured = claimInterruptedChatTurn("restored-chat", chat.context.messages);
      expect(captured?.undelivered).toBe(true);
      chat.context.messages = captured!.messages;
      await chat.sendRestored(async () => {
        const fallbackHistory = state.initialHistory;
        attach();
        // The transport's missing-checkpoint path takes the supplied history.
        state.bridge.legacyMessages = fallbackHistory;
      });
      expect(chat.legacyMessages).toEqual([earlier]);
      const users = chat.getSnapshot().conversation?.messages.filter(item => item.role === "user");
      expect(users?.map(item => item.parts.map(part => part.type === "text" ? part.text : part.type))).toEqual([[sent.content]]);
      expect(calls()).toBe(1);
    } finally {
      if (originalStorage) Object.defineProperty(globalThis, "sessionStorage", originalStorage);
      else Reflect.deleteProperty(globalThis, "sessionStorage");
      await chat.dispose();
    }
  });
  it("publishes the turn with running state before delayed preparation, then reconciles once", async () => {
    const { chat, calls } = fixture();
    const gate = deferred();
    const snapshots: any[] = [];
    chat.subscribe(() => snapshots.push({ running: chat.getSnapshot().running, local: [...chat.localMessages] }));
    const sent = message();
    const pending = chat.sendPrepared(sent, () => gate.promise);
    expect(snapshots[0]).toEqual({ running: true, local: [sent] });
    expect(chat.context.messages).toEqual([sent]);
    expect(calls()).toBe(0);
    gate.resolve();
    await pending;
    expect(calls()).toBe(1);
    expect(chat.localMessages).toEqual([]);
    expect(chat.getSnapshot().conversation?.messages).toHaveLength(1);
    expect(chat.context.messages).toEqual([sent]);
    await chat.dispose();
  });

  it("keeps the local turn visible while native admission is delayed", async () => {
    const gate = deferred();
    const { chat, calls } = fixture(gate.promise);
    const sent = message();
    const pending = chat.send(sent);
    for (let turn = 0; calls() === 0 && turn < 30; turn++) await Promise.resolve();
    expect(calls()).toBe(1);
    expect(chat.localMessages).toEqual([sent]);
    expect(chat.getSnapshot().conversation?.messages).toHaveLength(0);
    gate.resolve();
    await pending;
    expect(chat.localMessages).toHaveLength(0);
    expect(chat.getSnapshot().conversation?.messages).toHaveLength(1);
    expect(chat.context.messages).toEqual([sent]);
    await chat.dispose();
  });

  it("keeps repeated text as separate learner turns when preparation fails", async () => {
    const { chat, calls } = fixture();
    const fail = async () => { throw new Error("Authentication unavailable"); };
    await chat.sendPrepared(message("Again"), fail);
    await chat.sendPrepared(message("Again"), fail);
    expect(chat.context.messages.filter(item => item.role === "user")).toHaveLength(2);
    expect(chat.localMessages.filter(item => item.role === "user")).toHaveLength(2);
    expect(chat.context.errorMessage).toBe("Authentication unavailable");
    expect(calls()).toBe(0);
    await chat.dispose();
  });

  it("stops during pending preparation without dropping the turn or sending later", async () => {
    const { chat, calls } = fixture();
    const gate = deferred();
    const entered = deferred();
    const pending = chat.sendPrepared(message(), () => { entered.resolve(); return gate.promise; });
    await entered.promise;
    chat.cancel();
    await pending;
    expect(chat.getSnapshot().running).toBe(false);
    expect(chat.context.errorMessage).toBe("Response stopped");
    expect(chat.localMessages.filter(item => item.role === "user")).toHaveLength(1);
    gate.resolve();
    await Promise.resolve();
    expect(calls()).toBe(0);
    await chat.dispose();
  });

  it("keeps model authentication errors available to the local recovery UI even when the SDK read settles", async () => {
    const { chat } = fixture(undefined, false, "Authentication error: Not Organic session expired");
    await chat.send(message("hi"));
    expect(chat.localMessages).toHaveLength(1);
    expect(chat.localMessages[0]).toMatchObject({ role: "assistant", stopReason: "error", errorMessage: "Authentication error: Not Organic session expired" });
    expect(prepareMessagesForRetry(chat.context.messages)?.at(-1)).toMatchObject({ role: "user", content: "hi" });
    await chat.dispose();
  });

  it("does not redisplay admitted learner turns as unsent when retrying", async () => {
    const { chat } = fixture(undefined, false, "Provider unavailable");
    await chat.send(message("hi"));
    chat.context.messages = prepareMessagesForRetry(chat.context.messages)!;
    expect(chat.localMessages).toEqual([]);
    await chat.resume();
    expect(chat.getSnapshot().conversation?.messages.filter(item => item.role === "user")).toHaveLength(1);
    expect(chat.context.messages.filter(item => item.role === "user")).toHaveLength(1);
    expect(chat.localMessages.filter(item => item.role === "user")).toHaveLength(0);
    await chat.dispose();
  });

  it("publishes retry immediately and keeps the same turn retryable after another preparation failure", async () => {
    const { chat, calls, attach } = fixture();
    await chat.sendPrepared(message("hi"), async () => { throw new Error("Authentication unavailable"); });
    chat.context.messages = prepareMessagesForRetry(chat.context.messages)!;
    const gate = deferred();
    const pending = chat.resume(async () => { await gate.promise; throw new Error("Session storage unavailable"); });
    expect(chat.getSnapshot().running).toBe(true);
    expect(chat.context.messages).toHaveLength(1);
    gate.resolve();
    await pending;
    expect(chat.getSnapshot().running).toBe(false);
    expect(chat.context.errorMessage).toBe("Session storage unavailable");
    const retry = prepareMessagesForRetry(chat.context.messages);
    expect(retry).toHaveLength(1);
    expect(retry![0]).toMatchObject({ role: "user", content: "hi" });
    chat.context.messages = retry!;
    attach();
    await chat.resume();
    expect(calls()).toBe(1);
    expect(chat.context.errorMessage).toBeUndefined();
    expect(chat.context.messages.filter(item => item.role === "user")).toHaveLength(1);
    await chat.dispose();
  });

  it("resumes an unfinished learner turn when a context notice follows it", async () => {
    const { chat, calls } = fixture();
    chat.context.messages = [message("hi"), { role: "custom", content: "Session context loaded" } as any];
    await chat.resume();
    expect(calls()).toBe(1);
    expect(chat.context.messages).toHaveLength(2);
    expect(chat.context.errorMessage).toBeUndefined();
    await chat.dispose();
  });
});
