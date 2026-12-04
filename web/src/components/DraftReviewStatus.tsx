import { useState } from "react";
import { DraftContentInspection } from "./DraftContentInspection";
import { PairReviewDetails } from "./PairReviewDetails";
import { JudgementStateInspector } from "./JudgementStateInspector";
import { DraftAttentionList, DraftCheckGrid, DraftStageStepper, DraftTimeBar, DraftTimeline, useDraftElapsed } from "./DraftProgress";
import { diagnoseDraft, learnerDraftGuidance } from "../keating/judgement/draft-progress";
import { describeReviewCause } from "../keating/judgement/draft-failure";
import type { TeachingDraftPhase, TeachingDraftSnapshot } from "@keating/learner-contracts";
import { css, cx } from "../../styled-system/css";
import { recordTeachingDraftFeedback, teachingDraftIsActive, type TeachingDraftStatus, type TeachingDraftFeedbackKind } from "../keating/judgement/draft-status";

const muted = css({ color: "var(--muted-foreground)", fontSize: ".75rem", lineHeight: 1.5 });
const detail = css({ cursor: "pointer", fontSize: ".75rem", paddingBlock: ".5rem", _focusVisible: { outline: "2px solid var(--ring)", outlineOffset: "2px" } });
const button = css({ border: "1px solid var(--border)", borderRadius: ".375rem", padding: ".4rem .65rem", fontSize: ".75rem", cursor: "pointer", "&[aria-pressed=true]": { background: "var(--muted)", borderColor: "var(--foreground)" }, _focusVisible: { outline: "2px solid var(--ring)", outlineOffset: "2px" }, _disabled: { opacity: .6, cursor: "default" } });
const heading = css({ fontSize: ".7rem", fontWeight: 600, letterSpacing: ".06em", textTransform: "uppercase", color: "var(--muted-foreground)", margin: 0 });
const chip = css({ fontSize: ".7rem", padding: ".1rem .45rem", borderRadius: "999px", border: "1px solid var(--line-soft, var(--border))", color: "var(--muted-foreground)", whiteSpace: "nowrap" });
const titles: Record<TeachingDraftPhase, string> = {
  planning: "Preparing your response", drafting: "Generating a response", checking: "Reviewing the completed response", revising: "Generating an improved response",
  selecting: "Choosing a response", released: "Response checked", withheld: "A response could not be approved", cancelled: "Draft cancelled",
};
const descriptions: Partial<Record<TeachingDraftPhase, string>> = {
  planning: "Choosing the amount of support this question needs.", drafting: "The model is still writing. Review starts after generation finishes.",
  checking: "Generation finished. Checking the complete response before choosing what to show.", revising: "The model is writing another response using the previous review.",
  selecting: "Choosing the best eligible response from the completed drafts.", cancelled: "The unfinished draft was discarded.",
};

function issues(snapshot: TeachingDraftSnapshot): string[] {
  const failed = snapshot.attempts.flatMap(attempt => attempt.checks.filter(check => check.status !== "pass").map(check => check.id));
  const groups = new Set<string>();
  for (const id of failed) {
    if (/source|citation|fact|tool_success|retention|transfer|mastery|efficacy/.test(id)) groups.add("Claims needed stronger evidence");
    else if (/checkpoint|activity|openui|practice|quiz|grading|schema/.test(id)) groups.add("An activity or tool needed correction");
    else if (/quality|explanation|answer|help|gap|context/.test(id)) groups.add("The response needed to address your request more directly");
    else groups.add("A teaching rule needed another check");
  }
  return [...groups];
}

function fastReplyDescription(followUp: TeachingDraftSnapshot["followUp"]): string {
  const lead = "Fast reply: shown at once, then checked in the background.";
  if (!followUp) return `${lead} The check is still running.`;
  if (followUp.outcome === "none") return `${lead} The check found nothing to add.`;
  if (followUp.outcome === "posted" || followUp.outcome === "diverted") {
    return `${lead} The check found ${followUp.findings.join(", ") || "something to add"}, so a ${followUp.kind === "work" ? "reviewed" : "quick"} follow-up was posted.`;
  }
  return `${lead} The check did not finish (${followUp.outcome}).`;
}

export function DraftReviewStatus({ sessionId, status, showDeveloperDetails = false, onReconnectSearch }: {
  sessionId: string;
  status: TeachingDraftStatus | null;
  showDeveloperDetails?: boolean;
  onReconnectSearch?: () => void;
}) {
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const elapsed = useDraftElapsed(status);
  if (!status) return null;
  const searchNotice = status.searchFailure ? <section role="status" aria-label="Web search" className="turn-failure">
    <p>{status.searchFailure.message}</p>
    {status.searchFailure.action === "reconnect" && onReconnectSearch &&
      <button type="button" className={button} onClick={onReconnectSearch}>Reconnect Not Organic</button>}
    {status.searchFailure.action === "wallet" &&
      <button type="button" className={button} onClick={() => window.dispatchEvent(new CustomEvent("keating:open-settings", { detail: "models-cloud-providers" }))}>View Not Organic account</button>}
  </section> : null;
  if (!showDeveloperDetails) return searchNotice;
  const snapshot = status.snapshot;
  const active = teachingDraftIsActive(status);
  const canFeedback = snapshot.phase === "released" || snapshot.phase === "withheld";
  const notes = issues(snapshot);
  const reviewerUnavailable = snapshot.phase === "withheld" &&
    ["backend-unavailable", "backend-unauthorized", "review-unavailable"].includes(snapshot.reason ?? "");
  const reviewedCount = snapshot.attempts.filter(attempt => attempt.status !== "generation-error").length;
  const combining = snapshot.phase === "revising" && !!snapshot.synthesisSourceAttempts?.length;
  const staged = (snapshot.phase === "drafting" || snapshot.phase === "revising" || snapshot.phase === "checking")
    && (snapshot.repairSourceAttempt || snapshot.parallelAttempts?.includes(snapshot.attempt))
    ? learnerDraftGuidance(snapshot, 0) : undefined;
  const bestEffort = snapshot.phase === "released" && snapshot.reason === "best-effort-draft";
  const pacing = snapshot.pacingCheck;
  const pacingNote = !pacing ? ""
    : pacing.route === "fast" ? ` A quick check (${Math.round(pacing.checkedMs)} ms) found no need to check first.`
    : pacing.reviewProbability === null ? ` The quick check could not finish (${Math.round(pacing.checkedMs)} ms), so this reply was checked before it appeared.`
    : ` A quick check (${Math.round(pacing.checkedMs)} ms) judged this reply worth checking before it appeared.`;
  const description = (snapshot.phase === "released"
    ? snapshot.reason === "direct-reply" ? "A quick check judged this a simple turn, so the tutor answered directly without drafting or review."
      : snapshot.reason === "fast-reply" ? fastReplyDescription(snapshot.followUp)
      : snapshot.reason === "follow-up-quick" ? "A quick follow-up written from the background check of the previous reply."
      : bestEffort ? "The best available response is shown. Some review concerns remain; you can flag a problem below."
      : `${reviewedCount} ${reviewedCount === 1 ? "draft reviewed" : "drafts reviewed"}. You can flag a missed problem below.`
    : snapshot.phase === "withheld"
      ? snapshot.reason === "unsupported-evidence" ? "The reviewer needs the attachment's text or a transcript. Send it in a new conversation to continue."
        : snapshot.reason === "backend-payment-required" ? "The review provider couldn't fund this review. Check your account credit and request spending limit, then retry."
        : snapshot.reason === "time-budget" ? "The review reached its time limit. Try a more focused request or another model."
        : reviewerUnavailable ? "The reviewer is unavailable. Set up a judgement model, then retry."
        : describeReviewCause(snapshot.reason ?? "") ?? (snapshot.attempts.length ? "The drafts did not pass all checks. Try a more focused request or another model."
        : "The reviewer is unavailable. Check the judgement model in Settings → Providers & Models, then retry.")
      : combining ? "Combining the completed drafts into one coherent response. The merged response still awaits its own review."
      : staged?.detail ?? (snapshot.pairReviews && (snapshot.phase === "drafting" || snapshot.phase === "checking")
        ? "Candidate replies are generated and checked independently."
        : descriptions[snapshot.phase])) + (snapshot.phase === "released" ? pacingNote : "");
  const feedback = (kind: TeachingDraftFeedbackKind) => recordTeachingDraftFeedback(sessionId, status.id, kind);
  const copy = async () => {
    try { await navigator.clipboard.writeText(JSON.stringify(status, null, 2)); setCopiedId(status.id); setCopyFailed(false); }
    catch { setCopyFailed(true); }
  };
  const findings = diagnoseDraft(snapshot, elapsed);
  return <>{searchNotice}<section aria-label="Response review" className={css({ width: "100%", maxWidth: "56rem", marginInline: "auto", marginBlock: ".75rem", minWidth: 0,
    display: "grid", gap: ".875rem", padding: "1rem", border: "1px solid var(--line-soft, var(--border))", borderRadius: ".75rem" })}>
    <div role="status" aria-live="polite" aria-atomic="true" className={css({ display: "grid", gap: ".375rem" })}>
      <div className={css({ display: "flex", alignItems: "center", gap: ".5rem", flexWrap: "wrap" })}>
        <span className={css({ fontSize: ".875rem", fontWeight: 600, marginRight: "auto" })}>{bestEffort ? "Best available response" : combining ? "Combining completed drafts" : staged?.headline ?? titles[snapshot.phase]}</span>
        {active && snapshot.attempt > 0 && <span className={chip}>{snapshot.pairReviews ? `${snapshot.attempts.length} of ${snapshot.maxAttempts} drafts finished` : `Attempt ${snapshot.attempt} of ${snapshot.maxAttempts}`}</span>}
        <span className={chip}>{snapshot.judgeModel ?? "no reviewer"}</span>
        <span className={chip}>{snapshot.reasoning} reasoning · {snapshot.standard}</span>
      </div>
      <p className={cx(muted, css({ margin: 0 }))}>{description}</p>
      {reviewerUnavailable &&
        <a href="/chat?settings=judgement" target="_blank" rel="noopener noreferrer" className={button}>Set up judgement model</a>}
    </div>
    <DraftStageStepper snapshot={snapshot} />
    <DraftTimeBar elapsedMs={elapsed} />
    <div className={css({ display: "grid", gap: ".5rem" })}><h3 className={heading}>Needs attention</h3><DraftAttentionList findings={findings} /></div>
    <div className={css({ display: "grid", gap: ".5rem" })}><h3 className={heading}>Where the time went</h3><DraftTimeline snapshot={snapshot} /></div>
    <div className={css({ display: "grid", gap: ".5rem" })}><h3 className={heading}>Checks by draft</h3><DraftCheckGrid snapshot={snapshot} /></div>
    {!active && snapshot.phase !== "cancelled" && <details>
      <summary className={detail}>About this review</summary>
      {notes.length > 0 && <><p className={muted}>During drafting:</p><ul className={muted}>{notes.map(note => <li key={note}>{note}</li>)}</ul></>}
      <p className={muted}>These checks can miss problems or reject a useful answer. Your feedback stays in this tab and is included if you copy the review.</p>
      {canFeedback && <div role="group" aria-label="Review feedback" className={css({ display: "flex", flexWrap: "wrap", gap: ".375rem", marginBlock: ".5rem" })}>
        <button className={button} type="button" aria-pressed={status.feedback === "helpful"} onClick={() => feedback("helpful")}>Helpful</button>
        <button className={button} type="button" aria-pressed={status.feedback === "too-strict"} onClick={() => feedback("too-strict")}>Too strict</button>
        <button className={button} type="button" aria-pressed={status.feedback === "missed-problem"} onClick={() => feedback("missed-problem")}>Missed a problem</button>
      </div>}
      {status.feedback && <p role="status" className={muted}>Feedback saved in this tab.</p>}
    </details>}
    <DraftContentInspection sessionId={sessionId} enabled={showDeveloperDetails} />
    <details>
        <summary className={detail}>Developer diagnostics</summary>
        <JudgementStateInspector snapshot={snapshot} />
        {snapshot.pairReviews && <PairReviewDetails reviews={snapshot.pairReviews} finalComparison={snapshot.finalComparison} />}
        <p className={muted}>Uncalibrated probability estimates. Evidence and runtime checks determine eligibility; quality and teaching style guide revision and selection.</p>
        {snapshot.reason && <p className={muted}>Outcome: {snapshot.reason}</p>}
        {snapshot.synthesisSourceAttempts?.length ? <p className={muted}>Source attempts: {snapshot.synthesisSourceAttempts.join(", ")}</p> : null}
        {snapshot.attempts.map(attempt => attempt.synthesisSourceAttempts?.length
          ? <p key={attempt.attempt} className={muted}>Draft {attempt.attempt} merged attempts {attempt.synthesisSourceAttempts.join(", ")}</p> : null)}
        {snapshot.attempts.map(attempt => attempt.repairSourceAttempt
          ? <p key={attempt.attempt} className={muted}>Draft {attempt.attempt} revised draft {attempt.repairSourceAttempt}.</p> : null)}
        <button className={button} type="button" onClick={() => { void copy(); }}>{copiedId === status.id ? "Review copied" : "Copy review"}</button>
        {copyFailed && <p role="status" className={muted}>Clipboard access was unavailable.</p>}
    </details>
  </section></>;
}
