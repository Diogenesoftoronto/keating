import { describe, expect, test } from "bun:test";
import { createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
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

	test("says that somebody read code or a paper, and never which", () => {
		for (const [path, masked] of [
			["/code/someone/private-name", "/code/:repository"],
			["/code/github.com/someone/private-name/pull/12/files", "/code/:repository"],
			["/code/rad:zPrivateName", "/code/:repository"],
			["/Code/https://tangled.org/someone.example/private-name", "/code/:repository"],
			["//code/someone/private-name/", "/code/:repository"],
			["/c%6Fde/someone%2Fprivate-name", "/code/:repository"],
			["/papers/arxiv/private-name", "/papers/:paper"],
			["/papers/doi/10.1000/private-name", "/papers/:paper"],
			["/codebases/radicle.network/private-name/course.json", "/codebases/:repository"],
			["/learn/private-name", "/learn/:courseId"],
			["/u/did:plc:private-name", "/u/:did"],
			["/review/sessions/private-name", "/review/sessions/:sessionId"],
		] as const) {
			for (const address of [path, `${path}?view=map&path=private-name#L12`, `https://chat.keating.help${path.replace(/^\/\//, "/")}?view=map`]) {
				expect([address, analyticsUrl(address)]).toEqual([address, address.startsWith("https:") ? `https://chat.keating.help${masked}` : masked]);
				const event = sanitizeAnalyticsProperties({ $current_url: address, $pathname: path, title: "someone/private-name, a course", $elements_chain: `a:attr__href="${path}"`, next: address });
				expect(JSON.stringify({ ...event, $elements_chain: "" })).not.toContain("private-name");
				expect("title" in event).toBe(false);
			}
		}
		for (const path of ["/code", "/code/", "/papers", "/papers/", "/papers/index.json", "/codebases/index.json", "/learn", "/review/latest-commit", "/codes/x"]) expect(analyticsPath(path)).toBe(path);
		expect(sanitizeAnalyticsProperties({ $current_url: "https://keating.help/pricing", title: "Pricing" }).title).toBe("Pricing");
	});

	test("records that a source was asked, and not for what", () => {
		for (const name of ["https://api.github.com/repos/someone/private-name/git/trees/abc?recursive=1", "https://raw.githubusercontent.com/someone/private-name/abc/a.ts", "https://arxiv.org/pdf/private-name", "https://doi.org/10.1000/private-name", "https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=private-name"])
			expect(sanitizeReplayRequest({ name }).name).toBe(`${new URL(name).origin}/:source`);
		for (const name of ["https://knot.private-name.example/xrpc/sh.tangled.repo.tree?repo=private-name", "https://seed.private-name.example/api/v1/repos/rad:zPrivate/commits"])
			expect(sanitizeReplayRequest({ name }).name).toBe("https://:server/:source");
		expect(sanitizeReplayRequest({ name: "https://keating.help/api/papers/pdf?address=private-name" }).name).toBe("https://keating.help/api/papers/pdf");
	});

	test("masks every spelling of a private path that the app's router accepts", () => {
		const root = createRootRoute();
		const routes = ["/s/$shareId", "/courses/join/$token", "/rooms/join/$token", "/courses/$courseId", "/usage/evolution/$evolutionId"];
		const router = createRouter({
			routeTree: root.addChildren(routes.map((path) => createRoute({ getParentRoute: () => root, path }))),
			history: createMemoryHistory(),
		});
		for (const [path, route] of [
			["/Rooms/Join/private-token", "/rooms/join/$token"],
			["/ROOMS/JOIN/private-token/", "/rooms/join/$token"],
			["/%72ooms/%4Aoin/private-token", "/rooms/join/$token"],
			["//Rooms/Join/private-token", "/rooms/join/$token"],
			["/Courses/Join/private-token", "/courses/join/$token"],
			["/COURSES/private-token", "/courses/$courseId"],
			["/S/private-token", "/s/$shareId"],
			["/%53/private-token", "/s/$shareId"],
			["/Usage/Evolution/private-token", "/usage/evolution/$evolutionId"],
		] as const) {
			router.history.push(path);
			const [matched] = router.getMatchedRoutes(router.parseLocation(router.history.location).pathname);
			expect(matched.at(-1)?.fullPath).toBe(route);
			expect(analyticsPath(path)).not.toContain("private-token");
		}
	});

	test("masks mixed-case invite and share URLs with a query and hash", () => {
		for (const [path, masked] of [
			["/Rooms/Join/Private-Token", "/rooms/join/:token"],
			["/API/Rooms/Invites/Private-Token", "/api/rooms/invites/:token"],
			["/Courses/Join/Private-Token", "/courses/join/:token"],
			["/Api/Courses/Join/Private-Token", "/api/courses/join/:token"],
			["/S/Private-Token", "/s/:shareId"],
		] as const) {
			expect(analyticsUrl(`${path}?from=email#top`)).toBe(masked);
			expect(analyticsUrl(`https://chat.keating.help${path}?from=email#top`)).toBe(`https://chat.keating.help${masked}`);
			expect(sanitizeReplayRequest({ name: `https://chat.keating.help${path}?from=email#top` }).name).toBe(
				`https://chat.keating.help${masked}`,
			);
		}
	});

	test("reads a doubled leading slash as a path, not as a host name", () => {
		expect(analyticsUrl("//S/private-token?from=email#top")).toBe("/s/:shareId");
		expect(analyticsUrl("//%53/private-token")).toBe("/s/:shareId");
		expect(analyticsUrl("//cdn.example.test/app.js?v=1")).toBe("https://cdn.example.test/app.js");
	});

	// `//x/...` is a URL on the one-label host `x`; `//rooms/...` can also be a pathname with a doubled slash.
	const SYNTHETIC = "synthetic-token";
	for (const [value, masked] of [
		["//rooms/join/synthetic-token", "/rooms/join/:token"],
		["//Rooms/Join/synthetic-token", "/rooms/join/:token"],
		["//x/rooms/join/synthetic-token", "https://x/rooms/join/:token"],
		["//x/Rooms/Join/synthetic-token", "https://x/rooms/join/:token"],
		["///x/rooms/join/synthetic-token", "https://x/rooms/join/:token"],
		["//x/api/rooms/invites/synthetic-token", "https://x/api/rooms/invites/:token"],
		["//x/courses/join/synthetic-token", "https://x/courses/join/:token"],
		["//x/api/courses/join/synthetic-token", "https://x/api/courses/join/:token"],
		["//x/courses/synthetic-token", "https://x/courses/:courseId"],
		["//x/s/synthetic-token", "https://x/s/:shareId"],
		["//x/usage/evolution/synthetic-token", "https://x/usage/evolution/:evolutionId"],
		["//x//s/synthetic-token", "https://x/s/:shareId"],
		["//localhost:3000/s/synthetic-token", "https://localhost:3000/s/:shareId"],
		// Private under both readings: neither copy may survive.
		["//s/rooms/join/synthetic-token", "/s/:shareId/join/:token"],
		["//courses/s/synthetic-token", "/courses/:courseId/:shareId"],
		["/\\x/rooms/join/synthetic-token", "https://x/rooms/join/:token"],
		["//rooms:443/join/synthetic-token", "/rooms/join/:token"],
	] as const) {
		test(`masks ${value} as a URL and as a pathname`, () => {
			const withQuery = `${value}?from=email#top`;
			expect(analyticsUrl(withQuery)).toBe(masked);
			expect(sanitizeReplayRequest({ name: withQuery }).name).toBe(masked);
			const event = sanitizePostHogEvent({ event: "$pageview", properties: { $pathname: value, $current_url: withQuery } } as any)!;
			expect(JSON.stringify(event)).not.toContain(SYNTHETIC);
			const store = { props: {} as Record<string, any>, register(values: object) { Object.assign(this.props, values); }, register_once(values: object) { Object.assign(this.props, values); } };
			protectAnalyticsStore(store);
			store.register({ $referrer: withQuery, $client_session_props: { props: { r: value, initialPathName: value } } });
			expect(JSON.stringify(store.props)).not.toContain(SYNTHETIC);
		});
	}

	// V2 review of 69893edf (F1): masking before URL parsing took a dot segment for the token, and parsing
	// then removed the dot and kept the real token. 964f2c52 masked the "." forms but not the ".." forms
	// (it gave /rooms/synthetic-token/...), and 69893edf leaked all of them; 6537e2cb masks each one.
	// Exact values, with text after the token, so dropping or rewriting the rest of the path fails too.
	const dotSegments: Array<[string, string]> = [
		["/courses/join/./synthetic-token/keep/this", "/courses/join/:token/keep/this"],
		["/rooms/join/%2E/synthetic-token/keep/this", "/rooms/join/:token/keep/this"],
		["/api/rooms/invites/./synthetic-token/keep/this", "/api/rooms/invites/:token/keep/this"],
		["/rooms/join/.//./synthetic-token/keep/this", "/rooms/join/:token/keep/this"],
		// ".." climbs out of /join, so the URL reads /rooms/<token>; the token is still masked.
		["https://x/rooms/join/%2e%2E/synthetic-token/keep/this", "https://x/rooms/:token/keep/this"],
		["/rooms/join/../synthetic-token/keep/this", "/rooms/:token/keep/this"],
		// V2 review of 134ea169 (3): URL parsing drops a tab, CR or LF inside a dot segment. Production
		// masks the course form. 134ea169 leaked all four; 69893edf leaked the first three.
		["/courses/join/.\t/synthetic-token/keep/this", "/courses/join/:token/keep/this"],
		["/rooms/join/.\n/synthetic-token/keep/this", "/rooms/join/:token/keep/this"],
		["/rooms/join/%2E\r/synthetic-token/keep/this", "/rooms/join/:token/keep/this"],
		["/rooms/join/%2E/\t../synthetic-token/keep/this", "/rooms/:token/keep/this"],
		// V2 review of 3ed67597 (3): a tab after the second dot.
		["/rooms/join/..\t/synthetic-token/keep/this", "/rooms/:token/keep/this"],
	];
	for (const [value, masked] of dotSegments) {
		test(`masks the token after dot segments in ${JSON.stringify(value)}, in every field`, () => {
			const withQuery = `${value}?from=email#top`;
			expect(analyticsUrl(withQuery)).toBe(masked);
			expect(sanitizeReplayRequest({ name: withQuery }).name).toBe(masked);
			const event = sanitizePostHogEvent({ event: "$pageview", properties: { $pathname: value, $current_url: withQuery } } as any)!;
			expect(event.properties.$pathname).toBe(masked);
			expect(event.properties.$current_url).toBe(masked);
			expect(JSON.stringify(event)).not.toContain(SYNTHETIC);
			const store = { props: {} as Record<string, any>, register(values: object) { Object.assign(this.props, values); }, register_once(values: object) { Object.assign(this.props, values); } };
			protectAnalyticsStore(store);
			store.register({ $referrer: withQuery, $client_session_props: { props: { r: value, initialPathName: value } } });
			// Stored values with whitespace are text, not URLs: the token is masked where it stands and the rest kept.
			const stored = /\s/.test(value) ? value.replace(SYNTHETIC, ":token") : masked;
			expect(store.props.$referrer).toBe(/\s/.test(value) ? `${stored}?from=email#top` : masked);
			expect(store.props.$client_session_props).toEqual({ props: { r: stored, initialPathName: stored } });
		});
	}

	// V2 review of 3ed67597 (1-3): production parsed these four page fields as URLs whatever they held, so a tab
	// or newline anywhere, or a leading backslash, still had its token masked there. Every field is exact.
	const pageFieldShapes: Array<[string, string]> = [
		["/courses/join/\tsynthetic-token/k", "/courses/join/:token/k"],
		["/courses/join/./\tsynthetic-token/k", "/courses/join/:token/k"],
		["/courses/join\t/synthetic-token/k", "/courses/join/:token/k"],
		["/courses/jo\tin/synthetic-token/k", "/courses/join/:token/k"],
		["/courses/join/%\t2E/synthetic-token/k", "/courses/join/:token/k"],
		// V2 review of a1409d94: LF and CR inside a percent escape too.
		["/courses/join/%\n2E/synthetic-token/k", "/courses/join/:token/k"],
		["/courses/join/%\r2E/synthetic-token/k", "/courses/join/:token/k"],
		// Whitespace inside the route words before "..": only the strip before the invite mask finds these.
		["/ro\toms/join/../synthetic-token/k", "/rooms/:token/k"],
		["/ro\noms/join/../synthetic-token/k", "/rooms/:token/k"],
		["/ro\roms/join/../synthetic-token/k", "/rooms/:token/k"],
		["\\courses\\.\\join\\synthetic-token\\k", "/courses/join/:token/k"],
		["\\courses\\join\\zz\\..\\synthetic-token\\k", "/courses/join/:token/k"],
		["\\courses\\synthetic-token", "/courses/:courseId"],
		["\\s\\synthetic-token", "/s/:shareId"],
		["\\courses\\join\\\\\t\\synthetic-token", "/courses/join/:token"],
	];
	for (const [value, masked] of pageFieldShapes) {
		test(`masks ${JSON.stringify(value)} in each page field, the URL and the replay name`, () => {
			const keys = ["$current_url", "$referrer", "$pathname", "$prev_pageview_pathname"];
			const event = sanitizePostHogEvent({ event: "$pageview", properties: Object.fromEntries(keys.map((key) => [key, value])) } as any)!;
			for (const key of keys) expect(event.properties[key]).toBe(masked);
			expect(analyticsUrl(value)).toBe(masked);
			expect(sanitizeReplayRequest({ name: value }).name).toBe(masked);
		});
	}

	test("keeps posthog-js's $direct as written in each page field", () => {
		const keys = ["$current_url", "$referrer", "$pathname", "$prev_pageview_pathname"];
		const event = sanitizePostHogEvent({ event: "$pageview", properties: Object.fromEntries(keys.map((key) => [key, "$direct"])) } as any)!;
		for (const key of keys) expect(event.properties[key]).toBe("$direct");
	});

	// V2 review of a1409d94 (dot climb): ".." after an invite route climbs above the route words, so the
	// value reaches another private route. That route is masked as production masks it, and an invite
	// token that only the dotted reading finds stays masked too.
	const climbs: Array<[string, string]> = [
		["/courses/join/../../s/synthetic-id", "/s/:shareId"],
		["/rooms/join/../../courses/synthetic-id", "/courses/:courseId"],
		["/rooms/join/../../usage/evolution/synthetic-id", "/usage/evolution/:evolutionId"],
		["/rooms/invites/../../s/synthetic-id", "/s/:shareId"],
		["/rooms/join/./../../s/synthetic-id", "/s/:shareId"],
		["/rooms/join/%2E%2E/%2e%2e/s/synthetic-id", "/s/:shareId"],
		["\\rooms\\join\\..\\..\\s\\synthetic-id", "/s/:shareId"],
		["https://chat.keating.help/rooms/join/../../s/synthetic-id", "https://chat.keating.help/s/:shareId"],
		["/s/rooms/join/../synthetic-token", "/s/:shareId/:token"],
		["/s//rooms//join/../synthetic-token/x", "/s/:shareId/:token/x"],
	];
	// V2 review of 66d0300d: an invite route in the user-info part masked to a value that did not parse, and
	// the raw value went out. User-info is now dropped, which production did not do either.
	climbs.push(
		["https://rooms%2Fjoin%2Fsynthetic-token@host.example/s/synthetic-id", "https://host.example/s/:shareId"],
		["https://u%2Frooms%2Fjoin%2Fsynthetic-token@h/usage/evolution/synthetic-id", "https://h/usage/evolution/:evolutionId"],
		["https://rooms%5Cjoin%5Csynthetic-token@h/s/synthetic-id", "https://h/s/:shareId"],
		["foo://u\\rooms\\join\\synthetic-token@h/s/synthetic-id", "foo://h/s/:shareId"],
		["https://user:synthetic-token@h/rooms/join/synthetic-token", "https://h/rooms/join/:token"],
		// A placeholder ahead of the parsed path's route is kept unless it stands on that route's own words.
		["/rooms/join/../../synthetic-id/rooms/join/synthetic-token", "/:token/rooms/join/:token"],
		// Not a URL even as written (the backslash ends the authority, so "p" is a port): masked as text.
		["https://u:p\\rooms\\join\\synthetic-token@h/s/x", "https://u:p\\rooms\\join\\:token/s/x"],
	);
	for (const [value, masked] of climbs) {
		test(`masks the route ${JSON.stringify(value)} reaches, in each page field, the URL and the replay name`, () => {
			const keys = ["$current_url", "$referrer", "$pathname", "$prev_pageview_pathname"];
			const event = sanitizePostHogEvent({ event: "$pageview", properties: Object.fromEntries(keys.map((key) => [key, value])) } as any)!;
			for (const key of keys) expect(event.properties[key]).toBe(masked);
			expect(analyticsUrl(value)).toBe(masked);
			expect(sanitizeReplayRequest({ name: value }).name).toBe(masked);
			const store = { props: {} as Record<string, any>, register(values: object) { Object.assign(this.props, values); }, register_once(values: object) { Object.assign(this.props, values); } };
			protectAnalyticsStore(store);
			store.register({ $referrer: value });
			// A stored backslash-led value is text, not a URL (recorded limit; production stored it raw).
			if (!value.startsWith("\\")) expect(store.props.$referrer).toBe(masked);
		});
	}

	// V2 review of 69893edf: pin the documented edges of the decoded matching.
	test("leaves an encoded copy of another private route as written (documented limit)", () => {
		expect(sanitizeReplayRequest({ name: "/%2Fs%2Fsynthetic-share" }).name).toBe("/%2Fs%2Fsynthetic-share");
		const note = "go back with ?to=%2Fs%2Fsynthetic-share";
		const event = sanitizePostHogEvent({ event: "note", properties: { note } } as any)!;
		expect((event.properties as Record<string, unknown>).note).toBe(note);
	});

	test("removes encoded text running on from a token, and keeps literal parameters after it", () => {
		expect(sanitizeReplayRequest({ name: "/rooms/join%2Fsynthetic%26next%3D1&b=2" }).name).toBe("/rooms/join%2F:token&b=2");
	});

	test("ends a token at a separator encoded no deeper than the one before it", () => {
		expect(sanitizeReplayRequest({ name: "/%252Frooms%252Fjoin%252Fsyn%2Fthetic" }).name).toBe("/%252Frooms%252Fjoin%252F:token%2Fthetic");
	});

	test("keeps the rest of a masked path, and unmasked paths, as they were", () => {
		expect(analyticsPath("/Courses/Course-123/Settings")).toBe("/courses/:courseId/Settings");
		expect(analyticsPath("/rooms/join/private%2Ftoken")).toBe("/rooms/join/:token");
		expect(analyticsPath("/rooms/join/private-token/")).toBe("/rooms/join/:token/");
		for (const path of ["/Rooms", "/Rooms/Room-123", "/Chat//Today", "/%E0%A4%A", "$direct"]) expect(analyticsPath(path)).toBe(path);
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

	// V2 review of afec4105: replay names had no embedded-invite fallback, unlike event text.
	// Only the percent-encoded path leaked on afec4105; the others are controls for the URL reading.
	for (const [name, masked] of <Array<[string, string]>>[
		[" /rooms/join/synthetic-token", "/rooms/join/:token"],
		["/%2Frooms%2Fjoin%2Fsynthetic-token", "/%2Frooms%2Fjoin%2F:token"],
		["https:\\\\x\\rooms\\join\\synthetic-token", "https://x/rooms/join/:token"],
		["https://x/next?to=%2Frooms%2Fjoin%2Fsynthetic-token", "https://x/next"],
	]) {
		test(`masks the invite in replay name ${JSON.stringify(name)}`, () => {
			expect(sanitizeReplayRequest({ name }).name).toBe(masked);
		});
	}

	// V2 review of 964f2c52: invite routes and tokens are matched on the fully decoded text.
	// `synthetic-secret` is the token; neither half of it may survive anywhere.
	for (const [name, masked] of <Array<[string, string]>>[
		// Encoded letters inside an encoded or nested route.
		["/%2F%52ooms%2F%4Aoin%2Fsynthetic-secret", "/%2F%52ooms%2F%4Aoin%2F:token"],
		["/x/%2F%72ooms%2Fjoin%2Fsynthetic-secret", "/x/%2F%72ooms%2Fjoin%2F:token"],
		// Encoded backslash.
		["/%5Crooms%5Cjoin%5Csynthetic-secret", "/%5Crooms%5Cjoin%5C:token"],
		["/%255Crooms%255cjoin%255Csynthetic-secret", "/%255Crooms%255cjoin%255C:token"],
		// Doubled separators away from the root.
		["/a/rooms//join/synthetic-secret", "/a/rooms//join/:token"],
		["/a/rooms/join//synthetic-secret", "/a/rooms/join//:token"],
		["/%2Frooms%2F%2Fjoin%2Fsynthetic-secret", "/%2Frooms%2F%2Fjoin%2F:token"],
		// Encoded characters inside the token.
		["/%2Frooms%2Fjoin%2Fsynthetic%2Dsecret", "/%2Frooms%2Fjoin%2F:token"],
		["/%2Frooms%2Fjoin%2F%73ynthetic%2d%73ecret", "/%2Frooms%2Fjoin%2F:token"],
		["/%2Frooms%2Fjoin%2Fsynthetic%252Dsecret", "/%2Frooms%2Fjoin%2F:token"],
		["/x/rooms/invites/synthetic%5Fsecret", "/x/rooms/invites/:token"],
		// Double and lower-case encoding, and any depth of it.
		["/%252Frooms%252Fjoin%252Fsynthetic-secret", "/%252Frooms%252Fjoin%252F:token"],
		["/%2frooms%2fjoin%2fsynthetic-secret", "/%2frooms%2fjoin%2f:token"],
		[`/%${"25".repeat(40)}2Frooms%2Fjoin%2Fsynthetic-secret`, `/%${"25".repeat(40)}2Frooms%2Fjoin%2F:token`],
		// Every invite route, trailing segments, and other hosts.
		["/rooms/invites/synthetic-secret", "/rooms/invites/:token"],
		["/api/rooms/invites/synthetic-secret", "/api/rooms/invites/:token"],
		["/courses/join/synthetic-secret", "/courses/join/:token"],
		["/api/courses/join/synthetic-secret", "/api/courses/join/:token"],
		["/%2Fapi%2Fcourses%2Fjoin%2Fsynthetic-secret", "/%2Fapi%2Fcourses%2Fjoin%2F:token"],
		["/rooms/join/synthetic-secret/x", "/rooms/join/:token/x"],
		["/%2Frooms%2Fjoin%2Fsynthetic-secret%2Fx", "/%2Frooms%2Fjoin%2F:token%2Fx"],
		["https://other.example/rooms/join/synthetic-secret", "https://other.example/rooms/join/:token"],
		["https://other.example/%2Frooms%2Fjoin%2Fsynthetic%2Dsecret", "https://other.example/%2Frooms%2Fjoin%2F:token"],
		// Masking another route first must not remove the words that mark the invite.
		["/s/rooms/join/synthetic-secret", "/s/:shareId/join/:token"],
		["/courses/rooms/join/synthetic-secret", "/courses/:courseId/join/:token"],
		["/courses/%2Fjoin/synthetic-secret", "/courses/:courseId/:token"],
		["/rooms/join/%2F/synthetic-secret", "/rooms/join/:token/:token"],
		["/rooms/join/rooms/join/synthetic-secret", "/rooms/join/:token/join/:token"],
	]) {
		test(`masks the whole token in ${name}`, () => {
			expect(sanitizeReplayRequest({ name }).name).toBe(masked);
			const event = sanitizePostHogEvent({
				event: "$pageview",
				properties: { $current_url: name, $pathname: name, note: `opened ${name} today`, [name]: 1 },
			} as any)!;
			expect(JSON.stringify(event)).not.toMatch(/synthetic|secret/i);
			const store = { props: {} as Record<string, any>, register(values: object) { Object.assign(this.props, values); }, register_once(values: object) { Object.assign(this.props, values); } };
			protectAnalyticsStore(store);
			store.register({ $referrer: name, $client_session_props: { props: { r: `opened ${name} today`, initialPathName: name } } });
			expect(JSON.stringify(store.props)).not.toMatch(/synthetic|secret/i);
		});
	}

	test("ends a token where the text or the URL holding it does", () => {
		for (const [text, masked] of <Array<[string, string]>>[
			["to=%2Frooms%2Fjoin%2Fsynthetic-secret%3Fx%3D1", "to=%2Frooms%2Fjoin%2F:token%3Fx%3D1"],
			["to=%2Frooms%2Fjoin%2Fsynthetic-secret%23top&next=1", "to=%2Frooms%2Fjoin%2F:token%23top&next=1"],
			['a:attr__href="/rooms/join/synthetic%2Dsecret"nth-child="1"', 'a:attr__href="/rooms/join/:token"nth-child="1"'],
			["opened /rooms/join/synthetic%20secret then left", "opened /rooms/join/:token then left"],
			["opened /rooms/join/synthetic%2Fsecret then left", "opened /rooms/join/:token then left"],
			["opened /rooms/join/synthetic%3Fsecret then left", "opened /rooms/join/:token then left"],
		]) {
			expect(sanitizeAnalyticsProperties({ note: text }).note).toBe(masked);
		}
	});

	// Names with nothing private stay as they are.
	for (const name of [
		"/assets/index-AbC123.js",
		"/rooms/room-1",
		"https://chat.keating.help/assets/app-x1.css",
		"/brand/mascot-full.avif",
		"/assets/a%20b.js",
		"/assets/100%25.css",
		"/assets/%E2%9C%93.svg",
		"/assets/join%20us%2Frooms.png",
		"/rooms/room%2D1",
		"/%2Frooms%2Froom-1%2Finvites",
		"https://cdn.example.test/a%5Cb%252Fapp.js",
	]) {
		test(`keeps the replay name ${name}`, () => {
			expect(sanitizeReplayRequest({ name }).name).toBe(name);
		});
	}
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
		["mixed-case room invite", "/Rooms/Join/private-token", "/rooms/join/:token"],
		["mixed-case course invite", "/Courses/Join/private-token", "/courses/join/:token"],
		["mixed-case share", "/S/private-token", "/s/:shareId"],
		["doubled-slash room invite", "//Rooms/Join/private-token", "/rooms/join/:token"],
	] as const) {
		test(`removes the ${name} from every part of a first $pageview`, () => {
			const source = firstPageview(path);
			const event = sanitizePostHogEvent(source)!;
			// Free text keeps only the invite routes' mask: "/s/" is too common to rewrite inside a sentence.
			if (path.toLowerCase().startsWith("/s/")) {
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

	test("masks a mixed-case landing URL as it is stored", () => {
		const store = fakeStore();
		protectAnalyticsStore(store);
		store.register_once({ $initial_person_info: { r: "$direct", u: "https://chat.keating.help/Rooms/Join/private-token?x=1#y" } });
		store.register({ $client_session_props: { props: { initialPathName: "/S/private-token" } } });

		expect(JSON.stringify(store.props)).not.toContain("private-token");
		expect(store.props.$initial_person_info.u).toBe("https://chat.keating.help/rooms/join/:token");
	});

	test("accepts a missing store", () => {
		expect(() => protectAnalyticsStore(undefined)).not.toThrow();
	});
});
