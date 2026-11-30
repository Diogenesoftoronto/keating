import { describe, expect, test } from "bun:test";
import { decideFastReplyCheck, decideTeachingTriage, fastReplyCheckRequest, fastReplyRoute, followsSingleFeedbackQuestion, teachingTriageRequest, triageRequiresDraft, type JudgementOutcome, type TeachingPolicyTurn } from "../src/index.js";

const turn = (overrides: Partial<TeachingPolicyTurn> = {}): TeachingPolicyTurn => ({
  learnerMessage: "thanks!", conversation: [{ role: "assistant", content: "Four factorial is 24." }],
  learnerEvidence: [], availableTools: [], toolResults: [], sources: [], assessment: "unknown",
  improvementRuns: null, domain: "unknown", ...overrides,
} as TeachingPolicyTurn);

const LEGEND = teachingTriageRequest(turn()).questions.thinking_level;
const outcome = (draftNeeded: number, level: number): JudgementOutcome => {
  if (LEGEND?.type !== "score") throw new Error("fixture");
  const probabilities = Object.fromEntries(LEGEND.criteria.map((_, index) => [String(index), index === level ? 0.9 : 0.1 / 3]));
  return { ok: true, response: { backend: { backend: "fixture", model: "fixture", calibrationSha256: null }, answers: {
    draft_needed: { type: "noul", noul: draftNeeded },
    thinking_level: { type: "score", score: level, confidence: 0.9, probabilities,
      legend: Object.fromEntries(LEGEND.criteria.map((criterion, index) => [String(index), criterion])) },
  } } };
};

describe("draft triage", () => {
  test("a confident simple turn is answered directly at the chosen thinking level", () => {
    expect(decideTeachingTriage(outcome(0.05, 0), "high")).toEqual({ route: "direct", reasoning: "off", draftProbability: 0.05 });
    expect(decideTeachingTriage(outcome(0.1, 1), "high")).toMatchObject({ route: "direct", reasoning: "low" });
    expect(decideTeachingTriage(outcome(0.1, 2), "low")).toMatchObject({ route: "direct", reasoning: "low" });
  });

  test("doubt, substantial thinking, or a failed check drafts", () => {
    expect(decideTeachingTriage(outcome(0.5, 0), "high").route).toBe("draft");
    expect(decideTeachingTriage(outcome(0.05, 3), "high").route).toBe("draft");
    expect(decideTeachingTriage({ ok: false, error: { code: "backend-unavailable", retryable: false } }, "high").route).toBe("draft");
    const partial = outcome(0.05, 0);
    if (partial.ok) delete (partial.response.answers as Record<string, unknown>).thinking_level;
    expect(decideTeachingTriage(partial, "high").route).toBe("draft");
  });

  test("a learner message after an unanswered one drafts, since the reply answers both", () => {
    // A greeting after a withheld reply: the tutor will answer the pending question too.
    expect(triageRequiresDraft(turn({ learnerMessage: "hi", conversation: [{ role: "user", content: "Explain the Riemann hypothesis" }] }))).toBe(true);
    expect(triageRequiresDraft(turn({ learnerMessage: "hi", conversation: [] }))).toBe(false);
    expect(triageRequiresDraft(turn({ learnerMessage: "thanks", conversation: [{ role: "user", content: "Q" }, { role: "assistant", content: "A" }] }))).toBe(false);
  });

  test("submissions, open activities and assessment always draft", () => {
    expect(triageRequiresDraft(turn())).toBe(false);
    expect(triageRequiresDraft(turn({ assessment: "practice" }))).toBe(true);
    expect(triageRequiresDraft(turn({ learnerMessage: "  " }))).toBe(true);
    expect(triageRequiresDraft(turn({ pendingSubmissions: [{ kind: "quiz", id: "q", questionIds: ["a"] }] } as Partial<TeachingPolicyTurn>))).toBe(true);
    expect(triageRequiresDraft(turn({ activeWork: { plan: null, focus: null, truncated: false,
      openInteractions: [{ documentId: "d", nodeId: "n", component: "Question", presentedAt: 1, itemId: null, state: "awaiting" }] } }))).toBe(true);
  });

  test("an answer to the tutor's question always drafts", () => {
    const asked = turn({ learnerMessage: "A", conversation: [{ role: "user", content: "Quiz me on photosynthesis." },
      { role: "assistant", content: "Which statement describes the gases?\n\nA. Oxygen in\nB. Carbon dioxide in\n\nReply with A or B." }] });
    expect(triageRequiresDraft(asked)).toBe(true);
    expect(triageRequiresDraft(turn({ learnerMessage: "thanks!" }))).toBe(false);
  });

  test("the request carries only the latest exchange, clipped", () => {
    const request = teachingTriageRequest(turn({ learnerMessage: "x".repeat(10_000) }));
    const state = request.state as { turn: { latestLearnerMessage: string; previousTutorMessage: string } };
    expect(state.turn.latestLearnerMessage.length).toBeLessThan(4_100);
    expect(state.turn.previousTutorMessage).toBe("Four factorial is 24.");
    expect(Object.keys(request.questions)).toEqual(["draft_needed", "thinking_level"]);
  });
});

describe("fast reply pacing route", () => {
  const asked = (prior: string, learnerMessage = "I'm in grade 10") => turn({ learnerMessage,
    conversation: [{ role: "user", content: "Help me with chemistry" }, { role: "assistant", content: prior }] });
  const open = { plan: null, focus: null, truncated: false,
    openInteractions: [{ documentId: "d", nodeId: "n", component: "Question", presentedAt: 1, itemId: null, state: "awaiting" as const }] };

  test("turns no rule holds answer at once", () => {
    expect(fastReplyRoute(turn())).toBe("fast");
  });

  test("a reply to a prose question or a leftover open activity gets the quick check", () => {
    expect(fastReplyRoute(asked("Happy to help! What grade are you in?"))).toBe("check");
    expect(fastReplyRoute(turn({ learnerMessage: "what's a mole?", activeWork: open }))).toBe("check");
  });

  test("submissions, card answers, pending grades, assessment and unanswered messages stay reviewed", () => {
    expect(fastReplyRoute(turn({ assessment: "practice" }))).toBe("review");
    expect(fastReplyRoute(turn({ learnerMessage: "  " }))).toBe("review");
    expect(fastReplyRoute(turn({ pendingSubmissions: [{ kind: "quiz", id: "q", questionIds: ["a"] }] } as Partial<TeachingPolicyTurn>))).toBe("review");
    expect(fastReplyRoute(turn({ learnerMessage: "hi", conversation: [{ role: "user", content: "Explain entropy" }] }))).toBe("review");
    expect(fastReplyRoute(turn({ activeWork: { ...open, openInteractions: [{ ...open.openInteractions[0]!, state: "pending-grade" as const }] } }))).toBe("review");
    expect(fastReplyRoute(turn({ previousQuestionPresentation: { assistantTurnIndex: 0, documentId: "d", nodeId: "n" } } as Partial<TeachingPolicyTurn>))).toBe("review");
  });

  test("work that is only waiting does not hold typed conversation on the slow path", () => {
    const pending = { pendingSubmissions: [{ kind: "comprehension", id: "c", questionIds: ["c"] }] } as Partial<TeachingPolicyTurn>;
    // An answer left ungraded in another conversation says nothing about this message.
    expect(fastReplyRoute(turn(pending), { submits: false, pendingHere: false })).toBe("fast");
    // Waiting in this conversation: one quick judgement decides whether this message is about it.
    expect(fastReplyRoute(turn(pending), { submits: false, pendingHere: true })).toBe("check");
    expect(fastReplyRoute(turn(pending), { submits: false })).toBe("check");
    expect(fastReplyRoute(turn({ activeWork: { ...open, openInteractions: [{ ...open.openInteractions[0]!, state: "pending-grade" as const }] } }), { submits: false })).toBe("check");
    // Handing work in is always reviewed first.
    expect(fastReplyRoute(turn(pending), { submits: true, pendingHere: false })).toBe("review");
    expect(fastReplyRoute(turn(), { submits: true })).toBe("review");
  });

  test("a message after one that never got a reply answers at once unless work was handed in", () => {
    const unanswered = turn({ learnerMessage: "Hello?", conversation: [{ role: "user", content: "Explain entropy" }] });
    expect(fastReplyRoute(unanswered, { submits: false })).toBe("fast");
    expect(fastReplyRoute(unanswered, { submits: true })).toBe("review");
  });

  test("an answer to a single OpenUI question stays reviewed", () => {
    const card = "```openui\nroot = LearningSurface([q], \"Answer\")\nq = Question([{header:\"One\", question:\"Which gas do plants take in?\", type:\"text\"}])\n```";
    const answer = asked(card, "carbon dioxide");
    expect(followsSingleFeedbackQuestion(answer)).toBe(true);
    expect(fastReplyRoute(answer)).toBe("review");
  });

  test("the check request carries the latest exchange and open activity names only", () => {
    const request = fastReplyCheckRequest(turn({ learnerMessage: "what's a mole?", activeWork: open }));
    expect(Object.keys(request.questions)).toEqual(["review_first"]);
    expect(request.state).toEqual({ turn: { latestLearnerMessage: "what's a mole?", previousTutorMessage: "Four factorial is 24.", openActivities: ["Question"], domain: "unknown" } });
  });

  test("a low review probability answers fast; doubt, a malformed answer or failure reviews", () => {
    const noul = (value: number): JudgementOutcome => ({ ok: true, response: { backend: { backend: "fixture", model: "fixture", calibrationSha256: null },
      answers: { review_first: { type: "noul", noul: value } } } });
    expect(decideFastReplyCheck(noul(0.1))).toEqual({ route: "fast", reviewProbability: 0.1 });
    expect(decideFastReplyCheck(noul(0.5)).route).toBe("review");
    expect(decideFastReplyCheck(noul(Number.NaN))).toEqual({ route: "review", reviewProbability: null });
    expect(decideFastReplyCheck({ ok: false, error: { code: "backend-unavailable", retryable: false } })).toEqual({ route: "review", reviewProbability: null });
  });
});
