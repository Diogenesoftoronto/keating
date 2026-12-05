/**
 * The microphone stays off until the learner acts: a page load, a reload and a route change each leave
 * it off, and leaving a live conversation releases it.
 *
 * The browser has a fake microphone and camera with permission already granted, which is a returning
 * learner: nothing but the app itself stands between a page load and an open microphone. Provider
 * settings, a made-up key and "camera on" are saved first, so a start that needed no click would have
 * everything it needs.
 *
 * Both providers are scripted in the page (nothing leaves the machine). AudioWorklet is hidden so
 * capture takes the ScriptProcessor path on every build; this browser does not finish loading a worklet.
 * Tavus and GPT Live open their session from the same overlay but need a signed-in account, and are only
 * covered here as far as "nothing starts on load" for the default (Tavus) settings.
 */
import { test, expect } from "../fixtures/test";
import { reachComposer } from "../fixtures/app";
import type { Page } from "@playwright/test";

test.use({
	permissions: ["microphone", "camera"],
	launchOptions: {
		executablePath: process.env.KEATING_E2E_CHROME || undefined,
		args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
	},
});

interface Capture { kind: string; path: string; constraints?: string }

const SETTLE_MS = 3_000;
const PROVIDERS = [
	{ providerId: "gemini-live", model: "gemini-3.1-flash-live-preview", keyName: "google" },
	{ providerId: "openai-realtime", model: "gpt-realtime-2.1", keyName: "openai" },
] as const;
type Provider = (typeof PROVIDERS)[number];

/** Record every request to open a microphone, camera, screen or speech recogniser, across navigations. */
async function watchCapture(page: Page): Promise<Capture[]> {
	const captures: Capture[] = [];
	await page.context().exposeBinding("__capture", (_source, entry: Capture) => { captures.push(entry); });
	await page.context().addInitScript(() => {
		const scope = window as any;
		scope.__streams = [] as MediaStream[];
		const report = (kind: string, constraints?: unknown) =>
			void scope.__capture({ kind, path: location.pathname, constraints: constraints && JSON.stringify(constraints) });
		const devices = navigator.mediaDevices;
		for (const name of ["getUserMedia", "getDisplayMedia"] as const) {
			const original = (devices as any)[name].bind(devices);
			(devices as any)[name] = async (constraints: unknown) => {
				report(name, constraints);
				const stream: MediaStream = await original(constraints);
				scope.__streams.push(stream);
				return stream;
			};
		}
		for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) {
			const start = scope[name]?.prototype.start;
			if (start) scope[name].prototype.start = function (this: unknown, ...args: unknown[]) { report(name); return start.apply(this, args); };
		}
		Object.defineProperty(BaseAudioContext.prototype, "audioWorklet", { configurable: true, get: () => undefined });
	});
	return captures;
}

/** Answer both providers inside the page. The OpenAI call is left unanswered, so that session stays connecting. */
async function scriptProviders(page: Page) {
	await page.routeWebSocket(/generativelanguage\.googleapis\.com/, socket => {
		let ready = false;
		socket.onMessage(() => { if (!ready) { ready = true; socket.send(JSON.stringify({ setupComplete: {} })); } });
	});
	await page.route("https://api.openai.com/v1/realtime/client_secrets", route =>
		route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, json: { value: "ek_fixture" } }));
	await page.route("https://api.openai.com/v1/realtime/calls", () => {});
}

/** Save what a returning learner has: the provider, camera on, and a key that is not real. */
async function returningLearner(page: Page, provider: Provider) {
	await page.goto("/chat");
	await reachComposer(page);
	await page.evaluate(async ({ providerId, model, keyName }) => {
		localStorage.setItem("keating:web:speech", JSON.stringify({ enabled: true, providerId, model, videoEnabled: true, videoSource: "camera" }));
		await new Promise<void>((resolve, reject) => {
			const open = indexedDB.open("keating");
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const transaction = open.result.transaction("provider-keys", "readwrite");
				transaction.objectStore("provider-keys").put("fixture-key-not-real", keyName);
				transaction.oncomplete = () => { open.result.close(); resolve(); };
				transaction.onerror = () => reject(transaction.error);
			};
		});
	}, provider);
}

const startTalking = (page: Page) => page.getByRole("button", { name: "Start talking" });
const startFromComposer = (page: Page) => page.getByRole("button", { name: "Start a live conversation" });
const liveDialog = (page: Page) => page.getByRole("dialog", { name: "Live voice conversation" });

/** The page is up and everything a conversation needs is in place; then give a late start time to happen. */
async function liveReady(page: Page) {
	await expect(startTalking(page)).toBeEnabled({ timeout: 60_000 });
	await page.waitForTimeout(SETTLE_MS);
}
async function chatReady(page: Page) {
	await reachComposer(page);
	await expect(startFromComposer(page)).toBeVisible();
	await page.waitForTimeout(SETTLE_MS);
}

const trackStates = (page: Page) => page.evaluate(() =>
	((window as any).__streams as MediaStream[]).flatMap(stream => stream.getTracks().map(track => `${track.kind}:${track.readyState}`)));
const microphoneRequests = (captures: Capture[]) =>
	captures.filter(entry => entry.kind === "getUserMedia" && /"audio":(true|\{)/.test(entry.constraints ?? "")).length;

/** Mark the document, so a later check can show a navigation was a route change and not a new page load. */
const markDocument = (page: Page) => page.evaluate(() => { (window as any).__sameDocument = true; });
const sameDocument = (page: Page) => page.evaluate(() => (window as any).__sameDocument === true);

/** Reach /live with /chat one step forward in history, so Back and Forward are client-side route changes. */
async function liveThenChatInHistory(page: Page) {
	await page.goto("/live");
	await liveReady(page);
	await markDocument(page);
	await page.getByRole("link", { name: "Back to the conversation" }).click();
	await expect(page).toHaveURL(/\/chat/);
	await chatReady(page);
}

/**
 * Before leaving: the conversation has not already failed or ended by itself, so what releases the
 * microphone below is leaving. Gemini's scripted session is fully connected; OpenAI's is still waiting
 * for its call answer.
 */
async function stillOpen(page: Page, provider: Provider) {
	await page.waitForTimeout(SETTLE_MS);
	await expect(liveDialog(page)).toBeVisible();
	if (provider.providerId === "gemini-live") await expect(page.getByRole("button", { name: "Mute your microphone" })).toBeEnabled();
	expect(await trackStates(page)).toContain("audio:live");
}

async function allowSessionNoise(guard: import("../fixtures/test").Guard) {
	guard.allow(/\[keating:(live|realtime|gemini-live)\]/, "a scripted provider session is cut off by leaving the page");
}

test("fresh visitor: load, reload and route changes ask for no microphone", async ({ page }) => {
	const captures = await watchCapture(page);
	await page.goto("/");
	await page.waitForTimeout(SETTLE_MS);
	await page.goto("/chat");
	await chatReady(page);
	await page.reload();
	await chatReady(page);
	await page.goto("/live");
	await page.waitForTimeout(SETTLE_MS);
	await page.reload();
	await page.waitForTimeout(SETTLE_MS);
	await markDocument(page);
	await page.getByRole("link", { name: "Back to the conversation" }).click();
	await chatReady(page);
	await page.goBack();
	await page.waitForTimeout(SETTLE_MS);
	expect(await sameDocument(page)).toBe(true);
	expect(captures).toEqual([]);
});

for (const provider of PROVIDERS) {
	test.describe(provider.providerId, () => {
		test("load, reload and route changes leave the microphone off", async ({ page }) => {
			const captures = await watchCapture(page);
			await scriptProviders(page);
			await returningLearner(page, provider);

			await page.goto("/chat");
			await chatReady(page);
			await page.reload();
			await chatReady(page);
			await page.goto("/live");
			await liveReady(page);
			await page.reload();
			await liveReady(page);

			await markDocument(page);
			await page.getByRole("link", { name: "Back to the conversation" }).click();
			await chatReady(page);
			await page.goBack();
			await liveReady(page);
			await page.goForward();
			await chatReady(page);
			expect(await sameDocument(page)).toBe(true);

			await expect(liveDialog(page)).toHaveCount(0);
			expect(captures).toEqual([]);
		});

		test("Start talking opens it; a route change releases it and later ones leave it off", async ({ page, guard }) => {
			await allowSessionNoise(guard);
			const captures = await watchCapture(page);
			await scriptProviders(page);
			await returningLearner(page, provider);
			await liveThenChatInHistory(page);
			await page.goBack();
			await liveReady(page);
			expect(captures).toEqual([]);

			await startTalking(page).click();
			await expect.poll(() => microphoneRequests(captures), { timeout: 30_000 }).toBe(1);
			await expect.poll(() => trackStates(page)).toContain("audio:live");
			await stillOpen(page, provider);

			await page.goForward();
			await chatReady(page);
			expect(await sameDocument(page)).toBe(true);
			await expect(liveDialog(page)).toHaveCount(0);
			await expect.poll(async () => (await trackStates(page)).filter(state => state.endsWith(":live"))).toEqual([]);

			const asked = captures.length;
			await page.goBack();
			await liveReady(page);
			await page.reload();
			await liveReady(page);
			expect(captures.length).toBe(asked);
		});

		test("composer button opens it; a route change releases it", async ({ page, guard }) => {
			await allowSessionNoise(guard);
			const captures = await watchCapture(page);
			await scriptProviders(page);
			await returningLearner(page, provider);
			await liveThenChatInHistory(page);
			expect(captures).toEqual([]);

			await startFromComposer(page).click();
			await expect.poll(() => microphoneRequests(captures), { timeout: 30_000 }).toBe(1);
			await expect.poll(() => trackStates(page)).toContain("audio:live");
			await stillOpen(page, provider);

			await page.goBack();
			await liveReady(page);
			expect(await sameDocument(page)).toBe(true);
			await expect(liveDialog(page)).toHaveCount(0);
			await expect.poll(async () => (await trackStates(page)).filter(state => state.endsWith(":live"))).toEqual([]);
			expect(microphoneRequests(captures)).toBe(1);
		});

		test("a reload during a conversation comes back with the microphone off", async ({ page, guard }) => {
			await allowSessionNoise(guard);
			const captures = await watchCapture(page);
			await scriptProviders(page);
			await returningLearner(page, provider);
			await page.goto("/live");
			await liveReady(page);
			await startTalking(page).click();
			await expect.poll(() => microphoneRequests(captures), { timeout: 30_000 }).toBe(1);
			await expect.poll(() => trackStates(page)).toContain("audio:live");

			const asked = captures.length;
			await page.reload();
			await liveReady(page);
			await expect(liveDialog(page)).toHaveCount(0);
			expect(captures.length).toBe(asked);
		});
	});
}

// The control for every "asks for nothing" assertion above: if the app started a conversation by itself
// (here, by sending the start event the /live button sends, with no click), this suite would see it.
test("control: a start with no click is seen", async ({ page, guard }) => {
	await allowSessionNoise(guard);
	const captures = await watchCapture(page);
	await scriptProviders(page);
	await returningLearner(page, PROVIDERS[0]);
	await page.goto("/live");
	await liveReady(page);
	expect(captures).toEqual([]);
	await page.evaluate(() => window.dispatchEvent(new CustomEvent("keating:start-live")));
	await expect.poll(() => microphoneRequests(captures), { timeout: 30_000 }).toBe(1);
});
