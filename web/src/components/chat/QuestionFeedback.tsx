import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuiState } from "@assistant-ui/react";
import {
  createQuestionFeedbackChecker,
  QUESTION_FEEDBACK_CATEGORIES,
  QUESTION_FEEDBACK_DEBOUNCE_MS,
  QUESTION_FEEDBACK_GLYPHS,
  QUESTION_FEEDBACK_LABELS,
  questionFeedbackAccessibleLabel,
  questionFeedbackExtraction,
  questionFeedbackPhrases,
  questionFeedbackTipFor,
  type QuestionFeedback,
  type QuestionFeedbackCategory,
  type QuestionFeedbackState,
} from "@keating/learner-contracts";
import { LEARNING_EXTRACTION_NULL_THRESHOLD } from "../../../../packages/learner-contracts/src/learning-extraction-contract.js";
import { createDraftGateJudgementCaller } from "../../keating/judgement/draft-gate";
import { learningIntelligenceAccount, learningIntelligenceEnabled } from "../../keating/learning-intelligence/account";
import { requestLearningExtraction } from "../../keating/learning-intelligence/provider";
import "./question-feedback.css";

/**
 * Draft feedback in the composer: three quiet icons (focus, context, goal)
 * whose fill shows coverage, a short nudge for the top gap, and a one-line tip
 * when an icon is tapped. System One judges the draft after a typing pause,
 * through the same privacy-respecting caller as the draft gate: with judgement
 * off nothing is sent and nothing shows. It never blocks sending.
 */

type Selection = readonly [QuestionFeedbackCategory | null, (key: QuestionFeedbackCategory | null) => void];
const SelectionContext = createContext<Selection>([null, () => undefined]);

export function QuestionFeedbackScope({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<QuestionFeedbackCategory | null>(null);
  const value = useMemo(() => [selected, setSelected] as const, [selected]);
  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

/**
 * The learner's own words for a tip, via Clairic extraction. Only with Learning
 * Intelligence on and the account authorized, as for claim checks; otherwise
 * the stock tips show.
 */
async function draftPhrases(draft: string, signal?: AbortSignal) {
  if (!learningIntelligenceEnabled()) return {};
  const account = learningIntelligenceAccount();
  const request = questionFeedbackExtraction(draft, LEARNING_EXTRACTION_NULL_THRESHOLD);
  if (!account.authorized || !account.scope || !request) return {};
  return questionFeedbackPhrases(await requestLearningExtraction(request, account.scope, signal));
}

// The caller is rebuilt per check so a judgement settings change applies at once.
const checkDraft = createQuestionFeedbackChecker(() => createDraftGateJudgementCaller(), { phrases: draftPhrases });

function useDraftFeedback(): QuestionFeedback | null {
  const text = useAuiState(({ composer }) => composer.text);
  const [feedback, setFeedback] = useState<QuestionFeedback | null>(null);
  useEffect(() => {
    if (!text.trim()) { setFeedback(null); return; }
    // The last answer stays up while the learner types; a newer one replaces it.
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void checkDraft(text, controller.signal).then(next => { if (!controller.signal.aborted) setFeedback(next); });
    }, QUESTION_FEEDBACK_DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [text]);
  return feedback;
}

export function QuestionFeedbackGlyph({ category, state, size = 16 }: {
  category: QuestionFeedbackCategory; state: QuestionFeedbackState; size?: number;
}) {
  const { shape, frame } = QUESTION_FEEDBACK_GLYPHS[category];
  const clipId = `qf-${category}-half`;
  const shapeNode = (props: Record<string, string | number>) => shape.kind === "circle"
    ? <circle cx={shape.cx} cy={shape.cy} r={shape.r} {...props} />
    : shape.kind === "rect"
      ? <rect x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={shape.rx} {...props} />
      : <path d={shape.d} {...props} />;
  return (
    <svg className="qf-glyph" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      {state === "partial" && <defs><clipPath id={clipId}><path d="M0 0h12v24H0z" /></clipPath></defs>}
      {state === "covered" && shapeNode({ fill: "currentColor", stroke: "none" })}
      {state === "partial" && <g clipPath={`url(#${clipId})`}>{shapeNode({ fill: "currentColor", stroke: "none" })}</g>}
      {shapeNode(state === "optional" ? { strokeDasharray: "2.4 2.4" } : {})}
      <path d={frame} />
    </svg>
  );
}

/** Nudge plus the three icons; sits in the composer toolbar's free space. */
export function QuestionFeedbackCues({ tipId }: { tipId: string }) {
  const feedback = useDraftFeedback();
  const [selected, setSelected] = useContext(SelectionContext);
  useEffect(() => {
    if (!feedback && selected) setSelected(null);
  }, [feedback, selected, setSelected]);
  if (!feedback) return null;
  return (
    <div className="qf-cues" data-feedback="">
      {feedback.nudge && <span className="qf-nudge">{feedback.nudge}</span>}
      <div className="qf-group" role="group" aria-label="Question check"
        onKeyDown={event => { if (event.key === "Escape" && selected) { event.stopPropagation(); setSelected(null); } }}>
        {QUESTION_FEEDBACK_CATEGORIES.map(category => {
          const state = feedback.states[category];
          return (
            <button key={category} type="button" className="qf-cue" data-key={category} data-state={state}
              data-priority={category === feedback.priority ? "" : undefined}
              aria-label={questionFeedbackAccessibleLabel(category, state)}
              aria-expanded={selected === category} aria-controls={tipId}
              title={`${QUESTION_FEEDBACK_LABELS[category]}: ${questionFeedbackTipFor(feedback, category)}`}
              onClick={() => setSelected(selected === category ? null : category)}>
              <QuestionFeedbackGlyph category={category} state={state} />
              <span className="qf-label" aria-hidden="true">{QUESTION_FEEDBACK_LABELS[category]}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The one-line tip for the tapped icon, above the toolbar. */
export function QuestionFeedbackTip({ id }: { id: string }) {
  const feedback = useDraftFeedback();
  const [selected] = useContext(SelectionContext);
  if (!selected || !feedback) return <div id={id} hidden />;
  const state = feedback.states[selected];
  return (
    <div id={id} className="qf-tip" data-key={selected} role="status">
      <QuestionFeedbackGlyph category={selected} state={state} />
      <strong>{QUESTION_FEEDBACK_LABELS[selected]}</strong>
      <span>{questionFeedbackTipFor(feedback, selected)}</span>
    </div>
  );
}
