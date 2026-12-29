import { memo, type CSSProperties } from "react";
import type { MothTool } from "../../../keating/arcade/bookmoth";
import { GameArt } from "../GameArt";

export type MothPose = "flutter" | "recoil" | "swoop" | "daze" | "gone" | "feast";

const faces = ["nibble", "hungry", "frantic"] as const;
const parts = (name: string) => `/games/bookmoth/${name}-1.webp`;

interface Props {
  mood: number;
  pose: MothPose;
  words: readonly string[];
  combo: number;
  shed: number;
  tool?: { tool: MothTool; count: number };
}

/** Both the folded paper and the ink turn about the same hinge. The full answer stays in the news. */
function Wing({ side, words }: { side: "left" | "right"; words: readonly string[] }) {
  return <div className={`moth-wing moth-wing--${side}`}>
    <GameArt src={parts(side)} />
    <div className="moth-words">{words.map(word => <span dir="auto" key={word}>{word}</span>)}</div>
  </div>;
}

/** The crumbs stay where they fell as more dust comes loose. */
function Crumbs({ shed }: { shed: number }) {
  return <div className="moth-crumbs">
    {Array.from({ length: Math.min(48, shed * 2) }, (_, i) => <i key={i} style={{
      left: `${9 + (i * 37) % 82}%`, bottom: `${3 + (i * i * 7 + i * 6) % 13}%`,
      width: `max(2px, ${.7 + (i % 4) * .23}cqi)`,
      rotate: `${(i * 41) % 90}deg`, animationDelay: `${(i % 5) * 48}ms`,
    }} />)}
  </div>;
}

/** The moth wears the last six distinct words it ate. Keep the wings mounted between turns. */
export const Moth = memo(function Moth({ mood, pose, words, combo, shed, tool }: Props) {
  const worn = words.filter((word, index) => words.lastIndexOf(word) === index).slice(-6);
  const streak = Math.min(6, combo);
  return <div className="moth" data-mood={mood} data-pose={pose} aria-hidden="true"
    style={{ "--moth-light": streak * .1, "--moth-size": 1 + streak * .015 } as CSSProperties}>
    <GameArt src={parts("study")} className="moth-study" />
    <div className="moth-glow" />
    <GameArt src={parts("book")} className="moth-book" />
    <div className="moth-air">
      <Wing side="left" words={worn.filter((_, i) => i % 2 === 1)} />
      <Wing side="right" words={worn.filter((_, i) => i % 2 === 0)} />
      <div className="moth-body">
        {faces.map((face, i) => <GameArt key={face} src={parts(face)} className={i === (pose === "feast" ? 0 : mood) ? "moth-face" : "moth-spare"} />)}
        <i className="moth-stars">✦ ✦ ✦</i>
      </div>
    </div>
    <Crumbs shed={shed} />
    {tool && <div key={`tool-${tool.count}`} className="moth-tool" data-tool={tool.tool}><GameArt src={parts(tool.tool)} /></div>}
  </div>;
});
