/** The web app's own reading of what lies in its local storage. */
import { loadKeatingUiSettings } from "../../../web/src/keating/ui-settings";

/** Runs with this text under this name in the local storage, and nothing else. */
function withStored<T>(name: string, value: unknown, read: () => T): T {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const text = value === null || value === undefined ? null : JSON.stringify(value);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (asked: string) => (asked === name ? text : null) } });
  try {
    return read();
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

/** The choices about the interface that the Rust app has as well. */
export function chosen(stored: unknown): unknown {
  const { replyTypeface, reasoningLevel, showToolUi, showReasoning, autoExpandReasoning, webSearch, visualEffects, sound } = withStored("keating_ui_settings", stored, loadKeatingUiSettings);
  return { replyTypeface, reasoningLevel, showToolUi, showReasoning, autoExpandReasoning, webSearch, visualEffects, sound };
}
