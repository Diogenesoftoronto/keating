#!/usr/bin/env bun
/**
 * Bundles mutable source files into a Node.js module for NodePod boot.
 *
 * Usage:
 *   bun scripts/generate-nodepod-boot-files.ts [--check]
 *
 * For every .ts file we emit both the raw TS (for agent editing) and a
 * transpiled CommonJS counterpart (for NodePod require()), using the web
 * package's TypeScript compiler.
 */

import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { join, relative } from "node:path";
import type * as TypeScript from "typescript";

const SOURCE_DIRS = ["src/core", "shared", "pi/prompts", "web/src/keating"];
// These modules are reached by teaching/review code, but their parent directories
// also contain account transports and evaluation authority. Keep an explicit list.
const REVIEW_SOURCE_FILES = [
  "packages/learner-contracts/src/judgement/contracts.ts",
  "packages/learner-contracts/src/judgement/calibration-artifact.ts",
  "packages/learner-contracts/src/judgement/projections.ts",
  "packages/learner-contracts/src/judgement/wire.ts",
  "packages/learner-contracts/src/judgement/router.ts",
  "packages/learner-contracts/src/judgement/assessment.ts",
  // Public model/service defaults imported by src/core and judgement/wire.ts.
  "packages/runtime-config/src/index.ts",
  "packages/runtime-config/src/models.ts",
  "packages/runtime-config/src/model-identities.ts",
  "packages/runtime-config/src/text-scope.ts",
  "packages/runtime-config/src/services.ts",
  "packages/runtime-config/src/oauth.ts",
  "packages/runtime-config/src/budgets.ts",
  "packages/runtime-config/src/model-families.ts",
  "src/judgement/cli-readiness.ts",
  "src/judgement/calibration-artifact.ts",
  "src/judgement/cli-lesson-plan.ts",
  "src/judgement/cli-prompt-evaluation.ts",
  "src/judgement/cli-prompt-evolution.ts",
  "src/observability/types.ts",
];
// Generated workspaces cannot acquire account capabilities or export telemetry.
// Stubs retain the importing modules' contract without bundling those services.
const REVIEW_OVERRIDES: Readonly<Record<string, string>> = {
  "src/core/teaching-evolution.ts": `/** NodePod-only boundary: sealed evaluation and activation remain with the host. */
export type TeachingEvolutionOptions = Readonly<Record<string, unknown>>;
export async function teachingEvolutionArtifact(_cwd: string, _options: TeachingEvolutionOptions = {}): Promise<never> {
  throw new Error("host-execution-unavailable");
}
export async function teachingBenchmarkArtifact(_cwd: string, _options: TeachingEvolutionOptions = {}): Promise<never> {
  throw new Error("host-execution-unavailable");
}
`,
  "src/core/pi-agent.ts": `/** NodePod-only boundary: model execution belongs to the host. */
export interface PiCompletionOptions {
  systemPrompt?: string;
  json?: boolean;
  thinking?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
}
export async function piComplete(_cwd: string, _prompt: string, _options: PiCompletionOptions = {}): Promise<string> {
  throw new Error("host-execution-unavailable");
}
export async function piCompleteJson<T>(_cwd: string, _prompt: string, _options: PiCompletionOptions = {}): Promise<T> {
  throw new Error("host-execution-unavailable");
}
`,
  "src/judgement/transport.ts": `/** NodePod-only boundary: account judgement execution belongs to the host. */
import type { JudgementBackendKey, JudgementCaller } from "../../packages/learner-contracts/src/judgement/contracts.js";
export const JUDGEMENT_MODEL_ENV = "KEATING_JUDGEMENT_MODEL";
export const JUDGEMENT_CALIBRATION_ENV = "KEATING_JUDGEMENT_CALIBRATION_SHA256";
export interface CliJudgementOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  readonly fetch?: unknown;
  readonly loadCredential?: (cwd: string) => unknown;
  readonly now?: () => number;
  readonly retry?: unknown;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}
export interface CliJudgementBackend { readonly key: JudgementBackendKey; readonly call: JudgementCaller }
export function createCliJudgementBackend(_options: CliJudgementOptions = {}): CliJudgementBackend | null { return null; }
`,
  "src/observability/arize.ts": `/** NodePod-only boundary: telemetry is exported by the host, never this mutable workspace. */
import type { EvaluationObservationV1 } from "./types.js";
export async function exportEvaluationObservation(_observation: EvaluationObservationV1): Promise<void> {}
export async function exportProviderCompletion(_observation: unknown): Promise<void> {}
export function classifyObservationError(error: unknown): string {
  if (error instanceof Error && /not ready|cooldown/i.test(error.message)) return "rejected";
  if (error instanceof Error && /parse|json/i.test(error.message)) return "parse";
  return "operation_failed";
}
`,
};
const OUTPUT_FILE = "web/src/keating/nodepod-boot-files.ts";
const CORE_DATA_FILE = "web/src/keating/nodepod-boot-core.json";
const INCLUDE_PATTERNS = [/\.ts$/, /\.md$/, /\.py$/, /\.sh$/, /\.txt$/];
const EXCLUDE_PATTERNS = [
  /\.test\.ts$/,
  /\.spec\.ts$/,
  /node_modules/,
  /web\/src\/keating\/nodepod-boot-files\.ts$/,
  // Evaluation rules, sealed cases, assessment keys, and activation authority
  // stay in the host. Mutable agent workspaces receive teaching artifacts only.
  /^shared\/evolution\//,
  /^web\/src\/keating\/flue\//,
  /^src\/core\/(?:teaching-(?:evolution(?:-store)?|episode-runner)|learning-checks)\.ts$/,
  /^web\/src\/keating\/teaching-(?:evolution(?:-store)?|episode-runner)\.ts$/,
  // Read model for the materials panel. Nothing in the sandbox edits or requires it,
  // and this bundle sits within a few kilobytes of the 6 MiB offline-cache budget.
  /^web\/src\/keating\/session-materials\.ts$/,
  // Public profile publishing runs in the page: it signs in to the learner's
  // PDS and crops a photo with the page's canvas. Only the profile pages import
  // these modules, the sandbox never publishes a profile, and the bundle has to
  // stay inside the same 6 MiB offline-cache budget.
  /^web\/src\/keating\/(?:public-profile-(?:contract|draft|image)|public-learning-profile|learning-profile-oauth)\.ts$/,
  // Chat attachments: pdf.js and a canvas in the page draw a PDF's first page, and
  // only the chat and share views read the attachment wrapper. The sandbox does neither.
  /^web\/src\/keating\/(?:pdf-attachment|attachment-text)\.ts$/,
  // Sound plays in the page. The sandbox needs only the choices that ui-settings.ts stores.
  /^web\/src\/keating\/sound\/(?!settings\.ts$)/,
  // Films about code are compiled and played in the page, and written to disk by the terminal
  // command. The sandbox does neither, and the fonts and animation library inside them would
  // add most of a megabyte to the same budget.
  /^shared\/code-explainer\//,
  /^src\/core\/code-explainer(?:-\w+)?\.ts$/,
  // A repository is indexed in the page's own worker or by the terminal command, never in
  // the sandbox, and the analysers of its languages are too large for the same budget.
  /^shared\/codebase\//,
  /^src\/core\/codebase(?:-\w+)?\.ts$/,
  // Repositories, papers, courses made from them and the arcade have pages of their own, which
  // read their files, keep their progress and draw. The sandbox opens none of them.
  /^shared\/papers\//,
  /^web\/src\/keating\/(?:codebase|papers|documents|self-paced|arcade)\//,
];

async function* walkDir(dir: string): AsyncGenerator<string> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".output") continue;
      yield* walkDir(fullPath);
    } else {
      yield fullPath;
    }
  }
}

let tsPromise: Promise<typeof TypeScript> | null = null;

async function loadTypeScript(): Promise<typeof TypeScript> {
  tsPromise ??= import(new URL("../web/node_modules/typescript/lib/typescript.js", import.meta.url).href) as Promise<typeof TypeScript>;
  return tsPromise;
}

/** Use TypeScript's compiler API for TS → CommonJS so NodePod require() works. */
async function transpileWithTypeScript(source: string, filename: string): Promise<string> {
  const ts = await loadTypeScript();
  return ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      skipLibCheck: true,
      newLine: ts.NewLineKind.LineFeed,
    },
  }).outputText;
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.length === 1 && args[0] === "--check";
  if (args.length && !check) throw new Error("Usage: bun scripts/generate-nodepod-boot-files.ts [--check]");
  const files = new Map<string, string>();
  const rootDir = process.cwd();
  async function addSource(path: string, source: string) {
    // A Git checkout may use CRLF. The NodePod VFS uses LF on every host.
    const content = source.replace(/\r\n/g, "\n");
    files.set(path, content);
    if (path.endsWith(".ts") && !path.endsWith(".d.ts")) {
      files.set(path.replace(/\.ts$/, ".js"), await transpileWithTypeScript(content, path));
    }
  }

  for (const dir of SOURCE_DIRS) {
    for await (const filePath of walkDir(dir)) {
      const rel = relative(rootDir, filePath).replace(/\\/g, "/");
      const include = INCLUDE_PATTERNS.some((p) => p.test(rel));
      const exclude = EXCLUDE_PATTERNS.some((p) => p.test(rel));
      if (!include || exclude) continue;
      const content = await readFile(filePath, "utf8");
      await addSource(rel, content);
    }
  }

  for (const path of REVIEW_SOURCE_FILES) await addSource(path, await readFile(path, "utf8"));
  for (const [path, content] of Object.entries(REVIEW_OVERRIDES)) await addSource(path, content);

  // Sort for deterministic output
  const sorted = Array.from(files.entries()).sort(([a], [b]) => a.localeCompare(b, "en"));

  const lines = [
    "// AUTO-GENERATED by scripts/generate-nodepod-boot-files.ts",
    "// Do not edit manually. Run the script to regenerate.",
    "",
    'import coreFiles from "./nodepod-boot-core.json" with { type: "json" };',
    "",
    "export interface NodePodBootFile {",
    "  path: string;",
    "  content: string;",
    "}",
    "",
    "export const NODEPOD_BOOT_FILES: Record<string, string> = {",
    "  ...coreFiles,",
  ];

  // Keep the complete VFS. Vite emits the core data separately so a regenerated
  // browser source mirror cannot push the combined asset over the offline limit.
  const coreFiles: Record<string, string> = {};
  for (const [path, content] of sorted) {
    if (!path.startsWith("web/")) {
      coreFiles[path] = content;
      continue;
    }
    const escaped = JSON.stringify(content);
    lines.push(`  ${JSON.stringify(path)}: ${escaped},`);
  }

  lines.push("};");
  lines.push("");
  lines.push(`export const NODEPOD_BOOT_FILE_COUNT = ${sorted.length};`);
  lines.push("");

  // Helper: get JS counterpart for a TS path
  lines.push("/** For a given .ts path, return its transpiled .js counterpart if it exists. */");
  lines.push("export function getJsCounterpart(tsPath: string): string | null {");
  lines.push('  const jsPath = tsPath.replace(/\\.ts$/, ".js");');
  lines.push('  return NODEPOD_BOOT_FILES[jsPath] ? jsPath : null;');
  lines.push("}");
  lines.push("");

  // Helper: on-demand transpile (for agent-edited files not in boot bundle)
  lines.push(`export const TRANSPILER_BANNER = "// Transpiled by Bun.Transpiler\\n";`);
  lines.push("");

  const outputs = [
    [CORE_DATA_FILE, JSON.stringify(coreFiles, null, 2) + "\n"],
    [OUTPUT_FILE, lines.join("\n")],
  ] as const;
  if (check) {
    for (const [path, expected] of outputs) {
      const file = Bun.file(path);
      if (!(await file.exists()) || !Buffer.from(expected).equals(await file.bytes())) {
        throw new Error("Stale or missing " + path + ". Run bun scripts/generate-nodepod-boot-files.ts and commit the generated changes.");
      }
    }
    console.log("NodePod boot files are up to date.");
    return;
  }
  await mkdir("web/src/keating", { recursive: true });
  for (const [path, text] of outputs) await writeFile(path, text, "utf8");
  console.log("Generated NodePod boot files with " + sorted.length + " VFS entries.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
