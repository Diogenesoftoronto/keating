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
  /** Address of a file with `GSAP_SOURCE`, relative to the document. Without one the document carries GSAP inside it. */
  gsap?: string;
}

/** Everything that runs in the document apart from GSAP. It plays the motion list and knows nothing else about the scenes. */
const PLAYER = `(function () {
  "use strict";
  var timeline = gsap.timeline({ paused: true });
  var calm = document.documentElement.getAttribute("data-motion") === "reduced";
  function easing(ease) {
    if (typeof ease === "string") return ease;
    var times = ease[0], pace = gsap.parseEase(ease[1]);
    return function (at) { return (Math.pow(times, pace(at)) - 1) / (times - 1); };
  }
  function play(targets, from, to, at, duration, ease) {
    timeline.fromTo(targets, from, Object.assign({ duration: duration, ease: easing(ease), immediateRender: false, lazy: false }, to), at);
  }
  function part(values, fades) {
    return Object.fromEntries(Object.entries(values).filter(function (entry) { return (entry[0] === "autoAlpha" || entry[0] === "opacity") === fades; }));
  }
  JSON.parse(document.getElementById("motion").textContent).forEach(function (motion) {
    if (!calm) return play.apply(null, motion);
    // For someone who asked for less motion, things still fade, but nothing travels: it is already where it was going, and a camera stays where it is.
    if (typeof motion[5] !== "string") return;
    [false, true].forEach(function (fades) {
      var to = part(motion[2], fades);
      if (Object.keys(to).length) play(motion[0], part(motion[1], fades), to, motion[3], fades ? Math.min(motion[4], 0.2) : 0.001, "none");
    });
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

/** The film itself, for a document to put its styles in the head and the rest in the body. The stage goes inside the element with the id `explainer`. */
export function explainerStage(spec: CodeExplainerSpec, timing: ExplainerTiming, audio?: string): { css: string; duration: string; stage: string; scripts: string } {
  if (!timingMatches(spec, timing)) throw new Error("The timing was planned for a different script. Plan it again.");
  const track = new MotionTrack();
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
  const sound = audio ? `\n<audio id="narration" src="${escapeHtml(audio)}" ${clip(0, timing.total, 2)} data-volume="1"></audio>` : "";
  // Seeking backwards undoes the list from its end, so it has to be in the order things happen.
  const motions = [...track.motions].sort((left, right) => left.at - right.at).map(motionEntry);
  return {
    css: explainerCss(spec.theme ?? "paper"),
    duration: seconds(timing.total),
    stage: `${scenes.join("\n")}
<ol class="progress">${progress.join("")}</ol>
${captions.join("\n")}${sound}`,
    scripts: `<script type="application/json" id="motion">${JSON.stringify(motions).replace(/</g, "\\u003c")}</script>
<script>
${PLAYER}
</script>`,
  };
}

/** The spec must have passed `validateCodeExplainerSpec`, and the timing must have been planned for it. */
export function compileExplainer(spec: CodeExplainerSpec, timing: ExplainerTiming, options: CompileExplainerOptions = {}): string {
  const { css, duration, stage, scripts } = explainerStage(spec, timing, options.audio);
  return `<!doctype html>
<html lang="${spec.language ?? "en"}" data-captions="on"${options.motion === "reduced" ? ' data-motion="reduced"' : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${STAGE.width}, height=${STAGE.height}">
<title>${escapeHtml(spec.title)}</title>
<style>
${css}</style>
${options.gsap === undefined ? `<script data-gsap="inline">${GSAP_SOURCE}</script>` : `<script src="${escapeHtml(options.gsap)}"></script>`}
</head>
<body>
<main id="explainer" data-composition-id="${EXPLAINER_COMPOSITION}" data-start="0" data-duration="${duration}" data-width="${STAGE.width}" data-height="${STAGE.height}">
${stage}
</main>
${scripts}
</body>
</html>
`;
}

const seconds = (value: number): string => String(Math.round(value * 1000) / 1000);
