import { applicationRootHref } from "./hosted-navigation";

export const MAX_LANDING_DRAFT_LENGTH = 2_000;
const fragmentKey = "keating-practice";
const fragmentPrefix = `#${fragmentKey}=`;
let waitingDraft: string | undefined;

function validDraft(value: string): boolean {
  return value.length <= MAX_LANDING_DRAFT_LENGTH && !!value.trim();
}

/** Called by the learner's Continue button. Fragments stay out of HTTP requests. */
export function continueLandingDraft(draft: string): void {
  if (!validDraft(draft)) return;
  const root = applicationRootHref(window.location.hostname, import.meta.env.KEATING_WEB_BUILD_TARGET === "app");
  window.location.assign(`${root}#${new URLSearchParams({ [fragmentKey]: draft })}`);
}

/** The entry imports this module before the router or analytics sees the URL. */
export function captureLandingDraft(): void {
  if (typeof window === "undefined" || !window.location?.hash?.startsWith(fragmentPrefix)) return;
  const { hash, pathname, search, hostname } = window.location;
  const chatRoot = pathname === "/" && (hostname === "chat.keating.help" || import.meta.env.KEATING_WEB_BUILD_TARGET === "app");
  // A UTF-16 code unit occupies at most nine characters when URL-encoded.
  const params = hash.length <= fragmentPrefix.length + MAX_LANDING_DRAFT_LENGTH * 9
    ? new URLSearchParams(hash.slice(1)) : new URLSearchParams();
  const draft = params.get(fragmentKey);
  if ((chatRoot || /^\/chat\/?$/.test(pathname)) && draft && validDraft(draft)) waitingDraft = draft;
  params.delete(fragmentKey);
  const rest = params.toString();
  window.history.replaceState(window.history.state, "", pathname + search + (rest ? `#${rest}` : ""));
}

captureLandingDraft();

export function hasLandingDraft(): boolean {
  return waitingDraft !== undefined;
}

/**
 * The fragment that hands a not-yet-applied draft to the next page load. A
 * stale-build reload uses it, since capture has already removed the draft
 * from the address.
 */
export function pendingLandingDraftFragment(): string | null {
  return waitingDraft === undefined ? null : new URLSearchParams({ [fragmentKey]: waitingDraft }).toString();
}

/** A populated composer keeps its text until the learner explicitly adds the exercise. */
export function applyLandingDraft(
  composer: { getState(): { text: string }; setText(value: string): void },
  mode: "prefill" | "append" = "prefill",
): "none" | "occupied" | "added" {
  if (waitingDraft === undefined) return "none";
  const existing = composer.getState().text;
  if (existing !== waitingDraft) {
    if (existing && mode === "prefill") return "occupied";
    composer.setText(existing ? `${existing}\n\n${waitingDraft}` : waitingDraft);
  }
  waitingDraft = undefined;
  return "added";
}
