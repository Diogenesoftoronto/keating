/**
 * The tutor's tools of the web app, used on a learner's records in a storage of
 * their own. The Rust tools get the same calls, and must say the same and leave
 * the same records.
 */
import { IDBFactory } from "../../../web/node_modules/fake-indexeddb/build/esm/index.js";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createKeatingTools } from "../../../web/src/keating/browser-tools";
import { KeatingStorage } from "../../../web/src/keating/storage";

/** Names that contain chance lose it. The field of an animation's topic is left out, because nothing reads it. */
const named = (text: string): string => text
  .replace(/\\"domain\\": \\"[^"\\]+\\",\\n {2}/g, "")
  .replace(/\b(goal|step\d+)-[a-z0-9]+-[a-z0-9]+\b/g, "$1-new")
  .replace(/\b\d{13}-[a-z0-9]{1,9}\b/g, "new");

/** What a tool says, and beside it the data for a card. */
export function read(text: string): unknown {
  const [, words, name, data] = text.match(/^([\s\S]*)\n\n<([a-z-]+) json=(".*") \/>$/) ?? [];
  return name ? { text: words, [name]: JSON.parse(JSON.parse(data!)) } : text;
}

/** The place of a new record in its store depends on chance, so they stand in the order of what they are about. */
const about = (record: any): string => [record.title, record.signal, record.topic, record.id].join("|");

/** `kinds` names the stores that may change, `said` is the conversation. */
export async function use(saved: Record<string, unknown[]>, calls: Array<[tool: string, args: Record<string, unknown>]>, kinds: string[], said: AgentMessage[] = []) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
  try {
    const storage = new KeatingStorage() as any;
    storage.setCurrentSessionId("lesson");
    for (const [kind, records] of Object.entries(saved)) for (const record of records) await storage.put(kind, record);
    const tools = await createKeatingTools(storage, { getConversation: () => said });
    const answers: unknown[] = [];
    for (const [name, args] of calls) {
      try {
        const { content } = await tools.find((tool) => tool.name === name)!.execute("call", args);
        answers.push(read((content[0] as { text: string }).text));
      } catch (error) {
        answers.push({ error: (error as Error).message });
      }
    }
    const all = async (kind: string) => (await storage.getAll(kind)).sort((left: any, right: any) => about(left) < about(right) ? -1 : 1);
    const after = Object.fromEntries(await Promise.all(kinds.map(async (kind) => [kind, await all(kind)])));
    return JSON.parse(named(JSON.stringify({ answers, saved: after })));
  } finally {
    if (original) Object.defineProperty(globalThis, "indexedDB", original);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
}
