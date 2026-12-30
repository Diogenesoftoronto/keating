/**
 * Delivery invariants of the draft gate, on fixtures only:
 *
 * - every round ends with exactly one terminal event (done or error), and the
 *   stream's result is that terminal message;
 * - the terminal message holds exactly the words this round pushed to the learner.
 *   Flue's durable history is rebuilt from the pushed block events while the
 *   local projection keeps the terminal message, so the two must agree: an unseen
 *   continuation never appears in a failure row, and visible words never sit
 *   under an empty one;
 * - an acknowledgement shown before review is never recorded as a complete reply.
 */
import { describe, expect, test } from "bun:test";
import type { AgentOptions } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEvent, type Context, type Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import type { JudgementCaller, JudgementOutcome, JudgementRequest } from "@keating/learner-contracts";
import { FAST_REPLY_NO_SEARCH_NOTE, FAST_REPLY_PROMPT, FAST_REPLY_SEARCH_NOTE, withTeachingDraftGate, type TeachingDraftGateOptions } from "../keating/judgement/draft-gate";
import { DEFAULT_TEACHER_PERSONA } from "../keating/persona";
import operationalProtocolMarkdown from "../keating/prompts/operational-protocol.md?raw";
import { answerDraftGateReview, DRAFT_GATE_JUDGE } from "./helpers/teaching-draft-judge";
import { NOTORGANIC_LUNA_MODEL } from "../notorganic-provider";
import { hostedFailureMarker, readHostedFailure } from "../notorganic-provider/gateway-failure";
import { createNotOrganicInferenceFetch } from "../notorganic-provider/inference-fetch";
import { NotOrganicAuthorizationError } from "../notorganic-provider/authorization-contract";
import { streamWithApiRetry, WEB_API_RETRY_POLICY } from "../keating/api-retry";

type StreamFn = NonNullable<AgentOptions["streamFn"]>;
type Tool = NonNullable<Context["tools"]>[number];
const MODEL = { id: "fixture-actor", name: "Fixture", provider: "fixture", api: "openai-completions", baseUrl: "https://unused.test",
  reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 1_000 } as Model<Api>;
const BASE = DEFAULT_TEACHER_PERSONA + "\n\n" + operationalProtocolMarkdown.trim();
const SEARCH_TOOL = { name: "client-web-search", description: "Search", parameters: { type: "object", properties: {} } } as unknown as Tool;
const context = (text: string, tools: Tool[] = []): Context => ({ systemPrompt: BASE + "\n\nLIVE", messages: [{ role: "user", content: text, timestamp: 1 }], tools });

const message = (text: string, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage => ({ role: "assistant", api: MODEL.api, provider: MODEL.provider,
  model: MODEL.id, content: text ? [{ type: "text", text }] : [], stopReason, timestamp: 2,
  ...(stopReason === "error" ? { errorMessage: "upstream 500" } : {}),
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });

/** Streams `shown`, then ends the way the scenario asks. */
function scripted(shown: string, end: "done" | "length" | "error" | "throw" | "hang", options: { signal?: AbortSignal; errorText?: string } = {}) {
  const stream = createAssistantMessageEventStream();
  const partial = message(shown);
  stream.push({ type: "start", partial: { ...partial, content: [] } });
  if (shown) {
    stream.push({ type: "text_start", contentIndex: 0, partial: { ...partial, content: [{ type: "text", text: "" }] } });
    stream.push({ type: "text_delta", contentIndex: 0, delta: shown, partial });
  }
  if (end === "done" || end === "length") {
    stream.push({ type: "text_end", contentIndex: 0, content: shown, partial });
    const final = { ...partial, stopReason: end === "length" ? "length" as const : "stop" as const };
    stream.push({ type: "done", reason: final.stopReason, message: final });
    stream.end(final);
  } else if (end === "error") {
    // A provider error can carry text the learner never saw.
    const failed = message(options.errorText ?? shown, "error");
    stream.push({ type: "error", reason: "error", error: failed });
    stream.end(failed);
  } else if (end === "throw") {
    // The transport drops: the iterator rejects and no terminal event arrives.
    return { [Symbol.asyncIterator]: async function* () { for (const event of [{ type: "start", partial: { ...partial, content: [] } }, ...(shown ? [
      { type: "text_start", contentIndex: 0, partial: { ...partial, content: [{ type: "text", text: "" }] } },
      { type: "text_delta", contentIndex: 0, delta: shown, partial }] : [])]) yield event; throw new Error("socket closed"); },
      result: () => Promise.reject(new Error("socket closed")) } as unknown as ReturnType<typeof createAssistantMessageEventStream>;
  } else {
    // Hangs until the learner stops it.
    options.signal?.addEventListener("abort", () => {
      const stopped = message(shown, "aborted");
      stream.push({ type: "error", reason: "aborted", error: stopped });
      stream.end(stopped);
    }, { once: true });
  }
  return stream;
}

function triageJudge(draftNeeded: number): JudgementCaller {
  return async (request): Promise<JudgementOutcome> => {
    const thinking = request.questions.thinking_level;
    if (!thinking || thinking.type !== "score") return answerDraftGateReview(request);
    return { ok: true, response: { backend: DRAFT_GATE_JUDGE, answers: {
      draft_needed: { type: "noul", noul: draftNeeded },
      thinking_level: { type: "score", score: 0, confidence: 0.9,
        probabilities: Object.fromEntries(thinking.criteria.map((_, index) => [String(index), index === 0 ? 0.97 : 0.01])),
        legend: Object.fromEntries(thinking.criteria.map((criterion, index) => [String(index), criterion])) },
    } } };
  };
}

async function drain(stream: Awaited<ReturnType<StreamFn>>) {
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) events.push(event);
  return { events, result: await stream.result() };
}

const textOf = (value: AssistantMessage) => value.content.flatMap(part => part.type === "text" ? [part.text] : []).join("");
const shownText = (events: AssistantMessageEvent[]) => events.flatMap(event => event.type === "text_delta" ? [event.delta] : []).join("");

/** The two invariants every scenario must hold. */
function expectOneFinalMatchingScreen(events: AssistantMessageEvent[], result: AssistantMessage) {
  const terminals = events.filter(event => event.type === "done" || event.type === "error");
  expect(terminals).toHaveLength(1);
  const terminal = terminals[0]!;
  expect(terminal.type === "done" ? terminal.message : terminal.type === "error" ? terminal.error : null).toEqual(result);
  expect(textOf(result)).toBe(shownText(events));
}

function gate(stream: StreamFn, options: Partial<TeachingDraftGateOptions> = {}) {
  return withTeachingDraftGate(stream, { sessionId: `delivery-${crypto.randomUUID()}`, basePrompt: () => BASE, maxReasoning: "high", maxAttempts: 1, ...options });
}

test.each([
  { status: 403, code: "email_not_verified", pace: "fast", maximumRequests: 1 },
  { status: 503, code: "verification_unknown", pace: "direct", maximumRequests: 1 },
  { status: 503, code: "verification_unknown", pace: "held", maximumRequests: 1 },
  { status: 402, code: "insufficient_funds", pace: "draft", maximumRequests: 2 },
  { status: 402, code: "outstanding_balance", pace: "direct", maximumRequests: 1 },
  { status: 402, code: "budget_exceeded", pace: "direct", maximumRequests: 1 },
  { status: 502, code: "provider_billing_error", pace: "draft", maximumRequests: 2 },
  { status: 502, code: "provider_billing_error", pace: "after-opening", maximumRequests: 2 },
  { status: 409, code: "verification_in_progress", pace: "direct", maximumRequests: 1 },
  { status: 503, code: "provider_unavailable", pace: "direct", maximumRequests: 4 },
])("bounds hosted $status $code requests through Pi and the $pace delivery path", async row => {
  const model = { ...NOTORGANIC_LUNA_MODEL, baseUrl: "http://127.0.0.1:1/v1" };
  const learner = context(row.pace === "held" || row.pace === "after-opening" ? "Is it oxygen?" : "Explain the chain rule.");
  const firstWords = "You went with oxygen.";
  let upstreamCalls = 0;
  const upstream = Object.assign(async (request: Request, init?: RequestInit) => {
    expect(request.url).toBe(`${model.baseUrl}/responses`);
    expect(request.method).toBe("POST");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("DPoP test-token");
    expect(headers.get("dpop")).toBe("fresh-proof");
    upstreamCalls++;
    return Response.json({ error: { code: row.code, message: "private upstream diagnostic" } }, {
      status: row.status, headers: { "x-notorganic-support-id": "example_support_1" },
    });
  }, { preconnect: fetch.preconnect }) as typeof fetch;
  const wrappedFetch = createNotOrganicInferenceFetch({
    headersFor: async () => new Headers({ authorization: "DPoP test-token", dpop: "fresh-proof" }),
  }, `${model.baseUrl}/responses`, {
    fetch: upstream, idempotencyKey: "local-fixture", maxCostMicrousd: 1000,
  });
  let streams = 0;
  const run = gate((providerModel, prompt, opts) => {
    if (++streams === 1 && row.pace === "after-opening") return scripted(firstWords, "done");
    return streamWithApiRetry(providerModel, prompt, opts, nextOptions => streamSimple(providerModel, prompt, {
      ...nextOptions, apiKey: "fixture-sdk-credential", fetch: wrappedFetch,
    }), { ...WEB_API_RETRY_POLICY, maxAttempts: 4, initialDelayMs: 0, maxDelayMs: 0, rateLimitIntervalMs: 0 });
  }, {
    maxAttempts: 4,
    makeCaller: () => triageJudge(row.pace === "direct" ? 0.02 : 0.98),
    ...(row.pace !== "direct" && row.pace !== "draft" ? { pacing: () => ({ mode: "fast-slow" }) } : {}),
    ...(row.pace === "held" || row.pace === "after-opening" ? { evidence: async () => ({ assessment: "practice" as const }) } : {}),
  });
  const { events, result } = await drain(await run(model, learner));
  expect(result.stopReason).toBe("error");
  expect(result.errorMessage).not.toContain("private upstream diagnostic");
  expect(upstreamCalls).toBeGreaterThanOrEqual(row.code === "provider_unavailable" ? 4 : 1);
  expect(upstreamCalls).toBeLessThanOrEqual(row.maximumRequests);
  expect(readHostedFailure(result.errorMessage)).toMatchObject({
    code: row.status === 409 ? "request_failed" : row.code,
    supportId: "example_support_1", wallet: row.status === 402,
  });
  expect(streams).toBeLessThanOrEqual(row.maximumRequests + Number(row.pace === "after-opening"));
  expect(textOf(result)).toBe(row.pace === "after-opening" ? firstWords : "");
  expectOneFinalMatchingScreen(events, result);
}, 10000);

test("a hosted fast-model denial does not switch to the selected personal provider", async () => {
  const providers: string[] = [];
  const run = gate(async model => {
    providers.push(model.provider);
    if (model.provider !== "notorganic") return scripted("Unexpected personal inference", "done");
    throw new NotOrganicAuthorizationError("email_not_verified", "Fixture gateway rejection.", { returnTo: "/chat" }, {}, "fixture_429");
  }, { pacing: () => ({ mode: "fast-slow", fastModel: NOTORGANIC_LUNA_MODEL }), makeCaller: () => triageJudge(0.98) });
  const { events, result } = await drain(await run(MODEL, context("Explain how similar triangles work.")));
  expect(providers).toEqual(["notorganic"]);
  expect(result.stopReason).toBe("error");
  expect(readHostedFailure(result.errorMessage)).toMatchObject({ code: "email_not_verified", supportId: "fixture_429" });
  expectOneFinalMatchingScreen(events, result);
});

test("an older saved denial still displays its original support reference", () => {
  const saved = "Not Organic request failed [verification_unknown;Example-502].";
  expect(readHostedFailure(saved)).toEqual(readHostedFailure(hostedFailureMarker("verification_unknown", "Example-502")));
  expect(readHostedFailure(saved)?.supportId).toBe("Example-502");
});

test.each(["email_not_verified", "verification_unknown"] as const)("preserves a thrown hosted refresh rejection %s for a saved learner prompt", async code => {
  const turn = context("Keep this prompt if the hosted session fails.");
  const run = gate(async () => {
    throw new NotOrganicAuthorizationError(code, "Fixture gateway rejection.", { returnTo: "/chat" }, {}, "fixture_ref");
  }, { makeCaller: () => triageJudge(0.02) });
  const { events, result } = await drain(await run(NOTORGANIC_LUNA_MODEL, turn));
  expect(readHostedFailure(result.errorMessage)).toMatchObject({ code, supportId: "fixture_ref" });
  expect(turn.messages.at(-1)?.content).toBe("Keep this prompt if the hosted session fails.");
  expectOneFinalMatchingScreen(events, result);
});

test.each([
  { name: "email not verified", code: "email_not_verified", status: 403, expectedCode: "email_not_verified" },
  { name: "verification unknown", code: "verification_unknown", status: 503, expectedCode: "verification_unknown" },
  { name: "missing proof", code: "verification_unknown", status: undefined, expectedCode: "verification_unknown" },
  { name: "unexpected overlap", code: "connection_failed", status: 409, expectedCode: "request_failed" },
] as const)("preserves a refresh rejection inside the SDK fetch ($name) without replay", async row => {
  const model = { ...NOTORGANIC_LUNA_MODEL, baseUrl: "http://127.0.0.1:1/v1" };
  const learnerPrompt = "Keep this prompt if the hosted session fails.";
  const turn = context(learnerPrompt);
  let refreshAttempts = 0;
  let streams = 0;
  let upstreamCalls = 0;
  const wrappedFetch = createNotOrganicInferenceFetch({
    headersFor: async () => {
      refreshAttempts++;
      throw new NotOrganicAuthorizationError(row.code, "Private refresh diagnostic.", { returnTo: "/chat" }, {}, "fixture_ref", row.status);
    },
  }, `${model.baseUrl}/responses`, {
    fetch: Object.assign(async () => {
      upstreamCalls++;
      throw new Error("The test must not send inference without fresh authorization.");
    }, { preconnect: fetch.preconnect }),
    idempotencyKey: "local-fixture", maxCostMicrousd: 1000,
  });
  const run = gate((providerModel, prompt, options) => {
    streams++;
    return streamWithApiRetry(providerModel, prompt, options, nextOptions => streamSimple(providerModel, prompt, {
      ...nextOptions, apiKey: "fixture-sdk-credential", fetch: wrappedFetch,
    }), { ...WEB_API_RETRY_POLICY, maxAttempts: 4, initialDelayMs: 0, maxDelayMs: 0, rateLimitIntervalMs: 0 });
  }, { maxAttempts: 4, makeCaller: () => triageJudge(0.02) });
  const { events, result } = await drain(await run(model, turn));
  expect(result.stopReason).toBe("error");
  expect(result.errorMessage).not.toContain("Private refresh diagnostic.");
  expect(upstreamCalls).toBe(0);
  expect(readHostedFailure(result.errorMessage)).toMatchObject({ code: row.expectedCode, supportId: "fixture_ref" });
  expect(refreshAttempts).toBe(1);
  expect(streams).toBe(1);
  expect(turn.messages.at(-1)?.content).toBe(learnerPrompt);
  expectOneFinalMatchingScreen(events, result);
});

describe("one final delivered reply", () => {
  test("a direct reply cut off by a dropped transport keeps the words already shown, as a failure", async () => {
    const run = gate((() => scripted("Derivatives measure", "throw")) as StreamFn, { makeCaller: () => triageJudge(0.02) });
    const { events, result } = await drain(await run(MODEL, context("thanks, and what is a derivative?")));
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toBe("The tutor provider could not complete the request.");
    // Before: an empty error row under visible words, so the local and durable histories disagreed.
    expect(textOf(result)).toBe("Derivatives measure");
    expectOneFinalMatchingScreen(events, result);
  });

  test("stopping a direct reply mid-stream keeps exactly what was shown", async () => {
    const stop = new AbortController();
    const run = gate(((_model, _context, options) => {
      setTimeout(() => stop.abort(), 10);
      return scripted("Derivatives measure", "hang", { signal: options?.signal });
    }) as StreamFn, { makeCaller: () => triageJudge(0.02) });
    const { events, result } = await drain(await run(MODEL, context("thanks, and what is a derivative?"), { signal: stop.signal }));
    expect(result.stopReason).toBe("aborted");
    expect(textOf(result)).toBe("Derivatives measure");
    expectOneFinalMatchingScreen(events, result);
  });

  test("a terminal provider error cannot add unstreamed text to a direct reply", async () => {
    const run = gate((() => scripted("Derivatives measure", "error", { errorText: "Derivatives measure an unseen continuation" })) as StreamFn,
      { makeCaller: () => triageJudge(0.02) });
    const { events, result } = await drain(await run(MODEL, context("thanks, and what is a derivative?")));
    expect(result.stopReason).toBe("error");
    expect(textOf(result)).toBe("Derivatives measure");
    expectOneFinalMatchingScreen(events, result);
  });

  test("a held acknowledgement whose answer could not be produced ends as a failure holding only the acknowledgement", async () => {
    const calls: number[] = [];
    const run = gate(((_model, _context) => {
      calls.push(calls.length);
      // The opening succeeds; every draft and the unverified fallback fail, the last with unseen text.
      return calls.length === 1 ? scripted("You went with oxygen.", "done") : scripted("", "error", { errorText: "UNSEEN continuation" });
    }) as StreamFn, { makeCaller: () => async request => answerDraftGateReview(request), pacing: () => ({ mode: "fast-slow" }),
      evidence: async () => ({ assessment: "practice" as const }) });
    const { events, result } = await drain(await run(MODEL, context("Is it oxygen?")));
    expect(calls.length).toBeGreaterThan(1);
    // Not "stop": an acknowledgement answers nothing, so it must not stand as the reply in history.
    expect(result.stopReason).toBe("error");
    expect(textOf(result)).toBe("You went with oxygen.");
    expect(JSON.stringify(result)).not.toContain("UNSEEN");
    expectOneFinalMatchingScreen(events, result);
  });

  test("a quick answer that fails mid-stream keeps the shown words and is retryable", async () => {
    const run = gate((() => scripted("The chain rule multiplies", "error", { errorText: "The chain rule multiplies the outer UNSEEN" })) as StreamFn, {
      makeCaller: () => async request => answerDraftGateReview(request), pacing: () => ({ mode: "fast-slow" }) });
    const { events, result } = await drain(await run(MODEL, context("Can you explain the chain rule?")));
    expect(result.stopReason).toBe("error");
    expect(textOf(result)).toBe("The chain rule multiplies");
    expectOneFinalMatchingScreen(events, result);
  });

  test("a fast answer stopped at the provider output limit is retryable", async () => {
    const run = gate((() => scripted("The chain rule multiplies", "length")) as StreamFn, {
      makeCaller: () => async request => answerDraftGateReview(request), pacing: () => ({ mode: "fast-slow" }),
    });
    const { events, result } = await drain(await run(MODEL, context("Can you explain the chain rule?")));
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("reached its output limit");
    expectOneFinalMatchingScreen(events, result);
  });

  test("a turn where every private generation hits the output limit names the reason without publishing a draft", async () => {
    let attempts = 0;
    const run = gate(() => {
      attempts++;
      return scripted("A private unfinished explanation", "length");
    }, { triage: false, maxAttempts: 3, makeCaller: () => async request => answerDraftGateReview(request) });
    const { events, result } = await drain(await run(MODEL, context("Explain how similar triangles work.")));
    expect(attempts).toBeGreaterThan(1);
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("reached its output limit");
    expect(textOf(result)).toBe("");
    expectOneFinalMatchingScreen(events, result);
  });

  test("an unverified reply at the output limit publishes its partial text with retry", async () => {
    // Review is enabled, but the judge cannot evaluate an image.
    const run = gate((() => scripted("The diagram labels the horizontal axis", "length")) as StreamFn, {
      makeCaller: () => async request => answerDraftGateReview(request),
    });
    const input: Context = { messages: [{ role: "user", timestamp: 1, content: [
      { type: "text", text: "Explain this diagram." }, { type: "image", data: "fixture", mimeType: "image/png" },
    ] }] };
    const { events, result } = await drain(await run(MODEL, input));
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("Retry to receive a complete answer");
    expect(textOf(result)).toContain("The diagram labels the horizontal axis");
    expect(textOf(result)).toContain("<!--keating:review=unverified-->");
    expectOneFinalMatchingScreen(events, result);
  });

  test("a finished reviewed reply is delivered once, whole", async () => {
    const run = gate((() => scripted("Four factorial is 24.", "done")) as StreamFn, { makeCaller: () => triageJudge(0.9) });
    const { events, result } = await drain(await run(MODEL, context("Derive the gamma function's reflection formula.")));
    expect(result.stopReason).toBe("stop");
    expect(events.filter(event => event.type === "start")).toHaveLength(1);
    expectOneFinalMatchingScreen(events, result);
  });

  test("a judge that cannot answer is not a rejection: the draft is released, marked not fully verified", async () => {
    const unavailable: JudgementCaller = async () => ({ ok: false, error: { code: "backend-unavailable", retryable: true } });
    const receipts: { reason: string | null; checks: string[] }[] = [];
    const run = gate((() => scripted("Photosynthesis makes glucose.", "done")) as StreamFn, { makeCaller: () => unavailable, triage: false,
      onReceipt: receipt => receipts.push({ reason: receipt.snapshot.reason, checks: receipt.snapshot.attempts.flatMap(attempt => attempt.checks.map(check => check.status)) }) });
    const { events, result } = await drain(await run(MODEL, context("What does photosynthesis make?")));
    expect(result.stopReason).toBe("stop");
    expect(textOf(result)).toContain("Photosynthesis makes glucose.");
    expect(textOf(result)).toContain("<!--keating:review=unverified-->");
    // Incomplete review never reads as failed checks.
    expect(receipts.flatMap(receipt => receipt.checks)).not.toContain("fail");
    expectOneFinalMatchingScreen(events, result);
  });
});

describe("the fast reply is told the truth about search", () => {
  const prompts = async (tools: Tool[]) => {
    const seen: Context[] = [];
    const run = gate(((_model, ctx) => { seen.push(ctx); return scripted("Hi!", "done"); }) as StreamFn, {
      makeCaller: () => async (request: JudgementRequest) => answerDraftGateReview(request), pacing: () => ({ mode: "fast-slow" }) });
    await drain(await run(MODEL, context("Who won the match last night?", tools)));
    return seen[0]!.systemPrompt ?? "";
  };

  test("with Keating's search offered, the fast reply can state that details are still unconfirmed", async () => {
    const prompt = await prompts([SEARCH_TOOL]);
    expect(prompt).toContain(FAST_REPLY_PROMPT);
    expect(prompt).toContain(FAST_REPLY_SEARCH_NOTE);
    expect(prompt).not.toContain(FAST_REPLY_NO_SEARCH_NOTE);
  });

  test("without any search route, it must not claim or promise a check", async () => {
    const prompt = await prompts([]);
    expect(prompt).toContain(FAST_REPLY_PROMPT);
    expect(prompt).toContain(FAST_REPLY_NO_SEARCH_NOTE);
    expect(prompt).not.toContain(FAST_REPLY_SEARCH_NOTE);
  });
});
