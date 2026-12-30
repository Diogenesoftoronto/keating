/** Optional, account-scoped proxy memory. Review never delays the teacher. */
import { MEMORY_CATEGORIES, admitMemoryBank, forgetChats, memoryBankPrompt, memoryQuotes, rankedMemoryBank, reviewMemoryCandidates, roomInMemoryBank, type MemoryBank,
  type MemoryAdmissionCandidate, type MemoryAdmissionDecision, type MemoryCategory, type RecalledPassage, type ReviewerMemory,
  type JudgementCaller, type NeedleSearchResult } from "@keating/learner-contracts";
import type { AgentOptions } from "@earendil-works/pi-agent-core";
import { isPrivateForkContextMessage, learnerWordRanges } from "../../../../shared/learner-words";
import { createLocalSetting } from "../local-setting";
import type { NeedleSessionStore } from "../needle-retrieval";
import { notOrganicPublicClient } from "../../notorganic-provider";
import { createWebJudgementRuntime, type WebJudgementRuntime } from "./runtime";
import { createJudgementOperationCaller } from "./operation";
import { webJudgementCalibrationStore } from "./calibration";
import { loadJudgementModelSettings, subscribeJudgementModelSettings } from "../judgement-model";

const preference = createLocalSetting<boolean>({ key: "keating:memory-admission:v1", event: "keating:memory-admission-changed", normalize: value => value === true || value === "true" });
export const webMemoryAdmissionEnabled = () => preference.load();
export const setWebMemoryAdmissionEnabled = (enabled: boolean) => preference.save(enabled);
export const subscribeWebMemoryAdmission = (listener: () => void) => preference.subscribe(listener);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const hash = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, "0")).join("");
const blocks = (message: Record<string, unknown>): string[] => typeof message.content === "string" ? [message.content]
  : Array.isArray(message.content) ? message.content.map(part => object(part) && part.type === "text" && typeof part.text === "string" ? part.text : "") : [];
const messageId = (message: Record<string, unknown>, index: number) => typeof message.id === "string" ? message.id : `index:${index}:timestamp:${message.timestamp}`;
const learner = (message: unknown): message is Record<string, unknown> => object(message) && (message.role === "user" || message.role === "user-with-attachments") && !isPrivateForkContextMessage(message);

/** Recover the complete original message and translate block-relative Needle offsets. */
export async function webMemoryCandidates(result: NeedleSearchResult, store: NeedleSessionStore): Promise<MemoryAdmissionCandidate[]> {
  const passages: RecalledPassage[] = [];
  for (const match of result.matches.slice(0, 4)) {
    const source = match.source;
    if (source.kind !== "learner-message" || !source.sessionId || !source.messageId) continue;
    let location: unknown;
    try { location = JSON.parse(source.id.slice(0, source.id.lastIndexOf(":"))); } catch { continue; }
    if (!Array.isArray(location) || location.length !== 4 || location[0] !== source.sessionId
      || !Number.isSafeInteger(location[1]) || !Number.isSafeInteger(location[3]) || location[1] < 0 || location[3] < 0) continue;
    const session = await store.loadSession(source.sessionId);
    if (!object(session) || session.id !== source.sessionId || session.hiddenAlternative || session.generatedAlternative || !Array.isArray(session.messages)) continue;
    const original = session.messages[location[1]];
    if (!learner(original) || original.timestamp !== location[2] || messageId(original, location[1]) !== source.messageId) continue;
    const parts = blocks(original), part = parts[location[3]], message = parts.join("\n");
    if (typeof part !== "string" || message.length > 4000 || part.slice(source.start, source.end) !== source.text) continue;
    const offset = parts.slice(0, location[3]).reduce((sum, text) => sum + text.length + 1, 0);
    passages.push({ sessionId: source.sessionId, messageId: source.messageId, message, start: offset + source.start, end: offset + source.end });
  }
  return Promise.all(memoryQuotes(passages).map(async quote => ({
    id: await hash(JSON.stringify([quote.sessionId, quote.messageId, quote.message, quote.start, quote.evidence])), ...quote })));
}

export async function webMemorySourceCurrent(candidate: MemoryAdmissionCandidate, store: Pick<NeedleSessionStore, "loadSession">): Promise<boolean> {
  const session = await store.loadSession(candidate.sessionId);
  if (!object(session) || session.id !== candidate.sessionId || session.hiddenAlternative || session.generatedAlternative || !Array.isArray(session.messages)) return false;
  const matches = session.messages.filter((message, index) => learner(message) && messageId(message, index) === candidate.messageId);
  if (matches.length !== 1) return false;
  const parts = blocks(matches[0] as Record<string, unknown>), text = parts.join("\n");
  if (text !== candidate.message || text.slice(candidate.start, candidate.end) !== candidate.evidence) return false;
  let offset = 0;
  return parts.some(part => {
    const from = offset; offset += part.length + 1;
    return learnerWordRanges(part).some(range => candidate.start >= from + range.start && candidate.end <= from + range.end);
  });
}

/** Reviewer corrections: rejected candidates never enter the bank; admitted ones are added by hand. */
export interface MemoryOverrides { rejected: readonly string[]; admitted: readonly ReviewerMemory[] }
interface BankRecord { revision: number; bank: MemoryBank; reviews: readonly { needleModel: string; decisions: readonly MemoryAdmissionDecision[] }[]; overrides: MemoryOverrides }
export type MemoryOverride =
  | { kind: "reject"; candidateId: string }
  | { kind: "admit"; candidate: MemoryAdmissionCandidate; category: MemoryCategory }
  | { kind: "clear"; candidateId: string };
export interface WebMemoryStore {
  read(scope: string): Promise<BankRecord>;
  commit(scope: string, revision: number, bank: MemoryBank, review: BankRecord["reviews"][number], current: () => boolean): Promise<boolean>;
  override?(scope: string, change: MemoryOverride): Promise<void>;
  /** Drops what every account's bank holds from these chats. */
  forget?(sessionIds: readonly string[]): Promise<void>;
  /** Every chat a bank holds something from. */
  sessions?(): Promise<Set<string>>;
}
const OVERRIDE_LIMIT = 128;
const noOverrides = (): MemoryOverrides => ({ rejected: [], admitted: [] });
const empty = (): BankRecord => ({ revision: 0, bank: [], reviews: [], overrides: noOverrides() });
const candidateShape = (value: unknown): value is MemoryAdmissionCandidate => object(value)
  && typeof value.id === "string" && value.id.length <= 128 && typeof value.evidence === "string" && value.evidence.length <= 240
  && typeof value.sessionId === "string" && typeof value.messageId === "string" && typeof value.message === "string" && value.message.length <= 4000
  && Number.isSafeInteger(value.start) && Number.isSafeInteger(value.end) && (value.start as number) >= 0 && (value.end as number) <= value.message.length
  && value.message.slice(value.start as number, value.end as number) === value.evidence;
function overrides(value: unknown): MemoryOverrides {
  if (value === undefined) return noOverrides();
  if (!object(value) || !Array.isArray(value.rejected) || !Array.isArray(value.admitted) || value.rejected.length > OVERRIDE_LIMIT || value.admitted.length > OVERRIDE_LIMIT
    || !value.rejected.every(id => typeof id === "string" && id.length <= 128)
    || !value.admitted.every(row => object(row) && candidateShape(row.candidate) && MEMORY_CATEGORIES.includes(row.category as MemoryCategory))) throw new Error("memory_bank_invalid");
  return { rejected: [...value.rejected as string[]], admitted: structuredClone(value.admitted as ReviewerMemory[]) };
}
function record(value: unknown): BankRecord {
  if (value === undefined) return empty();
  if (!object(value) || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0 || !Array.isArray(value.bank) || !Array.isArray(value.reviews)
    || value.reviews.length > 8 || JSON.stringify(value).length > 2_000_000) throw new Error("memory_bank_invalid");
  const bank = admitMemoryBank(value.bank, [], { entries: {} });
  return { revision: value.revision as number, bank, reviews: value.reviews as BankRecord["reviews"], overrides: overrides(value.overrides) };
}
/** Pure override application; a rejection also removes the candidate from the proxy bank. */
export function applyMemoryOverride(before: BankRecord, change: MemoryOverride): BankRecord {
  const id = change.kind === "admit" ? change.candidate.id : change.candidateId;
  const rejected = before.overrides.rejected.filter(row => row !== id);
  const admitted = before.overrides.admitted.filter(row => row.candidate.id !== id);
  if (change.kind === "reject") rejected.push(id);
  if (change.kind === "admit") admitted.push({ candidate: structuredClone(change.candidate), category: change.category });
  const bank = change.kind === "reject" ? before.bank.filter(row => row.candidate.id !== id) : before.bank;
  return record({ revision: before.revision + 1, bank, reviews: before.reviews,
    overrides: { rejected: rejected.slice(-OVERRIDE_LIMIT), admitted: admitted.slice(-OVERRIDE_LIMIT) } });
}

function withoutChats(before: BankRecord, sessionIds: readonly string[]): BankRecord {
  const after = forgetChats(before, sessionIds);
  const admitted = before.overrides.admitted.filter(row => !sessionIds.includes(row.candidate.sessionId));
  return admitted.length === before.overrides.admitted.length ? after
    : { ...after, revision: before.revision + 1, overrides: { ...before.overrides, admitted } };
}

/** IndexedDB compare-and-swap protects another tab's bank; never shares the explicit profile store. */
export function createIndexedDbWebMemoryStore(factory: IDBFactory = indexedDB, name = "keating-memory-bank-v1"): WebMemoryStore {
  let opened: Promise<IDBDatabase> | undefined;
  const open = () => opened ??= new Promise((resolve, reject) => {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("banks");
    request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); opened = undefined; }; resolve(request.result); };
    request.onerror = () => { opened = undefined; reject(new Error("memory_storage_unavailable")); };
  });
  return {
    async read(scope) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("banks", "readonly"), request = tx.objectStore("banks").get(scope);
        let value: BankRecord;
        request.onsuccess = () => { try { value = record(request.result); } catch { tx.abort(); } };
        tx.oncomplete = () => resolve(value!);
        tx.onerror = tx.onabort = () => reject(new Error("memory_storage_unavailable"));
      });
    },
    async commit(scope, revision, bank, review, current) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("banks", "readwrite"), storage = tx.objectStore("banks"), request = storage.get(scope);
        let saved = false;
        request.onsuccess = () => {
          try {
            const before = record(request.result);
            if (!current() || before.revision !== revision) { tx.abort(); return; }
            const next = record({ revision: revision + 1, bank, reviews: [...before.reviews, structuredClone(review)].slice(-8), overrides: before.overrides });
            storage.put(next, scope); saved = true;
          } catch { tx.abort(); }
        };
        tx.oncomplete = () => resolve(saved);
        tx.onabort = () => resolve(false);
        tx.onerror = () => reject(new Error("memory_storage_unavailable"));
      });
    },
    async override(scope, change) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("banks", "readwrite"), storage = tx.objectStore("banks"), request = storage.get(scope);
        request.onsuccess = () => {
          try { storage.put(applyMemoryOverride(record(request.result), change), scope); } catch { tx.abort(); }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(new Error("memory_storage_unavailable"));
      });
    },
    async sessions() {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("banks", "readonly"), request = tx.objectStore("banks").getAll();
        tx.oncomplete = () => resolve(new Set(request.result.flatMap(value => {
          try {
            const { bank, reviews, overrides } = record(value);
            return [...bank.map(row => row.candidate), ...overrides.admitted.map(row => row.candidate), ...reviews.flatMap(review => review.decisions.map(row => row.candidate))].map(row => row.sessionId);
          } catch { return []; }
        })));
        tx.onerror = tx.onabort = () => reject(new Error("memory_storage_unavailable"));
      });
    },
    async forget(sessionIds) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("banks", "readwrite"), request = tx.objectStore("banks").openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          try {
            const before = record(cursor.value), after = withoutChats(before, sessionIds);
            if (after !== before) cursor.update(after);
          } catch { /* Another account's unreadable bank does not keep the rest from being cleared. */ }
          cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(new Error("memory_storage_unavailable"));
      });
    },
  };
}

interface MemoryRuntime { runtime: WebJudgementRuntime; current: () => boolean }
async function configuredRuntime(): Promise<MemoryRuntime> {
  const store = webJudgementCalibrationStore(); await store.ensureLoaded();
  const generation = store.state().generation, settings = JSON.stringify(loadJudgementModelSettings());
  return { runtime: createWebJudgementRuntime(), current: () => store.current(generation) && JSON.stringify(loadJudgementModelSettings()) === settings };
}
/** Access token is only a volatile freshness guard. Only issuer + stable public account id are stored. */
export function createWebMemoryAccount(options: {
  client?: () => Pick<NonNullable<ReturnType<typeof notOrganicPublicClient>>, "config" | "getSession" | "request"> | null;
  storage?: () => Pick<Storage, "getItem" | "setItem"> | null;
  now?: () => number;
} = {}) {
  let captured: string | undefined, scope: string | null = null, pending: Promise<void> | null = null, retryAfter = 0;
  const now = options.now ?? Date.now;
  const cacheKey = "keating:memory-account-scope:v1";
  const cache = options.storage ?? (() => typeof localStorage === "undefined" ? null : localStorage);
  const session = () => {
    try { const client = (options.client ?? notOrganicPublicClient)(); return { client, token: (() => { const current = client?.getSession(); return current ? current.id ?? current.accessToken : null; })() }; }
    catch { return { client: null, token: null }; }
  };
  const identity = (source: ReturnType<typeof session>) => JSON.stringify([source.client?.config.issuer ?? null, source.token]);
  return {
    current(): string | null { return captured === identity(session()) ? scope : null; },
    refresh(): Promise<void> {
      const source = session();
      const key = identity(source);
      if (captured !== key) { captured = key; scope = source.token ? null : "local-device"; retryAfter = 0; }
      if (!source.token || !source.client) return Promise.resolve();
      if (scope || pending || now() < retryAfter) return pending ?? Promise.resolve();
      const token = source.token, issuer = source.client.config.issuer;
      const current = () => captured === key && identity(session()) === key;
      pending = (async () => {
        try {
          const tokenSha256 = await hash(token);
          if (!current()) return;
          try {
            const text = cache()?.getItem(cacheKey);
            const saved: unknown = text && text.length <= 2048 ? JSON.parse(text) : null;
            if (object(saved) && saved.tokenSha256 === tokenSha256 && saved.issuer === issuer
              && typeof saved.accountId === "string" && !!saved.accountId.trim() && saved.accountId.length <= 256) {
              scope = JSON.stringify([issuer, saved.accountId]); return;
            }
          } catch { /* Storage unavailable: resolve the stable account normally. */ }
          const response = await source.client!.request("/v1/account", { signal: AbortSignal.timeout(5000) });
          const account: unknown = await response.json();
          if (!response.ok || !object(account)) return;
          const id = typeof account.did === "string" ? account.did : account.id;
          if (typeof id !== "string" || !id.trim() || id.length > 256 || !current()) return;
          scope = JSON.stringify([issuer, id]);
          try { cache()?.setItem(cacheKey, JSON.stringify({ tokenSha256, issuer, accountId: id })); } catch { /* Session memory still works. */ }
        } catch { /* Offline signed-in accounts wait for their own known identity. */ }
        finally { if (current() && !scope) retryAfter = now() + 5000; pending = null; }
      })();
      return pending;
    },
  };
}

/** More memories than fit in the 4,000 characters the prompt has for them. */
const PROMPT_ROWS = 20;

/** Lifetime belongs to one agent. Noncooperative inference retains its lease after timeout. */
export function createWebMemoryAdmission(options: {
  sessions: NeedleSessionStore; current: () => boolean; requestIdentity: () => string;
  account?: ReturnType<typeof createWebMemoryAccount>; store?: WebMemoryStore;
  runtime?: () => Promise<MemoryRuntime>; enabled?: () => boolean; timeoutMs?: number;
  subscribe?: (listener: () => void) => () => void;
  /** Observes every reviewed decision, whether or not the bank write won. */
  onDecisions?: (decisions: readonly MemoryAdmissionDecision[], scope: string, committed: boolean) => void;
}) {
  const account = options.account ?? createWebMemoryAccount(), enabled = options.enabled ?? webMemoryAdmissionEnabled;
  let database: WebMemoryStore | undefined = options.store;
  const storage = () => database ??= createIndexedDbWebMemoryStore();
  let disposed = false, generation = 0, active: AbortController | undefined, pending = Promise.resolve();
  const leases = new Set<Promise<unknown>>();
  const cancel = () => { generation++; active?.abort(); };
  const unsubscribe = options.subscribe ? options.subscribe(cancel) : (() => {
    const a = subscribeWebMemoryAdmission(cancel), b = subscribeJudgementModelSettings(cancel), c = webJudgementCalibrationStore().subscribe(cancel);
    return () => { a(); b(); c(); };
  })();
  const applicable = () => !disposed && enabled() && options.current();
  const refresh = () => { if (applicable()) void account.refresh(); };
  const bounded = async <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => {
    let stop!: () => void;
    const abort = new Promise<never>((_, reject) => { stop = () => reject(new Error("cancelled")); signal.addEventListener("abort", stop, { once: true }); if (signal.aborted) stop(); });
    try { return await Promise.race([work, abort]); } finally { signal.removeEventListener("abort", stop); }
  };
  async function exact(candidates: readonly MemoryAdmissionCandidate[], signal: AbortSignal): Promise<boolean> {
    for (const candidate of candidates) if (!await bounded(webMemorySourceCurrent(candidate, options.sessions), signal)) return false;
    return true;
  }
  /**
   * The first memories, in the order given, whose original message still reads the same. Each chat is opened once, and
   * one that does not open in time costs only its own memories.
   */
  async function unchanged<T extends { candidate: MemoryAdmissionCandidate }>(rows: readonly T[], signal: AbortSignal): Promise<{ kept: T[]; unread: number }> {
    const opened = new Map<string, Promise<unknown>>();
    const chats = { loadSession(id: string) {
      const chat = opened.get(id) ?? options.sessions.loadSession(id);
      opened.set(id, chat);
      return chat;
    } };
    const kept: T[] = [];
    let read = 0;
    while (read < rows.length && kept.length < PROMPT_ROWS && !signal.aborted) {
      const next = rows.slice(read, read + PROMPT_ROWS);
      read += next.length;
      const same = await Promise.all(next.map(row => bounded(webMemorySourceCurrent(row.candidate, chats), signal).catch(() => false)));
      kept.push(...next.filter((_, index) => same[index]));
    }
    return { kept, unread: rows.length - read };
  }
  /** Every extractor uses the same calibrated admission and original-source checks. */
  function reviewCandidates(load: () => Promise<MemoryAdmissionCandidate[]>, model: string, retrievalCurrent: () => boolean): void {
      refresh();
      const scope = account.current();
      if (!applicable() || !scope || leases.size || active || !retrievalCurrent()) return;
      const epoch = generation, request = options.requestIdentity(), abort = new AbortController(); active = abort;
      const current = () => applicable() && generation === epoch && !abort.signal.aborted && account.current() === scope
        && options.requestIdentity() === request && retrievalCurrent();
      const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? 30_000);
      pending = (async () => {
        try {
          const candidates = await bounded(load(), abort.signal);
          if (!candidates.length || !current() || !await exact(candidates, abort.signal)) return;
          const configured = await bounded((options.runtime ?? configuredRuntime)(), abort.signal);
          // Calibration loading can publish a configuration event; a later retrieval retries safely.
          if (!current() || !configured.current()) return;
          const before = await bounded(storage().read(scope), abort.signal);
          const tiers = configured.runtime.policy.tiers.map(tier => ({ ...tier, call: ((request, signal) => {
            const promise = Promise.resolve().then(() => tier.call(request, signal));
            leases.add(promise); void promise.finally(() => leases.delete(promise)).catch(() => {}); return promise;
          }) as JudgementCaller }));
          const leasedOperation = createJudgementOperationCaller({ runtime: { ...configured.runtime, policy: { ...configured.runtime.policy, tiers } }, accept: () => true });
          const guardedCall: JudgementCaller = (request, signal) => current() && configured.current() ? leasedOperation(request, signal)
            : Promise.resolve({ ok: false, error: { code: "cancelled", retryable: false } });
          const decisions = await bounded(reviewMemoryCandidates(candidates, guardedCall, configured.runtime.policy.calibration, abort.signal), abort.signal);
          if (!current() || !configured.current() || !await exact(candidates, abort.signal) || !current()) return;
          // A reviewer rejection outranks a later model admission of the same passage.
          const rejected = new Set(before.overrides.rejected);
          const admissible = decisions.filter(row => !rejected.has(row.candidate.id));
          const existing = await bounded(roomInMemoryBank(before.bank, admissible.filter(row => row.accepted).length,
            candidate => webMemorySourceCurrent(candidate, options.sessions)), abort.signal);
          const bank = admitMemoryBank(existing, admissible, configured.runtime.policy.calibration);
          const committed = await bounded(storage().commit(scope, before.revision, bank, { needleModel: model, decisions }, () => current() && configured.current()), abort.signal);
          try { options.onDecisions?.(decisions, scope, committed); } catch { /* Observers cannot alter admission. */ }
        } catch { /* Optional review never changes reply delivery or explicit profile facts. */ }
        finally { clearTimeout(timer); if (active === abort) active = undefined; }
      })();
    }
  return {
    refresh,
    /** The recall owner supplies a model/source generation guard valid beyond retrieval. */
    review(result: NeedleSearchResult, retrievalCurrent: () => boolean): void {
      const source = structuredClone(result);
      reviewCandidates(() => webMemoryCandidates(source, options.sessions), source.model, retrievalCurrent);
    },
    reviewExtracted(candidates: readonly MemoryAdmissionCandidate[], model: string, sourceCurrent: () => boolean): void {
      const source = structuredClone(candidates.slice(0, 4));
      reviewCandidates(async () => [...source], model, sourceCurrent);
    },
    /** Only bounded local reads may delay prompt assembly; admission and identity HTTP never do. */
    async prompt(): Promise<string> {
      refresh(); const scope = account.current();
      if (!applicable() || !scope) return "";
      const epoch = generation, request = options.requestIdentity(), abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 200);
      const current = () => applicable() && epoch === generation && account.current() === scope && request === options.requestIdentity();
      try {
        const saved = await bounded(storage().read(scope), abort.signal);
        const rejected = new Set(saved.overrides.rejected);
        const estimates = rankedMemoryBank(saved.bank.filter(row => !rejected.has(row.candidate.id)));
        const { kept, unread } = await unchanged<ReviewerMemory | MemoryAdmissionDecision>([...saved.overrides.admitted, ...estimates], abort.signal);
        const confirmed = new Set(kept);
        const prompt = current() ? memoryBankPrompt(estimates.filter(row => confirmed.has(row)), 4000,
          saved.overrides.admitted.filter(row => confirmed.has(row)), unread) : "";
        return prompt ? `\n\n${prompt}` : "";
      } catch { return ""; } finally { clearTimeout(timer); }
    },
    applicable,
    captureRequest: () => { refresh(); return { request: options.requestIdentity(), scope: account.current() }; },
    requestCurrent: (captured: { request: string; scope: string | null }) => !disposed && options.current()
      && captured.request === options.requestIdentity() && captured.scope === account.current(),
    settled: () => pending,
    dispose() { disposed = true; cancel(); unsubscribe(); },
  };
}
export type WebMemoryAdmission = ReturnType<typeof createWebMemoryAdmission>;
export function withWebMemoryBank(stream: NonNullable<AgentOptions["streamFn"]>, memory: WebMemoryAdmission): NonNullable<AgentOptions["streamFn"]> {
  return (model, context, options) => {
    if (!memory.applicable()) return stream(model, context, options);
    return (async () => {
      const captured = memory.captureRequest();
      const prompt = await memory.prompt(); options?.signal?.throwIfAborted();
      if (!memory.requestCurrent(captured)) throw new DOMException("The learner request changed while memory was loading.", "AbortError");
      return stream(model, prompt ? { ...context, systemPrompt: `${context.systemPrompt ?? ""}${prompt}` } : context, options);
    })();
  };
}

let sharedStore: WebMemoryStore | undefined;
let sharedAccount: ReturnType<typeof createWebMemoryAccount> | undefined;
/** The memory account signed in on this device, or null while it cannot be resolved. */
export async function currentWebMemoryScope(account = sharedAccount ??= createWebMemoryAccount()): Promise<string | null> {
  await account.refresh();
  return account.current();
}
/** Apply a reviewer correction to the memory the tutor sees on later turns. */
export async function applyWebMemoryOverride(scope: string, change: MemoryOverride, store: WebMemoryStore = sharedStore ??= createIndexedDbWebMemoryStore()): Promise<void> {
  if (!store.override) throw new Error("memory_storage_unavailable");
  await store.override(scope, change);
}
/** Drops everything saved from chats that were deleted, whichever account they were saved under. */
export const webMemorySessions = async (store: WebMemoryStore = createIndexedDbWebMemoryStore()): Promise<Set<string>> => await store.sessions?.() ?? new Set();
export async function forgetWebMemories(sessionIds: readonly string[], store: WebMemoryStore = createIndexedDbWebMemoryStore()): Promise<void> {
  if (sessionIds.length) await store.forget?.(sessionIds);
}
