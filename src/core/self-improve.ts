import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { recordedBenchmarkScore } from "./benchmark-real.js";
import { runBenchmarkSuite } from "./benchmark.js";
import { loadLearnerState } from "./learner-state.js";
import { currentPolicyPath, improvementsDir, learnerStatePath, stateDir } from "./paths.js";
import { loadPolicy } from "./policy.js";
import { replaceFile, saveJsonState, withLock } from "./state-file.js";
import type { BenchmarkResult } from "./types.js";
import { mean } from "./util.js";

// The only files a proposal may ask to change: what a lesson is made of, never the benchmark that points at it.
const TOPICS = "src/core/topics.ts";
const LESSON_PLAN = "src/core/lesson-plan.ts";

export interface ImprovementTarget {
  file: string;
  region: string;
  weakness: string;
  metric: string;
  currentValue: number;
  rationale: string;
}

export interface ImprovementProposal {
  id: string;
  timestamp: string;
  targets: ImprovementTarget[];
  hypothesis: string;
  instructions: string;
  /** What the recorded learner evidence scored when this was written. */
  baselineScore: number | null;
  status: "pending" | "accepted" | "rejected";
}

/** A target file as it was when its proposal was written, kept under `snapshots/<proposal>/`. */
export interface CodeSnapshot {
  relativePath: string;
  snapshotAt: string;
  /** The copy itself, which earlier versions kept in the archive. */
  content?: string;
}

export interface ImprovementAttempt {
  proposal: ImprovementProposal;
  snapshots: CodeSnapshot[];
  completedAt: string | null;
}

export interface ImprovementArchive {
  attempts: ImprovementAttempt[];
}

export interface ImprovementArtifact {
  proposalPath: string;
  proposal: ImprovementProposal;
  /** The files the proposal asks to change, each once. */
  files: string[];
}

// ---------------------------------------------------------------------------
// Archive: every proposal and what was decided about it
// ---------------------------------------------------------------------------

export function improvementArchivePath(cwd: string): string {
  return join(stateDir(cwd), "improvement-archive.json");
}

function snapshotPath(cwd: string, proposalId: string, relativePath: string): string {
  return join(stateDir(cwd), "snapshots", proposalId, relativePath.replace(/\//g, "__"));
}

function parseImprovementArchive(saved: unknown): ImprovementArchive {
  const attempts = (saved as Partial<ImprovementArchive> | null)?.attempts;
  if (!Array.isArray(attempts) || !attempts.every((attempt) => typeof attempt?.proposal?.id === "string")) {
    throw new Error("Saved improvement proposals must be a list.");
  }
  return saved as ImprovementArchive;
}

export async function loadImprovementArchive(cwd: string): Promise<ImprovementArchive> {
  try { return parseImprovementArchive(JSON.parse(await readFile(improvementArchivePath(cwd), "utf8"))); }
  catch { return { attempts: [] }; }
}

async function updateImprovementArchive<T>(cwd: string, change: (archive: ImprovementArchive) => T | Promise<T>): Promise<T> {
  const path = improvementArchivePath(cwd);
  return withLock(`${path}.lock`, "Improvement proposals are being saved elsewhere. Try again in a moment.", async () => {
    const archive = await loadImprovementArchive(cwd);
    const result = await change(archive);
    await saveJsonState(path, archive, parseImprovementArchive);
    return result;
  }, 5_000);
}

/** Earlier versions called some rejected proposals "rolled-back". */
function decision({ proposal }: ImprovementAttempt): ImprovementProposal["status"] {
  return proposal.status === "pending" || proposal.status === "accepted" ? proposal.status : "rejected";
}

// ---------------------------------------------------------------------------
// Diagnosis: where the recorded learner evidence is weakest
// ---------------------------------------------------------------------------

/** Weak spots, the furthest past its limit first. What nobody measured, such as transfer, is unknown and never called weak. */
function diagnoseFromBenchmark(result: BenchmarkResult): ImprovementTarget[] {
  const found: Array<ImprovementTarget & { severity: number }> = [];
  const measured = (metric: "confusion" | "engagement"): number[] =>
    result.topicBenchmarks.flatMap((entry) => entry.evidence?.metrics[metric].value ?? []);

  const weakest = result.topicBenchmarks.filter((entry) => entry.evidence?.score.value != null)
    .sort((left, right) => left.meanScore - right.meanScore)[0];
  if (weakest && weakest.meanScore < 55) {
    found.push({
      severity: (55 - weakest.meanScore) / 55,
      file: TOPICS,
      region: `Topic definition for "${weakest.topic.slug}"`,
      weakness: `topic:${weakest.topic.slug}`,
      metric: "meanScore",
      currentValue: weakest.meanScore,
      rationale: `"${weakest.topic.title}" has the lowest recorded score, ${weakest.meanScore.toFixed(1)} (target > 55). It may need richer intuition, better misconceptions, or more targeted exercises.`
    });
  }

  const confusion = mean(measured("confusion"));
  if (confusion > 0.3) {
    found.push({
      severity: (confusion - 0.3) / 0.7,
      file: LESSON_PLAN,
      region: "Intuition and Formal Core phases",
      weakness: "confusion",
      metric: "meanConfusion",
      currentValue: confusion,
      rationale: `Learners reacted with confusion ${(confusion * 100).toFixed(0)}% of the time (target < 30%). These phases may introduce too much at once.`
    });
  }

  const engagement = measured("engagement");
  if (engagement.length > 0 && mean(engagement) < 0.45) {
    found.push({
      severity: (0.45 - mean(engagement)) / 0.45,
      file: LESSON_PLAN,
      region: "Orientation and Guided Practice phases",
      weakness: "engagement",
      metric: "meanEngagement",
      currentValue: mean(engagement),
      rationale: `Learner reactions average ${mean(engagement).toFixed(2)} (target > 0.45). These phases may need more to respond to: questions, choices, or a diagram.`
    });
  }

  return found.sort((left, right) => right.severity - left.severity).map(({ severity: _severity, ...target }) => target);
}

// ---------------------------------------------------------------------------
// Proposal
// ---------------------------------------------------------------------------

let proposalCounter = 0;

function generateProposalId(): string {
  proposalCounter += 1;
  return `improve-${Date.now().toString(36)}-${proposalCounter}`;
}

function scoreText(score: number | null): string {
  return score === null ? "unknown" : score.toFixed(2);
}

export async function generateImprovementProposal(cwd: string): Promise<ImprovementProposal> {
  const policy = await loadPolicy(currentPolicyPath(cwd));
  const learnerState = await loadLearnerState(learnerStatePath(cwd));
  const benchmark = await runBenchmarkSuite(cwd, policy, undefined, 20260401, 3, undefined, learnerState);
  const baselineScore = recordedBenchmarkScore(benchmark);
  const targets = diagnoseFromBenchmark(benchmark);
  if (targets.length === 0) {
    throw new Error(baselineScore === null
      ? "Nothing to propose: there is no learner evidence yet. Quizzes, feedback and chats provide it."
      : "Nothing to propose: the recorded learner evidence shows no weak spot.");
  }
  const id = generateProposalId();
  return {
    id,
    timestamp: new Date().toISOString(),
    targets,
    hypothesis: `The recorded evidence points at ${targets.map((target) => target.weakness).join(", ")}. A change there may help; only fresh teaching can show whether it does.`,
    instructions: buildImprovementInstructions(id, targets, baselineScore, benchmark.weakestTopic),
    baselineScore,
    status: "pending"
  };
}

function buildImprovementInstructions(id: string, targets: ImprovementTarget[], baselineScore: number | null, weakestTopic: string): string {
  return [
    "# Self-Improvement Instructions",
    "",
    "You are improving Keating's teaching by changing its source code. Work in a checkout of Keating.",
    "",
    "## Recorded Evidence",
    "",
    `- Score: ${scoreText(baselineScore)}`,
    `- Weakest topic: ${weakestTopic}`,
    "",
    "This says where to look. It comes from what learners already did, so a code change cannot move it, and it cannot show that a change helped.",
    "",
    "## Safety Rules",
    "",
    "1. ONLY modify files listed in the targets below.",
    "2. Keep changes small and focused. One logical change per target.",
    "3. Do not change function signatures that are imported by other modules.",
    `4. Add a comment \`// [self-improve] ${id}\` near each changed region.`,
    "",
    "## Targets",
    "",
    ...targets.flatMap((target, index) => [
      `### Target ${index + 1}: ${target.weakness}`,
      "",
      `- **File**: ${target.file}`,
      `- **Region**: ${target.region}`,
      `- **Metric**: ${target.metric} = ${target.currentValue.toFixed(2)}`,
      `- **Rationale**: ${target.rationale}`,
      "",
    ]),
    "## Evaluation Protocol",
    "",
    "1. Before changing anything, run `bun src/cli/main.ts teaching-bench`. It teaches fresh synthetic cases, which this change can affect.",
    "2. Make the change. `bun x tsc -p tsconfig.json --noEmit` must be clean and `bun test ./test/*.test.ts` must pass.",
    "3. Run `bun src/cli/main.ts teaching-bench` again and compare the two reports. They measure teaching behavior, not whether anyone learned more.",
    "4. Show the user the change and both reports, and record their decision:",
    `   \`bun src/cli/main.ts improve accept ${id}\`, or \`bun src/cli/main.ts improve reject ${id}\` to put the files back.`,
    ""
  ].join("\n");
}

async function snapshotTargets(cwd: string, proposalId: string, files: string[]): Promise<CodeSnapshot[]> {
  const snapshots: CodeSnapshot[] = [];
  for (const relativePath of files) {
    const content = await readFile(join(cwd, relativePath), "utf8").catch(() => null);
    if (content === null) continue;
    await replaceFile(snapshotPath(cwd, proposalId, relativePath), content);
    snapshots.push({ relativePath, snapshotAt: new Date().toISOString() });
  }
  return snapshots;
}

export async function generateImprovementArtifact(cwd: string): Promise<ImprovementArtifact> {
  const proposal = await generateImprovementProposal(cwd);
  const files = [...new Set(proposal.targets.map((target) => target.file))];
  const snapshots = await snapshotTargets(cwd, proposal.id, files);
  const earlier = (await loadImprovementArchive(cwd)).attempts.slice(-5);
  const proposalPath = join(improvementsDir(cwd), `${proposal.id}.md`);
  await replaceFile(proposalPath, [
    `# Improvement Proposal: ${proposal.id}`,
    "",
    `**Timestamp**: ${proposal.timestamp}`,
    `**Status**: ${proposal.status}`,
    "",
    "## Hypothesis",
    "",
    proposal.hypothesis,
    "",
    "## Files",
    "",
    ...files.map((file) => snapshots.some(({ relativePath }) => relativePath === file)
      ? `- ${file}: copied, so rejecting this proposal can put it back`
      : `- ${file}: not in this folder. Carry the proposal out in a checkout of Keating.`),
    "",
    proposal.instructions,
    "## Earlier Proposals",
    "",
    ...(earlier.length > 0
      ? earlier.map((attempt) => `- ${attempt.proposal.id}: ${decision(attempt).toUpperCase()}, targeted ${attempt.proposal.targets.map((target) => target.weakness).join(", ")}`)
      : ["None. This is the first."]),
    ""
  ].join("\n"));
  await updateImprovementArchive(cwd, (archive) => { archive.attempts.push({ proposal, snapshots, completedAt: null }); });
  return { proposalPath, proposal, files };
}

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------

/** Record what the user decided about a pending proposal. Each is decided once. */
async function decideProposal<T>(
  cwd: string, proposalId: string, status: "accepted" | "rejected", act: (attempt: ImprovementAttempt) => Promise<T>
): Promise<T> {
  return updateImprovementArchive(cwd, async (archive) => {
    const attempt = archive.attempts.find(({ proposal }) => proposal.id === proposalId);
    if (!attempt) throw new Error(`There is no improvement proposal "${proposalId}". \`improve history\` lists them.`);
    if (decision(attempt) !== "pending") throw new Error(`${proposalId} was already ${decision(attempt)}.`);
    const result = await act(attempt);
    attempt.proposal.status = status;
    attempt.completedAt = new Date().toISOString();
    return result;
  });
}

export async function acceptImprovement(cwd: string, proposalId: string): Promise<void> {
  await decideProposal(cwd, proposalId, "accepted", async () => undefined);
}

/** Put the proposal's files back as they were, and keep the versions that replaces. */
export async function rejectImprovement(cwd: string, proposalId: string): Promise<{ restored: string[]; keptIn: string | null }> {
  return decideProposal(cwd, proposalId, "rejected", async ({ proposal, snapshots }) => {
    const changed: Array<{ relativePath: string; before: string; now: string | null }> = [];
    for (const { relativePath, content } of snapshots) {
      // Earlier versions also copied files the proposal had nothing to do with.
      if (!proposal.targets.some(({ file }) => file === relativePath)) continue;
      const before = content ?? await readFile(snapshotPath(cwd, proposalId, relativePath), "utf8");
      const now = await readFile(join(cwd, relativePath), "utf8").catch(() => null);
      if (now !== before) changed.push({ relativePath, before, now });
    }
    for (const { relativePath, before, now } of changed) {
      if (now !== null) await replaceFile(snapshotPath(cwd, join(proposalId, "rejected"), relativePath), now);
      await replaceFile(join(cwd, relativePath), before);
    }
    return {
      restored: changed.map(({ relativePath }) => relativePath),
      keptIn: changed.some(({ now }) => now !== null) ? join(stateDir(cwd), "snapshots", proposalId, "rejected") : null,
    };
  });
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export function improvementHistoryToMarkdown({ attempts }: ImprovementArchive): string {
  if (attempts.length === 0) return "# Self-Improvement History\n\nNo proposals yet. Run `/improve` to write one from the recorded evidence.";
  const count = (status: ImprovementProposal["status"]) => attempts.filter((attempt) => decision(attempt) === status).length;
  return [
    "# Self-Improvement History",
    "",
    `- Proposals: ${attempts.length} (${count("pending")} pending, ${count("accepted")} accepted, ${count("rejected")} rejected)`,
    "- An accepted proposal is a decision, not a measured improvement.",
    "",
    ...attempts.flatMap((attempt) => [
      `## ${attempt.proposal.id} — ${decision(attempt).toUpperCase()}`,
      "",
      `- Recorded evidence when written: ${scoreText(attempt.proposal.baselineScore)}`,
      `- Hypothesis: ${attempt.proposal.hypothesis}`,
      ...(attempt.proposal.targets.length > 0 ? [`- Targets: ${attempt.proposal.targets.map((target) => `${target.file} (${target.region})`).join(", ")}`] : []),
      ""
    ])
  ].join("\n");
}
