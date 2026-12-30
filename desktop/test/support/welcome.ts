/** The web app's own reading and writing of how far a learner came in the welcome. */
import { hasCompletedChatOnboarding, markChatOnboarding, readChatOnboardingStep, ONBOARDING_STEPS } from "../../../web/src/components/ChatOnboarding";

function holding(value: unknown) {
  return { getItem: () => (value === null ? null : JSON.stringify(value)), setItem: () => undefined };
}

export function isOver(stored: unknown): boolean {
  return hasCompletedChatOnboarding(holding(stored));
}

export function resumed(stored: unknown): string {
  return ONBOARDING_STEPS[readChatOnboardingStep(holding(stored))].id;
}

/** What is written, with a moment that does not change. */
export function marked(outcome: "in-progress" | "completed" | "skipped", step: number, access?: "keating" | "byok"): unknown {
  let written: Record<string, unknown> = {};
  const storage = { getItem: () => null, setItem: (_: string, value: string) => void (written = JSON.parse(value)) };
  markChatOnboarding(outcome, storage, step, access && { stepId: ONBOARDING_STEPS[step].id, access, mode: "form" });
  return { ...written, completedAt: written.completedAt && "2027-01-02T03:04:05.000Z" };
}
