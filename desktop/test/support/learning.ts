/**
 * A learner's work, done with the web app's own storage. The Rust store does the
 * same steps and must end with the same records.
 */
import type { UiDocument } from "../../../packages/learner-contracts/src/ui.js";
import { IDBFactory } from "../../../web/node_modules/fake-indexeddb/build/esm/index.js";
import { DEFAULT_JUDGEMENT_MODEL_SETTINGS } from "../../../web/src/keating/judgement-model";
import { createWebJudgementRuntime } from "../../../web/src/keating/judgement/runtime";
import { dispatchSharedUiAction, type SharedUiActionIntent } from "../../../web/src/keating/openui/shared-actions";
import { buildKeatingPortableDataBundleFromSources, parseKeatingPortableDataBundle } from "../../../web/src/keating/portable-data";
import { KeatingStorage } from "../../../web/src/keating/storage";

/** When, in which conversation, what: a method of `KeatingStorage` and its arguments. */
type Step = [time: number, session: string | null, method: string, ...args: unknown[]];
/** When, in which conversation, what the learner did in the activity. */
type Did = [time: number, session: string | null, intent: SharedUiActionIntent];

/** Names that contain chance get the time in its place. */
const named = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null).replace(/"(\d{13})-[a-z0-9]{1,9}"/g, '"made at $1"'));

/** An order that does not depend on chance either. */
const place = (record: any): string => [record.createdAt, record.id, record.evidence].join(" ");
const sorted = (records: any[]): unknown[] => records.sort((left, right) => (place(left) < place(right) ? -1 : 1));

const STORES = ["goals", "quiz-results", "question-checks", "decks", "card-reviews", "feedback", "learner-state", "turn-judgements"];

const call = (storage: KeatingStorage, [, , method, ...args]: Step): Promise<unknown> =>
  // JSON has no word for an argument that is left out.
  (storage as any)[method](...args.map((argument) => argument ?? undefined));

/** Does the steps in a new storage, each at its time, and gives everything that is saved in these stores afterwards. */
async function during<S extends Step | Did | null>(steps: S[], stores: string[], work: (storage: KeatingStorage, step: S) => Promise<void>) {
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
    for (const step of steps) {
      now = step?.[0] ?? 0;
      storage.setCurrentSessionId(step?.[1] ?? null);
      await work(storage, step);
    }
    const saved = await Promise.all(stores.map(async (name) => [name, sorted(named(await (storage as any).getAll(name)) as any[])]));
    return Object.fromEntries(saved) as Record<string, any[]>;
  } finally {
    globalThis.Date = original.Date;
    if (original.database) Object.defineProperty(globalThis, "indexedDB", original.database);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
}

export async function run(steps: Step[]): Promise<unknown> {
  const results: unknown[] = [];
  const saved = await during(steps, STORES, async (storage, step) => {
    try {
      results.push(named(await call(storage, step)));
    } catch (error) {
      results.push({ error: (error as Error).message });
    }
  });
  return { results, saved };
}

/**
 * Work in one activity, and the records that follow from it. Every deed arrives twice, as it does when the app closes
 * before the tutor has heard of it. `done` has the numbers of those that the activity took.
 */
export async function lesson(document: UiDocument, steps: Array<Step | Did>): Promise<unknown> {
  const reader = createWebJudgementRuntime({ settings: { ...DEFAULT_JUDGEMENT_MODEL_SETTINGS, backend: "off" } });
  const texts = new Map<string, string>();
  const shelf = { getItem: (key: string) => texts.get(key) ?? null, setItem: (key: string, text: string) => void texts.set(key, text) };
  const done: number[] = [];
  let current = document;
  const saved = await during(steps, [...STORES, "lesson-plans"], async (storage, step) => {
    if (typeof step[2] === "string") return void await call(storage, step as Step);
    let did;
    try { did = dispatchSharedUiAction(shelf, current, step[2] as SharedUiActionIntent); } catch { return; }
    done.push(steps.indexOf(step));
    current = did.document;
    for (const replayed of [false, true]) {
      const result = await storage.materializeCanonicalOpenUiAction(did.action, did.sourceDocument, did.receipt.createdAt, reader);
      if (result.replayed !== replayed) throw new Error("The second time counted too.");
      await storage.waitForQuestionJudgements();
      await storage.getLearnerState();
    }
  });
  // What a second reader thinks of an open answer is no part of this.
  for (const check of saved["question-checks"]!) delete check.judgement;
  return { done, saved };
}

/** What an app that was empty has after it brought in a file: the list of conversations, and all records. */
export async function carried(file: unknown): Promise<unknown> {
  const { sessions, storage: records } = parseKeatingPortableDataBundle(file);
  const saved = await during([null], [...STORES, "lesson-plans"], async (storage) => void await storage.importPortableData(records));
  return { sessions: buildKeatingPortableDataBundleFromSources({ sessions, storage: records }).sessions.map((session) => session.metadata), saved };
}
