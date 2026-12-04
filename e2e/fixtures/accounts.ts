/**
 * Rooms and courses need the Nitro server to verify the learner's account over HTTPS. This adds that
 * HTTPS gateway (support/https-gateway.ts) on top of the shared fixtures; the browser-side authority
 * stays fixtures/authority.ts. Run with KEATING_E2E_HTTPS_GATEWAY=1 and one worker.
 *
 * - `gateway`: the server-facing gateway, reset per test. Any call it did not expect, and any bad
 *   DPoP proof, fails the test.
 * - `learner`: the default `page`'s account, registered with the gateway.
 * - `invitee()`: a second browser context with its own authority and a different DID.
 */
import type { Browser, BrowserContext } from "@playwright/test";
import { test as base, expect, AUTHORITY_URL } from "./test";
import { HttpsGateway, type GatewayAccount } from "../support/https-gateway";
import { secondLearner } from "./code-helpers";

export const HTTPS_GATEWAY = process.env.KEATING_E2E_HTTPS_GATEWAY === "1";
export const HOST: GatewayAccount = { id: "fixture-learner", did: "did:plc:fixture" };
export const INVITEE: GatewayAccount = { id: "fixture-invitee", did: "did:plc:invitee" };

/**
 * The browser's token comes from its own authority fixture; tell the gateway whose it is as the page
 * hands it to the server. The request itself is unchanged.
 */
async function connectAccount(context: BrowserContext, gateway: HttpsGateway, account: GatewayAccount) {
	await context.route("**/api/courses/account-session", async route => {
		const authorization = (await route.request().allHeaders()).authorization;
		if (authorization?.startsWith("DPoP ")) gateway.register(authorization.slice(5), account);
		await route.fallback();
	});
}

interface Fixtures {
	gateway: HttpsGateway;
	learner: GatewayAccount;
	invitee: () => Promise<Awaited<ReturnType<typeof secondLearner>>>;
}

export const test = base.extend<Fixtures, { gatewayWorker: HttpsGateway }>({
	gatewayWorker: [async ({}, use) => {
		const gateway = new HttpsGateway(AUTHORITY_URL);
		if (HTTPS_GATEWAY) await gateway.listen();
		await use(gateway);
		await gateway.close();
	}, { scope: "worker" }],

	gateway: async ({ gatewayWorker }, use) => {
		gatewayWorker.reset();
		await use(gatewayWorker);
		expect(gatewayWorker.failures, "server-side account verification failures").toEqual([]);
	},

	// `network` first: routes registered later run first, so this one sees the request before it.
	learner: async ({ context, gateway, network }, use) => {
		void network;
		await connectAccount(context, gateway, HOST);
		await use(HOST);
	},

	invitee: async ({ browser, gateway }, use, testInfo) => {
		const opened: Array<Awaited<ReturnType<typeof secondLearner>>> = [];
		await use(async () => {
			const guest = await secondLearner(browser as Browser);
			opened.push(guest);
			await connectAccount(guest.context, gateway, INVITEE);
			return guest;
		});
		for (const [n, guest] of opened.entries()) {
			await guest.close();
			// The invitee's own blocked-request record, like the main context's blocked-requests.json.
			if (guest.blocked.length) await testInfo.attach(`invitee-${n + 1}-blocked-requests.json`, { body: JSON.stringify(guest.blocked, null, 2), contentType: "application/json" });
			expect(guest.authority.failures, "invitee authority contract failures").toEqual([]);
			expect(guest.guard.unexpected(), "invitee console errors").toEqual([]);
			expect(guest.forbidden, "invitee requests aimed at live services").toEqual([]);
		}
	},
});

export { expect };
