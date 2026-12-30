/**
 * A learner's work, done with the web app's own storage. The Rust store does the
 * same steps and must end with the same records.
 */
import { IDBFactory } from "../../../web/node_modules/fake-indexeddb/build/esm/index.js";
import { KeatingStorage } from "../../../web/src/keating/storage";

/** When, in which conversation, what: a method of `KeatingStorage` and its arguments. */
type Step = [time: number, session: string | null, method: string, ...args: unknown[]];

/** Names that contain chance get the time in its place. */
const named = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null).replace(/"(\d{13})-[a-z0-9]{1,9}"/g, '"made at $1"'));

/** An order that does not depend on chance either. */
const place = (record: any): string => [record.createdAt, record.id, record.evidence].join(" ");
const sorted = (records: any[]): unknown[] => records.sort((left, right) => (place(left) < place(right) ? -1 : 1));

const STORES = ["goals", "quiz-results", "question-checks", "decks", "card-reviews", "feedback", "learner-state", "turn-judgements"];

export async function run(steps: Step[]): Promise<unknown> {
  const original = { database: Object.getOwnPropertyDescriptor(globalThis, "indexedDB"), Date };
  const factory = new IDBFactory();
  let now = 0;
  globalThis.Date = class extends Date {
    constructor(...args: any[]) { super(...((args.length ? args : [now]) as [number])); }
    static override now() { return now; }
  } as DateConstructor;
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
  try {
    const storage = new KeatingStorage();
    const results: unknown[] = [];
    for (const [time, session, method, ...args] of steps) {
      now = time;
      storage.setCurrentSessionId(session);
      try {
        // JSON has no word for an argument that is left out.
        results.push(named(await (storage as any)[method](...args.map((argument) => argument ?? undefined))));
      } catch (error) {
        results.push({ error: (error as Error).message });
      }
    }
    const saved = await Promise.all(STORES.map(async (name) => [name, sorted(named(await (storage as any).getAll(name)) as any[])]));
    return { results, saved: Object.fromEntries(saved) };
  } finally {
    globalThis.Date = original.Date;
    if (original.database) Object.defineProperty(globalThis, "indexedDB", original.database);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
}
