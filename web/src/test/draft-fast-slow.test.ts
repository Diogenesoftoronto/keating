import { describe, expect, test } from "bun:test";
import type { AgentOptions } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEvent, type Context, type Model } from "@earendil-works/pi-ai";
import type { JudgementCaller, JudgementRequest, TeachingDraftSnapshot } from "@keating/learner-contracts";
import { FAST_CHECK_TIMEOUT_MS, FAST_REPLY_PROMPT, HELD_OPENING_PROMPT, withTeachingDraftGate, type TeachingDraftGateOptions, type TeachingFollowUpTurn } from "../keating/judgement/draft-gate";
import { parseReviewNotice } from "../keating/judgement/review-notice";
import { DEFAULT_TEACHER_PERSONA } from "../keating/persona";
import operationalProtocolMarkdown from "../keating/prompts/operational-protocol.md?raw";
import { answerDraftGateReview } from "./helpers/teaching-draft-judge";

type StreamFn = NonNullable<AgentOptions["streamFn"]>;
type Release = Parameters<NonNullable<TeachingDraftGateOptions["onReleasedReply"]>>[0];
const MODEL = { id: "fixture-actor", name: "Fixture", provider: "fixture", api: "openai-completions", baseUrl: "https://unused.test",
  reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 1_000 } as Model<Api>;
const SLOW = { ...MODEL, id: "fixture-slow" } as Model<Api>;
const BASE = DEFAULT_TEACHER_PERSONA + "\n\n" + operationalProtocolMarkdown.trim();
const QUIZ_TOOL = { name: "quiz", description: "Quiz", parameters: { type: "object", properties: {} } } as unknown as NonNullable<Context["tools"]>[number];
const context = (text: string, earlier: Context["messages"] = []): Context => ({ systemPrompt: BASE + "\n\nLIVE",
  messages: [...earlier, { role: "user", content: text, timestamp: 1 }], tools: [QUIZ_TOOL] });

const reply = (text: string, timestamp = 2): AssistantMessage => ({ role: "assistant", api: MODEL.api, provider: MODEL.provider, model: MODEL.id,
  content: [{ type: "text", text }], stopReason: "stop", timestamp,
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
const streamed = (value: AssistantMessage) => {
  const stream = createAssistantMessageEventStream();
  const text = (value.content[0] as { text: string }).text;
  stream.push({ type: "start", partial: { ...value, content: [] } });
  stream.push({ type: "text_start", contentIndex: 0, partial: value });
  stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: value });
  stream.push({ type: "text_end", contentIndex: 0, content: text, partial: value });
  stream.push({ type: "done", reason: "stop", message: value });
  stream.end(value);
  return stream;
};

function recordingJudge(calls: JudgementRequest[]): JudgementCaller {
  return async request => { calls.push(request); return answerDraftGateReview(request); };
}

type Scripted = string | ((call: number, context: Context) => string);

function harness(text: Scripted, options: Partial<TeachingDraftGateOptions> = {}) {
  const calls: JudgementRequest[] = [];
  const actor: { model: Model<Api>; context: Context; options: Record<string, unknown> }[] = [];
  const progress: TeachingDraftSnapshot[] = [];
  const releases: Release[] = [];
  const gate = withTeachingDraftGate(((model, ctx, opts) => {
    actor.push({ model, context: ctx, options: (opts ?? {}) as Record<string, unknown> });
    return streamed(reply(typeof text === "string" ? text : text(actor.length - 1, ctx)));
  }) as StreamFn, {
    sessionId: `fast-slow-${crypto.randomUUID()}`, basePrompt: () => BASE, makeCaller: () => recordingJudge(calls), maxReasoning: "high", maxAttempts: 1,
    onProgress: snapshot => progress.push(snapshot), onReleasedReply: release => releases.push(release),
    pacing: () => ({ mode: "fast-slow", slowReasoning: "medium" }),
    ...options,
  });
  return { gate, calls, actor, progress, releases };
}

async function drain(stream: Awaited<ReturnType<StreamFn>>) {
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) events.push(event);
  return { events, result: await stream.result() };
}

describe("fast/slow reply pacing in the draft gate", () => {
  test("an eligible turn streams the fast reply at once: no triage, planning or review", async () => {
    const h = harness("The chain rule multiplies the outer derivative by the inner one.");
    const { events, result } = await drain(await h.gate(MODEL, context("Can you explain the chain rule?")));
    expect(result.stopReason).toBe("stop");
    expect(events.some(event => event.type === "text_delta")).toBe(true);
    // Nothing is judged in front of the reply: the one depth judgement runs beside it, and found nothing more to do.
    expect(h.calls.map(request => Object.keys(request.questions))).toEqual([["draft_needed", "thinking_level"]]);
    expect(events.filter(event => event.type === "start")).toHaveLength(1);
    expect(h.actor).toHaveLength(1);
    expect(h.actor[0]!.options.reasoning).toBe("low");
    expect(h.actor[0]!.options.hostedWebSearch).toBe(false);
    expect(h.actor[0]!.context.tools).toEqual([]);
    expect(h.actor[0]!.context.systemPrompt).toContain(FAST_REPLY_PROMPT);
    expect(h.progress.at(-1)).toMatchObject({ phase: "released", reason: "fast-reply" });
    // The background check gets the reply, the projected turn and a judge, as soon as the reply is complete.
    expect(h.releases).toHaveLength(1);
    expect(h.releases[0]!.fast?.turn.learnerMessage).toBe("Can you explain the chain rule?");
    expect(h.releases[0]!.fast?.snapshot.reason).toBe("fast-reply");
    expect(typeof h.releases[0]!.fast?.judge).toBe("function");
  });

  test("the fast model's thinking never exceeds the learner's ceiling", async () => {
    const h = harness("Hi!", { maxReasoning: "off" });
    await drain(await h.gate(MODEL, context("hello")));
    expect(h.actor[0]!.options.reasoning).toBeUndefined();
  });

  test("a turn the rules keep reviewed stays on the reviewed pipeline", async () => {
    const h = harness("Good try: what makes you think so?", { evidence: async () => ({ assessment: "practice" as const }) });
    await drain(await h.gate(MODEL, context("Is it oxygen?")));
    expect(h.releases.some(release => release.fast)).toBe(false);
    expect(h.calls.some(request => "reply" in (request.state as object))).toBe(true);
    expect(h.progress.some(snapshot => snapshot.reason === "fast-reply")).toBe(false);
  });

  /** A judge whose quick pacing check answers `review`, or never answers when null. */
  const pacingJudge = (calls: JudgementRequest[], review: number | null): JudgementCaller => async (request, signal) => {
    calls.push(request);
    if (!("review_first" in request.questions)) return answerDraftGateReview(request);
    if (review === null) return new Promise(resolve => signal?.addEventListener("abort", () => resolve({ ok: false, error: { code: "cancelled", retryable: false } } as never)));
    return { ok: true, response: { backend: { backend: "fixture", model: "fixture", calibrationSha256: null }, answers: { review_first: { type: "noul", noul: review } } } };
  };
  const quizzed = (answer: string, question: string) => context(answer, [{ role: "user", content: "Quiz me", timestamp: 0 }, reply(question, 0.5)]);

  test("an answer the quick check wants checked stays reviewed", async () => {
    const calls: JudgementRequest[] = [];
    const h = harness("Close! Oxygen is right.", { makeCaller: () => pacingJudge(calls, 0.9) });
    await drain(await h.gate(MODEL, quizzed("oxygen?", "Which gas do plants release?")));
    expect(calls[0]!.questions).toHaveProperty("review_first");
    expect(h.releases.some(release => release.fast)).toBe(false);
    expect(calls.some(request => "reply" in (request.state as object))).toBe(true);
    expect(h.progress.at(-1)?.pacingCheck).toMatchObject({ route: "review", reviewProbability: 0.9 });
  });

  test("a conversational reply to the tutor's question answers at once after the quick check", async () => {
    const calls: JudgementRequest[] = [];
    const h = harness("Grade 10 chemistry, great. Let's start with moles.", { makeCaller: () => pacingJudge(calls, 0.1) });
    await drain(await h.gate(MODEL, quizzed("grade 10", "Happy to help! What grade are you in?")));
    expect(calls.map(request => Object.keys(request.questions))).toEqual([["review_first"], ["draft_needed", "thinking_level"]]);
    expect(h.actor).toHaveLength(1);
    expect(h.actor[0]!.context.systemPrompt).toContain(FAST_REPLY_PROMPT);
    expect(h.releases[0]?.fast).toBeDefined();
    expect(h.progress.at(-1)).toMatchObject({ phase: "released", reason: "fast-reply", pacingCheck: { route: "fast", reviewProbability: 0.1 } });
  });

  test("a quick check that does not answer in time keeps the turn reviewed", async () => {
    const calls: JudgementRequest[] = [];
    const h = harness("Close! Oxygen is right.", { makeCaller: () => pacingJudge(calls, null) });
    const started = Date.now();
    await drain(await h.gate(MODEL, quizzed("oxygen?", "Which gas do plants release?")));
    expect(Date.now() - started).toBeGreaterThanOrEqual(FAST_CHECK_TIMEOUT_MS - 50);
    expect(h.releases.some(release => release.fast)).toBe(false);
    expect(h.progress.at(-1)?.pacingCheck).toMatchObject({ route: "review", reviewProbability: null });
  });

  test("reviewed pacing keeps today's triage-first pipeline", async () => {
    const h = harness("Hi!", { pacing: () => ({ mode: "reviewed" }) });
    await drain(await h.gate(MODEL, context("hello")));
    expect(h.calls.some(request => "draft_needed" in request.questions)).toBe(true);
    expect(h.releases.some(release => release.fast)).toBe(false);
  });

  test("a quick follow-up round: the fast model writes it from the hidden note, text only, unreviewed", async () => {
    let pending: TeachingFollowUpTurn | undefined = { kind: "quick", note: "PRIVATE NOTE: give the held-back help." };
    const h = harness("One more thing: multiply by 3.", { takeFollowUp: () => { const next = pending; pending = undefined; return next; } });
    const ctx = context("Explain the chain rule");
    ctx.messages.push(reply("Fast answer."));
    const { result } = await drain(await h.gate(MODEL, ctx));
    expect(result.stopReason).toBe("stop");
    expect(h.calls).toHaveLength(0);
    expect(h.actor).toHaveLength(1);
    expect(h.actor[0]!.context.tools).toEqual([]);
    const last = h.actor[0]!.context.messages.at(-1)!;
    expect(last.role).toBe("user");
    expect(last.content).toBe("PRIVATE NOTE: give the held-back help.");
    expect(h.progress.at(-1)?.reason).toBe("follow-up-quick");
    // A follow-up is never itself a fast reply, so it cannot start another follow-up.
    expect(h.releases.some(release => release.fast)).toBe(false);
    // The note is private context: the published reply does not carry it.
    expect(JSON.stringify(result)).not.toContain("PRIVATE NOTE");
  });

  test("a work follow-up round runs the reviewed pipeline with the slow model and the note", async () => {
    let pending: TeachingFollowUpTurn | undefined = { kind: "work", note: "PRIVATE NOTE: offer a quiz." };
    const h = harness("Here is a quick check.", {
      takeFollowUp: () => { const next = pending; pending = undefined; return next; },
      pacing: () => ({ mode: "fast-slow", slowReasoning: "medium", slowModel: SLOW }),
    });
    const ctx = context("Explain the chain rule");
    ctx.messages.push(reply("Fast answer."));
    const { result } = await drain(await h.gate(MODEL, ctx));
    expect(result.stopReason).toBe("stop");
    // Reviewed, but no triage in front of it.
    expect(h.calls.some(request => "draft_needed" in request.questions)).toBe(false);
    expect(h.calls.some(request => "reply" in (request.state as object))).toBe(true);
    expect(h.actor.length).toBeGreaterThan(0);
    for (const call of h.actor) {
      expect(call.model.id).toBe("fixture-slow");
      expect(call.context.messages.some(message => message.content === "PRIVATE NOTE: offer a quiz.")).toBe(true);
    }
    expect(["medium", "low", undefined]).toContain(h.actor[0]!.options.reasoning as string | undefined);
    expect(h.releases.some(release => release.fast)).toBe(false);
  });

  test("a work follow-up after a newer exchange is reviewed against the reply it follows up, not the newest question", async () => {
    const earlier = { learnerMessage: "What's the newest approved CRISPR therapy?", conversation: [], learnerEvidence: [], availableTools: [],
      toolResults: [], sources: [], assessment: "unknown", improvementRuns: null, domain: "science" } as const;
    let pending: TeachingFollowUpTurn | undefined = { kind: "work", note: "PRIVATE NOTE: correct the approval date.", turn: earlier };
    const h = harness("Following up on my earlier reply about Casgevy: it was approved in 2023.", {
      takeFollowUp: () => { const next = pending; pending = undefined; return next; },
    });
    const ctx = context("Is CRISPR the same thing as gene therapy?", [
      { role: "user", content: earlier.learnerMessage, timestamp: 0 }, reply("Casgevy.", 0.5)]);
    ctx.messages.push(reply("Not exactly: CRISPR is one tool among gene therapies."));
    await drain(await h.gate(MODEL, ctx));
    const reviews = h.calls.filter(request => "reply" in (request.state as object));
    expect(reviews.length).toBeGreaterThan(0);
    for (const request of reviews) {
      const state = JSON.stringify(request.state);
      expect(state).toContain("newest approved CRISPR therapy");
      expect(state).not.toContain("same thing as gene therapy");
    }
  });

  test("a round after a settled reply with no queued follow-up does not invent one", async () => {
    const h = harness("Continuing.", { takeFollowUp: () => undefined });
    const ctx = context("Explain the chain rule");
    ctx.messages.push(reply("Fast answer."));
    await drain(await h.gate(MODEL, ctx));
    expect(h.actor.every(call => !call.context.messages.some(message => typeof message.content === "string" && message.content.includes("PRIVATE NOTE")))).toBe(true);
    expect(h.progress.some(snapshot => snapshot.reason === "follow-up-quick" || snapshot.reason === "fast-reply")).toBe(false);
  });
  /** A judge that calls the turn deep (or not) and otherwise reviews as the fixture does. */
  const depthJudge = (calls: JudgementRequest[], draftNeeded: number): JudgementCaller => async request => {
    calls.push(request);
    const fixture = answerDraftGateReview(request);
    if (!("draft_needed" in request.questions) || !fixture.ok) return fixture;
    const legend = request.questions.thinking_level;
    if (legend?.type !== "score") throw new Error("fixture");
    return { ok: true, response: { ...fixture.response, answers: { ...fixture.response.answers,
      draft_needed: { type: "noul", noul: draftNeeded },
      thinking_level: { type: "score", legend: Object.fromEntries(legend.criteria.map((criterion, index) => [String(index), criterion])),
        probabilities: Object.fromEntries(legend.criteria.map((_, index) => [String(index), index === 2 ? 0.9 : 0.1 / 3])) } as never } } };
  };
  const textOf = (message: AssistantMessage) => message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n");

  test("a deep turn shows the quick answer at once, then appends the checked reply to the same message", async () => {
    const calls: JudgementRequest[] = [];
    const h = harness(call => call === 0 ? "Fine-tune a small model on labelled examples." : "Here is the full path: define fields, label data, train, evaluate.", {
      makeCaller: () => depthJudge(calls, 0.9), pacing: () => ({ mode: "fast-slow", slowReasoning: "medium", slowModel: SLOW }) });
    const { events, result } = await drain(await h.gate(MODEL, context("How would I train an extraction model?")));
    expect(result.stopReason).toBe("stop");
    // One message: the opening is its first text, and nothing replaces it.
    expect(events.filter(event => event.type === "start")).toHaveLength(1);
    const deltas = events.flatMap(event => event.type === "text_delta" ? [event.delta] : []);
    expect(deltas[0]).toBe("Fine-tune a small model on labelled examples.");
    expect(textOf(result)).toBe("Fine-tune a small model on labelled examples.\n\nHere is the full path: define fields, label data, train, evaluate.");
    expect(parseReviewNotice(textOf(result))).toBeNull();
    // The quick answer comes from the fast prompt; the deeper half is the slow role's work and is told what is on screen.
    expect(h.actor[0]!.context.systemPrompt).toContain(FAST_REPLY_PROMPT);
    expect(h.actor[0]!.model.id).toBe("fixture-actor");
    expect(h.actor[1]!.model.id).toBe("fixture-slow");
    expect(h.actor[1]!.context.messages.at(-1)?.content).toBe(JSON.stringify({ deliveryState: "opening-emitted", publishedText: "Fine-tune a small model on labelled examples." }));
    // Review reads the whole visible message, not only the addition.
    const reviews = calls.filter(request => "reply" in (request.state as object));
    expect(reviews.length).toBeGreaterThan(0);
    for (const request of reviews) expect((request.state as { reply: { text: string } }).reply.text.startsWith("Fine-tune a small model on labelled examples.\n\n")).toBe(true);
    // It was reviewed here, so it is not handed to the background check as a bare fast reply.
    expect(h.releases).toHaveLength(1);
    expect(h.releases[0]!.fast).toBeUndefined();
    // While the checked half was being prepared, progress said the opening was already on screen.
    expect(h.progress.at(-1)).toMatchObject({ phase: "released", delivery: "opening-emitted" });
  });

  test("a turn held for review opens with an acknowledgement and continues with the checked reply", async () => {
    const h = harness(call => call === 0 ? "You went with oxygen." : "Good try: what makes you think so?", { evidence: async () => ({ assessment: "practice" as const }) });
    const { events, result } = await drain(await h.gate(MODEL, context("Is it oxygen?")));
    expect(events.flatMap(event => event.type === "text_delta" ? [event.delta] : [])[0]).toBe("You went with oxygen.");
    expect(textOf(result)).toBe("You went with oxygen.\n\nGood try: what makes you think so?");
    // The acknowledgement is written under the held prompt, text only, with no search.
    expect(h.actor[0]!.context.systemPrompt).toContain(HELD_OPENING_PROMPT);
    expect(h.actor[0]!.context.systemPrompt).not.toContain(FAST_REPLY_PROMPT);
    expect(h.actor[0]!.context.tools).toEqual([]);
    expect(h.actor[0]!.options.hostedWebSearch).toBe(false);
    // A held turn needs no depth judgement: the rules already decided.
    expect(h.calls.some(request => "draft_needed" in request.questions)).toBe(false);
    expect(h.releases.some(release => release.fast)).toBe(false);
  });

  test("a checked reply that fails review is appended with the warning where it starts", async () => {
    const h = harness(call => call === 0 ? "You went with oxygen." : "REJECTED but still the only draft.", { evidence: async () => ({ assessment: "practice" as const }) });
    const { result } = await drain(await h.gate(MODEL, context("Is it oxygen?")));
    const text = textOf(result);
    expect(text.startsWith("You went with oxygen.\n\n<!--keating:review=unverified-->\n")).toBe(true);
    expect(parseReviewNotice(text)).toEqual({ kind: "unverified", text: "You went with oxygen.\n\nREJECTED but still the only draft." });
  });

  test("stopping during the checked reply keeps the opening the learner already read", async () => {
    const stop = new AbortController();
    const h = harness(call => call === 0 ? "You went with oxygen." : "never shown", { evidence: async () => ({ assessment: "practice" as const }),
      makeCaller: () => async (request, signal) => {
        // The learner presses Stop while planning is with the judge, after reading the opening.
        setTimeout(() => stop.abort(), 20);
        return new Promise(resolve => signal?.addEventListener("abort", () => resolve({ ok: false, error: { code: "cancelled", retryable: false } }), { once: true }));
      } });
    const { result } = await drain(await h.gate(MODEL, context("Is it oxygen?"), { signal: stop.signal }));
    expect(result.stopReason).toBe("aborted");
    expect(textOf(result)).toBe("You went with oxygen.");
  });

  test("a message after one that never got a reply answers at once, and both count toward depth", async () => {
    const calls: JudgementRequest[] = [];
    const h = harness("Hi! Short version: fine-tune on labelled examples.", { makeCaller: () => depthJudge(calls, 0.05) });
    const ctx = context("Hello?", [{ role: "user", content: "How would I train an extraction model?", timestamp: 0 }]);
    const { result } = await drain(await h.gate(MODEL, ctx));
    expect(textOf(result)).toBe("Hi! Short version: fine-tune on labelled examples.");
    expect(h.releases[0]?.fast).toBeDefined();
    const depth = calls.find(request => "draft_needed" in request.questions)!;
    expect((depth.state as { turn: { latestLearnerMessage: string } }).turn.latestLearnerMessage).toBe("How would I train an extraction model?\n\nHello?");
    expect(calls.some(request => "reply" in (request.state as object))).toBe(false);
  });

  test("an answer left ungraded in another conversation does not slow this one", async () => {
    const pendingElsewhere = async () => ({ pendingSubmissions: [{ kind: "comprehension" as const, id: "c", questionIds: ["c"] }], pendingInSession: false });
    const h = harness("The chain rule multiplies the outer derivative by the inner one.", { evidence: pendingElsewhere });
    await drain(await h.gate(MODEL, context("Can you explain the chain rule?")));
    expect(h.releases[0]?.fast).toBeDefined();
    expect(h.calls.some(request => "reply" in (request.state as object) || "review_first" in request.questions)).toBe(false);
  });

  test("a submitted card is reviewed first even with nothing else waiting", async () => {
    const envelope = '<keating-learner-response version="1">\n' + JSON.stringify({ version: 1, kind: "question", id: "r", submittedAt: "2026-11-29T00:00:00.000Z",
      review: { title: "Your response", items: [{ label: "Use case", value: "Fiction analysis" }] }, payload: { answers: [], source: "openui" } }) + "\n</keating-learner-response>";
    const h = harness(call => call === 0 ? "Fiction analysis, noted." : "That shapes the fields you will need.");
    const { result } = await drain(await h.gate(MODEL, context(envelope)));
    expect(h.actor[0]!.context.systemPrompt).toContain(HELD_OPENING_PROMPT);
    expect(textOf(result)).toBe("Fiction analysis, noted.\n\nThat shapes the fields you will need.");
    expect(h.releases.some(release => release.fast)).toBe(false);
  });
});
