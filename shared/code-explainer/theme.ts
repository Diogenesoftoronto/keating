/** The look of an explainer: Keating's artifact palette and type, set for a 1920 by 1080 frame. */
import type { CodeExplainerTheme } from "../../packages/learner-contracts/src/code-explainer.js";
import { EXPLAINER_FONTS } from "./assets.js";
import { CAPTION_SIZE } from "./captions.js";

export const STAGE = { width: 1920, height: 1080 } as const;
/** The area scenes draw in. The chapter heading sits above it and captions below, so none of them ever meet. */
export const MAIN = { left: 96, top: 132, width: 1728, height: 750 } as const;

/** The artifact tokens of `src/core/artifact-theme.ts`, which this module cannot import because it also runs in the browser. */
export const PALETTE = {
  paper: "#f1ece0", paperDeep: "#e9e2d2", card: "#f6f2e8", ink: "#1c211b", inkSoft: "#4a5247",
  accent: "#1e9b50", accentDim: "#14743c", greenWash: "#ddebdd",
  terminal: "#0c1510", terminalEdge: "#1b2a1f", phosphor: "#4be388", phosphorDim: "#2e9a5c", amber: "#e8a33d", red: "#d5604b",
} as const;
const NIGHT = { ink: "#dcefe0", inkSoft: "#9dbfa8", card: "#11201a" } as const;

const THEMES: Readonly<Record<CodeExplainerTheme, Readonly<Record<string, string>>>> = {
  paper: {
    paper: PALETTE.paper, grid: "rgb(28 33 27 / .055)", ink: PALETTE.ink, soft: PALETTE.inkSoft, card: PALETTE.card, wash: PALETTE.greenWash,
    accent: PALETTE.accent, "accent-dim": PALETTE.accentDim, "on-accent": PALETTE.card, rule: PALETTE.ink, shade: PALETTE.ink, "shade-on": PALETTE.accent,
    faint: "rgb(28 33 27 / .16)", pane: PALETTE.terminal, changed: "#8a5a10", removed: "#a63a26",
    "cap-back": PALETTE.ink, "cap-ink": PALETTE.paper, "cap-shade": PALETTE.accent,
  },
  terminal: {
    paper: PALETTE.terminal, grid: "rgb(75 227 136 / .045)", ink: NIGHT.ink, soft: NIGHT.inkSoft, card: NIGHT.card, wash: "#16352a",
    accent: PALETTE.phosphor, "accent-dim": PALETTE.phosphor, "on-accent": PALETTE.terminal, rule: PALETTE.phosphorDim, shade: PALETTE.terminalEdge, "shade-on": PALETTE.phosphorDim,
    faint: "rgb(75 227 136 / .2)", pane: "#080f0b", changed: PALETTE.amber, removed: "#f0917f",
    "cap-back": PALETTE.paper, "cap-ink": PALETTE.ink, "cap-shade": PALETTE.phosphorDim,
  },
};

/** The colours of a theme by name, for a player that is no browser. */
export const themeColours = (theme: CodeExplainerTheme): Readonly<Record<string, string>> => THEMES[theme];

/** Colours of code on the dark pane. Every one keeps at least 4.5:1 against it. */
export const TOKEN_COLOURS: Readonly<Record<string, string>> = {
  comment: "#86a593", string: "#f0b866", number: "#f59a83", keyword: PALETTE.phosphor, function: "#ffffff", type: "#86d9cb",
  property: "#c3e6cd", tag: PALETTE.phosphor, operator: "#9ab8a5", punctuation: "#9ab8a5",
};

/** How strongly something off topic still shows: plainly in the background, and still legible. */
export const DIMMED = 0.5;

/** `geometricPrecision` keeps letters at their real widths. Without it some browsers round each one to a whole pixel, and lines stop fitting where they were measured to. */
export function explainerCss(theme: CodeExplainerTheme): string {
  const faces = Object.values(EXPLAINER_FONTS).map((font) =>
    `@font-face{font-family:"${font.family}";font-weight:${font.weight};src:url(data:font/woff2;base64,${font.woff2}) format("woff2")}`);
  const tokens = Object.entries(THEMES[theme]).map(([name, value]) => `--${name}:${value}`).join(";");
  const colours = Object.entries(TOKEN_COLOURS).map(([kind, colour]) => `.t-${kind}{color:${colour}}`).join("");
  const mono = '"JetBrains Mono",ui-monospace,Menlo,monospace';
  const label = '"Space Mono",ui-monospace,Menlo,monospace';
  const display = '"Keating Broadside","Space Mono",monospace';
  const margin = '"Keating Margin","JetBrains Mono",cursive';
  return `${faces.join("")}
:root{${tokens}}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:var(--paper)}
#explainer{position:relative;width:${STAGE.width}px;height:${STAGE.height}px;overflow:hidden;color:var(--ink);font-family:${mono};font-variant-ligatures:none;font-synthesis:none;text-rendering:geometricPrecision;-webkit-font-smoothing:antialiased;background-color:var(--paper);background-image:linear-gradient(var(--grid) 1px,transparent 1px),linear-gradient(90deg,var(--grid) 1px,transparent 1px);background-size:48px 48px;background-position:23px 11px}
.clip{position:absolute;inset:0}
.in,.cap p,.note,.tick{visibility:hidden;opacity:0}
.first>.in{visibility:inherit;opacity:1}
.in{position:absolute;inset:0}
ul,ol{list-style:none}
.head{position:absolute;left:96px;right:96px;top:46px;height:60px;display:flex;align-items:center;gap:24px;white-space:nowrap}
.num{font:700 25px/44px ${label};padding:0 14px;color:var(--on-accent);background:var(--accent-dim)}
.head h2{font-family:${display};font-weight:400;line-height:60px}
.kicker,.head .repo,.tag,.from{font-family:${label};font-weight:700;letter-spacing:.12em;text-transform:uppercase}
.head .repo{margin-left:auto;font-size:19px;color:var(--soft)}
.pane{position:absolute;border:3px solid var(--rule);background:var(--pane);color:${NIGHT.ink};box-shadow:10px 10px 0 var(--shade)}
.bar{height:58px;padding:0 28px;display:flex;align-items:center;justify-content:space-between;gap:32px;border-bottom:2px solid #24382b;font-size:23px;white-space:nowrap;color:${NIGHT.inkSoft}}
.bar b{font-weight:700;color:#fff}
.bar span{font-size:20px}
.view{position:relative;overflow:hidden}
.fade{position:absolute;z-index:3;left:0;right:0;height:34px;opacity:0;--back:var(--pane)}
.fade.above{top:0;background:linear-gradient(var(--back),transparent)}
.fade.below{bottom:0;background:linear-gradient(transparent,var(--back))}
.roll{position:absolute;top:0;left:0;right:0}
.line{position:relative;display:flex;overflow:hidden;white-space:pre;padding-right:20px}
.no{flex:none;padding-right:24px;text-align:right;font-size:.85em;color:#7f9f8b}
.line code{font:inherit;flex:none}
.line i{display:inline-block;font-style:normal;text-align:center}
.wrap{display:block}
.t-function{font-weight:600}
${colours}
.removed .no{color:#f59a83}.added .no{color:${PALETTE.phosphor}}
.wash{position:absolute;inset:0}
.removed .wash{background:rgb(213 96 75 / .24)}.added .wash{background:rgb(75 227 136 / .15)}
.band{position:absolute;left:0;right:0;top:0;opacity:0;border-left:7px solid ${PALETTE.phosphor};background:rgb(75 227 136 / .1)}
.thumb{position:absolute;z-index:4;top:0;right:8px;width:5px;background:#2c5a41}
.note{position:absolute;font-family:${margin};font-size:42px;line-height:52px;white-space:pre;border-left:5px solid var(--accent);padding:2px 0 6px 24px}
.note span,.lines span{display:block}
.tick{position:absolute;height:5px;background:var(--accent);transform-origin:0 50%}
.board{position:absolute;border:3px solid var(--rule);background:var(--card);box-shadow:10px 10px 0 var(--shade)}
.board .bar{color:var(--soft);border-color:var(--faint)}
.board .bar b{color:var(--ink)}
.board .band{border-color:var(--accent);background:var(--wash)}
.board .thumb{background:var(--soft)}
.board .fade{--back:var(--card)}
.tree,.tree li{position:relative}
.row{position:relative;display:flex;align-items:center;gap:22px;padding-right:32px;white-space:pre}
.row .dir{color:var(--soft)}
.row .more{color:var(--soft);font-size:.82em}
.row .tag{margin-left:auto;font-size:18px}
.guide{position:absolute;width:2px;background:var(--faint)}
.tag.added{color:var(--accent-dim)}.tag.changed{color:var(--changed)}.tag.removed{color:var(--removed)}
.row.gone .name{text-decoration:line-through}
.map>.bar p{position:absolute}
.level{position:absolute;top:0;left:0;visibility:hidden;opacity:0;transform-origin:0 0}
.level .ground{fill:var(--paper)}
.level text{font-family:${mono};fill:var(--ink)}
.level .name{font-weight:700}
.level .detail{fill:var(--soft)}
.level .box{fill:var(--card);stroke:var(--rule);stroke-width:3}
.level .on{opacity:0}
.level .box-on{fill:var(--wash);stroke:var(--accent-dim);stroke-width:5}
.level .shade-on{fill:var(--shade-on)}
.level .link{fill:none;stroke:var(--soft);stroke-width:2.5}
.level marker path{fill:var(--soft)}
.small rect,.small path{fill:var(--paper);stroke:var(--soft);stroke-width:1.5;vector-effect:non-scaling-stroke}
.small path{fill:none}
.flow{position:absolute;overflow:visible}
.flow text{font-family:${mono};fill:var(--ink)}
.flow .detail{fill:var(--soft)}
.flow .shade{fill:var(--shade)}.flow .shade-on{fill:var(--shade-on)}
.flow .box{fill:var(--card);stroke:var(--rule);stroke-width:3}
.flow .box-on{fill:var(--wash);stroke:var(--accent-dim);stroke-width:5}
.flow .wire{fill:none;stroke:var(--soft);stroke-width:3}
.flow .wire-on{fill:none;stroke:var(--accent-dim);stroke-width:7}
.flow .head-off{fill:var(--soft)}.flow .head-on{fill:var(--accent-dim)}
.flow .plate{fill:var(--paper)}
.flow .on{opacity:0}
.kicker{display:inline-block;font-size:24px;line-height:46px;padding:0 18px;color:var(--on-accent);background:var(--accent-dim)}
.cover{position:absolute;left:96px;top:0;width:1060px;height:1000px;display:flex;flex-direction:column;justify-content:center;align-items:flex-start}
.cover h1{font-family:${display};font-weight:400;letter-spacing:-.005em;margin:34px 0 30px}
.cover .lines{font-size:33px;line-height:48px;color:var(--soft)}
.from{margin-top:46px;font-size:20px;color:var(--soft)}
.from b{color:var(--ink)}
.from span{margin-left:22px;letter-spacing:.06em;text-transform:none}
.sheet{position:absolute;width:470px;overflow:hidden;border:3px solid var(--rule);background:var(--pane);box-shadow:10px 10px 0 var(--shade)}
.sheet .bar{height:46px;padding:0 18px;font-size:19px}
.sheet svg{display:block}
.point{position:absolute;display:flex;gap:26px;align-items:flex-start}
.point .num{flex:none}
.ask{position:absolute;border:3px solid var(--accent-dim);background:var(--wash);box-shadow:10px 10px 0 var(--shade-on);padding:34px 38px}
.ask .kicker{margin-bottom:22px}
.ask .lines{font-family:${margin}}
.progress{position:absolute;left:0;right:0;bottom:0;height:9px;display:flex;gap:6px}
.progress li{position:relative;background:var(--faint)}
.progress i{position:absolute;inset:0;background:var(--accent);transform:scaleX(0);transform-origin:0 50%}
.cap{display:flex;align-items:flex-end;justify-content:center;padding-bottom:38px;pointer-events:none}
.cap p{padding:12px 28px 15px;font-size:${CAPTION_SIZE}px;line-height:50px;font-weight:500;text-align:center;white-space:pre;color:var(--cap-ink);background:var(--cap-back);box-shadow:7px 7px 0 var(--cap-shade)}
.cap span{display:block}
[data-captions="off"] .cap,[data-hosted] .progress{display:none}
`;
}
