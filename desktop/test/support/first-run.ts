/** What the web app keeps of the first run: whether it is over, and where to go on. */
import { hasCompletedChatOnboarding, markChatOnboarding, readChatOnboardingResume } from "../../../web/src/components/ChatOnboarding";

/** Whether the first run is over, and otherwise where the learner stands. `stored` is the text in the local storage. */
export function read(stored: string | null): unknown {
  const storage = { getItem: () => stored, setItem() {} };
  return { isOver: hasCompletedChatOnboarding(storage), ...readChatOnboardingResume(storage) };
}

/** What is written at a step, or at the end. */
export function written(outcome: Parameters<typeof markChatOnboarding>[0], step: number, position?: Parameters<typeof markChatOnboarding>[3]): unknown {
  let text = "null";
  markChatOnboarding(outcome, { getItem: () => null, setItem: (_, value) => { text = value; } }, step, position);
  return JSON.parse(text);
}
