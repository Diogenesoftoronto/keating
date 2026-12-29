/**
 * Artifact library: preview, copy path, export and recoverable trash.
 */
import { exportTuiArtifact, libraryArtifactOption, libraryArtifactRow, listTuiLibraryArtifacts, previewTuiArtifact, shelvedArtifacts, trashTuiArtifact } from "../../library.js";
import { sanitizeDiagnostic } from "../../view-model.js";
import type { HostContext } from "../context.js";
import { busySurfaceNotice, chooseFrom, restoreIdleStatus, sourceBlock } from "./common.js";

export type LibraryDeps = Pick<HostContext, "cwd" | "dialogs" | "state" | "view">;

const ACTION_MEANS = {
  "Open preview": "read it here",
  "Copy path to composer": "to ask about it, or to take it elsewhere",
  "Export copy": "a separate copy under exports",
  "Move to recoverable trash": "out of the library, not off the disk",
} as const;

export async function showLibrary(deps: LibraryDeps): Promise<void> {
  const { cwd, dialogs } = deps;
  const { appendEntry, status, composer: input } = deps.view;
  const { presentSelect } = dialogs;
  if (busySurfaceNotice(deps, "Library")) return;
  status.content = "Loading artifact library…";
  try {
    const artifacts = shelvedArtifacts(await listTuiLibraryArtifacts(cwd));
    if (artifacts.length === 0) {
      appendEntry({ id: `library-empty-${Date.now()}`, kind: "notice", title: "Library is empty", body: "Plans, maps, decks, quizzes and exports gather here as you study." });
      return;
    }
    const now = new Date();
    const artifact = await chooseFrom(dialogs, "Library · newest first on each shelf", artifacts, (candidate, index) => ({
      option: libraryArtifactOption(candidate, index), row: libraryArtifactRow(candidate, now),
    }));
    if (!artifact) return;
    const action = await presentSelect(`Artifact\n${artifact.path}`, Object.keys(ACTION_MEANS), { descriptions: new Map(Object.entries(ACTION_MEANS)) });
    if (action === "Open preview") {
      const preview = await previewTuiArtifact(cwd, artifact.path);
      appendEntry({
        id: `library-preview-${Date.now()}`,
        kind: "artifact",
        title: artifact.path,
        body: preview.kind === "text"
          ? preview.sourceOnly ? sourceBlock(artifact.path, preview.content) : preview.content
          : `${preview.message}\n\nSaved path: ${preview.path}`,
        detail: preview.kind === "text" && !preview.sourceOnly ? "Rendered through terminal Markdown" : "Safe handoff",
      });
    } else if (action === "Copy path to composer") {
      input.value = artifact.path;
      appendEntry({ id: `library-copy-${Date.now()}`, kind: "notice", title: "Artifact path prepared", body: "It is in the composer. Edit or send it when ready." });
    } else if (action === "Export copy") {
      const exported = await exportTuiArtifact(cwd, artifact.path);
      appendEntry({ id: `library-export-${Date.now()}`, kind: "notice", title: "Artifact exported", body: `Saved a separate copy at ${exported}. The source remains unchanged.` });
    } else if (action === "Move to recoverable trash") {
      const [keep, move] = ["Keep it", "Move it to the trash"] as const;
      const decision = await presentSelect("Move artifact to trash?", [keep, move], {
        message: `${artifact.path}\n\nThe file leaves the Library but remains recoverable under .keating/state/trash/.`,
        rows: new Map([[move, { label: move, ink: "danger" }]]),
      });
      if (decision !== move) return;
      const trashPath = await trashTuiArtifact(cwd, artifact.path);
      appendEntry({ id: `library-trash-${Date.now()}`, kind: "notice", title: "Artifact moved to trash", body: `Recoverable path: ${trashPath}` });
    }
  } catch (error) {
    appendEntry({ id: `library-error-${Date.now()}`, kind: "error", title: "Library action failed", body: `${sanitizeDiagnostic(error)}\n\nNo successful-looking fallback was applied. Retry or use /shell with the preserved path.` });
  } finally {
    restoreIdleStatus(deps);
  }
}
