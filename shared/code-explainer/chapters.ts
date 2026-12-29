/** What a player and the page around it need to know about each scene. */
import type { CodeExplainerLineRange, CodeExplainerSpec } from "../../packages/learner-contracts/src/code-explainer.js";
import type { ExplainerTiming } from "./timing.js";

export interface ExplainerChapter extends Partial<CodeExplainerLineRange> {
  /** The scene's id, which for a step of an outline is the step's own. */
  id: string;
  title: string;
  narration: string;
  /** Seconds from the start of the video. */
  start: number;
  duration: number;
  /** The file on screen, with its first and last line. Absent for scenes that show no single piece of code. */
  path?: string;
  /** Set when the lines are from the old side of a change. */
  revision?: "before";
}

export function explainerChapters(spec: Pick<CodeExplainerSpec, "scenes">, timing: ExplainerTiming): ExplainerChapter[] {
  return spec.scenes.map(({ id, title, narration, layout }, index) => {
    const { start, duration } = timing.scenes[index]!;
    const chapter = { id, title, narration, start, duration };
    if (layout.type !== "code" && layout.type !== "split" && layout.type !== "diff") return chapter;
    const { path, startLine, endLine, revision } = layout.type === "code" ? layout : layout.type === "split" ? layout.code
      : layout.after ? { ...layout.after, revision: undefined } : { ...layout.before!, revision: "before" as const };
    return { ...chapter, path, startLine, endLine, ...(revision ? { revision } : {}) };
  });
}

/** The chapter playing at a moment; the last one once the video is over. */
export function chapterAt(chapters: readonly ExplainerChapter[], seconds: number): number {
  const later = chapters.findIndex((chapter) => chapter.start > seconds);
  return Math.max(0, later < 0 ? chapters.length - 1 : later - 1);
}
