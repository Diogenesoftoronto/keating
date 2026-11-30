import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { Button } from "./Buttons";
import { spacing, useKeatingTheme } from "@/constants/theme";
import { accountEvolutionObservationRule, cancelEvolutionJob, dispatchEvolutionJob, hasReviewableSuggestion, listEvolutionJobs,
  PRACTICE_SUGGESTIONS, reviewEvolutionSuggestion, submitRevisionFeedback, type EvolutionJob, type EvolutionObservationRule, type EvolutionPracticeSuggestion } from "@/lib/notorganic-account/evolution";

export function MobileEvolutionJobs({ accountId, canExecute, canSubmitEvidence }: { accountId: string; canExecute: boolean; canSubmitEvidence: boolean }) {
  const { colors, type } = useKeatingTheme();
  const [jobs, setJobs] = useState<readonly EvolutionJob[] | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [authorized, setAuthorized] = useState<readonly string[]>([]);
  const [rule, setRule] = useState<EvolutionObservationRule | null>(null);
  const [review, setReview] = useState<{ jobId: string; suggestion: EvolutionPracticeSuggestion | null } | null>(null);
  const active = useRef(true);
  const pending = useRef(false);
  const feedback = useRef<{ key: string; capturedAt: string } | null>(null);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  async function update(action: "list" | "dispatch" | "cancel" | "enable-rule" | "disable-rule" | "helpful" | "needs-practice" | "review", jobId?: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (action === "list") {
        const [recent, current] = await Promise.all([listEvolutionJobs(20), accountEvolutionObservationRule(accountId, "read")]);
        if (active.current) { setJobs(recent); setRule(current); }
      } else if (action === "disable-rule" || action === "enable-rule" && jobId) {
        const current = await accountEvolutionObservationRule(accountId, action === "disable-rule" ? "disable" : { jobId: jobId!, dailyLimit: 3 });
        if (active.current) setRule(current);
      } else if ((action === "helpful" || action === "needs-practice") && rule) {
        const key = rule.generation + "/" + action;
        if (feedback.current?.key !== key) feedback.current = { key, capturedAt: new Date().toISOString() };
        await submitRevisionFeedback(accountId, rule, action, feedback.current.capturedAt);
        feedback.current = null;
        if (active.current) setMessage(`Feedback saved for ${rule.revisionId}.`);
      } else if (action === "review" && jobId) {
        const suggestion = await reviewEvolutionSuggestion(accountId, jobId);
        if (active.current) {
          setReview({ jobId, suggestion });
          if (!suggestion) setMessage("This policy has no practice suggestion Keating can display.");
        }
      } else if (jobId) {
        const updated = action === "dispatch" ? await dispatchEvolutionJob(jobId, accountId) : await cancelEvolutionJob(jobId, undefined, accountId);
        if (!active.current) return;
        setJobs(previous => previous?.map(job => job.id === updated.id ? updated : job) ?? null);
        if (action === "dispatch" && updated.status === "queued") {
          setAuthorized(previous => [...previous, updated.id]);
          setMessage("Queued for background execution. You can close Keating.");
        }
      }
    } catch (error) {
      if (active.current) setMessage(error instanceof Error ? error.message : "Could not update learning jobs.");
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }

  return <View style={{ marginTop: spacing.xl, gap: spacing.sm }}>
    <Text style={{ ...type.heading, color: colors.text }}>Learning jobs</Text>
    <Button compact variant="secondary" disabled={busy} onPress={() => void update("list")}>{jobs ? "Refresh jobs" : "View recent jobs"}</Button>
    {jobs?.length === 0 ? <Text style={{ ...type.body, color: colors.textMuted }}>This account has no learning jobs in Keating yet.</Text> : null}
    {rule ? <>
      <Text style={{ ...type.body, color: colors.text }}>New Keating evidence for {rule.revisionId} can trigger up to {rule.dailyLimit} unmetered evaluations per UTC day. The runner reads the matching feedback and baseline. You choose whether to activate a candidate.</Text>
      {canSubmitEvidence ? <>
        <Text style={{ ...type.label, color: colors.text }}>How did {rule.revisionId} work for you?</Text>
        <Button compact variant="secondary" disabled={busy} onPress={() => void update("helpful")}>It helped</Button>
        <Button compact variant="secondary" disabled={busy} onPress={() => void update("needs-practice")}>I need more practice</Button>
      </> : null}
      {canExecute ? <Button compact variant="secondary" disabled={busy} onPress={() => void update("disable-rule")}>Turn off automatic evaluation</Button> : null}
    </> : null}
    {jobs?.map(job => <View key={job.id} style={{ gap: spacing.xs, paddingVertical: spacing.sm }}>
      <Text style={{ ...type.label, color: colors.text }}>{job.source_request?.baseRevision.id ?? job.project_id} · {job.kind.replaceAll("_", " ")}</Text>
      <Text selectable style={{ ...type.caption, color: colors.textMuted }}>{job.id} · {job.status}{job.error_code ? ` · ${job.error_code}` : ""}</Text>
      {job.source_request?.evidence.length ? <Text selectable style={{ ...type.caption, color: colors.textMuted }}>
        Evidence: {job.source_request.evidence.map(item => item.id).join(", ")}
      </Text> : null}
      {job.outputs?.map(output => <Text key={output.digest} selectable style={{ ...type.caption, color: colors.textMuted }}>{output.kind}: {output.digest}</Text>)}
      {review?.jobId === job.id && review.suggestion ? <View style={{ gap: spacing.xs }}>
        <Text style={{ ...type.label, color: colors.text }}>{PRACTICE_SUGGESTIONS[review.suggestion.nextPractice]}</Text>
        <Text selectable style={{ ...type.body, color: colors.textMuted }}>Suggested for {review.suggestion.parentRevision}. To activate it, publish a revision manifest through the account’s active-revision API.</Text>
      </View> : hasReviewableSuggestion(job) && review?.jobId !== job.id ? <Button compact variant="quiet" disabled={busy}
        accessibilityLabel={`Review the practice suggestion for ${job.source_request?.baseRevision.id}`} onPress={() => void update("review", job.id)}>Review suggestion</Button> : null}
      {!rule && canExecute && job.inputs.some(ref => ref.kind === "policy" || ref.kind === "prompt")
        && job.source_request?.requirements.network.mode === "none" && job.source_request.requirements.secrets.mode === "none" ?
        <Button compact variant="secondary" disabled={busy} accessibilityLabel={`Automatically evaluate new evidence for ${job.source_request.baseRevision.id}, up to three times per day`} onPress={() => void update("enable-rule", job.id)}>Evaluate new evidence · up to 3 per day</Button> : null}
      {job.status === "queued" && !job.id.startsWith("job:observation:") && canExecute && !authorized.includes(job.id) ? <>
        <Text style={{ ...type.body, color: colors.textMuted }}>Run this job for up to {Math.ceil(job.budget.wall_time_ms / 1000)} seconds with {Math.ceil(job.budget.memory_bytes / 1048576)} MiB of memory. It can finish while Keating is closed.</Text>
        <Button compact disabled={busy} accessibilityLabel={`Run ${job.id} in background`} onPress={() => void update("dispatch", job.id)}>Run in background</Button>
      </> : null}
      {canExecute && ["queued", "leased", "running"].includes(job.status) ?
        <Button compact variant="quiet" disabled={busy} accessibilityLabel={`Cancel ${job.id}`} onPress={() => void update("cancel", job.id)}>Cancel job</Button> : null}
    </View>)}
    {message ? <Text accessibilityLiveRegion="polite" style={{ ...type.body, color: colors.text }}>{message}</Text> : null}
  </View>;
}
