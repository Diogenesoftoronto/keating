/** Reads and compares repositories in a thread of its own, one piece of work each. `codebase-desk.ts` starts it. */
import { parentPort, workerData } from "node:worker_threads";
import { latestCommits, studyChange, studyCodebase, type StudyPart } from "./codebase-study.js";
import type { ReadingTools } from "./codebase.js";

export type StudyWork =
  | { kind: "open"; cwd: string; name: string; isNew: boolean }
  | { kind: "change"; cwd: string; name: string; words: readonly string[] }
  | { kind: "commits"; cwd: string; name: string; most: number };

export type StudyReport =
  | { kind: "part"; part: StudyPart }
  | { kind: "progress"; line: string }
  | { kind: "done"; result: unknown }
  | { kind: "failed"; message: string };

const say = (report: StudyReport) => parentPort!.postMessage(report);
const tools: ReadingTools = {
  now: Date.now, token: process.env.GITHUB_TOKEN || undefined,
  progress: (line) => { if (line !== null) say({ kind: "progress", line }); },
};

async function run(work: StudyWork): Promise<unknown> {
  const { cwd, name } = work;
  switch (work.kind) {
    case "open": return studyCodebase(cwd, name, { ...tools, progress: () => undefined, isNew: work.isNew }, (part) => say({ kind: "part", part }));
    case "change": return studyChange(cwd, name, work.words, tools);
    case "commits": return latestCommits(cwd, name, work.most, tools);
  }
}

if (parentPort) {
  run(workerData as StudyWork).then(
    (result) => say({ kind: "done", result }),
    (error: unknown) => say({ kind: "failed", message: error instanceof Error ? error.message : String(error) }),
  );
}
