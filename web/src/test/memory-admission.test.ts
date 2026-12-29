import { expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { admitMemoryBank, memoryAdmissionQuestions, questionDigest, reviewMemoryCandidates, thresholdKey, type JudgementCaller, type MemoryBank, type NeedleSearchResult } from "@keating/learner-contracts";
import { createIndexedDbWebMemoryStore, createWebMemoryAdmission, createWebMemoryAccount, forgetWebMemories, webMemoryCandidates, withWebMemoryBank } from "../keating/judgement/memory-admission";
import { attachmentText } from "../keating/attachment-text";
import { desktopNeedleSources, type NeedleSessionStore } from "../keating/needle-retrieval";
import type { WebJudgementRuntime } from "../keating/judgement/runtime";
import type { AgentOptions } from "@earendil-works/pi-agent-core";

const backend = { backend: "system-one" as const, model: "jev-1.13.0", calibrationSha256: "a".repeat(64) };
const calibration = { entries: Object.fromEntries(Object.values(memoryAdmissionQuestions()).map(question => [thresholdKey(backend, questionDigest(question)), { deferBelow: 0.7, actAtOrAbove: 0.9 }])) };
const answer: JudgementCaller = async () => ({ ok: true, response: { backend, answers: {
  worth: { type: "noul", noul: 0.96 }, category: { type: "choice", choice: "interest", confidence: 0.95,
    probabilities: Object.fromEntries(Object.keys(memoryAdmissionQuestions().category.criteria).map(key => [key, key === "interest" ? 1 : 0])) },
} } });
function fixture(timeoutMs = 1000) {
  let messages: Array<Record<string, unknown>> = [{ id: "learner", role: "user", content: "I enjoy astronomy.", timestamp: 1 }];
  const sessions: NeedleSessionStore = { async getAllMetadata() { return [{ id: "past" }]; }, async loadSession(id) { return id === "past" ? { id, messages: structuredClone(messages) } : null; } };
  const store = createIndexedDbWebMemoryStore(new IDBFactory());
  let scope = "account-a", enabled = true, valid = true, request = "turn-a", retrieval = true, calls = 0, fitted = true;
  let call: JudgementCaller = answer, invalidation = () => {};
  const runtime = (): WebJudgementRuntime => ({ settings: { backend: "hosted", localModelId: "local-model", gatewayPath: "/api/judgement" },
    policy: { calibration: fitted ? calibration : { entries: {} }, tiers: [{ key: backend, call: (request, signal) => { calls++; return call(request, signal); } }] } });
  const controller = createWebMemoryAdmission({ sessions, store, timeoutMs, enabled: () => enabled, current: () => true, requestIdentity: () => request,
    account: { current: () => scope, refresh: async () => {} }, runtime: async () => ({ runtime: runtime(), current: () => valid }),
    subscribe(listener) { invalidation = listener; return () => {}; } });
  const result = async (): Promise<NeedleSearchResult> => ({ model: "needle-pinned", considered: 1,
    matches: (await desktopNeedleSources(sessions, 10)).map(source => ({ source, relativeScore: 1, marginToNext: null })) });
  return { controller, store, sessions, result, review: async () => { controller.review(await result(), () => retrieval); await controller.settled(); },
    calls: () => calls, replace: (value: typeof messages) => { messages = value; }, setCall: (value: JudgementCaller) => { call = value; },
    setScope: (value: string) => { scope = value; }, setRequest: (value: string) => { request = value; },
    revoke: () => { enabled = false; invalidation(); }, invalidate: () => { valid = false; }, setRetrieval: (value: boolean) => { retrieval = value; }, unfitted: () => { fitted = false; } };
}

test("extracts intact quotes with complete multi-block learner context and exact translated offsets", async () => {
  const f = fixture();
  f.replace([{ role: "assistant", content: "not learner evidence", timestamp: 1 }, { id: "learner", role: "user", timestamp: 2,
    content: [{ type: "text", text: "Some context." }, { type: "image", data: "private" }, { type: "text", text: "I enjoy astronomy." }] }]);
  const candidates = await webMemoryCandidates(await f.result(), f.sessions);
  const astronomy = candidates.find(row => row.evidence === "I enjoy astronomy.")!;
  expect(astronomy.message).toBe("Some context.\n\nI enjoy astronomy.");
  expect(astronomy.message.slice(astronomy.start, astronomy.end)).toBe(astronomy.evidence);
  expect(JSON.stringify(candidates)).not.toContain("private"); expect(JSON.stringify(candidates)).not.toContain("not learner evidence");
  f.replace([{ id: "learner", role: "user", content: "x".repeat(4001), timestamp: 1 }]);
  expect(await webMemoryCandidates(await f.result(), f.sessions)).toEqual([]); f.controller.dispose();
});

test("whole sentences are reviewed: decimals stay together and a greeting does not take the only place", async () => {
  const f = fixture();
  f.replace([{ id: "learner", role: "user", content: "Hi! Can you help me with algebra? I have 1.5 hours a week for maths.", timestamp: 1 }]);
  expect((await webMemoryCandidates(await f.result(), f.sessions)).map(row => row.evidence))
    .toEqual(["I have 1.5 hours a week for maths.", "Hi!", "Can you help me with algebra?"]);
  const long = `${"word ".repeat(98)}I prefer worked examples to long explanations.`;
  f.replace([{ id: "learner", role: "user", content: long, timestamp: 1 }]);
  expect(await webMemoryCandidates(await f.result(), f.sessions)).toEqual([]); f.controller.dispose();
});

test("text the learner attached, quoted or imported cannot become their memory, whoever extracted it", async () => {
  const attached = "I grew up in Kenya and love athletics.";
  for (const [message, marker] of [[attachmentText("essay.md", "text/markdown", attached), {}], [attached, { keatingPrivateFork: { version: 1, kind: "imported-context", source: null } }]] as const) {
    const f = fixture(); f.replace([{ id: "learner", role: "user", content: message, timestamp: 1, ...marker }]);
    const start = message.indexOf(attached), candidate = { id: "c1", evidence: attached, sessionId: "past", messageId: "learner", message, start, end: start + attached.length };
    f.controller.reviewExtracted([candidate], "extractor", () => true); await f.controller.settled();
    expect(f.calls()).toBe(0); expect((await f.store.read("account-a")).bank).toEqual([]); f.controller.dispose();
  }
});

test("a deleted chat leaves every account's bank and recent reviews, and a review under way cannot put it back", async () => {
  const f = fixture(); await f.review(); f.setScope("account-b"); await f.review();
  expect(JSON.stringify([await f.store.read("account-a"), await f.store.read("account-b")])).toContain("astronomy");
  const before = await f.store.read("account-a");
  await forgetWebMemories(["another"], f.store);
  expect(await f.store.read("account-a")).toEqual(before);
  await forgetWebMemories(["past"], f.store);
  for (const scope of ["account-a", "account-b"]) {
    const saved = await f.store.read(scope);
    expect(saved.bank).toEqual([]); expect(JSON.stringify(saved)).not.toContain("astronomy");
  }
  expect(await f.store.commit("account-a", before.revision, before.bank, before.reviews[0]!, () => true)).toBe(false);
  expect((await f.store.read("account-a")).bank).toEqual([]); f.controller.dispose();
});

test("review writes account-scoped raw receipts and prompt rereads original learner evidence", async () => {
  const f = fixture(); await f.review();
  const saved = await f.store.read("account-a");
  expect(saved.bank).toHaveLength(1); expect(saved.reviews).toHaveLength(1);
  expect(saved.bank[0]!.answers!.worth.noul).toBe(0.96);
  expect(await f.controller.prompt()).toContain('"confidence":0.65');
  expect(await f.controller.prompt()).toContain("I enjoy astronomy.");
  expect((await f.store.read("account-b")).bank).toEqual([]);
  f.replace([{ id: "learner", role: "user", content: "I dislike astronomy.", timestamp: 1 }]);
  expect(await f.controller.prompt()).toBe(""); f.controller.dispose();
});

test("uncalibrated reviews stay receipts and cannot create durable proxy memories", async () => {
  const f = fixture(); f.unfitted(); await f.review();
  const saved = await f.store.read("account-a");
  expect(saved.bank).toEqual([]); expect(saved.reviews[0]!.decisions[0]!.reason).toBe("uncalibrated");
  expect(await f.controller.prompt()).toBe(""); f.controller.dispose();
});

test("external exact extraction candidates use the same calibration and source gates as recall", async () => {
  for (const calibrated of [true, false]) {
    const f = fixture();
    const candidates = await webMemoryCandidates(await f.result(), f.sessions);
    if (!calibrated) f.unfitted();
    f.controller.reviewExtracted(candidates, "extraction-clairic/clairic-v1", () => true);
    await f.controller.settled();
    const saved = await f.store.read("account-a");
    expect(saved.bank.length).toBe(calibrated ? 1 : 0);
    expect(saved.reviews[0]?.needleModel).toBe("extraction-clairic/clairic-v1");
    f.replace([{ id: "learner", role: "user", content: "Edited source", timestamp: 1 }]);
    f.controller.reviewExtracted(candidates, "extraction-clairic/clairic-v1", () => true);
    await f.controller.settled();
    expect((await f.store.read("account-a")).reviews).toHaveLength(1);
    f.controller.dispose();
  }
});

test("source, account, turn, calibration, retrieval and opt-in changes reject late writes", async () => {
  for (const change of [
    (f: ReturnType<typeof fixture>) => f.replace([{ id: "learner", role: "user", content: "Edited source", timestamp: 1 }]),
    (f: ReturnType<typeof fixture>) => f.setScope("account-b"),
    (f: ReturnType<typeof fixture>) => f.setRequest("turn-b"),
    (f: ReturnType<typeof fixture>) => f.invalidate(),
    (f: ReturnType<typeof fixture>) => f.setRetrieval(false),
    (f: ReturnType<typeof fixture>) => f.revoke(),
  ]) {
    const f = fixture();
    f.setCall(async (request, signal) => { change(f); return answer(request, signal); });
    await f.review(); expect((await f.store.read("account-a")).bank).toEqual([]); f.controller.dispose();
  }
});

test("hung backend keeps its lease after deadline and cannot accumulate background calls", async () => {
  const f = fixture(5); let release!: () => void;
  f.setCall(async (request, signal) => { await new Promise<void>(resolve => { release = resolve; }); return answer(request, signal); });
  await f.review(); expect(f.calls()).toBe(1);
  await f.review(); expect(f.calls()).toBe(1);
  release(); await new Promise(resolve => setTimeout(resolve, 0));
  f.setCall(answer); await f.review(); expect(f.calls()).toBe(2); f.controller.dispose();
});

test("IndexedDB compare-and-swap prevents lost updates between controllers", async () => {
  const f = fixture(); await f.review(); const before = await f.store.read("account-a");
  const review = before.reviews[0]!;
  const results = await Promise.all([f.store.commit("account-a", before.revision, before.bank, review, () => true),
    f.store.commit("account-a", before.revision, before.bank, review, () => true)]);
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(await f.store.commit("account-a", before.revision + 1, before.bank, review, () => false)).toBe(false);
  expect((await f.store.read("account-a")).revision).toBe(before.revision + 1); f.controller.dispose();
});

test("provider wrapper preserves baseline synchronously when off, and never waits for judgement", async () => {
  const f = fixture(); f.revoke(); const context = { systemPrompt: "Explicit profile and session", messages: [] };
  const sentinel = {} as never; let received: unknown;
  const stream = ((_model, ctx) => { received = ctx; return sentinel; }) as NonNullable<AgentOptions["streamFn"]>;
  expect(withWebMemoryBank(stream, f.controller)({} as never, context)).toBe(sentinel); expect(received).toBe(context);
  f.controller.dispose();
  const live = fixture(); await live.review();
  await withWebMemoryBank(stream, live.controller)({} as never, context);
  expect((received as typeof context).systemPrompt).toStartWith(context.systemPrompt);
  expect((received as typeof context).systemPrompt).toContain("I enjoy astronomy.");
  expect(context.systemPrompt).toBe("Explicit profile and session"); live.controller.dispose();
});

test("provider dispatch rejects a tutor/question change during asynchronous memory loading", async () => {
  const f = fixture(); await f.review();
  const read = f.store.read;
  f.store.read = async scope => { const saved = await read(scope); f.setRequest("edited-question"); return saved; };
  let dispatched = false;
  const stream = (() => { dispatched = true; return {} as never; }) as NonNullable<AgentOptions["streamFn"]>;
  await expect(withWebMemoryBank(stream, f.controller)({} as never, { messages: [] })).rejects.toThrow("learner request changed");
  expect(dispatched).toBe(false); f.controller.dispose();
});

test("stable account cache permits offline reload without storing a token, and failures retry after backoff", async () => {
  const values = new Map<string, string>();
  const storage = () => ({ getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } });
  let token = "secret-access-token", calls = 0, offline = false, now = 0;
  const client = () => ({ config: { issuer: "https://accounts.example" }, getSession: () => ({ accessToken: token }),
    request: async () => { calls++; if (offline) throw new Error("offline"); return Response.json({ id: "public-account-id" }); } }) as never;
  const first = createWebMemoryAccount({ client, storage, now: () => now });
  await first.refresh(); expect(first.current()).toBe(JSON.stringify(["https://accounts.example", "public-account-id"]));
  expect(JSON.stringify([...values.values()])).not.toContain("secret-access-token");
  offline = true;
  const reload = createWebMemoryAccount({ client, storage, now: () => now });
  await reload.refresh(); expect(reload.current()).toBe(first.current()); expect(calls).toBe(1);
  token = "new-secret-token"; expect(reload.current()).toBeNull();
  await reload.refresh(); expect(reload.current()).toBeNull(); expect(calls).toBe(2);
  await reload.refresh(); expect(calls).toBe(2);
  now = 5001; offline = false; await reload.refresh(); expect(calls).toBe(3);
  expect(reload.current()).toBe(JSON.stringify(["https://accounts.example", "public-account-id"]));
});

/** A bank of memories, one per saved chat, and a controller that opens those chats through `open`. */
async function savedMemories(count: number, open: (id: string, chat: unknown) => Promise<unknown>) {
  const chat = (index: number) => ({ id: `chat-${index}`, messages: [{ id: "learner", role: "user", content: `I enjoy subject number ${index}.`, timestamp: 1 }] });
  let bank: MemoryBank = [];
  for (let index = 0; index < count; index += 1) {
    const { id: sessionId, messages: [{ content }] } = chat(index);
    const decisions = await reviewMemoryCandidates([{ id: `memory-${index}`, evidence: content, message: content, sessionId, messageId: "learner", start: 0, end: content.length }], answer, calibration);
    bank = admitMemoryBank(bank, decisions, calibration);
  }
  const store = createIndexedDbWebMemoryStore(new IDBFactory());
  await store.commit("account-a", 0, bank, { needleModel: "needle-pinned", decisions: [] }, () => true);
  const opened: string[] = [];
  const sessions: NeedleSessionStore = { getAllMetadata: async () => [],
    async loadSession(id) { opened.push(id); return open(id, chat(Number(id.slice("chat-".length)))); } };
  const controller = createWebMemoryAdmission({ sessions, store, enabled: () => true, current: () => true, requestIdentity: () => "turn",
    account: { current: () => "account-a", refresh: async () => {} }, subscribe: () => () => {},
    runtime: async () => ({ runtime: { settings: { backend: "hosted", localModelId: "local-model", gatewayPath: "/api/judgement" },
      policy: { calibration, tiers: [{ key: backend, call: answer }] } }, current: () => true }) });
  return { controller, store, opened };
}

test("a large memory still reaches the tutor when saved chats take a while to open", async () => {
  const { controller, opened } = await savedMemories(60, async (_id, chat) => { await Bun.sleep(15); return chat; });
  const prompt = await controller.prompt();
  expect(prompt).toContain("I enjoy subject number 0.");
  expect(prompt.match(/"quote"/g)!.length).toBeGreaterThan(5);
  expect(Number(prompt.match(/Omitted memories: (\d+)/)![1])).toBe(60 - prompt.match(/"quote"/g)!.length);
  expect(opened.length).toBeLessThan(60);
  controller.dispose();
});

test("a chat that does not open costs only its own memory", async () => {
  const { controller } = await savedMemories(3, (id, chat) => id === "chat-0" ? new Promise(() => {}) : Promise.resolve(chat));
  const prompt = await controller.prompt();
  expect(prompt).not.toContain("subject number 0");
  expect(prompt).toContain("subject number 1"); expect(prompt).toContain("subject number 2");
  controller.dispose();
});

test("memories of deleted chats make room for new ones", async () => {
  const fresh = "I enjoy astronomy.";
  const { controller, store } = await savedMemories(128, async (id) => id === "chat-new" || id === "chat-5"
    ? { id, messages: [{ id: "learner", role: "user", content: id === "chat-new" ? fresh : "I enjoy subject number 5.", timestamp: 1 }] } : null);
  controller.reviewExtracted([{ id: "new", evidence: fresh, message: fresh, sessionId: "chat-new", messageId: "learner", start: 0, end: fresh.length }], "extractor", () => true);
  await controller.settled();
  const kept = (await store.read("account-a")).bank.map((row) => row.candidate.id);
  expect(kept).toContain("new"); expect(kept).toContain("memory-5"); expect(kept).toHaveLength(128);
  controller.dispose();
});
