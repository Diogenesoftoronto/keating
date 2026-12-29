/**
 * The film as a page of its own, with controls, chapters and a transcript. It is
 * one file that plays from disk: no server, no connection, nothing to install.
 */
import type { CodeExplainerSpec } from "../../packages/learner-contracts/src/code-explainer.js";
import { GSAP_SOURCE } from "./assets.js";
import { explainerChapters, type ExplainerChapter } from "./chapters.js";
import { EXPLAINER_COMPOSITION, explainerStage } from "./compile.js";
import { escapeHtml } from "./text.js";
import { STAGE } from "./theme.js";
import type { ExplainerTiming } from "./timing.js";

export interface ExplainerPageOptions {
  /** Address of the recorded narration, relative to the page. It has to be as long as the film. */
  audio?: string;
}

/** Height kept free under the picture, so its controls are on screen with it. */
const CONTROLS = "5.25rem";
/** Width in pixels below which a caption inside the picture is too small to read. It then moves under it. */
const READABLE = 660;

const CSS = `
body{color:var(--ink);font:1rem/1.5 "JetBrains Mono",ui-monospace,Menlo,monospace}
#pg-frame{position:relative;width:min(100%,calc((100dvh - ${CONTROLS}) * ${STAGE.width} / ${STAGE.height}));aspect-ratio:${STAGE.width}/${STAGE.height};margin:0 auto;overflow:hidden;cursor:pointer}
#pg-frame>#explainer{position:absolute;transform-origin:0 0}
#pg-caption{min-height:3lh;padding:.75rem 1rem 0;text-align:center;text-wrap:balance}
#pg-caption:not([data-shown]){display:none}
#pg-controls{display:flex;flex-wrap:wrap;align-items:center;gap:.75rem;min-height:${CONTROLS};max-width:${STAGE.width}px;margin:0 auto;padding:.75rem 1rem}
#pg-controls button{min-height:2.75rem;padding:0 .9rem;border:2px solid var(--soft);border-radius:4px;background:none;color:inherit;font:inherit;font-weight:700;cursor:pointer}
#pg-controls #pg-play{width:6rem;border-color:var(--ink);background:var(--ink);color:var(--paper)}
#pg-controls [aria-pressed=true]{border-color:var(--accent-dim);border-bottom-width:5px;background:var(--wash)}
#pg-seek{flex:1 1 12rem;min-width:0;height:2.75rem;accent-color:var(--accent-dim);cursor:pointer}
#pg-clock{font-variant-numeric:tabular-nums;white-space:nowrap}
#pg-notice:not(:empty){flex-basis:100%;padding-left:.75rem;border-left:3px solid var(--changed)}
#pg-chapters{max-width:48rem;margin:1.5rem auto 4rem;padding:0 1rem}
#pg-chapters h2{margin-bottom:.75rem;font-size:1.0625rem}
#pg-chapters li{padding:.75rem 1rem;border-left:4px solid transparent}
#pg-chapters li[aria-current]{border-color:var(--accent-dim);background:var(--wash)}
#pg-chapters button{display:grid;grid-template-columns:3.5rem 1fr;width:100%;align-items:baseline;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
#pg-chapters button:hover b{text-decoration:underline;text-underline-offset:.2em}
#pg-chapters button small{grid-column:2;color:var(--soft);font-size:.875rem;overflow-wrap:anywhere}
#pg-chapters time{color:var(--soft);font-variant-numeric:tabular-nums}
#pg-chapters p{margin:.25rem 0 0 3.5rem;font-family:system-ui,sans-serif;font-size:1.0625rem;line-height:1.6;overflow-wrap:anywhere}
#pg-chapters p code{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:.9em}
:is(#pg-controls,#pg-chapters) :focus-visible{outline:3px solid var(--accent-dim);outline-offset:3px}
@media (pointer:coarse){#pg-chapters button{min-height:2.75rem;align-content:center}}
@media (max-width:${READABLE}px){#pg-chapters button{grid-template-columns:3rem 1fr}#pg-chapters p{margin-left:0}}
`;

/** Runs before the film is built, so a viewer who asked for less motion never sees any. */
const CALM = `if (matchMedia("(prefers-reduced-motion: reduce)").matches) document.documentElement.setAttribute("data-motion", "reduced");`;

const PLAYER = `(function () {
  "use strict";
  var film = window.__timelines["${EXPLAINER_COMPOSITION}"], root = document.documentElement;
  var by = function (id) { return document.getElementById(id); };
  var stage = by("explainer"), frame = by("pg-frame"), seek = by("pg-seek"), clock = by("pg-clock"), button = by("pg-play"), under = by("pg-caption");
  var chapters = Array.from(document.querySelectorAll("#pg-chapters button"));
  var starts = chapters.map(function (chapter) { return Number(chapter.dataset.at); });
  var captions = Array.from(document.querySelectorAll(".cap")).map(function (caption) {
    var start = Number(caption.dataset.start);
    return { start: start, end: start + Number(caption.dataset.duration), text: Array.from(caption.querySelectorAll("span"), function (line) { return line.textContent; }).join(" ") };
  });
  var total = Number(stage.dataset.duration), sound = by("narration");
  var at = 0, playing = false, before = 0, shown = true, narrow = false, told = "";

  function time(seconds) { return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0"); }
  function current() { var later = starts.findIndex(function (start) { return start > at; }); return Math.max(0, (later < 0 ? starts.length : later) - 1); }
  function voiced() { return sound && !(at >= sound.duration - 0.05); }
  function draw() {
    film.time(at);
    seek.value = String(at);
    var index = current(), said = time(at);
    var line = narrow && shown && captions.find(function (caption) { return at >= caption.start && at < caption.end; });
    under.textContent = line ? line.text : "";
    if (said + index === told) return;
    told = said + index;
    clock.textContent = said + " / " + time(total);
    seek.setAttribute("aria-valuetext", said + " of " + time(total) + ", " + chapters[index].querySelector("b").textContent);
    chapters.forEach(function (chapter, position) {
      if (position === index) chapter.closest("li").setAttribute("aria-current", "step");
      else chapter.closest("li").removeAttribute("aria-current");
    });
  }
  function speak() {
    if (!voiced()) return;
    sound.currentTime = at;
    sound.play().catch(function (error) { if (error.name !== "AbortError") silence(); });
  }
  function silence() {
    if (!sound) return;
    sound = null;
    by("pg-sound").hidden = true;
    by("pg-notice").textContent = "The narration could not be played. The captions have all of its words.";
  }
  // The sound leads and the picture follows, because only the picture can move without being heard.
  function tick(now) {
    if (!playing) return;
    if (!voiced()) at = Math.min(total, at + Math.min(0.25, (now - before) / 1000));
    else if (!sound.paused && sound.readyState > 2) at = sound.currentTime;
    before = now;
    draw();
    if (at >= total - 0.05) pause(); else requestAnimationFrame(tick);
  }
  function label() { button.textContent = playing ? "Pause" : "Play"; }
  function play() {
    if (playing) return;
    if (at >= total - 0.05) at = 0;
    playing = true;
    before = performance.now();
    label();
    speak();
    requestAnimationFrame(tick);
  }
  function pause() {
    playing = false;
    label();
    if (sound) sound.pause();
  }
  function go(seconds) {
    at = Math.max(0, Math.min(total, seconds));
    if (sound) { sound.currentTime = at; if (playing) speak(); }
    draw();
  }
  function toggle() { if (playing) pause(); else play(); }
  function show() {
    root.setAttribute("data-captions", shown && !narrow ? "on" : "off");
    by("pg-captions").setAttribute("aria-pressed", String(shown));
    under.toggleAttribute("data-shown", shown && narrow);
    draw();
  }
  function captionsOnOff() { shown = !shown; show(); }
  function soundOnOff() {
    if (!sound) return;
    sound.muted = !sound.muted;
    by("pg-sound").setAttribute("aria-pressed", String(!sound.muted));
  }

  var keys = {
    k: toggle, c: captionsOnOff, m: soundOnOff,
    ArrowLeft: function () { go(at - 5); }, ArrowRight: function () { go(at + 5); }, j: function () { go(at - 10); }, l: function () { go(at + 10); },
    n: function () { go(starts[Math.min(starts.length - 1, current() + 1)]); }, p: function () { go(at - starts[current()] > 3 ? starts[current()] : starts[Math.max(0, current() - 1)]); }
  };
  document.addEventListener("keydown", function (event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    var act = keys[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!act) return;
    event.preventDefault();
    act();
  });
  button.addEventListener("click", toggle);
  frame.addEventListener("click", toggle);
  seek.addEventListener("input", function () { go(Number(seek.value)); });
  by("pg-captions").addEventListener("click", captionsOnOff);
  chapters.forEach(function (chapter, index) { chapter.addEventListener("click", function () { go(starts[index]); play(); }); });
  if (sound) {
    by("pg-sound").addEventListener("click", soundOnOff);
    sound.addEventListener("error", silence);
    // A media key or a phone call can stop the sound, and start it again.
    sound.addEventListener("pause", function () { if (playing && voiced() && sound.paused) pause(); });
    sound.addEventListener("play", function () { if (!playing && !sound.paused) play(); });
    if (sound.error) silence();
  }
  new ResizeObserver(function () {
    stage.style.transform = "scale(" + frame.clientWidth / ${STAGE.width} + ")";
    narrow = frame.clientWidth < ${READABLE};
    show();
  }).observe(frame);
  root.setAttribute("data-hosted", "");
  draw();
})();`;

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
const prose = (text: string): string => escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");

function chapterItem({ title, narration, start, path, startLine, endLine, revision }: ExplainerChapter): string {
  const place = path ? `<small>${escapeHtml(path)}, ${startLine === endLine ? `line ${startLine}` : `lines ${startLine} to ${endLine}`}${revision ? ", before the change" : ""}</small>` : "";
  return `<li><button type="button" data-at="${start}"><time>${clock(start)}</time><b>${prose(title)}</b>${place}</button><p>${prose(narration)}</p></li>`;
}

/** The spec must have passed `validateCodeExplainerSpec`, and the timing must have been planned for it. */
export function explainerPage(spec: CodeExplainerSpec, timing: ExplainerTiming, options: ExplainerPageOptions = {}): string {
  const { css, duration, stage, scripts } = explainerStage(spec, timing, options.audio);
  const chapters = explainerChapters(spec, timing);
  return `<!doctype html>
<html lang="${spec.language ?? "en"}" data-captions="on">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${escapeHtml(spec.title)}</title>
<style>
${css}:root{color-scheme:${spec.theme === "terminal" ? "dark" : "light"}}${CSS}</style>
<script>${CALM}</script>
<script data-gsap="inline">${GSAP_SOURCE}</script>
</head>
<body>
<div id="pg-frame">
<main id="explainer" data-duration="${duration}">
${stage}
</main>
</div>
<p id="pg-caption"></p>
<div id="pg-controls" role="group" aria-label="Playback" lang="en">
<button type="button" id="pg-play" aria-keyshortcuts="k" title="Key: K">Play</button>
<input type="range" id="pg-seek" aria-label="Position in the film" min="0" max="${timing.total}" step="any" value="0">
<span id="pg-clock">0:00 / ${clock(timing.total)}</span>
<button type="button" id="pg-captions" aria-keyshortcuts="c" title="Key: C" aria-pressed="true">Captions</button>
${options.audio ? '<button type="button" id="pg-sound" aria-keyshortcuts="m" title="Key: M" aria-pressed="true">Narration</button>\n' : ""}<p id="pg-notice" role="status"></p>
</div>
<section id="pg-chapters" aria-labelledby="pg-heading">
<h2 id="pg-heading" lang="en">Chapters and transcript</h2>
<ol>
${chapters.map(chapterItem).join("\n")}
</ol>
</section>
${scripts}
<script>
${PLAYER}
</script>
</body>
</html>
`;
}
