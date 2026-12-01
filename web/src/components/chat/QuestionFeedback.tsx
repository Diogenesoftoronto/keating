import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuiState } from "@assistant-ui/react";
import {
  assessQuestion,
  QUESTION_FEEDBACK_CATEGORIES,
  QUESTION_FEEDBACK_GLYPHS,
  QUESTION_FEEDBACK_LABELS,
  questionFeedbackAccessibleLabel,
  questionFeedbackTip,
  type QuestionFeedback,
  type QuestionFeedbackCategory,
  type QuestionFeedbackState,
} from "@keating/learner-contracts";
import "./question-feedback.css";

/**
 * Draft feedback in the composer: three quiet icons (focus, context, goal)
 * whose fill shows coverage, a short nudge for the top gap, and a one-line tip
 * when an icon is tapped. Purely local; it never blocks sending.
 */

type Selection = readonly [QuestionFeedbackCategory | null, (key: QuestionFeedbackCategory | null) => void];
const SelectionContext = createContext<Selection>([null, () => undefined]);

export function QuestionFeedbackScope({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<QuestionFeedbackCategory | null>(null);
  const value = useMemo(() => [selected, setSelected] as const, [selected]);
  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

function useDraftFeedback(): QuestionFeedback | null {
  const text = useAuiState(({ composer }) => composer.text);
  return useMemo(() => assessQuestion(text), [text]);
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
              title={`${QUESTION_FEEDBACK_LABELS[category]}: ${questionFeedbackTip(category, state)}`}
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
  const state = selected && feedback ? feedback.states[selected] : null;
  if (!selected || !state) return <div id={id} hidden />;
  return (
    <div id={id} className="qf-tip" data-key={selected} role="status">
      <QuestionFeedbackGlyph category={selected} state={state} />
      <strong>{QUESTION_FEEDBACK_LABELS[selected]}</strong>
      <span>{questionFeedbackTip(selected, state)}</span>
    </div>
  );
}
