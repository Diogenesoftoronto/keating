/**
 * Browse, resume, rename and fork saved project sessions.
 */
import { SESSION_ACTIONS, SESSION_ACTION_MEANS, forkMessageOption, sessionOption, sessionRow, tuiSessionItems } from "../../session-browser.js";
import { sanitizeDiagnostic } from "../../view-model.js";
import type { HostContext } from "../context.js";
import { busySurfaceNotice, chooseFrom, restoreIdleStatus } from "./common.js";

export type SessionsDeps = Pick<HostContext, "controller" | "cwd" | "dialogs" | "listSessions" | "sidebar" | "state" | "view">;

export async function showSessions(deps: SessionsDeps): Promise<void> {
  const { cwd, controller, dialogs, sidebar, listSessions } = deps;
  const { appendEntry, status } = deps.view;
  const { presentSelect, presentTextInput } = dialogs;
  if (busySurfaceNotice(deps, "Sessions")) return;
  status.content = "Loading project sessions…";
  try {
    const items = tuiSessionItems(await listSessions(cwd), controller.getCurrentSessionPath());
    if (items.length === 0) {
      appendEntry({
        id: `sessions-empty-${Date.now()}`,
        kind: "notice",
        title: "No saved sessions",
        body: "This project has none yet. The first question starts one.",
      });
      return;
    }
    const item = await chooseFrom(dialogs, "Sessions · newest first", items, (session, index) => ({
      option: sessionOption(session, index), row: sessionRow(session),
    }));
    if (!item) return;

    const action = await presentSelect(`${item.parentSessionPath ? "Forked session" : "Session"}\n${item.title}`, [...SESSION_ACTIONS], {
      descriptions: SESSION_ACTION_MEANS,
    });
    if (action === undefined) return;
    if (action === "Resume session") {
      await controller.resumeSession(item.path);
      await sidebar.refreshSessions();
      return;
    }
    if (action === "Resume and rename") {
      if (!await controller.resumeSession(item.path)) return;
      const name = await presentTextInput("Rename active session", item.name || item.title, "Session name…");
      if (name !== undefined) await controller.renameCurrentSession(name);
      await sidebar.refreshSessions();
      return;
    }
    if (action === "Fork whole current branch") {
      if (await controller.resumeSession(item.path)) await controller.cloneCurrentSession();
      await sidebar.refreshSessions();
      return;
    }
    if (action === "Fork from an earlier turn") {
      if (!await controller.resumeSession(item.path)) return;
      const messages = await controller.forkMessages();
      if (messages.length === 0) {
        appendEntry({
          id: `fork-empty-${Date.now()}`,
          kind: "notice",
          title: "No forkable turns",
          body: "This session does not yet contain an earlier learner turn that Pi can fork.",
        });
        return;
      }
      const message = await chooseFrom(dialogs, "Fork from an earlier turn · the original stays saved", messages, (candidate, index) => ({
        option: forkMessageOption(candidate, index),
        row: { lead: `${index + 1}  `.padStart(String(messages.length).length + 2), label: candidate.text.replace(/\s+/g, " ").trim() || `Turn ${index + 1}` },
      }));
      if (message) {
        await controller.forkFromMessage(message.entryId);
        await sidebar.refreshSessions();
      }
    }
  } catch (error) {
    appendEntry({
      id: `sessions-error-${Date.now()}`,
      kind: "error",
      title: "Could not load sessions",
      body: `${sanitizeDiagnostic(error)}\n\nThe active session and composer were not changed. Retry or use /shell.`,
    });
  } finally {
    restoreIdleStatus(deps);
  }
}
