/**
 * Gives Keating's page the four objects it looks for in a desktop app:
 * `keatingP2P`, `keatingCredentials`, `keatingDesktop` and `keatingOffline`.
 * They behave as desktop/src/preload.cts makes them behave in Electron. A shell
 * injects this file before the page's own scripts; README.md beside it
 * describes how, and what travels over `post`.
 *
 * Every message starts with a key made for this launch. On WebKitGTK the raw
 * channel is visible to every frame, so the key is what tells this script from
 * a generated page that posts to the same channel. It must never be reachable
 * from the page: it stays in this function, and the built-ins that touch it are
 * taken before any page script can replace them.
 *
 * @param {{ key: string, origin: string, receiver: string,
 *   supportedModels: string[], supportedJudgementModels: string[] }} config
 * @param {(message: string) => void} post
 */
function installKeatingBridge(config, post) {
	"use strict";
	// Some systems also run injected scripts in child frames. Those get nothing.
	if (window !== window.top || window.location.origin !== config.origin) return;

	const { key, receiver } = config;
	const { parse, stringify } = JSON;
	const { defineProperty, freeze } = Object;
	const MAX_OAUTH_CALLBACK_URL_LENGTH = 4 * 1024;
	/** Keep aligned with desktop/src/oauth-callback.ts. */
	const OAUTH_CALLBACK_ROUTES = freeze({
		"http://127.0.0.1:1455": "/auth/callback",
		"http://127.0.0.1:53692": "/callback",
		"http://127.0.0.1:53693": "/notorganic/callback",
	});

	// Ids are never used twice, not even after a reload: a late answer to the
	// page before this one must not settle a request of this page.
	const page = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, "0")).join("");
	const waiting = new Map();
	let sequence = 0;

	function request(bridge, method, params, fallback) {
		return new Promise((resolve, reject) => {
			const id = `${page}-${++sequence}`;
			const message = stringify({ id, bridge, method, params });
			waiting.set(id, { resolve, reject, fallback });
			try {
				post(key + message);
			} catch {
				waiting.delete(id);
				reject(new Error(fallback));
			}
		});
	}

	const statsListeners = new Set();
	let latestStats;
	const callbackListeners = new Set();
	let pendingCallback = null;

	/** One listener that throws must not keep the event from the others. */
	function tell(listener, value) {
		try {
			listener(value);
		} catch (error) {
			queueMicrotask(() => { throw error; });
		}
	}

	function acceptedCallbackUrl(value) {
		if (typeof value !== "string" || value.length === 0 || value.length > MAX_OAUTH_CALLBACK_URL_LENGTH) return null;
		try {
			const url = new URL(value);
			if (OAUTH_CALLBACK_ROUTES[url.origin] !== url.pathname || url.username || url.password || url.hash) return null;
			return url.toString();
		} catch {
			return null;
		}
	}

	const events = {
		peerstats(stats) {
			latestStats = stats;
			for (const listener of [...statsListeners]) tell(listener, stats);
		},
		"oauth-callback"(value) {
			const url = acceptedCallbackUrl(value);
			if (!url) return;
			if (callbackListeners.size === 0) pendingCallback = url;
			else for (const listener of [...callbackListeners]) tell(listener, url);
		},
	};

	/** The shell calls this with one answer or one event, as JSON text. */
	function receive(text) {
		const message = parse(text);
		if (typeof message.event === "string") {
			if (Object.hasOwn(events, message.event)) events[message.event](message.payload);
			return;
		}
		const answered = waiting.get(message.id);
		if (!answered) return;
		waiting.delete(message.id);
		if (message.ok === true) answered.resolve(message.result);
		else answered.reject(new Error(message.error?.message ?? answered.fallback));
	}
	defineProperty(window, receiver, { value: receive });

	function expose(name, api) {
		defineProperty(window, name, { value: freeze(api), enumerable: true });
	}

	expose("keatingP2P", {
		async call(method, params) {
			// A value that JSON cannot carry fails here, before it reaches the store.
			if (params !== undefined && stringify(params) === undefined) throw new Error("P2P RPC parameters must be JSON-compatible");
			return request("p2p", method, params, "P2P RPC failed");
		},
		onPeerStats(listener) {
			statsListeners.add(listener);
			if (latestStats !== undefined) {
				queueMicrotask(() => {
					if (statsListeners.has(listener)) tell(listener, latestStats);
				});
			}
			return () => { statsListeners.delete(listener); };
		},
	});

	const credential = (method, params) => request("credentials", method, params, "Secure credential storage failed");
	expose("keatingCredentials", {
		status: () => credential("status"),
		get: (id) => credential("get", { id }),
		set: (id, value) => credential("set", { id, value }),
		delete: (id) => credential("delete", { id }),
		keys: () => credential("keys"),
		has: (id) => credential("has", { id }),
		clear: () => credential("clear"),
	});

	const desktop = (method, params) => request("desktop", method, params, "The desktop app could not complete the request.");
	expose("keatingDesktop", {
		prepareOAuthCallback(state, provider = "openai-codex") {
			pendingCallback = null;
			return desktop("prepareOAuthCallback", { state, provider });
		},
		cancelOAuthCallback() {
			pendingCallback = null;
			return desktop("cancelOAuthCallback");
		},
		getNativeRuntime: () => desktop("getNativeRuntime"),
		executeNative: (operation, payload) => desktop("executeNative", { operation, payload }),
		onOAuthCallback(listener) {
			callbackListeners.add(listener);
			const pending = pendingCallback;
			if (pending) {
				pendingCallback = null;
				queueMicrotask(() => {
					if (callbackListeners.has(listener)) listener(pending);
				});
			}
			return () => callbackListeners.delete(listener);
		},
	});

	const offline = (method, params) => request("offline", method, params, "The offline tutor could not complete the request.");
	expose("keatingOffline", {
		supportedModels: freeze([...config.supportedModels]),
		supportedJudgementModels: freeze([...config.supportedJudgementModels]),
		status: (modelId) => offline("status", { modelId }),
		download: (modelId) => offline("download", { modelId }),
		cancelDownload: (modelId) => offline("cancelDownload", { modelId }),
		remove: (modelId) => offline("remove", { modelId }),
		generate: (input) => offline("generate", { request: input }),
		cancelGeneration: () => offline("cancelGeneration"),
		scoreLabels: (input) => offline("scoreLabels", { request: input }),
		cancelScoring: (requestId) => offline("cancelScoring", { requestId }),
		unloadJudgement: () => offline("unloadJudgement"),
	});

	// Tells the shell that this page can now receive events.
	post(key + stringify({ id: `${page}-0`, bridge: "channel", method: "open" }));
}
