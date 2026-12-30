/**
 * Reading repositories without holding anybody up. A large one takes seconds of
 * hard work, so each piece is done in a worker, and stopping it ends the worker.
 */
import { Worker } from "node:worker_threads";
import type { RepoCommit } from "../../shared/codebase/index.js";
import type { StudiedChange, StudyPart } from "./codebase-study.js";
import type { StudyReport, StudyWork } from "./codebase-worker.js";

export interface CodebaseDesk {
  /** Tells each part of a repository as soon as it is there. `isNew` looks for something newer than the copy. */
  open(name: string, options: { tell(part: StudyPart): void; signal?: AbortSignal; isNew?: boolean }): Promise<void>;
  change(name: string, words: readonly string[], options?: { progress?(line: string): void; signal?: AbortSignal }): Promise<StudiedChange>;
  commits(name: string, most: number, options?: { signal?: AbortSignal }): Promise<RepoCommit[]>;
}

/** From source this file ends in `.ts`, and so does its neighbour. */
const WORKER = new URL(import.meta.url.endsWith(".ts") ? "./codebase-worker.ts" : "./codebase-worker.js", import.meta.url);

function inWorker(work: StudyWork, { signal, hear }: { signal?: AbortSignal; hear?(report: StudyReport): void }): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const worker = new Worker(WORKER, { workerData: work });
    const settle = (finish: () => void) => {
      signal?.removeEventListener("abort", stop);
      worker.removeAllListeners();
      // One that is being ended may still fail on its way out, which concerns nobody.
      worker.on("error", () => undefined);
      void worker.terminate();
      finish();
    };
    const stop = () => settle(() => reject(signal!.reason));
    signal?.addEventListener("abort", stop, { once: true });
    worker.on("message", (report: StudyReport) => {
      if (report.kind === "done") settle(() => resolve(report.result));
      else if (report.kind === "failed") settle(() => reject(new Error(report.message)));
      else hear?.(report);
    });
    worker.on("error", (error) => settle(() => reject(error)));
    worker.on("exit", () => settle(() => reject(new Error("Reading the repository ended before it was done."))));
  });
}

export function createCodebaseDesk(cwd: string): CodebaseDesk {
  return {
    async open(name, { tell, signal, isNew = false }) {
      await inWorker({ kind: "open", cwd, name, isNew }, { signal, hear: (report) => { if (report.kind === "part") tell(report.part); } });
    },
    async change(name, words, { progress, signal } = {}) {
      return await inWorker({ kind: "change", cwd, name, words }, { signal, hear: (report) => { if (report.kind === "progress") progress?.(report.line); } }) as StudiedChange;
    },
    async commits(name, most, { signal } = {}) {
      return await inWorker({ kind: "commits", cwd, name, most }, { signal }) as RepoCommit[];
    },
  };
}
