import { expect, test } from "bun:test";
import { createFlueClient } from "@flue/sdk";
import { createAssistantMessageEventStream, fauxProvider, fauxAssistantMessage, fauxText, fauxThinking, type AssistantMessage, type Model, type Api } from "@earendil-works/pi-ai";
import type { JudgementCaller, JudgementAnswer } from "@keating/learner-contracts";
import { init, setProvider, useModel } from "../../../spikes/flue-host/node_modules/@flue/runtime/dist/index.mjs";
import { start } from "../../../spikes/flue-host/node_modules/@flue/runtime/dist/node/index.mjs";
import { createAgentRouter } from "../../../spikes/flue-host/node_modules/@flue/runtime/dist/routing.mjs";
import { withTeachingDraftGate, type TeachingDraftReceipt } from "../keating/judgement/draft-gate";
import type { FlueConversation } from "../keating/flue/conversation";
import { projectThreadMessages } from "../components/AssistantChatPanel";
import { shouldRenderFlueMessage } from "../components/assistant-chat-messages";
import { answerDraftGateReview } from "./helpers/teaching-draft-judge";
import { hostedFailureMarker, readHostedFailure } from "../notorganic-provider/gateway-failure";

test("approved teaching text survives the real Flue native projection without exposing private drafts", async () => {
  const providerName = `draft-publication-${crypto.randomUUID()}`;
  const base = fauxProvider({ provider: providerName, models: [{ id: "teacher", name: "Publication fixture", reasoning: false, input: ["text"], contextWindow: 32_000, maxTokens: 4096 }] }).provider;
  const model = base.getModels()[0] as Model<Api>;
  let attempts = 0;
  let doneOnly = false;
  const judge: JudgementCaller = async request => {
    const reply = (request.state as { reply?: { text: string } }).reply;
    const answers: Record<string, JudgementAnswer> = {};
    for (const [id, question] of Object.entries(request.questions)) {
      if (question.type === "choice") {
        const choice = id === "draft_reasoning" ? "high" : id === "draft_standard" ? "concise" : Object.keys(question.criteria).find(key => key !== "no_match")!;
        answers[id] = { type: "choice", choice, confidence: 1, probabilities: Object.fromEntries(Object.keys(question.criteria).map(key => [key, Number(key === choice)])) };
      } else if (question.type === "noul") {
        answers[id] = { type: "noul", noul: id.startsWith("quality_") ? 1 : reply ? Number(id === "identity_invented" && reply.text.includes("PRIVATE REJECTED")) : Number(["direct_answer_requested", "learning_task"].includes(id)) };
      }
    }
    return { ok: true, response: { backend: { backend: "fixture", model: "judge", calibrationSha256: null }, answers } };
  };
  const gated = withTeachingDraftGate(() => {
    const text = ++attempts === 1 ? "PRIVATE REJECTED draft" : "Four factorial is twenty-four.";
    const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(), stopReason: "stop", content: [{ type: "thinking", thinking: "PRIVATE REASONING" }, { type: "text", text }], usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "text_delta", contentIndex: 1, delta: "PRIVATE STREAM FRAGMENT", partial: message });
    stream.push({ type: "done", reason: "stop", message });
    stream.end(message);
    return stream;
  }, { triage: false, breadth: "broad", sessionId: providerName, basePrompt: () => "Teach accurately.", makeCaller: () => judge, maxAttempts: 2 });
  const stream: typeof base.stream = (_model, _context, options) => {
    const output = createAssistantMessageEventStream();
    void (async () => {
      const reviewed = await gated(model, { systemPrompt: "Teach accurately.", messages: [{ role: "user", content: "What is four factorial?", timestamp: 1 }], tools: [] }, { signal: options?.signal });
      for await (const event of reviewed) {
        if (!doneOnly || event.type === "done" || event.type === "error") output.push(event);
      }
      output.end(await reviewed.result());
    })();
    return output;
  };
  // Browser and Node host install different Pi transcript versions. This
  // fixture deliberately supplies browser-owned messages across that boundary.
  const provider = { ...base, stream, streamSimple: stream } as unknown as Parameters<typeof setProvider>[0];
  setProvider(provider);
  function PublicationTeacher() { useModel(`${providerName}/teacher`, { compaction: false }); return "Teach accurately."; }
  PublicationTeacher.agentName = providerName;
  const runtime = await start({ agents: [PublicationTeacher], providers: [provider] });
  try {
    const teacher = init(PublicationTeacher, { id: "publication" });
    await teacher.read(await teacher.dispatch("What is four factorial?"));
    const router = createAgentRouter(PublicationTeacher);
    const localFetch = ((input, options) => router.request(input, options)) as typeof fetch;
    const client = createFlueClient({ url: "http://fixture.test/publication", fetch: localFetch });
    const native = await client.history();
    const visible = native.messages.filter(shouldRenderFlueMessage);
    const text = visible.flatMap(message => message.parts).filter(part => part.type === "text").map(part => part.text).join("\n");
    expect(attempts).toBe(2);
    expect(text).toContain("Four factorial is twenty-four.");
    expect(visible.some(message => message.role === "assistant")).toBe(true);
    expect(JSON.stringify(native)).not.toContain("PRIVATE");
    // Reproduce the previous publication contract through the same native
    // runtime: its terminal message retains text, but no text blocks survive.
    doneOnly = true;
    attempts = 0;
    const previous = init(PublicationTeacher, { id: "done-only" });
    const reply = await previous.read(await previous.dispatch("What is four factorial?"));
    const previousClient = createFlueClient({ url: "http://fixture.test/done-only", fetch: localFetch });
    const previousNative = await previousClient.history();
    expect(reply.text).toBe("");
    expect(previousNative.messages.filter(shouldRenderFlueMessage).some(message => message.role === "assistant")).toBe(false);
  } finally { await runtime.stop(); }
}, 30_000);

test.each([
  { mode: "finish", label: "completed addition" },
  { mode: "stop", label: "learner Stop" },
  { mode: "error", label: "untyped provider failure" },
  { mode: "hosted", code: "email_not_verified", label: "unconfirmed email" },
  { mode: "hosted", code: "verification_unknown", label: "unavailable verification" },
  { mode: "hosted", code: "insufficient_funds", label: "insufficient funds" },
  { mode: "hosted", code: "provider_billing_error", label: "provider billing failure" },
] as const)("Flue keeps one visible opening during a private addition after $label", async scenario => {
  const { mode } = scenario;
  const name = `staged-publication-${crypto.randomUUID()}`;
  const query = "Define a square number and give a numeric example.";
  const opening = "A square number is an integer multiplied by itself.";
  const addition = "For example, three times three is nine.";
  const receipts: TeachingDraftReceipt[] = [];
  const stop = new AbortController();
  let stopReason: string | undefined;
  let terminal: AssistantMessage | undefined;
  const base = fauxProvider({ provider: name, tokensPerSecond: 0, models: [{ id: "teacher" }] });
  const fixture = mode === "hosted" ? fauxProvider({ provider: "notorganic", tokensPerSecond: 0, models: [{ id: "teacher" }] }) : base;
  let finishAddition!: () => void;
  const additionAllowed = new Promise<void>(resolve => { finishAddition = resolve; });
  let additionStarted = false;
  fixture.setResponses([
    fauxAssistantMessage([fauxThinking("PRIVATE opening thought"), fauxText(opening)], { timestamp: 1100, responseId: "fixture-visible-answer" }),
    fauxAssistantMessage("PRIVATE REJECTED alternative", { timestamp: 2200 }),
    async (context, options) => {
      additionStarted = true;
      expect(context.tools).toEqual([]);
      expect(options).toMatchObject({ hostedWebSearch: false });
      expect(context.messages.at(-1)?.content).toBe(JSON.stringify({ deliveryState: "opening-emitted", publishedText: opening }));
      expect(context.systemPrompt).toContain("has shown the learner");
      await additionAllowed;
      if (mode === "hosted") return fauxAssistantMessage([], {
        stopReason: "error", errorMessage: hostedFailureMarker(scenario.code, "draft-reference"), timestamp: 3300,
      });
      return fauxAssistantMessage([fauxThinking("PRIVATE continuation thought"), fauxText(addition)], { timestamp: 3300 });
    },
  ]);
  const judge: JudgementCaller = async request => {
    const outcome = answerDraftGateReview(request, { standard: "supported" });
    if (!outcome.ok || !request.questions.requested_part_missing) return outcome;
    const { reply } = request.state as { reply: { text: string } };
    return { ...outcome, response: { ...outcome.response, answers: { ...outcome.response.answers,
      requested_part_missing: { type: "noul", noul: reply.text.includes(addition) ? 0 : 1 } } } };
  };
  const gated = withTeachingDraftGate(fixture.provider.streamSimple, {
    triage: false, breadth: "broad", sessionId: name, basePrompt: () => "", makeCaller: () => judge, maxAttempts: 3,
    onReceipt: receipt => receipts.push(receipt),
  });
  const stream: typeof fixture.provider.stream = (_model, _context, options) => {
    const output = createAssistantMessageEventStream();
    void (async () => {
      const reviewed = await gated(fixture.getModel() as Model<Api>, { messages: [{ role: "user", content: query, timestamp: 1 }] },
        { signal: options?.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal });
      for await (const event of reviewed) {
        if (event.type === "error" && event.reason === "aborted") {
          // Replay the same public boundary with a provider error. The draft-gate
          // delivery tests independently exercise upstream terminal error payloads.
          if (mode === "error") {
            terminal = { ...event.error, stopReason: "error", errorMessage: "Provider failed." };
            output.push({ type: "error", reason: "error", error: terminal });
            continue;
          }
          stopReason = event.error.errorMessage;
        }
        output.push(event);
      }
      terminal ??= await reviewed.result();
      output.end(terminal);
    })();
    return output;
  };
  const provider = { ...base.provider, stream, streamSimple: stream } as unknown as Parameters<typeof setProvider>[0];
  setProvider(provider);
  function StagedTeacher() { useModel(`${name}/teacher`, { compaction: false }); return "Teach accurately."; }
  StagedTeacher.agentName = name;
  const runtime = await start({ agents: [StagedTeacher], providers: [provider] });
  try {
    const teacher = init(StagedTeacher, { id: "staged" });
    const request = await teacher.dispatch(query);
    const router = createAgentRouter(StagedTeacher);
    const client = createFlueClient({ url: "http://fixture.test/staged", fetch: ((input, options) => router.request(input, options)) as typeof fetch });
    const publicText = (history: Pick<Awaited<ReturnType<typeof client.history>>, "messages">) => history.messages.filter(message => message.role === "assistant")
      .flatMap(message => message.parts).filter(part => part.type === "text").map(part => part.text).join("");
    // The addendum waits until the same live Flue observer used by chat sees the opening.
    const observation = client.observe({ live: "sse" });
    try {
      await new Promise<void>((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error("The opening never appeared in the live Flue conversation.")), 4000);
        const inspect = () => {
          const { conversation, error } = observation.getSnapshot();
          if (error) { clearTimeout(deadline); reject(error); }
          else if (conversation && publicText(conversation) === opening) { clearTimeout(deadline); resolve(); }
        };
        observation.subscribe(inspect);
        inspect();
      });
    } finally { observation.close(); }
    expect(additionStarted).toBe(true);
    expect(receipts).toHaveLength(0);
    if (mode === "stop" || mode === "error") stop.abort();
    finishAddition();
    const completion = teacher.read(request);
    if (mode === "finish") await completion;
    else await expect(completion).rejects.toThrow();
    const final = await client.history();
    expect(stopReason).toBe(mode === "stop" ? "Response stopped" : undefined);
    expect(terminal?.stopReason).toBe(mode === "finish" ? "stop" : mode === "stop" ? "aborted" : "error");
    expect(publicText(final)).toBe(mode === "finish" ? opening + "\n\n" + addition : opening);
    expect(JSON.stringify(final)).not.toContain("PRIVATE");
    if (mode === "hosted") {
      expect(readHostedFailure(terminal?.errorMessage)).toMatchObject({ code: scenario.code, supportId: "draft-reference" });
      expect(terminal).toMatchObject({ responseId: "fixture-visible-answer", model: "teacher", timestamp: 1100 });
      expect(terminal?.usage.output).toBeGreaterThan(0);
      expect(fixture.state.callCount).toBe(3);
      expect(receipts).toHaveLength(0);
      if (scenario.code === "insufficient_funds") {
        const rows = projectThreadMessages(null, [{ role: "user", timestamp: 1, content: query }, terminal!], false, false, undefined);
        expect(rows.at(-1)?.metadata?.custom?.keatingRetryable).toBe(true);
      }
      return;
    }
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.messageTimestamp).toBe(1100);
    expect(receipts[0]!.snapshot.phase).toBe(mode === "finish" ? "released" : "cancelled");
    // The stopped turn showed only the opening; the finished one committed the whole reply.
    expect(receipts[0]!.snapshot.delivery).toBe(mode === "finish" ? "reply-committed" : "opening-emitted");
    expect(receipts[0]!.snapshot.selectedAttempt).toBe(mode === "finish" ? 3 : 1);
    if (mode !== "finish") {
      const nativeUser = final.messages.find(message => message.role === "user")!;
      const nativeAnswer = final.messages.find(message => message.role === "assistant" && shouldRenderFlueMessage(message))!;
      const olderQuestion = "What is a square number?";
      const originals = [
        { role: "user" as const, content: olderQuestion, timestamp: 10 }, fauxAssistantMessage(opening, { timestamp: 11 }),
        { role: "user" as const, content: query, timestamp: 100 }, terminal!,
      ];
      const prior = [{ ...nativeUser, id: "older-question", parts: [{ type: "text", text: olderQuestion, state: "done" }] },
        { ...nativeAnswer, id: "older-answer" }];
      const agent = { context: { messages: originals }, legacyMessages: [], messagesAfterLegacy: originals, localMessages: [terminal!],
        getSnapshot: () => ({ conversation: { messages: [...prior, ...final.messages] } }) } as unknown as FlueConversation;
      const rows = projectThreadMessages(agent, originals, false, false, undefined);
      const answers = rows.filter(row => row.role === "assistant");
      expect(answers.map(row => row.id)).toEqual(["older-answer", nativeAnswer.id]);
      expect(answers.map(row => row.status?.type)).toEqual(["complete", "incomplete"]);
      expect(answers[1]!.status).toMatchObject({ reason: mode === "stop" ? "cancelled" : "error" });
      expect(answers[1]!.metadata?.custom?.keatingDiagnosticTimestamps).toEqual([1100]);
      expect(answers[1]!.metadata?.custom?.keatingFailedLastTurn).toBe(true);
      const beforeCapture = { ...agent, getSnapshot: () => ({ conversation: { messages: prior } }) } as unknown as FlueConversation;
      const awaiting = projectThreadMessages(beforeCapture, originals, false, false, undefined).filter(row => row.role === "assistant");
      expect(awaiting).toHaveLength(2);
      expect(awaiting.find(row => row.id === "older-answer")?.status?.type).toBe("complete");
      expect(awaiting.find(row => row.id !== "older-answer")?.status).toMatchObject({ reason: mode === "stop" ? "cancelled" : "error" });
      if (mode === "error") for (const emittedEmptyDelta of [false, true]) {
        const split = opening.indexOf(" is ");
        const text = [opening.slice(0, split), opening.slice(split)];
        const local = { ...terminal!, content: [...text.map(part => fauxText(part)), ...(emittedEmptyDelta ? [fauxText("")] : [])] };
        const durable = { ...nativeAnswer, parts: [
          { type: "reasoning", text: "Thinking", state: "done" },
          ...text.map(part => ({ type: "text", text: part, state: "done" })),
          { type: "text", text: "", state: "done" },
        ] };
        const context = [...originals.slice(0, -1), local];
        const withParts = { ...agent, context: { messages: context }, localMessages: [local],
          getSnapshot: () => ({ conversation: { messages: [...prior, nativeUser, durable] } }) } as unknown as FlueConversation;
        const reconciled = projectThreadMessages(withParts, context, false, false, undefined).filter(row => row.role === "assistant");
        expect(reconciled.map(row => row.id)).toEqual(["older-answer", nativeAnswer.id]);
        expect(reconciled[1]!.status).toMatchObject({ type: "incomplete", reason: "error" });
      }
    }
  } finally { finishAddition(); await runtime.stop(); }
}, 15_000);

test.each([
  { code: "email_not_verified", supportId: "id429" },
  { code: "verification_unknown", supportId: "id502" },
  { code: "insufficient_funds", supportId: "id503" },
  { code: "provider_billing_error", supportId: "network-error_123" },
  { code: "request_failed", supportId: "opaque-timeout" },
] as const)("Flue treats $supportId as a support reference, with no second attempt", async ({ code, supportId }) => {
  const providerName = `denial-${crypto.randomUUID()}`;
  const fixture = fauxProvider({ provider: providerName, models: [{ id: "teacher" }] });
  const model = { ...fixture.getModel(), provider: "notorganic" } as Model<Api>;
  let attempts = 0;
  let terminal: AssistantMessage | undefined;
  const gated = withTeachingDraftGate(() => {
    attempts++;
    const error = { ...fauxAssistantMessage([], { stopReason: "error", errorMessage: hostedFailureMarker(code, supportId) }),
      provider: model.provider, model: model.id, api: model.api };
    const output = createAssistantMessageEventStream();
    output.push({ type: "error", reason: "error", error });
    output.end(error);
    return output;
  }, { sessionId: providerName, basePrompt: () => "Teach accurately.", makeCaller: () => async request => answerDraftGateReview(request),
    pacing: () => ({ mode: "fast-slow" }), maxAttempts: 4 });
  const stream: typeof fixture.provider.stream = (_model, context, options) => {
    const output = createAssistantMessageEventStream();
    void (async () => {
      const reviewed = await gated(model, context, { signal: options?.signal });
      for await (const event of reviewed) output.push(event);
      terminal = await reviewed.result();
      output.end(terminal);
    })();
    return output;
  };
  const provider = { ...fixture.provider, stream, streamSimple: stream } as unknown as Parameters<typeof setProvider>[0];
  setProvider(provider);
  function Teacher() { useModel(`${providerName}/teacher`, { compaction: false }); return "Teach accurately."; }
  Teacher.agentName = providerName;
  const runtime = await start({ agents: [Teacher], providers: [provider] });
  try {
    const teacher = init(Teacher, { id: "denied" });
    const request = await teacher.dispatch("Explain why two quarters equal one half.");
    await expect(teacher.read(request)).rejects.toThrow();
    expect(terminal?.stopReason).toBe("error");
    expect(readHostedFailure(terminal?.errorMessage)).toMatchObject({ code, supportId });
    expect(attempts).toBe(1);
  } finally { await runtime.stop(); }
}, 15_000);

test("Flue keeps a streamed opening and its appended checked reply as one visible message", async () => {
  const providerName = `opening-publication-${crypto.randomUUID()}`;
  const base = fauxProvider({ provider: providerName, models: [{ id: "teacher", name: "Opening fixture", reasoning: false, input: ["text"], contextWindow: 32_000, maxTokens: 4096 }] }).provider;
  const model = base.getModels()[0] as Model<Api>;
  const opening = "You went with oxygen.";
  const checked = "Good try: what makes you think so?";
  const seen: string[] = [];
  let calls = 0;
  const gated = withTeachingDraftGate(() => {
    const first = ++calls === 1;
    const text = first ? opening : checked;
    const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(), stopReason: "stop",
      content: [{ type: "thinking", thinking: "PRIVATE REASONING" }, { type: "text", text }], usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "thinking_delta", contentIndex: 0, delta: "PRIVATE REASONING", partial: message });
    // The model's own text block sits after its thinking; the learner's message has only the words.
    for (const delta of [text.slice(0, 8), text.slice(8)]) stream.push({ type: "text_delta", contentIndex: 1, delta, partial: message });
    stream.push({ type: "done", reason: "stop", message });
    stream.end(message);
    return stream;
  }, { sessionId: providerName, basePrompt: () => "Teach accurately.", makeCaller: () => async request => answerDraftGateReview(request), maxAttempts: 1,
    pacing: () => ({ mode: "fast-slow" }), evidence: async () => ({ assessment: "practice" as const }) });
  const stream: typeof base.stream = (_model, _context, options) => {
    const output = createAssistantMessageEventStream();
    void (async () => {
      const reviewed = await gated(model, { systemPrompt: "Teach accurately.", messages: [{ role: "user", content: "Is it oxygen?", timestamp: 1 }], tools: [] }, { signal: options?.signal });
      for await (const event of reviewed) {
        if (event.type === "text_delta") seen.push(event.delta);
        output.push(event);
      }
      output.end(await reviewed.result());
    })();
    return output;
  };
  const provider = { ...base, stream, streamSimple: stream } as unknown as Parameters<typeof setProvider>[0];
  setProvider(provider);
  function OpeningTeacher() { useModel(`${providerName}/teacher`, { compaction: false }); return "Teach accurately."; }
  OpeningTeacher.agentName = providerName;
  const runtime = await start({ agents: [OpeningTeacher], providers: [provider] });
  try {
    const teacher = init(OpeningTeacher, { id: "opening" });
    const reply = await teacher.read(await teacher.dispatch("Is it oxygen?"));
    const router = createAgentRouter(OpeningTeacher);
    const client = createFlueClient({ url: "http://fixture.test/opening", fetch: ((input, options) => router.request(input, options)) as typeof fetch });
    const native = await client.history();
    const assistants = native.messages.filter(shouldRenderFlueMessage).filter(message => message.role === "assistant");
    // The opening reached the learner first, in pieces; the checked reply arrived after it, in the same message.
    expect(seen.slice(0, 2).join("")).toBe(opening);
    expect(seen.join("")).toBe(`${opening}\n\n${checked}`);
    expect(assistants).toHaveLength(1);
    expect(assistants[0]!.parts.filter(part => part.type === "text").map(part => part.text).join("")).toBe(`${opening}\n\n${checked}`);
    expect(reply.text).toBe(`${opening}\n\n${checked}`);
    expect(JSON.stringify(native)).not.toContain("PRIVATE");
  } finally { await runtime.stop(); }
}, 30_000);

test.each(["the same text", "no text"] as const)("Flue shows only the latest failed Retry with %s, including after reload", async retry => {
  const name = `failed-retry-${crypto.randomUUID()}`;
  const fixture = fauxProvider({ provider: name, models: [{ id: "teacher" }] });
  const query = "Explain ratios.";
  const text = "A ratio compares two quantities.";
  const terminals: AssistantMessage[] = [];
  const model = fixture.getModel();
  const stream: typeof fixture.provider.stream = () => {
    const attemptedText = terminals.length && retry === "no text" ? "" : text;
    const failed: AssistantMessage = { ...fauxAssistantMessage(attemptedText), provider: model.provider, model: model.id,
      api: model.api, stopReason: "error", errorMessage: "Fixture interruption." };
    const output = createAssistantMessageEventStream();
    output.push({ type: "start", partial: { ...failed, content: [] } });
    if (attemptedText) {
      output.push({ type: "text_start", contentIndex: 0, partial: { ...failed, content: [fauxText("")] } });
      output.push({ type: "text_delta", contentIndex: 0, delta: attemptedText, partial: failed });
    }
    output.push({ type: "error", reason: "error", error: failed });
    output.end(failed);
    terminals.push(failed);
    return output;
  };
  const provider = { ...fixture.provider, stream, streamSimple: stream } as unknown as Parameters<typeof setProvider>[0];
  setProvider(provider);
  function RetryTeacher() { useModel(`${name}/teacher`, { compaction: false }); return "Teach accurately."; }
  RetryTeacher.agentName = name;
  const runtime = await start({ agents: [RetryTeacher], providers: [provider] });
  try {
    const fetcher = createAgentRouter(RetryTeacher);
    const client = createFlueClient({ url: "http://fixture.test/retry", fetch: ((input, options) => fetcher.request(input, options)) as typeof fetch });
    await expect(client.read(await client.send({ message: { kind: "user", body: query } }))).rejects.toThrow();
    await expect(client.read(await client.send({
      message: { kind: "signal", type: "resume", body: "Continue the preserved Keating conversation." },
    }))).rejects.toThrow();
    const native = await client.history();
    expect(terminals).toHaveLength(2);
    expect(native.messages.some(message => message.purpose === "dispatch")).toBe(true);
    expect(native.settlements.map(item => item.outcome)).toEqual(["failed", "failed"]);
    const local = [terminals[1]!];
    const messages = [{ role: "user", content: query, timestamp: Date.now() - 3000 } as const, ...local];
    const agent = { context: { messages }, legacyMessages: [], messagesAfterLegacy: messages, localMessages: local,
      getSnapshot: () => ({ conversation: native }) } as unknown as FlueConversation;
    for (const instance of [agent, { ...agent, localMessages: [] } as unknown as FlueConversation]) {
      const rows = projectThreadMessages(instance, messages, false, false, undefined).filter(row => row.role === "assistant");
      expect(rows).toHaveLength(1);
      expect(rows[0]!.status).toMatchObject({ type: "incomplete", reason: "error" });
      expect(rows[0]!.metadata?.custom?.keatingRetryable).toBe(true);
      if (retry === "the same text") expect(rows[0]!.content).toContainEqual({ type: "text", text });
      else expect(JSON.stringify(rows[0]!.content)).not.toContain(text);
    }
  } finally { await runtime.stop(); }
}, 30_000);
