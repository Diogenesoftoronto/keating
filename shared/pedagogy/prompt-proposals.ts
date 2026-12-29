/**
 * Keyword diagnostics and proposed revisions of a teaching prompt, one rule for the CLI and the browser.
 * The score counts wording, so it can only compare drafts of one prompt. It never establishes learning or authorizes activation.
 */
import type { PromptObjectiveVector } from "./types.js";

export const PROMPT_OBJECTIVES = ["voice_divergence", "diagnosis", "verification", "retrieval", "transfer", "structure"] as const;
export type PromptObjective = typeof PROMPT_OBJECTIVES[number];
export const PROMPT_OBJECTIVE_WEIGHTS: Readonly<Record<PromptObjective, number>> = { voice_divergence: 14, diagnosis: 20, verification: 18, retrieval: 18, transfer: 16, structure: 14 };

export interface PromptDiagnostic {
  score: number;
  objectives: PromptObjectiveVector;
  feedback: string[];
}

interface ObjectiveWording {
  keywords: readonly string[];
  base: number;
  perKeyword: number;
  /** Advice while the wording scores below GAP. */
  advice: string;
  /** What a revision adds. */
  instruction: string;
}

const GAP = 0.7;

const WORDING: Readonly<Record<PromptObjective, ObjectiveWording>> = {
  voice_divergence: {
    keywords: ["own words", "own language", "personal context", "say it again"], base: 0.35, perKeyword: 0.18,
    advice: "Add an explicit requirement that the learner restate the idea in their own words.",
    instruction: "If the learner echoes your phrasing, stop and ask them to explain the idea again in their own words.",
  },
  diagnosis: {
    keywords: ["diagnostic", "prerequisite", "misconception", "assumption check"], base: 0.4, perKeyword: 0.16,
    advice: "Strengthen diagnosis of prerequisite gaps and misconceptions before teaching.",
    instruction: "Separate missing prerequisite, misconception, and partial intuition before choosing the next teaching move.",
  },
  verification: {
    keywords: ["verify", "verification", "source", "unverified", "check claim"], base: 0.2, perKeyword: 0.18,
    advice: "Include a step that distinguishes verified claims from claims that still need checking.",
    instruction: "Mark any factual claim that still needs verification instead of presenting it as settled.",
  },
  retrieval: {
    keywords: ["retrieval", "reconstruct", "without looking", "recall", "practice"], base: 0.35, perKeyword: 0.18,
    advice: "Add a retrieval checkpoint that requires reconstruction rather than agreement.",
    instruction: "Add one short retrieval checkpoint that the learner must answer without relying on your wording.",
  },
  transfer: {
    keywords: ["transfer", "bridge", "other domain", "practical consequence", "new setting"], base: 0.3, perKeyword: 0.18,
    advice: "Bridge the concept into a different domain or practical context before ending.",
    instruction: "Bridge the idea into a new domain, personal example, or practical consequence before ending.",
  },
  structure: {
    keywords: ["diagnose", "intuition", "formal", "misconception", "example", "retrieval", "reflection"], base: 0.45, perKeyword: 0.09,
    advice: "Make the lesson loop explicit so the workflow is easy to follow and evaluate.",
    instruction: "Keep one visible loop: diagnose, build intuition, state the formal core, repair a misconception, work an example, ask for retrieval, and end with reflection.",
  },
};

export function promptScore(objectives: PromptObjectiveVector): number {
  return PROMPT_OBJECTIVES.reduce((sum, objective) => sum + objectives[objective] * PROMPT_OBJECTIVE_WEIGHTS[objective], 0);
}

/** Deterministic fallback remains visibly separate from typed evidence. */
export function promptHeuristicBaseline(prompt: string): PromptDiagnostic {
  const body = prompt.toLowerCase();
  const objectives = Object.fromEntries(PROMPT_OBJECTIVES.map((objective) => {
    const { keywords, base, perKeyword } = WORDING[objective];
    return [objective, Math.min(1, base + keywords.filter((word) => body.includes(word)).length * perKeyword)];
  })) as unknown as PromptObjectiveVector;
  return { objectives, score: promptScore(objectives), feedback: [
    "Heuristic keyword baseline; this is not a model judgement or measured learning effectiveness.",
    ...PROMPT_OBJECTIVES.filter((objective) => objectives[objective] < GAP).map((objective) => WORDING[objective].advice),
  ] };
}

/**
 * Up to `rounds` revisions of one prompt, each keeping its text and adding more of the instructions it lacks, the
 * weakest objectives first; the last adds them all. A prompt that lacks none is returned as it is.
 */
export function promptRevisions(prompt: string, objectives: PromptObjectiveVector, rounds: number): string[] {
  const missing = PROMPT_OBJECTIVES.filter((objective) => !prompt.includes(WORDING[objective].instruction))
    .sort((left, right) => objectives[left] - objectives[right])
    .map((objective) => `- ${WORDING[objective].instruction}`);
  const count = Math.min(rounds, missing.length);
  if (count < 1) return [prompt];
  return Array.from({ length: count }, (_, index) =>
    `${prompt.trimEnd()}\n\n${missing.slice(0, Math.ceil(((index + 1) * missing.length) / count)).join("\n")}\n`);
}

function pairwisePreference(left: Pick<PromptDiagnostic, "score" | "objectives">, right: Pick<PromptDiagnostic, "score" | "objectives">): number {
  const won = PROMPT_OBJECTIVES.reduce((sum, objective) => sum + Math.sign(left.objectives[objective] - right.objectives[objective]), 0);
  return won + (left.score - right.score) / 25;
}

/** PROSPER-style winner: objectives won minus objectives lost against every other candidate, plus the score gaps. The first of equals wins. */
export function preferredPrompt<T extends { preferenceScore: number }>(
  candidates: readonly T[], diagnosticOf: (candidate: T) => Pick<PromptDiagnostic, "score" | "objectives">,
): T {
  for (const candidate of candidates) {
    candidate.preferenceScore = candidates.reduce((sum, opponent) =>
      candidate === opponent ? sum : sum + pairwisePreference(diagnosticOf(candidate), diagnosticOf(opponent)), 0);
  }
  return candidates.reduce((best, candidate) => candidate.preferenceScore > best.preferenceScore ? candidate : best);
}

/** The winner counts as accepted only when it scored above the prompt it revises. */
export function decidePromptWinner<T extends { preferenceScore: number; accepted: boolean }>(
  candidates: readonly T[], baselineScore: number, diagnosticOf: (candidate: T) => Pick<PromptDiagnostic, "score" | "objectives">,
): T {
  const best = preferredPrompt(candidates, diagnosticOf);
  for (const candidate of candidates) candidate.accepted = candidate === best && diagnosticOf(candidate).score > baselineScore;
  return best;
}
