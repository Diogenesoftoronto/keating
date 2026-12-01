/**
 * Composer draft feedback on mobile, judged by System One through the user's
 * configured judgement runtime. With judgement off nothing is sent and the
 * composer shows nothing; a failed or late answer never blocks sending.
 */
import { useEffect, useState } from "react";
import {
  createQuestionFeedbackChecker,
  QUESTION_FEEDBACK_DEBOUNCE_MS,
  type JudgementCaller,
  type QuestionFeedback,
} from "@keating/learner-contracts";

// Settings are re-read per check, so turning judgement off applies at once.
const judge: JudgementCaller = async (request, signal) =>
  (await (await import("./runtime")).configuredMobileJudgementRuntime()).call(request, signal);

const checkDraft = createQuestionFeedbackChecker(() => judge);

export function useQuestionFeedback(enabled: boolean, draft: string): QuestionFeedback | null {
  const [feedback, setFeedback] = useState<QuestionFeedback | null>(null);
  useEffect(() => {
    if (!enabled || !draft.trim()) { setFeedback(null); return; }
    // The last answer stays up while the learner types; a newer one replaces it.
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void checkDraft(draft, controller.signal).then(next => { if (!controller.signal.aborted) setFeedback(next); });
    }, QUESTION_FEEDBACK_DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [enabled, draft]);
  return feedback;
}
