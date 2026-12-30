/**
 * The way to the page about a codebase and back to the conversation. What
 * happens on it is in `codebase-session.ts`, which is read when it is first
 * wanted: it brings everything that is known about repositories with it.
 */
import { homedir } from "node:os";
import { stat } from "node:fs/promises";
import type { QuotedPage } from "../../codebase/quoting.js";
import type { HostContext } from "../context.js";

export type CodebaseDeps = Pick<HostContext, "codebases" | "cwd" | "dialogs" | "renderer" | "state" | "surface" | "theme" | "view">;

/** What the rest of the host may ask of the codebase being studied. */
export interface Study {
  /** What the header calls the page. */
  readonly title: string;
  /** What Enter would do with something typed. */
  askHint(): string;
  /** What is on screen, for a question about it; null where there is nothing to take along. */
  quote(): QuotedPage | null;
  /** A question about the page has been sent, which is help with whatever was waiting for an answer. */
  asked(): void;
  isAbout(name: string): boolean;
  /** A checkpoint is waiting that would turn into practice if something were looked up now. */
  readonly isAtStake: boolean;
  /** Ends it, for another one to begin. */
  end(): void;
}

/** Whether there is a project where Keating was started, and not only a home folder full of other things. */
export async function isProject(cwd: string): Promise<boolean> {
  if (cwd === homedir()) return false;
  const marks = [".git", "package.json", "pyproject.toml", "Cargo.toml", "go.mod", "pom.xml", "build.gradle", "Gemfile", "composer.json", "Makefile"];
  return (await Promise.all(marks.map((name) => stat(`${cwd}/${name}`).then(() => true, () => false)))).includes(true);
}

/** Begins to study a codebase, or goes back to the one that is open. */
export async function showCodebase(deps: CodebaseDeps, name?: string, now?: () => number): Promise<void> {
  const { state, view } = deps;
  if (state.study && (!name || state.study.isAbout(name))) return view.setStudying(true);
  state.study?.end();
  const { StudySession } = await import("./codebase-session.js");
  const study = new StudySession(deps, now);
  state.study = study;
  const running = study.run(name);
  view.setStudying(true);
  // The learner may be here for an hour, and the keys belong to them the whole time.
  const over = running.finally(() => {
    if (state.study !== study) return;
    view.codebase.clear();
    state.study = null;
    if (!state.settled && !deps.renderer.isDestroyed) view.setStudying(false);
  });
  over.catch((error: unknown) => {
    if (state.settled || deps.renderer.isDestroyed) return;
    view.appendEntry({ id: `codebase-error-${Date.now()}`, kind: "error", title: "The codebase had to be closed", body: error instanceof Error ? error.message : String(error) });
  });
}

/** From the page to the conversation and back. */
export async function switchCodebase(deps: CodebaseDeps): Promise<void> {
  const { state, view } = deps;
  if (state.studying) view.setStudying(false);
  else await showCodebase(deps);
}
