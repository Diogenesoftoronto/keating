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

/** What a wing has room for: this many lines of whole words, none of them longer than this. */
const WING_LINES = 4, WING_WORD = 14;
const longest = (text: string) => Math.max(...text.split(/\s+/).map(word => [...word].length));

/** The last words it ate that a wing can hold without cutting any, newest first and turn about, so both wings fill alike. A sentence stays in the news. */
export function wornWords(eaten: readonly string[]): readonly [left: string[], right: string[]] {
  const wings: [string[], string[]] = [[], []], room = [WING_LINES, WING_LINES];
  for (const word of eaten.filter((word, index) => eaten.lastIndexOf(word) === index).reverse()) {
    const lines = word.trim().split(/\s+/).length;
    if (longest(word) > WING_WORD || lines > 3) continue;
    const side = room[0] > room[1] ? 0 : 1;
    if (room[side] < lines || wings[side].length === 3) continue;
    room[side] -= lines;
    wings[side].push(word);
  }
  return wings;
}

/** Both the folded paper and the ink turn about the same hinge. The full answer stays in the news. */
function Wing({ side, words }: { side: "left" | "right"; words: readonly string[] }) {
  return <div className={`moth-wing moth-wing--${side}`}>
    <GameArt src={parts(side)} />
    <div className="moth-words">{words.map(word => <span dir="auto" key={word} style={{ "--long": longest(word) } as CSSProperties}>{word}</span>)}</div>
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

/** Keep the wings mounted between turns. */
export const Moth = memo(function Moth({ mood, pose, words, combo, shed, tool }: Props) {
  const [left, right] = wornWords(words);
  const streak = Math.min(6, combo);
  return <div className="moth" data-mood={mood} data-pose={pose} aria-hidden="true"
    style={{ "--moth-light": streak * .1, "--moth-size": 1 + streak * .015 } as CSSProperties}>
    <GameArt src={parts("study")} className="moth-study" />
    <div className="moth-glow" />
    <GameArt src={parts("book")} className="moth-book" />
    <div className="moth-air">
      <Wing side="left" words={left} />
      <Wing side="right" words={right} />
      <div className="moth-body">
        {faces.map((face, i) => <GameArt key={face} src={parts(face)} className={i === (pose === "feast" ? 0 : mood) ? "moth-face" : "moth-spare"} />)}
        <i className="moth-stars">✦ ✦ ✦</i>
      </div>
    </div>
    <Crumbs shed={shed} />
    {tool && <div key={`tool-${tool.count}`} className="moth-tool" data-tool={tool.tool}><GameArt src={parts(tool.tool)} /></div>}
  </div>;
});
