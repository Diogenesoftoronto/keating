import { describe, expect, test } from "bun:test";
import { fitJudgeEvidence, isLearnerSubmission, JUDGE_EVIDENCE_CHARS, learnerMessageForJudge } from "../keating/judgement/judge-context";
import { teachingDraftEvidence } from "../keating/judgement/draft-evidence";
import { parseLearnerResponse, serializeLearnerResponse, type LearnerResponseEnvelope } from "../keating/learner-response";
import type { CompleteLearnerStartupContext } from "../keating/session-start-hooks";

const answer = "I want to process long-form fiction and flag unsupported claims.";
const action = { type: "submit-question-group", nodeId: "target", schemaVersion: 1, documentId: "doc", documentRevision: 0, idempotencyKey: "k",
  responses: [{ questionId: "target-question-1", type: "text", answer }] };
const sourceDocument = { schemaVersion: 1, id: "doc", revision: 0, lifecycle: "ready", retention: "ephemeral", title: "Choose a starting point",
  nodes: [{ type: "question-group", id: "target", topic: "Extraction", questions: [{ id: "target-question-1", prompt: "What do you want to extract?", type: "text" }] }] };
/** Shaped like a real submitted card: the document, action and receipt each repeat the same content. */
const envelope = serializeLearnerResponse({
  version: 1, kind: "openui-action", id: "openui:doc", submittedAt: "2026-11-29T22:34:25.289Z",
  review: { title: "Your response", summary: "1 question answered about Extraction.", items: [{ label: "Your use case", value: answer }] },
  agentInstruction: "Continue from this learner action using the complete structured payload.",
  payload: { kind: "canonical", type: "submit-question-group", humanFriendlyMessage: "Answered 1 questions about Extraction",
    params: { type: "submit-question-group", nodeId: "target", responses: action.responses },
    document: { id: "doc", lifecycle: "ephemeral", revision: 0, sessionId: "s", legacyIds: ["a", "b"] }, action, sourceDocument,
    receipt: { schemaVersion: 1, action, actionFingerprint: JSON.stringify(action), state: "completed",
      result: { schemaVersion: 1, documentId: "doc", status: "completed", resultingDocument: sourceDocument } } },
} as unknown as LearnerResponseEnvelope);

describe("a submitted card as the judge reads it", () => {
  test("history keeps the readable review and drops the transport payload", () => {
    const compact = learnerMessageForJudge(envelope, "history");
    expect(compact.length).toBeLessThan(envelope.length / 3);
    expect(compact).toContain(answer);
    expect(compact).not.toContain("actionFingerprint");
    expect(compact).not.toContain("resultingDocument");
    // Still a submission to every reader that recognises one by its tag.
    expect(compact.startsWith("<keating-learner-response")).toBe(true);
    expect(isLearnerSubmission(compact)).toBe(true);
    // The review is the one the learner sees, resolved from the card: the question and their answer.
    expect(parseLearnerResponse(compact)?.review.items).toEqual([{ label: "What do you want to extract?", value: answer }]);
  });

  test("the submission under review keeps the learner's work and the exercise, each once", () => {
    const compact = learnerMessageForJudge(envelope, "current");
    expect(compact.length).toBeLessThan(envelope.length);
    expect(compact).toContain("What do you want to extract?");
    // Once as the review's label and once in the exercise; the raw envelope repeats the exercise in its receipt too.
    expect(compact.split("What do you want to extract?").length).toBeLessThan(envelope.split("What do you want to extract?").length + 1);
    expect(compact.split("target-question-1").length).toBeLessThan(envelope.split("target-question-1").length);
    expect(compact).toContain('"params"');
    expect(compact).not.toContain("receipt");
  });

  test("a clock annotation stays in front, and ordinary text is untouched", () => {
    const note = "[Keating time note: sent 3 hours after the previous message.]\n";
    const compact = learnerMessageForJudge(note + envelope, "history");
    expect(compact.startsWith(note + "<keating-learner-response")).toBe(true);
    expect(isLearnerSubmission(note + envelope)).toBe(true);
    expect(learnerMessageForJudge("Exactly, that is what I want.", "current")).toBe("Exactly, that is what I want.");
    expect(isLearnerSubmission("Exactly, that is what I want.")).toBe(false);
  });
});

describe("learner records within the judge's window", () => {
  test("records that fit are sent exactly as stored", () => {
    const state = { topicsExplored: ["entropy"], profileBeliefs: [{ id: "b", value: "prefers examples", updatedAt: 2 }] };
    expect(fitJudgeEvidence(state, 9_000)).toBe(JSON.stringify(state));
  });

  test("an overgrown record keeps its most recent entries and counts the rest", () => {
    // Every piece of feedback carries the full reply it was about.
    const feedbackHistory = Array.from({ length: 200 }, (_, index) => ({ id: `f${index}`, topic: "entropy", signal: "thumbs-up", createdAt: index,
      referent: { sessionId: "s", messageId: `m${index}`, content: "A long tutor reply. ".repeat(200) } }));
    const sessions = Array.from({ length: 300 }, (_, index) => ({ id: `s${index}`, startedAt: index, topicsCovered: ["entropy"] }));
    const text = fitJudgeEvidence({ schemaVersion: 1, feedbackHistory, sessions, sessionsCount: 300 }, 9_000);
    expect(text.length).toBeLessThanOrEqual(9_000);
    const parsed = JSON.parse(text) as { mostRecent: { feedbackHistory: { id: string }[]; sessions: { id: string }[]; sessionsCount: number }; olderEntriesOmitted: Record<string, number> };
    expect(parsed.mostRecent.sessionsCount).toBe(300);
    expect(parsed.mostRecent.feedbackHistory[0]!.id).toBe("f199");
    expect(parsed.mostRecent.sessions[0]!.id).toBe("s299");
    expect(parsed.olderEntriesOmitted.feedbackHistory).toBe(200 - parsed.mostRecent.feedbackHistory.length);
    expect(parsed.olderEntriesOmitted.sessions).toBe(300 - parsed.mostRecent.sessions.length);
  });

  test("a heavy learner's evidence stays inside its share, and pending work is not dropped", () => {
    const reply = "A long tutor reply. ".repeat(300);
    const context = {
      learnerState: { schemaVersion: 1, topicsExplored: Array.from({ length: 400 }, (_, index) => `topic ${index}`), strengths: [], weaknesses: [], topicProfiles: [],
        sessionsCount: 500, sessions: Array.from({ length: 500 }, (_, index) => ({ id: `s${index}`, startedAt: index, topicsCovered: ["a", "b"] })),
        feedbackHistory: Array.from({ length: 150 }, (_, index) => ({ id: `f${index}`, topic: "t", signal: "confused", createdAt: index, referent: { sessionId: "s", messageId: "m", content: reply } })),
        profileBeliefs: [], studyPriorities: [] },
      goals: Array.from({ length: 60 }, (_, index) => ({ id: `g${index}`, title: `Goal ${index}`, description: "d".repeat(900), updatedAt: new Date(index * 1000).toISOString(),
        steps: Array.from({ length: 12 }, (_, step) => ({ id: `st${step}`, title: "Step", status: "not_started", successCriteria: ["c".repeat(200)] })) })),
      evidence: {
        quizResults: Array.from({ length: 30 }, (_, index) => ({ id: `q${index}`, topic: "t", createdAt: index, score: 1, totalQuestions: 12,
          answers: Object.fromEntries(Array.from({ length: 12 }, (_, question) => [`q${question}`, "a".repeat(2_000)])) })),
        questionChecks: [
          ...Array.from({ length: 30 }, (_, index) => ({ id: `c${index}`, topic: "t", question: "q".repeat(900), answer: "a".repeat(900), grading: "auto" as const, score: 1, createdAt: index, sessionId: "other" })),
          { id: "pending-here", topic: "t", question: "Why?", answer: "Because.", grading: "pending" as const, createdAt: 99, sessionId: "here" },
        ],
        cardReviews: [],
      },
      coverageGaps: {},
    } as unknown as CompleteLearnerStartupContext;
    const evidence = teachingDraftEvidence(context, "here");
    const sizes = Object.fromEntries(evidence.learnerEvidence!.map(row => [row.kind, row.content.length]));
    const limit = Math.max(...Object.values(JUDGE_EVIDENCE_CHARS));
    for (const size of Object.values(sizes)) expect(size).toBeLessThanOrEqual(limit);
    expect(evidence.learnerEvidence!.reduce((total, row) => total + row.content.length, 0)).toBeLessThan(30_000);
    expect(evidence.pendingSubmissions!.map(row => row.id)).toEqual(["pending-here"]);
    expect(evidence.pendingInSession).toBe(true);
    // The same records opened from another conversation: the answer still waits, but not here.
    expect(teachingDraftEvidence(context, "elsewhere").pendingInSession).toBe(false);
    expect(teachingDraftEvidence(context, "elsewhere").pendingSubmissions).toHaveLength(1);
  });
});
