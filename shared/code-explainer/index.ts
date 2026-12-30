/**
 * Code explainers: narrated, scrubbable walkthroughs of code, compiled from
 * plain data. Pure TypeScript with no Node or browser dependency, so the CLI and
 * the web app build the same document. The full guide is `docs/code-explainers.md`.
 */
export { GSAP_SOURCE } from "./assets.js";
export { explainerCaptions, explainerVtt, type ExplainerCaption } from "./captions.js";
export { chapterAt, explainerChapters, type ExplainerChapter } from "./chapters.js";
export { changeOutline, tourOutline, type ChangeOutlineOptions, type OutlineWithFiles, type TourOutlineOptions } from "./codebase.js";
export { compileExplainer, EXPLAINER_CAPTIONS_MESSAGE, EXPLAINER_COMPOSITION, type CompileExplainerOptions } from "./compile.js";
export { readExplainerInput, type ExplainerInput } from "./input.js";
export { writeNarration, type CompleteNarration, type NarrationRequest, type WriteNarrationOptions, type WrittenNarration } from "./narration.js";
export { outlineToSpec, type OutlineToSpecOptions } from "./outline.js";
export { explainerPage, type ExplainerPageOptions } from "./page.js";
export { templateNarration } from "./script.js";
export { openingSheets, SHEET, type CodeSheet } from "./sheets.js";
export { speakable, spokenTimes } from "./speech.js";
export {
  estimateNarration, planSteps, planTiming, sentenceAt, timingMatches, TIMING_DEFAULTS,
  type ExplainerSceneTiming, type ExplainerTimedWord, type ExplainerTiming, type MeasuredNarration, type SpokenSentence, type TimingOptions,
} from "./timing.js";
