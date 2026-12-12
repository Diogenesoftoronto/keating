import { describe, expect, it, test } from "bun:test";
import { PassThrough } from "node:stream";
import { H3 } from "h3";
import tavusCreate from "../../server/api/tavus/conversations/index.post";
import tavusEnd from "../../server/api/tavus/conversations/[conversationId]/end.post";
import { IDBFactory } from "fake-indexeddb";
import { NotOrganicPublicClient } from "../notorganic-provider/public-client";
import { createGptLiveRelay, safeGptLiveUpgradeError } from "../../server/utils/gpt-live-relay";
import { createTavusConversation, TavusServerError } from "../../server/utils/tavus";
import { classifyLiveFailure } from "../keating/live-errors";
import { startGptLiveSession } from "../keating/speech-providers/gpt-live";
import { relayedVerificationDenial } from "../keating/speech-providers/relayed-denial";
import { startTavusLiveSession } from "../keating/speech-providers/tavus-live";
import { DEFAULT_WEB_SPEECH_SETTINGS, type LiveSpeechRequest } from "../keating/speech";

const ENV = { NOTORGANIC_ENABLED: "true", NOTORGANIC_ISSUER: "https://provider.test", NOTORGANIC_MAX_COST_MICROUSD: "100000" };
function useRouteEnv() {
	const previous = Object.keys(ENV).map(key => [key, process.env[key]] as const);
	Object.assign(process.env, ENV);
	return () => {
		for (const [key, value] of previous) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};
}

const AUTH = "DPoP account-capability";
const request = (providerId: "gpt-live" | "tavus"): LiveSpeechRequest => ({
	settings: { ...DEFAULT_WEB_SPEECH_SETTINGS, providerId, model: providerId === "gpt-live" ? "gpt-live-1" : "" },
	getApiKey: async () => undefined,
});

function observer() {
	const seen: Array<{ status: number; body: unknown; support: string | null; authorization: string | null }> = [];
	const client = {
		async observeVerificationResponse(response: Response, authorization: string | null) {
			seen.push({ status: response.status, body: await response.json(), support: response.headers.get("x-notorganic-support-id"), authorization });
			return undefined;
		},
	};
	const observe: typeof relayedVerificationDenial = (denial, authorization) => relayedVerificationDenial(denial, authorization, client);
	return { seen, observe };
}

const DENIALS = [[403, "email_not_verified"], [503, "verification_unknown"], [412, "verification_unknown"]] as const;

describe("the Live routes keep a typed verification denial", () => {
	test.each(DENIALS)("GPT Live relay: %s %s, in each body shape", (status, code) => {
		for (const body of [{ error: code }, { code }, { error: { code, message: "SECRET" } }]) {
			const error = safeGptLiveUpgradeError(status, JSON.stringify(body), "sup_fixture");
			expect(error).toMatchObject({ code, status, supportId: "sup_fixture" });
			expect(error.message).not.toContain("SECRET");
		}
	});

	it("GPT Live relay: the same code with another status is not a denial", () => {
		expect(safeGptLiveUpgradeError(500, '{"error":"email_not_verified"}').code).toBe("live_upstream_rejected");
		expect(safeGptLiveUpgradeError(403, '{"error":"verification_unknown"}').code).toBe("live_upstream_rejected");
	});

	test.each(DENIALS)("Tavus proxy: %s %s", async (status, code) => {
		const failure = await createTavusConversation({ authorization: AUTH, dpop: "proof" }, {
			env: ENV,
			fetch: (async () => Response.json({ error: code }, { status, headers: { "x-notorganic-support-id": "sup_fixture" } })) as unknown as typeof fetch,
		}).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(TavusServerError);
		expect(failure).toMatchObject({ statusCode: status, denial: { code, supportId: "sup_fixture" } });
	});

	it("Tavus app route: the response body carries the pair the browser reads", async () => {
		const original = globalThis.fetch;
		const restoreEnv = useRouteEnv();
		globalThis.fetch = (async () => Response.json({ error: "verification_unknown" }, { status: 412 })) as unknown as typeof fetch;
		try {
			const app = new H3();
			app.post("/api/tavus/conversations", tavusCreate);
			const response = await app.fetch(new Request("http://localhost/api/tavus/conversations", {
				method: "POST", headers: { authorization: AUTH, "x-notorganic-dpop": "proof" }, body: "{}",
			}));
			expect(response.status).toBe(412);
			expect(await response.json()).toMatchObject({ data: { code: "verification_unknown" } });
		} finally {
			globalThis.fetch = original;
			restoreEnv();
		}
	});

	test.each([
		[402, { error: { message: "No credit." } }],
		[402, { error: "email_not_verified" }],
		[502, { error: "verification_unknown" }],
		[403, { error: "verification_unknown" }],
	])("Tavus proxy: %s with %j carries no denial", async (status, body) => {
		const failure = await createTavusConversation({ authorization: AUTH, dpop: "proof" }, {
			env: ENV, fetch: (async () => Response.json(body, { status })) as unknown as typeof fetch,
		}).catch((error: unknown) => error);
		expect((failure as TavusServerError).denial).toBeUndefined();
	});

	it("Tavus end route: the response body carries the pair too", async () => {
		const original = globalThis.fetch;
		const restoreEnv = useRouteEnv();
		globalThis.fetch = (async () => Response.json({ error: "email_not_verified" }, { status: 403 })) as unknown as typeof fetch;
		try {
			const app = new H3();
			app.post("/api/tavus/conversations/:conversationId/end", tavusEnd);
			const response = await app.fetch(new Request("http://localhost/api/tavus/conversations/c_fixture_1/end", {
				method: "POST", headers: { authorization: AUTH, "x-notorganic-dpop": "proof", "x-tavus-termination-token": "token" },
			}));
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ data: { code: "email_not_verified" } });
		} finally {
			globalThis.fetch = original;
			restoreEnv();
		}
	});
});

describe("the browser hands a relayed denial to the observer", () => {
	async function gptLive(event: Record<string, unknown>, before: Record<string, unknown>[] = []) {
		const { seen, observe } = observer();
		let socket!: { onopen?: () => void; onmessage?: (message: { data: string }) => void };
		const started = startGptLiveSession(request("gpt-live"), {
			credentials: async () => ({ type: "keating.live.connect", authorization: AUTH, dpop: "proof", idempotencyKey: "attempt", maxCostMicrousd: 1 }),
			socket: () => (socket = { readyState: 1, bufferedAmount: 0, send() {}, close() {} } as never) as unknown as WebSocket,
			observeDenial: observe,
		}).catch((error: Error) => error);
		await Bun.sleep(0);
		for (const message of [...before, event]) socket.onmessage!({ data: JSON.stringify(message) });
		const error = await started as Error;
		await Bun.sleep(0);
		return { seen, error };
	}

	it("GPT Live: relay envelope", async () => {
		const { seen, error } = await gptLive({ type: "keating.live.error", code: "email_not_verified", status: 403, supportId: "sup_fixture", message: "x" });
		expect(seen).toEqual([{ status: 403, body: { code: "email_not_verified" }, support: "sup_fixture", authorization: AUTH }]);
		expect(classifyLiveFailure(error, { providerId: "gpt-live", model: "gpt-live-1" })).toMatchObject({ kind: "auth", title: "Confirm your email" });
	});

	it("GPT Live: an in-session error event or the relay's own error does not", async () => {
		expect((await gptLive({ type: "error", error: { code: "email_not_verified", message: "x" }, status: 403 })).seen).toEqual([]);
		expect((await gptLive({ type: "keating.live.error", code: "live_upstream_rejected", status: 403, message: "x" })).seen).toEqual([]);
	});

	it("GPT Live: a mismatched pair, or a denial claimed after ready, is not observed", async () => {
		expect((await gptLive({ type: "keating.live.error", code: "email_not_verified", status: 402, message: "x" })).seen).toEqual([]);
		expect((await gptLive({ type: "keating.live.error", code: "verification_unknown", status: 403, message: "x" })).seen).toEqual([]);
		const forged = { type: "keating.live.error", code: "email_not_verified", status: 403, message: "x" };
		expect((await gptLive(forged, [{ type: "keating.live.ready" }])).seen).toEqual([]);
	});

	// The card must come from the denial Keating's relay proved, never from a code a frame spells out.
	test.each(["gpt-live", "tavus"] as const)("%s: an error that only spells out a denial code is not shown as one", (providerId) => {
		for (const code of ["email_not_verified", "verification_unknown"]) {
			const failure = classifyLiveFailure(new Error(`${code}: anything`), { providerId, model: "" });
			expect(failure.title).not.toBe("Confirm your email");
			expect(failure.title).not.toBe("Not Organic sign-in needed");
		}
	});

	it.each([
		["an upstream error after ready", { type: "error", error: { code: "email_not_verified", message: "x" } }, [{ type: "keating.live.ready" }]],
		["a forged relay envelope after ready", { type: "keating.live.error", code: "email_not_verified", status: 403, message: "x" }, [{ type: "keating.live.ready" }]],
		["an error event before ready", { type: "error", error: { code: "email_not_verified", message: "x" }, status: 403 }, []],
	])("GPT Live: %s does not ask the learner to confirm their email", async (_name, event, before) => {
		const { error } = await gptLive(event, before);
		expect(classifyLiveFailure(error, { providerId: "gpt-live", model: "gpt-live-1" }).title).not.toBe("Confirm your email");
	});

	async function tavus(status: number, body: unknown) {
		const { seen, observe } = observer();
		const original = globalThis.fetch;
		globalThis.fetch = (async () => Response.json(body, { status })) as unknown as typeof fetch;
		try {
			const error = await startTavusLiveSession(request("tavus"), {
				capabilityHeaders: async () => ({ authorization: AUTH, "x-notorganic-dpop": "proof" }), observeDenial: observe,
			}).catch((failure: Error) => failure) as Error;
			await Bun.sleep(0);
			return { seen, error };
		} finally {
			globalThis.fetch = original;
		}
	}

	it("Tavus: the app route's data field", async () => {
		const { seen, error } = await tavus(503, { statusCode: 503, data: { code: "verification_unknown" } });
		expect(seen).toEqual([{ status: 503, body: { code: "verification_unknown" }, support: null, authorization: AUTH }]);
		expect(classifyLiveFailure(error, { providerId: "tavus", model: "" })).toMatchObject({ kind: "auth", title: "Not Organic sign-in needed" });
	});

	it("Tavus: a mismatched pair in the data field is not observed", async () => {
		expect((await tavus(402, { statusCode: 402, data: { code: "email_not_verified" } })).seen).toEqual([]);
		expect((await tavus(502, { statusCode: 502, data: { code: "verification_unknown" } })).seen).toEqual([]);
	});

	it("Tavus: Keating's own errors are not denials", async () => {
		expect((await tavus(503, { statusCode: 503, statusMessage: "Not Organic hosted access is disabled." })).seen).toEqual([]);
	});

	it("the relay sends the denial the browser reads", () => {
		const sent: string[] = [];
		const handlers: Record<string, (...args: any[]) => void> = {};
		const relay = createGptLiveRelay({ send: (text) => sent.push(text), close() {}, bufferedAmount: () => 0 }, {
			requestUrl: "http://localhost/api/live", origin: "http://localhost",
			config: { enabled: true, gatewayBaseUrl: "https://provider.test", maxCostMicrousd: 50000 },
			connect: () => ({ readyState: 0, bufferedAmount: 0, send() {}, close() {}, terminate() {}, on: (name: string, callback: never) => { handlers[name] = callback; } }),
		});
		const proof = `x.${Buffer.from(JSON.stringify({ htu: "https://provider.test/v1/live/sessions", htm: "GET" })).toString("base64url")}.y`;
		relay.message(JSON.stringify({ type: "keating.live.connect", authorization: AUTH, dpop: proof, idempotencyKey: "attempt", maxCostMicrousd: 1 }));
		const response = Object.assign(new PassThrough(), { statusCode: 403, headers: { "x-notorganic-support-id": "sup_fixture" } });
		handlers["unexpected-response"]!({ destroy() {} }, response);
		response.end(JSON.stringify({ error: "email_not_verified" }));
		return Bun.sleep(0).then(() => {
			expect(JSON.parse(sent.at(-1)!)).toMatchObject({ type: "keating.live.error", code: "email_not_verified", status: 403, supportId: "sup_fixture" });
		});
	});
});

describe("with the real Not Organic client", () => {
	const KEY = "keating.notorganic.session";
	const config = { issuer: "https://provider.test", authorizationUrl: "https://portal.test/authorize", clientId: "https://keating.test/client", redirectUri: "https://keating.test/notorganic/callback", scope: "wallet:read" };

	async function relayed(denial: { code: string; status: number }, authorization = "DPoP current-access") {
		const originals = ["localStorage", "sessionStorage", "indexedDB"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
		const storage = () => {
			const values = new Map<string, string>();
			return { get length() { return values.size; }, clear: () => values.clear(), getItem: (k: string) => values.get(k) ?? null,
				key: (i: number) => [...values.keys()][i] ?? null, removeItem: (k: string) => { values.delete(k); }, setItem: (k: string, v: string) => { values.set(k, v); } };
		};
		for (const [name, value] of [["localStorage", storage()], ["sessionStorage", storage()], ["indexedDB", new IDBFactory()]] as const) {
			Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
		}
		try {
			localStorage.setItem(KEY, JSON.stringify({ accessToken: "current-access", expiresAt: Date.now() + 300_000, scope: "wallet:read" }));
			const client = new NotOrganicPublicClient(config);
			const error = relayedVerificationDenial(denial, authorization, client);
			await Bun.sleep(30);
			return { error, session: client.getSession() };
		} finally {
			for (const [name, descriptor] of originals) {
				if (descriptor) Object.defineProperty(globalThis, name, descriptor);
				else delete (globalThis as Record<string, unknown>)[name];
			}
		}
	}

	test.each(DENIALS)("%s %s retires the refused capability", async (status, code) => {
		expect((await relayed({ status, code })).session).toBeNull();
	});

	it("keeps the session for a mismatched pair or an older credential", async () => {
		expect((await relayed({ status: 402, code: "email_not_verified" })).session).not.toBeNull();
		expect((await relayed({ status: 403, code: "email_not_verified" }, "DPoP previous-access")).session).not.toBeNull();
	});
});

// Bun's import.meta.env stays on the original process.env object. Reassigning process.env in a test
// hides every later test file's VITE_* values from the app code, so this runs last in the file.
it("leaves process.env as the object import.meta.env reads", () => {
	process.env.RELAYED_DENIAL_ENV_PROBE = "seen";
	try {
		expect(import.meta.env.RELAYED_DENIAL_ENV_PROBE).toBe("seen");
	} finally {
		delete process.env.RELAYED_DENIAL_ENV_PROBE;
	}
});
