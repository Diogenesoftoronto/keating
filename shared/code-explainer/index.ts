/**
 * Code explainers: narrated, scrubbable walkthroughs of code, compiled from
 * plain data. Pure TypeScript with no Node or browser dependency, so the CLI and
 * the web app build the same document. The full guide is `docs/code-explainers.md`.
 */
export { explainerCaptions, explainerVtt, type ExplainerCaption } from "./captions.js";
export { compileExplainer, EXPLAINER_CAPTIONS_MESSAGE, EXPLAINER_COMPOSITION, type CompileExplainerOptions } from "./compile.js";
export { estimateNarration, planSteps, planTiming, timingMatches, TIMING_DEFAULTS, type ExplainerSceneTiming, type ExplainerTimedWord, type ExplainerTiming, type MeasuredNarration, type TimingOptions } from "./timing.js";
export { speakable } from "./speech.js";
