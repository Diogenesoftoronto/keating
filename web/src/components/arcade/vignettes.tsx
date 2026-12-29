import type { ReactNode } from "react";
import type { PlayableId } from "../../keating/arcade/catalog";
import { GameArt } from "./GameArt";

/* The line drawings stay on the covers until the paintings arrive, including offline. */

const trace = <>
  <path className="vg-dim" d="M14 20v12h22M62 32h14v28h14M116 60h14v-34h12" />
  <path className="vg-live" pathLength={1} d="M14 20v12h22h26h14v28h14h26h14v-34h12" />
  <rect className="vg-box" x="36" y="22" width="26" height="20" rx="2" /><rect className="vg-box" x="90" y="50" width="26" height="20" rx="2" />
  <rect className="vg-box vg-box--off" x="90" y="14" width="26" height="20" rx="2" /><rect className="vg-box vg-box--off" x="36" y="54" width="26" height="20" rx="2" />
  <path className="vg-ink" d="M7 11h14v9H7zM10 8v3M18 8v3" />
  <circle className="vg-lamp" cx="146" cy="19" r="7" />
  <circle className="vg-pulse" r="3.5" />
</>;

const misprint = <>
  <rect className="vg-roller" x="24" y="8" width="112" height="10" rx="3" />
  <path className="vg-paper" d="M32 18h96v62H32z" />
  <path className="vg-holes" d="M37 24v52M123 24v52" />
  <g className="vg-lines"><path d="M46 30h62M46 42h20M88 42h26M46 54h56M46 66h48" /><path className="vg-wrong" d="M69 42h16" /><path className="vg-strike" pathLength={1} d="M66 44l24-5" /></g>
  <path className="vg-ink" d="M26 80h108" /><rect className="vg-head" x="60" y="74" width="16" height="9" rx="1.5" />
</>;

const bookmoth = <>
  <path className="vg-dim" d="M16 76h128M24 68h40M72 68h16M100 68h36" />
  <g className="vg-moth">
    <path className="vg-page" d="M80 42C86 22 104 12 130 14l3 9-4 5 5 7-8 6c-14 5-30 6-46 3z" /><path className="vg-page" d="M80 42C74 22 56 12 30 14l-3 9 4 5-5 7 8 6c14 5 30 6 46 3z" />
    <path className="vg-page" d="M81 46c14 0 26 3 34 10l-5 6-9 1c-10-1-17-8-20-17zM79 46c-14 0-26 3-34 10l5 6 9 1c10-1 17-8 20-17z" />
    <path className="vg-print" d="M92 32l28-8M94 38l30-5M68 32l-28-8M66 38l-30-5" />
    <path className="vg-body" d="M80 30c5 0 6 6 5 14-1 8-3 14-5 18-2-4-4-10-5-18-1-8 0-14 5-14z" /><path className="vg-ink" d="M78 30c-2-7-6-11-11-12M82 30c2-7 6-11 11-12" />
  </g>
</>;

const recess = <>
  <path className="vg-dim" d="M10 24h30M10 32h22M10 66h26M124 30h26M118 38h32M126 70h24" />
  <path className="vg-gate" d="M44 16h32v18H44zM86 16h32v18H86z" /><path className="vg-ink" d="M54 25h12M96 25l4 4 8-8" />
  <g className="vg-bot"><rect className="vg-box" x="70" y="50" width="22" height="17" rx="4" /><path className="vg-ink" d="M76 58h2M84 58h2M81 50v-5M72 67l-4 7M90 67l4 7M78 67v8M84 67v8" /></g>
  <path className="vg-shot" d="M81 43v-6M81 32v-5" />
</>;

const PICTURES: Record<PlayableId, ReactNode> = { trace, misprint, bookmoth, recess };

export function Vignette({ game }: { game: PlayableId }) {
  return <span className="arc-screen" data-game={game} aria-hidden="true">
    <svg viewBox="0 0 160 88">{PICTURES[game]}</svg>
    <GameArt className="arc-painting" src={`/games/arcade/${game}-1.webp`} />
  </span>;
}
