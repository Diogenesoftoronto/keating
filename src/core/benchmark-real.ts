export {
  MIN_REAL_OUTCOMES,
  blendRealSyntheticScore,
  classifyDominantSignal,
  computeRealOutcomeScore,
  feedbackToOutcomeScore,
  hasEnoughRealData,
  recordedBenchmarkScore,
  simulateDeterministicTeaching,
} from "../../shared/pedagogy/benchmark-real.js";

export type {
  OutcomeSignal,
  ScoreableLearnerOutcome,
} from "../../shared/pedagogy/benchmark-real.js";
