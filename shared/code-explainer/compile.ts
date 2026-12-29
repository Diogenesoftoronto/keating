/**
 * Turns a spec and its timing into one self-contained HyperFrames composition:
 * a single HTML document that plays in the browser, scrubs to any moment and
 * renders to video. The same input always gives the same bytes.
 */
import type { CodeExplainerSpec } from "../../packages/learner-contracts/src/code-explainer.js";
import { GSAP_SOURCE } from "./assets.js";
import { explainerCaptions } from "./captions.js";
import { EASE, MotionTrack, type Motion } from "./motion.js";
import { sceneHtml } from "./scenes.js";
import { escapeHtml } from "./text.js";
import { explainerCss, STAGE } from "./theme.js";
import { timingMatches, type ExplainerTiming } from "./timing.js";

export const EXPLAINER_COMPOSITION = "code-explainer";
/** Posted to the frame with `visible` to show or hide the captions without reloading it. */
export const EXPLAINER_CAPTIONS_MESSAGE = "keating-explainer-captions";

export interface CompileExplainerOptions {
  /** Address of the narration track, relative to the document, for rendering to video. The browser player plays its own. */
  audio?: string;
  /** `reduced` keeps every fade and replaces movement with cuts. */
  motion?: "full" | "reduced";
}

/** Everything that runs in the document apart from GSAP. It plays the motion list and knows nothing else about the scenes. */
const PLAYER = `(function () {
  "use strict";
  var timeline = gsap.timeline({ paused: true });
  JSON.parse(document.getElementById("motion").textContent).forEach(function (motion) {
    timeline.fromTo(motion[0], motion[1], Object.assign({ duration: motion[4], ease: motion[5], immediateRender: false, lazy: false }, motion[2]), motion[3]);
  });
  timeline.set({}, {}, Number(document.getElementById("explainer").getAttribute("data-duration")));
  window.__timelines = window.__timelines || {};
  window.__timelines["${EXPLAINER_COMPOSITION}"] = timeline;
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent || !event.data || event.data.type !== "${EXPLAINER_CAPTIONS_MESSAGE}") return;
    document.documentElement.setAttribute("data-captions", event.data.visible ? "on" : "off");
    // A page that sends messages has a progress bar of its own.
    document.documentElement.setAttribute("data-hosted", "");
  });
})();`;

const motionEntry = ({ ids, from, to, at, duration, ease }: Motion) => [ids.map((id) => `#${id}`).join(","), from, to, at, duration, ease];

/** The spec must have passed `validateCodeExplainerSpec`, and the timing must have been planned for it. */
export function compileExplainer(spec: CodeExplainerSpec, timing: ExplainerTiming, options: CompileExplainerOptions = {}): string {
  if (!timingMatches(spec, timing)) throw new Error("The timing was planned for a different script. Plan it again.");
  const track = new MotionTrack(options.motion === "reduced");
  const clip = (start: number, duration: number, layer: number) => `data-start="${seconds(start)}" data-duration="${seconds(duration)}" data-track-index="${layer}"`;
  const scenes = spec.scenes.map((scene, index) => {
    const planned = timing.scenes[index]!;
    const id = `s${index}i`;
    track.startAt(planned.start);
    // The first scene is on screen from the first frame, and the last one stays.
    track.rest([id], index ? { autoAlpha: 0, y: 20 } : { autoAlpha: 1, y: 0 });
    track.move([id], { autoAlpha: 1, y: 0 }, 0, 0.45);
    const html = sceneHtml({ spec, scene, index, timing: planned, track });
    if (index < spec.scenes.length - 1) track.move([id], { autoAlpha: 0 }, planned.duration - 0.26, 0.24, EASE.fade);
    return `<section class="clip${index ? "" : " first"}" id="s${index}" data-scene="${escapeHtml(scene.id)}" ${clip(planned.start, planned.duration, 0)}><div class="in" id="${id}">${html}</div></section>`;
  });
  track.startAt(0);
  const progress = timing.scenes.map((scene, index) => {
    track.rest([`p${index}`], { scaleX: 0 });
    track.move([`p${index}`], { scaleX: 1 }, scene.start, scene.duration, EASE.steady);
    return `<li style="flex:${seconds(scene.duration)}"><i id="p${index}"></i></li>`;
  });
  const captions = explainerCaptions(spec, timing).map((caption, index) => {
    track.rest([`c${index}p`], { autoAlpha: 0 });
    track.move([`c${index}p`], { autoAlpha: 1 }, caption.start, 0, EASE.steady);
    track.move([`c${index}p`], { autoAlpha: 0 }, caption.end - 0.002, 0, EASE.steady);
    return `<div class="clip cap" id="c${index}" ${clip(caption.start, caption.end - caption.start, 1)}><p id="c${index}p">${caption.lines.map((line) => `<span>${escapeHtml(line)}</span>`).join("")}</p></div>`;
  });
  const audio = options.audio ? `\n<audio id="narration" src="${escapeHtml(options.audio)}" ${clip(0, timing.total, 2)} data-volume="1"></audio>` : "";
  // Seeking backwards undoes the list from its end, so it has to be in the order things happen.
  const motions = [...track.motions].sort((left, right) => left.at - right.at).map(motionEntry);
  return `<!doctype html>
<html data-captions="on">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${STAGE.width}, height=${STAGE.height}">
<title>${escapeHtml(spec.title)}</title>
<style>
${explainerCss(spec.theme ?? "paper")}</style>
<script data-gsap="inline">${GSAP_SOURCE}</script>
</head>
<body>
<main id="explainer" data-composition-id="${EXPLAINER_COMPOSITION}" data-start="0" data-duration="${seconds(timing.total)}" data-width="${STAGE.width}" data-height="${STAGE.height}">
${scenes.join("\n")}
<ol class="progress">${progress.join("")}</ol>
${captions.join("\n")}${audio}
</main>
<script type="application/json" id="motion">${JSON.stringify(motions).replace(/</g, "\\u003c")}</script>
<script>
${PLAYER}
</script>
</body>
</html>
`;
}

const seconds = (value: number): string => String(Math.round(value * 1000) / 1000);
