import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { stateDir } from "./paths.js";
import { createFile, replaceFile, withLock } from "./state-file.js";
import type { EvolutionState, EvolutionStore } from "../../shared/evolution/loop.js";

/** Durable project/account data stays outside disposable episode workspaces. */
export class FileEvolutionStore implements EvolutionStore {
  readonly directory: string;
  constructor(cwd: string) { this.directory = join(stateDir(cwd), "teaching-evolution"); }
  private path(key: string): string {
    if (!/^(state|(?:revisions|raw|experiments|suites|wiki)\/[a-zA-Z0-9-]+)$/.test(key)) throw new Error("invalid_evolution_storage_key");
    return join(this.directory, `${key}.json`);
  }
  async read<T>(key: string): Promise<T | null> {
    try { return JSON.parse(await readFile(this.path(key), "utf8")) as T; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  }
  async put(key: string, value: unknown): Promise<void> {
    if (key === "state") throw new Error("use_atomic_state_write");
    const path = this.path(key);
    const contents = `${JSON.stringify(value, null, 2)}\n`;
    if (await createFile(path, contents, 0o600)) return;
    let existing: unknown;
    try { existing = await this.read(key); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // Earlier versions wrote in place, so a crash could leave half a record. It holds nothing to conflict with.
      return replaceFile(path, contents, 0o600);
    }
    // Revisions are addressed by content; creation time is not part of that content.
    const comparable = (item: unknown) => {
      if (key.startsWith("revisions/") && item && typeof item === "object") {
        const { createdAt: _createdAt, ...rest } = item as Record<string, unknown>; return rest;
      }
      return item;
    };
    if (JSON.stringify(comparable(existing)) !== JSON.stringify(comparable(value))) throw new Error("immutable_evolution_record_conflict");
  }
  async writeState(state: EvolutionState): Promise<void> {
    await replaceFile(this.path("state"), `${JSON.stringify(state, null, 2)}\n`, 0o600);
  }
  /** An experiment runs for minutes, so a second one is refused rather than queued. */
  async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    return withLock(join(this.directory, "experiment.lock"), "teaching_experiment_already_running", operation);
  }
}
