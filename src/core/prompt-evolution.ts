import { readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { decidePromptWinner, preferredPrompt, promptHeuristicBaseline, promptRevisions, promptScore } from "../../shared/pedagogy/prompt-proposals.js";
import type { PromptObjectiveVector } from "../../shared/pedagogy/types.js";
import { loadEnv } from "./env.js";
import { promptEvolutionArchivePath, promptEvolutionDir } from "./paths.js";
import { piComplete, piCompleteJson } from "./pi-agent.js";
import { saveJsonState } from "./state-file.js";

loadEnv();

let piAvailabilityCache: boolean | null = null;

function promptNameFromPath(promptPath: string): string {
  const fileName = promptPath.split(/[\\/]/).pop() ?? promptPath;
  return fileName.replace(/\.md$/, "");
}

export type { PromptObjectiveVector } from "../../shared/pedagogy/types.js";

export interface PromptEvaluation {
  promptPath: string;
  promptName: string;
  score: number;
  objectives: PromptObjectiveVector;
  feedback: string[];
}

export interface PromptEvolutionCandidate {
  iteration: number;
  label: string;
  prompt: string;
  evaluation: PromptEvaluation;
  parentLabel: string;
  accepted: boolean;
  preferenceScore: number;
}

interface PromptEvolutionArchive {
  winners: Array<{
    promptName: string;
    label: string;
    score: number;
    baselineScore?: number;
    accepted?: boolean;
    objectives: PromptObjectiveVector;
    updatedAt: string;
  }>;
}

export interface PromptEvolutionRun {
  promptPath: string;
  /** The prompt the revisions start from: the evolved copy of an earlier run when there is one, else the source. */
  basePath: string;
  promptName: string;
  baselinePrompt: string;
  baseline: PromptEvaluation;
  best: PromptEvolutionCandidate;
  exploredCandidates: PromptEvolutionCandidate[];
  acceptedCandidates: PromptEvolutionCandidate[];
}

function parsePromptBody(raw: string): string {
  if (!raw.startsWith("---")) return raw.trim();
  const parts = raw.split("\n---\n");
  if (parts.length < 2) return raw.trim();
  return parts.slice(1).join("\n---\n").trim();
}

function parseFrontMatter(raw: string): string {
  if (!raw.startsWith("---")) return "";
  const parts = raw.split("\n---\n");
  if (parts.length < 2) return "";
  return `${parts[0]}\n---`.trim();
}

function heuristicPromptEvaluation(promptPath: string, prompt: string): PromptEvaluation {
  return { promptPath, promptName: promptNameFromPath(promptPath), ...promptHeuristicBaseline(parsePromptBody(prompt)) };
}

/** Without a model, each round adds more of the instructions the prompt lacks. */
function heuristicCandidatePrompt(basePrompt: string, evaluation: PromptEvaluation, iteration: number, iterations: number): string {
  const revisions = promptRevisions(basePrompt, evaluation.objectives, iterations);
  return revisions[Math.min(iteration, revisions.length) - 1]!;
}

export async function evaluatePromptContent(cwd: string, promptPath: string, prompt: string): Promise<PromptEvaluation> {
  const body = parsePromptBody(prompt);

  const evalPrompt = `Evaluate the following teaching prompt template based on Keating's hyperteacher philosophy.
Keating philosophy:
- AI must not be a surrogate for thought.
- Measuring success by the learner's independent articulation (finding their "voice").
- Rejecting "surface agreement" (rote echoes or simple "yes/no" answers).
- The "diagnose -> intuition -> formal core -> misconception repair -> example -> retrieval -> reflection" loop.

Evaluate these objectives on a scale of 0 to 1 (floating point):
1. voice_divergence: How well does the prompt force the learner to use their own language? Penalize prompts that allow the learner to echo the AI's explanation.
2. diagnosis: Checking prerequisites and misconceptions before teaching.
3. verification: Refusing to teach unverified claims as settled truth.
4. retrieval: Using reconstruction and practice instead of passive agreement.
5. transfer: Bridging the concept to other domains or practical consequences.
6. structure: Having an explicit, logical teaching workflow.

Provide the evaluation in JSON format:
{
  "objectives": {
    "voice_divergence": number,
    "diagnosis": number,
    "verification": number,
    "retrieval": number,
    "transfer": number,
    "structure": number
  },
  "feedback": string[]
}

Prompt Content:
"""
${body}
"""
`;

  if (piAvailabilityCache === false) {
    return heuristicPromptEvaluation(promptPath, prompt);
  }

  let data: {
    objectives: PromptObjectiveVector;
    feedback: string[];
  };
  try {
    data = await piCompleteJson<{
      objectives: PromptObjectiveVector;
      feedback: string[];
    }>(cwd, evalPrompt, { thinking: "low" });
    piAvailabilityCache = true;
  } catch {
    piAvailabilityCache = false;
    return heuristicPromptEvaluation(promptPath, prompt);
  }

  // Guard against missing objectives in response
  if (!data?.objectives) {
    return heuristicPromptEvaluation(promptPath, prompt);
  }

  return {
    promptPath,
    promptName: promptNameFromPath(promptPath),
    score: promptScore(data.objectives),
    objectives: data.objectives,
    feedback: data.feedback
  };
}

async function generateCandidatePrompt(
  cwd: string,
  basePrompt: string,
  evaluation: PromptEvaluation,
  iteration: number,
  iterations: number
): Promise<string> {
  const frontMatter = parseFrontMatter(basePrompt);
  const body = parsePromptBody(basePrompt);

  const generationPrompt = `You are Keating's prompt-learning agent. Your goal is to evolve a teaching prompt template so that it prevents "surface agreement" and forces the learner to find their own voice.

Original Prompt:
"""
${body}
"""

Feedback:
${evaluation.feedback.map(f => `- ${f}`).join("\n")}

Mandate:
1. PUSH FOR DIVERGENCE: Add instructions that force the learner to re-explain the concept using their own analogies or personal context.
2. REJECT ECHOES: Instruct the teacher to identify if the learner is just repeating words from the previous explanation and, if so, ask them to "say it again, but as if you're explaining it to someone else entirely."
3. ADDRESS FEEDBACK: Address the specific gaps in diagnosis, verification, and structure.

Evolved Prompt Body (no code blocks, no frontmatter):`;

  if (piAvailabilityCache === false) {
    return heuristicCandidatePrompt(basePrompt, evaluation, iteration, iterations);
  }

  let evolvedBody: string;
  try {
    evolvedBody = await piComplete(cwd, generationPrompt, { thinking: "medium" });
    piAvailabilityCache = true;
  } catch {
    piAvailabilityCache = false;
    return heuristicCandidatePrompt(basePrompt, evaluation, iteration, iterations);
  }
  return frontMatter ? `${frontMatter}\n${evolvedBody}\n` : `${evolvedBody}\n`;
}

export function prosperStyleWinner(candidates: PromptEvolutionCandidate[]): PromptEvolutionCandidate {
  return preferredPrompt(candidates, (candidate) => candidate.evaluation);
}

function parseArchive(saved: unknown): PromptEvolutionArchive {
  const archive = saved as PromptEvolutionArchive | null;
  if (!Array.isArray(archive?.winners)) throw new Error("Saved prompt winners must be a list.");
  return archive;
}

async function loadArchive(archivePath: string): Promise<PromptEvolutionArchive> {
  try {
    return parseArchive(JSON.parse(await readFile(archivePath, "utf8")));
  } catch {
    return { winners: [] };
  }
}

export interface PromptEvaluator {
  (cwd: string, promptPath: string, prompt: string): Promise<PromptEvaluation>;
}

export interface PromptGenerator {
  (cwd: string, basePrompt: string, evaluation: PromptEvaluation, iteration: number, iterations: number): Promise<string>;
}

export async function evolvePrompt(
  cwd: string,
  promptName = "learn",
  iterations = 4,
  evaluator: PromptEvaluator = evaluatePromptContent,
  generator: PromptGenerator = generateCandidatePrompt
): Promise<PromptEvolutionRun> {
  const promptPath = join(cwd, "pi", "prompts", `${promptName}.md`);
  const evolvedPromptPath = join(promptEvolutionDir(cwd), `${promptName}.evolved.md`);
  const evolved = await readFile(evolvedPromptPath, "utf8").catch(() => null);
  const prompt = evolved ?? await readFile(promptPath, "utf8");
  const baseline = await evaluator(cwd, promptPath, prompt);
  const candidates: PromptEvolutionCandidate[] = [];

  for (let iteration = 1; iteration <= iterations; iteration += 1) {
    const candidatePrompt = await generator(cwd, prompt, baseline, iteration, iterations);
    const evaluation = await evaluator(cwd, promptPath, candidatePrompt);
    candidates.push({
      iteration,
      label: `${promptName}-candidate-${iteration}`,
      prompt: candidatePrompt,
      evaluation,
      parentLabel: promptName,
      accepted: false,
      preferenceScore: 0
    });
  }

  const best = decidePromptWinner(candidates, baseline.score, (candidate) => candidate.evaluation);

  const archivePath = promptEvolutionArchivePath(cwd);
  const archive = await loadArchive(archivePath);
  archive.winners.push({
    promptName,
    label: best.label,
    score: best.evaluation.score,
    baselineScore: baseline.score,
    accepted: best.accepted,
    objectives: best.evaluation.objectives,
    updatedAt: new Date().toISOString()
  });
  await saveJsonState(archivePath, archive, parseArchive);

  return {
    promptPath,
    basePath: evolved === null ? promptPath : evolvedPromptPath,
    promptName,
    baselinePrompt: prompt,
    baseline,
    best,
    exploredCandidates: candidates,
    acceptedCandidates: candidates.filter((candidate) => candidate.accepted)
  };
}

export interface PromptEvolutionArtifact {
  reportPath: string;
  evolvedPromptPath: string;
  baselineScore: number;
  bestScore: number;
  promptPath: string;
  accepted: boolean;
}

/** What to tell the person who asked. The source prompt never changes, whatever the scores say. */
export function promptEvolutionSummary(cwd: string, promptName: string, result: PromptEvolutionArtifact): string {
  const scores = `${result.bestScore.toFixed(2)} against ${result.baselineScore.toFixed(2)}`;
  return result.accepted
    ? `Prompt ${promptName}: a revision scored ${scores} and is saved in ${relative(cwd, result.evolvedPromptPath)}. The source prompt is unchanged.`
    : `Prompt ${promptName}: no revision scored higher (best ${scores}). The prompt is unchanged.`;
}

export async function writePromptEvolutionArtifacts(
  cwd: string,
  promptName = "learn",
  options: {
    iterations?: number;
    evaluator?: PromptEvaluator;
    generator?: PromptGenerator;
  } = {}
): Promise<PromptEvolutionArtifact> {
  const run = await evolvePrompt(
    cwd,
    promptName,
    options.iterations ?? 4,
    options.evaluator ?? evaluatePromptContent,
    options.generator ?? generateCandidatePrompt
  );
  const reportPath = join(promptEvolutionDir(cwd), `${promptName}.md`);
  const evolvedPromptPath = join(promptEvolutionDir(cwd), `${promptName}.evolved.md`);
  const acceptedPrompt = run.acceptedCandidates[0]?.prompt;
  await writeFile(reportPath, promptEvolutionToMarkdown(run), "utf8");
  await writeFile(evolvedPromptPath, acceptedPrompt ?? run.baselinePrompt, "utf8");
  return {
    reportPath,
    evolvedPromptPath,
    baselineScore: run.baseline.score,
    bestScore: run.best.evaluation.score,
    promptPath: run.promptPath,
    accepted: acceptedPrompt !== undefined
  };
}

export function promptEvolutionToMarkdown(run: PromptEvolutionRun): string {
  const objectiveList = (objectives: PromptObjectiveVector): string[] => [
    `voice_divergence=${objectives.voice_divergence.toFixed(2)}`,
    `diagnosis=${objectives.diagnosis.toFixed(2)}`,
    `verification=${objectives.verification.toFixed(2)}`,
    `retrieval=${objectives.retrieval.toFixed(2)}`,
    `transfer=${objectives.transfer.toFixed(2)}`,
    `structure=${objectives.structure.toFixed(2)}`
  ];

  const lines = [
    `# Prompt Evolution Report: ${run.promptName}`,
    "",
    `- Source prompt: ${run.promptPath}`,
    `- Started from: ${run.basePath}`,
    `- Baseline score: ${run.baseline.score.toFixed(2)}`,
    `- Best candidate: ${run.best.label}`,
    `- Best candidate score: ${run.best.evaluation.score.toFixed(2)}`,
    `- PROSPER-style preference score: ${run.best.preferenceScore.toFixed(2)}`,
    `- Accepted: ${run.acceptedCandidates.length > 0 ? "yes" : "no"}`,
    ...(run.acceptedCandidates.length === 0
      ? ["- Applied prompt: unchanged because no candidate scored above the baseline."]
      : [`- Applied prompt: ${run.acceptedCandidates[0].label}`]),
    "",
    "## Baseline Feedback",
    ""
  ];

  if (run.baseline.feedback.length === 0) {
    lines.push("- No major prompt-learning gaps detected.");
  } else {
    for (const item of run.baseline.feedback) {
      lines.push(`- ${item}`);
    }
  }

  lines.push("");
  lines.push("## Candidate Comparison");
  lines.push("");
  for (const candidate of run.exploredCandidates) {
    lines.push(`### ${candidate.label}`);
    lines.push(`- score: ${candidate.evaluation.score.toFixed(2)}`);
    lines.push(`- preference: ${candidate.preferenceScore.toFixed(2)}`);
    lines.push(`- accepted: ${candidate.accepted ? "yes" : "no"}`);
    lines.push(`- objectives: ${objectiveList(candidate.evaluation.objectives).join(", ")}`);
    lines.push("");
  }

  const appliedPrompt = run.acceptedCandidates[0]?.prompt;
  lines.push(appliedPrompt ? "## Applied Prompt" : "## Best Candidate Prompt (Not Applied)");
  lines.push("```md");
  lines.push((appliedPrompt ?? run.best.prompt).trimEnd());
  lines.push("```");
  lines.push("");
  return `${lines.join("\n")}\n`;
}

import { learnPrompt, LearnPromptOptions } from "./ax-prompt-learner.js";

export async function evolveWithGEPA(
  cwd: string,
  promptName: string = "learn",
  options?: LearnPromptOptions
) {
  return learnPrompt(cwd, promptName, options);
}

export const evolveWithACE = evolveWithGEPA;
