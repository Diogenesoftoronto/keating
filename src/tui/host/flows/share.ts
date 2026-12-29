/**
 * Publish a read-only copy of the current session after explicit confirmation.
 */
import { publishTuiSession, shareOrigin } from "../../share.js";
import { sanitizeDiagnostic } from "../../view-model.js";
import type { HostContext } from "../context.js";
import { busySurfaceNotice, restoreIdleStatus } from "./common.js";

export type ShareDeps = Pick<HostContext, "client" | "dialogs" | "state" | "view">;

export async function showShareSession(deps: ShareDeps): Promise<void> {
  const { client, dialogs, state } = deps;
  const { appendEntry, status, composer: input } = deps.view;
  if (busySurfaceNotice(deps, "Session sharing")) return;
  try {
    const [keep, publish] = ["Keep it here", "Publish it"] as const;
    const decision = await dialogs.presentSelect("Publish a read-only session?", [keep, publish], {
      message: `What you and Keating wrote in this session goes to ${new URL(shareOrigin()).host}, where anyone with the link can read it. What the tools did, your keys, and your files stay here.`,
    });
    if (decision !== publish) return;
    status.content = "Publishing read-only session…";
    const shared = await publishTuiSession(await client.getMessages(), {
      model: state.headerState.model,
      thinking: state.headerState.thinking,
    });
    input.value = shared.url;
    appendEntry({
      id: `share-${shared.id}`,
      kind: "artifact",
      title: "Session shared",
      body: `${shared.url}\n\n${shared.messageCount} text message${shared.messageCount === 1 ? "" : "s"} published as a read-only web session. The link is also in the composer for copying.`,
    });
  } catch (error) {
    appendEntry({
      id: `share-error-${Date.now()}`,
      kind: "error",
      title: "Session was not shared",
      body: `${sanitizeDiagnostic(error)}\n\nNo public link was created. Try again, or name another Keating to publish to in KEATING_SHARE_ORIGIN.`,
    });
  } finally {
    restoreIdleStatus(deps);
  }
}
