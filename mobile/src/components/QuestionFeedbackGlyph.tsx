import Svg, { Circle, ClipPath, Defs, G, Path, Rect } from "react-native-svg";
import {
  QUESTION_FEEDBACK_GLYPHS,
  type QuestionFeedbackCategory,
  type QuestionFeedbackState,
} from "@keating/learner-contracts";

/** Focus, context, or goal glyph; the fill shows how well the draft covers it. */
export function QuestionFeedbackGlyph({ category, state, color, size = 18 }: {
  category: QuestionFeedbackCategory;
  state: QuestionFeedbackState;
  color: string;
  size?: number;
}) {
  const { shape, frame } = QUESTION_FEEDBACK_GLYPHS[category];
  const clipId = `qf-${category}-half`;
  const shapeNode = (props: { fill?: string; stroke?: string; strokeDasharray?: string }) => shape.kind === "circle"
    ? <Circle cx={shape.cx} cy={shape.cy} r={shape.r} {...props} />
    : shape.kind === "rect"
      ? <Rect x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={shape.rx} {...props} />
      : <Path d={shape.d} {...props} />;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.7}
      strokeLinecap="round" strokeLinejoin="round" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {state === "partial" ? (
        <Defs>
          <ClipPath id={clipId}><Path d="M0 0h12v24H0z" /></ClipPath>
        </Defs>
      ) : null}
      {state === "covered" ? shapeNode({ fill: color, stroke: "none" }) : null}
      {state === "partial" ? <G clipPath={`url(#${clipId})`}>{shapeNode({ fill: color, stroke: "none" })}</G> : null}
      {shapeNode(state === "optional" ? { strokeDasharray: "2.4 2.4" } : {})}
      <Path d={frame} />
    </Svg>
  );
}
