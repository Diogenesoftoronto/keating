/**
 * How the web app finds answers that lie under a name which their lesson does not have any more.
 * `desktop/contract/rules/lost-answers.json` calls these functions.
 */
import type { UiDocument } from "../../../packages/learner-contracts/src/ui.js";
import { projectThreadMessages } from "../../../web/src/components/AssistantChatPanel.js";
import { learningMessageId, learningMessageText } from "../../../web/src/keating/learning-intelligence/source-navigation.js";
import { loadSharedUiActionState, sharedUiActionStateKey } from "../../../web/src/keating/openui/shared-actions.js";

/** The names of every reply with a text in a saved conversation: the one of its message, and the others that its lessons had. */
export function names(messages: any[]) {
  const agent = {
    getSnapshot: () => ({ conversation: { messages: [], settlements: [] } }), context: { messages },
    legacyMessages: messages, messagesAfterLegacy: [], localMessages: [],
  };
  const rows = projectThreadMessages(agent as never, messages, false, false, undefined).map(({ id, metadata }) => ({ id, custom: metadata!.custom as any }));
  return messages.flatMap((message, index) => {
    if (message.role !== "assistant" || !learningMessageText(message)) return [];
    const { id, custom } = rows.find(({ custom }) => custom.keatingLearningSourceIds.includes(learningMessageId(message, index)))!;
    return [[...new Set([`assistant-${index}-${message.timestamp ?? ""}`, custom.keatingLessonMessageId, id])]];
  });
}

/** The work with which a lesson opens in this chat when nothing lies under its own names, after others were shown on the same page. */
export function recovered(saved: string[], lesson: UiDocument, sessionId: string, shown: UiDocument[]) {
  const values = new Map(saved.map((text, index) => {
    try { return [sharedUiActionStateKey(JSON.parse(text).document.id), text]; } catch { return [sharedUiActionStateKey(`damaged-${index}`), text]; }
  }));
  const storage = {
    get length() { return values.size; }, key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value),
  };
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  try {
    for (const other of shown) loadSharedUiActionState(storage, other, [], "nowhere");
    return loadSharedUiActionState(storage, lesson, [], sessionId);
  } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}
