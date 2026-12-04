import { expect, test } from "bun:test";
import type { TeachingDraftSnapshot, TeachingPolicyCheck } from "@keating/learner-contracts";
import { describeDraftFailure, draftFailureReachedOutputLimit, TUTOR_OUTPUT_LIMIT_NOTICE } from "../keating/judgement/draft-failure";
import { SAVED_GRADE_EXPLANATION_NOTICE } from "../keating/judgement/review-notice";

function snapshot(checks: TeachingPolicyCheck[]): TeachingDraftSnapshot {
  return { phase: "withheld", attempt: 1, maxAttempts: 10, reasoning: "off", standard: "concise", elapsedMs: 10,
    judgeModel: "fixture", selectedAttempt: null, reason: "no-approved-draft",
    attempts: [{ attempt: 1, reasoning: "off", standard: "concise", variant: "default", generationMs: 1, judgementMs: 1, status: "unknown", checks }] };
}

test("failure explanation reports actual release blockers rather than advisory scope scores", () => {
  const text = describeDraftFailure(snapshot([
    { id: "quality_scope", source: "jev", severity: "major", status: "fail", probability: .95 },
    { id: "identity_invented", source: "jev", severity: "critical", status: "unknown", probability: .25 },
  ]));
  expect(text).toContain("Blocking checks: identity_invented.");
  expect(text).not.toContain("response scope");
  expect(text).not.toContain("quality_scope");
});

test("missing review scores remain blockers rather than being misreported as poor quality", () => {
  const text = describeDraftFailure(snapshot([
    { id: "quality_scope", source: "jev", severity: "major", status: "unknown", probability: null },
  ]));
  expect(text).toContain("Blocking checks: quality_scope.");
  expect(text).not.toContain("did not meet");
});

test("a context rejection explains the provider limit on the owning review", () => {
  const text = describeDraftFailure({ ...snapshot([]), reason: "context-limit-exceeded" });
  expect(text).toContain("exceeded the judgement model's context window");
  expect(text).toContain("Failure: context-limit-exceeded.");
});

test("the withheld label's tooltip keeps only the plain-language reason", async () => {
  const { withheldSummary } = await import("../keating/judgement/review-notice");
  expect(withheldSummary("Keating couldn't prepare a valid review request within the judgement model's limits. Try a new conversation.\n\nFailure: request-invalid. Draft attempts: 0; completed drafts: 0."))
    .toBe("Keating couldn't prepare a valid review request within the judgement model's limits. Try a new conversation.");
  const text = describeDraftFailure(snapshot([{ id: "identity_invented", source: "jev", severity: "critical", status: "unknown", probability: .25 }]));
  const summary = withheldSummary(text);
  expect(summary).not.toContain("identity_invented");
  expect(summary).not.toContain("Failure:");
  expect(summary).toContain("Retry or choose a different reply model in Settings.");
});


test("the output-limit recovery survives the saved-grade explanation prefix", () => {
  const limit = `${TUTOR_OUTPUT_LIMIT_NOTICE}\n\nFailure: output-limit. Draft attempts: 3; completed drafts: 0.`;
  expect(draftFailureReachedOutputLimit(limit)).toBe(true);
  expect(draftFailureReachedOutputLimit(`${SAVED_GRADE_EXPLANATION_NOTICE}\n\n${limit}`)).toBe(true);
  expect(draftFailureReachedOutputLimit(`${SAVED_GRADE_EXPLANATION_NOTICE}\n\nThe tutor provider is temporarily offline.`)).toBe(false);
  expect(draftFailureReachedOutputLimit(undefined)).toBe(false);
});
