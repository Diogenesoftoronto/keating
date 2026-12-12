import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import posthog from "posthog-js";
import { initPostHog } from "../lib/posthog";

// initPostHog's wiring of the two room-return protections, with posthog-js's init stubbed (no SDK runs):
// - on the sign-in return page, no session recording, network timing or web vitals;
// - in `loaded`, both posthog-js stores are protected before the first capture.

type Config = Parameters<typeof posthog.init>[1] & {};
const ENV = { VITE_POSTHOG_PROJECT_TOKEN: "phc_fixture", VITE_POSTHOG_SESSION_REPLAY: "true" } as const;
const CODE = "fixture-oauth-code";
const INVITE = "fixture-invite-token";
const RETURN_URL = `https://keating.help/notorganic/callback?code=${CODE}&state=s&invite=${INVITE}&returnTo=%2Fjoin%2F${INVITE}`;

const testGlobal = globalThis as { window?: unknown };
let savedEnv: Array<readonly [string, string | undefined]> = [];
let savedWindow: { present: boolean; value: unknown } = { present: false, value: undefined };
let savedStores: { persistence: unknown; sessionPersistence: unknown } = { persistence: undefined, sessionPersistence: undefined };
let init: ReturnType<typeof spyOn>;

function openPage(pathname: string) {
	testGlobal.window = { location: { pathname, hostname: "keating.help" }, localStorage: { getItem: () => null, setItem: () => undefined } };
}

function initialise(): Config {
	let captured: Config | undefined;
	init.mockImplementation(((_token: string, config: Config) => { captured = config; return posthog; }) as never);
	expect(initPostHog()).toBe(posthog);
	expect(init).toHaveBeenCalledTimes(1);
	return captured!;
}

/** A posthog-js persistence store as `protectAnalyticsStore` sees it, holding a URL from an earlier visit. */
function store() {
	return {
		props: { $initial_person_info: { u: RETURN_URL } } as Record<string, unknown>,
		register(properties: Record<string, unknown>) { Object.assign(this.props, properties); return true; },
		register_once(properties: Record<string, unknown>) { for (const [key, value] of Object.entries(properties)) this.props[key] ??= value; return true; },
	};
}

beforeEach(() => {
	// Restored in place: replacing process.env would detach import.meta.env for later test files.
	savedEnv = Object.keys(ENV).map(key => [key, process.env[key]] as const);
	Object.assign(process.env, ENV);
	savedWindow = { present: "window" in testGlobal, value: testGlobal.window };
	savedStores = { persistence: posthog.persistence, sessionPersistence: posthog.sessionPersistence };
	init = spyOn(posthog, "init");
});

afterEach(() => {
	init.mockRestore();
	for (const [key, value] of savedEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	if (savedWindow.present) testGlobal.window = savedWindow.value;
	else delete testGlobal.window;
	Object.assign(posthog, savedStores);
});

describe("initPostHog wires the room-return protections", () => {
	test("the sign-in return page is never recorded and sends no network timing or web vitals", () => {
		openPage("/notorganic/callback");
		const config = initialise();
		expect(config.disable_session_recording).toBe(true);
		expect(config.capture_performance).toEqual({ network_timing: false, web_vitals: false });
	});

	test("any other page keeps the learner's replay and web vitals (control)", () => {
		openPage("/chat");
		const config = initialise();
		expect(config.disable_session_recording).toBe(false);
		expect(config.capture_performance).toEqual({ network_timing: true, web_vitals: true });
	});

	test("loaded protects both stores before the first capture: stored addresses lose the one-time values", () => {
		openPage("/notorganic/callback");
		const config = initialise();
		const persistence = store();
		const sessionPersistence = store();
		Object.assign(posthog, { persistence, sessionPersistence });
		const client = { register: () => undefined, register_once: () => undefined };
		config.loaded!(client as never);
		for (const protectedStore of [persistence, sessionPersistence]) {
			// Rewritten on the spot, and every later write goes through the same filter.
			expect(JSON.stringify(protectedStore.props)).not.toContain(CODE);
			expect(JSON.stringify(protectedStore.props)).not.toContain(INVITE);
			protectedStore.register({ $client_session_props: { u: RETURN_URL } });
			protectedStore.register_once({ $referrer: RETURN_URL });
			expect(JSON.stringify(protectedStore.props)).not.toContain(CODE);
			expect(JSON.stringify(protectedStore.props)).not.toContain(INVITE);
			expect(JSON.stringify(protectedStore.props)).toContain("/notorganic/callback");
		}
	});
});
