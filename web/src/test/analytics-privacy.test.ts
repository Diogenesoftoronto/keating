import { describe, expect, test } from "bun:test";
import {
	analyticsPath,
	analyticsUrl,
	protectAnalyticsStore,
	sanitizeAnalyticsProperties,
	sanitizePostHogEvent,
	sanitizeReplayRequest,
} from "../lib/analytics-privacy";

describe("PostHog analytics privacy", () => {
	test("redacts identifiers from private routes", () => {
		expect(analyticsPath("/s/private-share-id")).toBe("/s/:shareId");
		expect(analyticsPath("/courses/join/private-token")).toBe("/courses/join/:token");
		expect(analyticsPath("/courses/course-123/settings")).toBe("/courses/:courseId/settings");
	});

	test("removes query strings and fragments from captured URLs", () => {
		expect(analyticsUrl("https://keating.help/chat?session=secret#turn-2")).toBe(
			"https://keating.help/chat",
		);
		expect(analyticsUrl("/s/private-share-id?from=email")).toBe("/s/:shareId");
	});

	test("masks room invite tokens on the page and API routes", () => {
		expect(analyticsPath("/rooms/join/private-token")).toBe("/rooms/join/:token");
		expect(analyticsPath("/api/rooms/invites/private-token")).toBe("/api/rooms/invites/:token");
		expect(analyticsUrl("/rooms/join/private-token?from=email#top")).toBe("/rooms/join/:token");
		expect(analyticsUrl("/api/rooms/invites/private-token?from=email#top")).toBe("/api/rooms/invites/:token");
		expect(analyticsUrl("https://chat.keating.help/rooms/join/private-token?from=email#top")).toBe(
			"https://chat.keating.help/rooms/join/:token",
		);
		expect(analyticsUrl("https://chat.keating.help/api/rooms/invites/private-token?from=email#top")).toBe(
			"https://chat.keating.help/api/rooms/invites/:token",
		);
	});

	test("leaves course masks and other room routes as they were", () => {
		expect(analyticsUrl("/courses/join/private-token?from=email#top")).toBe("/courses/join/:token");
		expect(analyticsUrl("/courses/course-123?lesson=intro#top")).toBe("/courses/:courseId");
		for (const path of ["/rooms", "/rooms/room-123", "/api/rooms", "/api/rooms/room-123", "/api/rooms/room-123/invites"]) {
			expect(analyticsPath(path)).toBe(path);
			expect(analyticsUrl(`${path}?from=email#top`)).toBe(path);
		}
	});

	test("drops learning content while retaining behavioral and AI metrics", () => {
		const sanitized = sanitizeAnalyticsProperties({
			prompt_text: "Teach me topology",
			topic: "topology",
			$ai_input: [{ role: "user", content: "private" }],
			$ai_output_choices: [{ role: "assistant", content: "private" }],
			$ai_input_tokens: 42,
			$ai_output_tokens: 17,
			model: "openai/gpt-5",
			duration_ms: 810,
		});

		expect(sanitized.prompt_text).toBeUndefined();
		expect(sanitized.topic).toBeUndefined();
		expect(sanitized.$ai_input).toBeUndefined();
		expect(sanitized.$ai_output_choices).toBeUndefined();
		expect(sanitized.$ai_input_tokens).toBe(42);
		expect(sanitized.$ai_output_tokens).toBe(17);
		expect(sanitized.model).toBe("openai/gpt-5");
	});

	test("redacts raw error messages while retaining exception types and stack structure", () => {
		const result = sanitizeAnalyticsProperties({
			error: "Request failed for secret prompt",
			$exception_message: "Request failed for secret prompt",
			$exception_list: [{
				type: "ProviderError",
				value: "Request failed for secret prompt",
				stacktrace: { frames: [{ filename: "app.js", lineno: 4 }] },
			}],
		});

		expect(result.error).toBeUndefined();
		expect(result.$exception_message).toBeUndefined();
		expect(result.$exception_list).toEqual([{
			type: "ProviderError",
			value: "[ProviderError]",
			stacktrace: { frames: [{ filename: "app.js", lineno: 4 }] },
		}]);
	});

	test("sanitizes complete capture payloads without mutating the source", () => {
		const source = {
			uuid: "event-id",
			event: "message_sent",
			properties: {
				prompt_text: "private",
				$current_url: "https://keating.help/chat?session=private",
			},
		} as any;
		const sanitized = sanitizePostHogEvent(source)!;

		expect(sanitized.properties.prompt_text).toBeUndefined();
		expect(sanitized.properties.$current_url).toBe("https://keating.help/chat");
		expect(source.properties.prompt_text).toBe("private");
	});

	test("removes replay request bodies and headers", () => {
		const request = {
			name: "https://keating.help/api/chat?session=secret",
			requestHeaders: { authorization: "secret" },
			responseHeaders: { "set-cookie": "secret" },
			requestBody: "private prompt",
			responseBody: "private response",
			status: 200,
		};
		const result = sanitizeReplayRequest(request);

		expect(result.name).toBe("https://keating.help/api/chat");
		expect(result.status).toBe(200);
		expect(result.requestHeaders).toBeUndefined();
		expect(result.responseHeaders).toBeUndefined();
		expect(result.requestBody).toBeUndefined();
		expect(result.responseBody).toBeUndefined();
		expect(request.requestBody).toBe("private prompt");
	});
});

/** The first `$pageview` posthog-js 1.435.6 builds when this page is the first thing a browser loads. */
function firstPageview(path: string) {
	const url = `https://chat.keating.help${path}?x=1#y`;
	const referrer = `https://keating.help${path}?x=1#y`;
	const entry = { host: "chat.keating.help", pathname: path };
	return {
		uuid: "event-id",
		event: "$pageview",
		properties: {
			token: "phc_project",
			$current_url: url,
			$pathname: path,
			$referrer: referrer,
			$session_entry_url: url,
			$session_entry_pathname: path,
			$session_entry_referrer: referrer,
			$session_entry_host: entry.host,
			$prev_pageview_pathname: path,
			$external_click_url: url,
			$set_once: { $initial_current_url: url },
			$set: { latest: url },
			$heatmap_data: { [url]: [{ x: 1, y: 2, type: "click" }] },
			$web_vitals_FCP_event: { $current_url: url, attribution: { navigationURL: url } },
			$elements_chain: `a:attr__href="${path}?x=1"`,
			next: `/notorganic/callback?returnTo=${encodeURIComponent(path)}`,
			note: `opened ${path} then ${encodeURIComponent(encodeURIComponent(path))}`,
			$initial_person_info: { r: referrer, u: url },
		},
		$set: { $current_url: url, $pathname: path },
		$set_once: {
			$initial_current_url: url,
			$initial_pathname: path,
			$initial_referrer: referrer,
			$initial_host: entry.host,
			$current_url: url,
			$pathname: path,
			$referrer: referrer,
			$initial_person_info: { r: referrer, u: url },
		},
	} as any;
}

describe("first-entry analytics properties", () => {
	for (const [name, path, masked] of [
		["room invite", "/rooms/join/private-token", "/rooms/join/:token"],
		["course invite", "/courses/join/private-token", "/courses/join/:token"],
		["share", "/s/private-token", "/s/:shareId"],
	] as const) {
		test(`removes the ${name} from every part of a first $pageview`, () => {
			const source = firstPageview(path);
			const event = sanitizePostHogEvent(source)!;
			// Free text keeps only the invite routes' mask: "/s/" is too common to rewrite inside a sentence.
			if (name === "share") {
				delete event.properties.$elements_chain;
				delete event.properties.note;
				delete event.properties.next;
			}
			expect(JSON.stringify(event)).not.toContain("private-token");
			expect(event.properties.$session_entry_url).toBe(`https://chat.keating.help${masked}`);
			expect(event.properties.$session_entry_pathname).toBe(masked);
			expect(event.properties.$session_entry_referrer).toBe(`https://keating.help${masked}`);
			expect(event.$set_once!.$initial_current_url).toBe(`https://chat.keating.help${masked}`);
			expect(event.$set_once!.$initial_pathname).toBe(masked);
			expect(event.$set_once!.$initial_referrer).toBe(`https://keating.help${masked}`);
			expect(event.$set_once!.$initial_person_info).toEqual({
				r: `https://keating.help${masked}`,
				u: `https://chat.keating.help${masked}`,
			});
			expect(Object.keys(event.properties.$heatmap_data)).toEqual([`https://chat.keating.help${masked}`]);
			expect(source.properties.$session_entry_url).toContain("private-token");
			expect(source.$set_once.$initial_current_url).toContain("private-token");
		});
	}

	test("masks the course invite API path that replay can record", () => {
		expect(analyticsUrl("https://chat.keating.help/api/courses/join/private-token")).toBe(
			"https://chat.keating.help/api/courses/join/:token",
		);
	});

	test("keeps values that are not URLs, and the replay snapshot, as they were", () => {
		const when = new Date("2026-12-04T00:00:00Z");
		const snapshot = [{ type: 2, data: { css: "/*reset*/", src: "/assets/app.js?v=1" } }];
		const result = sanitizeAnalyticsProperties({
			$referrer: "$direct",
			$referring_domain: "$direct",
			utm_source: "newsletter",
			duration_ms: 12,
			flag: false,
			empty: null,
			when,
			$snapshot_data: snapshot,
		});
		expect(result).toEqual({
			$referrer: "$direct",
			$referring_domain: "$direct",
			utm_source: "newsletter",
			duration_ms: 12,
			flag: false,
			empty: null,
			when,
			$snapshot_data: snapshot,
		});
	});

	test("merges heatmap points whose URLs mask to the same page", () => {
		const result = sanitizeAnalyticsProperties({
			$heatmap_data: {
				"https://chat.keating.help/rooms/join/one": [{ x: 1 }],
				"https://chat.keating.help/rooms/join/two": [{ x: 2 }],
			},
		});
		expect(result.$heatmap_data).toEqual({ "https://chat.keating.help/rooms/join/:token": [{ x: 1 }, { x: 2 }] });
	});
});

describe("posthog-js storage", () => {
	const landing = "https://chat.keating.help/rooms/join/private-token?utm_source=mail&invite=secret&gclid=%3Cmasked%3E#y";
	const clean = "https://chat.keating.help/rooms/join/:token?utm_source=mail&gclid=%3Cmasked%3E";
	const fakeStore = (props: Record<string, unknown> = {}) => ({
		props: { ...props } as Record<string, any>,
		register(values: Record<string, unknown>) {
			Object.assign(this.props, values);
			return true;
		},
		register_once(values: Record<string, unknown>) {
			for (const [key, value] of Object.entries(values)) if (!(key in this.props)) this.props[key] = value;
			return true;
		},
	});

	test("masks the landing URL as it is stored, keeping campaign attribution", () => {
		const store = fakeStore();
		protectAnalyticsStore(store);
		store.register_once({ $initial_person_info: { r: "$direct", u: landing } });
		store.register({ $client_session_props: { sessionId: "session-1", props: { r: landing, u: landing } } });
		store.register({ $referrer: landing, distinct_id: "device-1" });

		expect(store.props).toEqual({
			$initial_person_info: { r: "$direct", u: clean },
			$client_session_props: { sessionId: "session-1", props: { r: clean, u: clean } },
			$referrer: clean,
			distinct_id: "device-1",
		});
	});

	test("rewrites what was stored before it was protected, and nothing else", () => {
		const flags = { banner: "https://example.test/rooms?x=1" };
		const store = fakeStore({
			$initial_person_info: { r: "$direct", u: landing },
			$client_session_props: { sessionId: "session-1", props: { initialPathName: "/courses/join/private-token" } },
			$enabled_feature_flags: flags,
		});
		protectAnalyticsStore(store);

		expect(store.props).toEqual({
			$initial_person_info: { r: "$direct", u: clean },
			$client_session_props: { sessionId: "session-1", props: { initialPathName: "/courses/join/:token" } },
			$enabled_feature_flags: flags,
		});
		expect(JSON.stringify(store.props)).not.toContain("private-token");
	});

	test("accepts a missing store", () => {
		expect(() => protectAnalyticsStore(undefined)).not.toThrow();
	});
});
