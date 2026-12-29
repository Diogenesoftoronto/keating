import { memo } from "react";

export type MothPose = "flutter" | "recoil" | "swoop" | "daze" | "gone" | "feast";

/** Where an eaten word is printed on the wings, in the order the wings fill up. The last ones eaten show. */
const SLOTS = [
  { x: 188, y: 60, turn: -15 }, { x: 72, y: 60, turn: 15 }, { x: 186, y: 76, turn: -8 }, { x: 74, y: 76, turn: 8 }, { x: 174, y: 114, turn: 13 }, { x: 86, y: 114, turn: -13 },
];
/** A word flaps with the wing it is printed on: upper or lower, left or right. */
const wingOf = (slot: number) => `moth-wing${slot > 3 ? " moth-wing--low" : ""}${slot % 2 ? " moth-wing--left" : ""}`;
const short = (word: string) => word.length > 14 ? `${word.slice(0, 13).trimEnd()}…` : word;

/** Lines of print too small to read: what the wings are made of before it has eaten anything of yours. */
const PRINT = ["M152 66 L226 44", "M150 75 L229 60", "M150 84 L222 76", "M150 104 L196 114", "M154 114 L194 126", "M162 126 L186 135"];

function Wings({ words, mirrored }: { words: readonly string[]; mirrored?: boolean }) {
  // One wing is drawn twice, but its words are not: mirrored print could not be read.
  return <g className="moth-side" data-mirrored={mirrored || undefined}>
    <g className="moth-wing moth-wing--low">
      <path className="moth-page" d="M134 92C158 92 188 98 208 113l-7 7 6 11-14 3-2 13-17-3-6 7c-17-9-29-28-34-49z" />
      {!words.length && PRINT.slice(3).map(d => <path key={d} className="moth-print" d={d} />)}
    </g>
    <g className="moth-wing moth-wing--high">
      <path className="moth-page" d="M134 82C146 46 186 14 236 17l7 13-9 9 11 11-11 9 7 14-15 7c-28 10-62 13-92 8z" />
      <path className="moth-fold" d="M137 84C160 66 194 40 236 17M139 87c30-6 62-14 96-28" />
      <circle className="moth-spot" cx="208" cy="33" r="8.5" /><circle className="moth-spot-eye" cx="208" cy="33" r="3.6" />
      {!words.length && PRINT.slice(0, 3).map(d => <path key={d} className="moth-print" d={d} />)}
    </g>
  </g>;
}

/** The moth that eats words. Its wings are pages, and what it has eaten can be read on them. */
export const Moth = memo(function Moth({ mood, pose, words }: { mood: number; pose: MothPose; words: readonly string[] }) {
  // A word eaten twice is printed once, where it was printed last.
  const worn = words.filter((word, index) => words.lastIndexOf(word) === index).slice(-SLOTS.length);
  return <svg className="moth" viewBox="0 0 260 170" data-mood={mood} data-pose={pose} aria-hidden="true">
    <g className="moth-air">
      <Wings words={worn} />
      <g transform="translate(260 0) scale(-1 1)"><Wings words={worn} mirrored /></g>
      <g className="moth-words">{worn.map((word, index) => <g key={word} className={wingOf(index)}>
        <text x={SLOTS[index].x} y={SLOTS[index].y} transform={`rotate(${SLOTS[index].turn} ${SLOTS[index].x} ${SLOTS[index].y})`}>{short(word)}</text>
      </g>)}</g>
      <g className="moth-body">
        <path d="M121 96c0-6 18-6 18 0 2 12 1 28-9 43-10-15-11-31-9-43z" />
        <path className="moth-stripe" d="M121 106c6 3 12 3 18 0M121.5 115c6 3 11 3 17 0M124 124c4 2.5 8 2.5 12 0" />
        <path className="moth-fur" d="M130 64c9 0 15 5 15 14 0 5 2 7 0 11-2 5-8 9-15 9s-13-4-15-9c-2-4 0-6 0-11 0-9 6-14 15-14z" />
        <path className="moth-tuft" d="M119 84l3 6 4-6 4 7 4-7 4 6 3-6" />
        <circle className="moth-head" cx="130" cy="58" r="12" />
        <path className="moth-feeler" d="M125 48C119 34 109 25 95 23M135 48c6-14 16-23 30-25" />
        <path className="moth-barbs" d="M124 45C118 33 109 25 95 23M136 45c6-12 15-20 29-22" />
        <circle className="moth-eye" cx="125" cy="58" r="5.5" /><circle className="moth-eye" cx="135.5" cy="58" r="5.5" />
        <circle className="moth-pupil" cx="126" cy="59" r="2" /><circle className="moth-pupil" cx="134.5" cy="59" r="2" />
        <path className="moth-specs" d="M119.5 58a5.5 5.5 0 1 0 11 0 5.5 5.5 0 1 0-11 0M130 58a5.5 5.5 0 1 0 11 0 5.5 5.5 0 1 0-11 0" />
        <path className="moth-mouth" d="M127.5 66.5c1.5 1.5 3.5 1.5 5 0" />
      </g>
      <g className="moth-stars"><path d="M108 40l2 4 4 .5-3 3 1 4.5-4-2-4 2 1-4.5-3-3 4-.5zM152 38l2 4 4 .5-3 3 1 4.5-4-2-4 2 1-4.5-3-3 4-.5zM130 26l2 4 4 .5-3 3 1 4.5-4-2-4 2 1-4.5-3-3 4-.5z" /></g>
    </g>
  </svg>;
});
