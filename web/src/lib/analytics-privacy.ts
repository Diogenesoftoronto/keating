import type { CaptureResult, Properties } from "posthog-js";

/**
 * Custom properties that can contain learner-authored or model-authored data.
 * Keating analytics are deliberately behavioral: content stays on the user's
 * device and with the model provider they selected.
 */
const PRIVATE_CONTENT_PROPERTIES = new Set([
	"args",
	"content",
	"error",
	"error_message",
	"input",
	"message",
	"messages",
	"output",
	"prompt_text",
	"response",
	"result",
	"sample_text",
	"tool_args",
	"tool_result",
	"topic",
	"$ai_input",
	"$ai_output_choices",
	"$el_text",
	"$exception_message",
]);

const PRIVATE_ROUTE_PATTERNS: ReadonlyArray<[RegExp, string]> = [
	[/^\/s\/[^/]+/i, "/s/:shareId"],
	[/^\/courses\/join\/[^/]+/i, "/courses/join/:token"],
	[/^\/rooms\/join\/[^/]+/i, "/rooms/join/:token"],
	[/^\/api\/rooms\/invites\/[^/]+/i, "/api/rooms/invites/:token"],
	[/^\/api\/courses\/join\/[^/]+/i, "/api/courses/join/:token"],
	[/^\/courses\/[^/]+/i, "/courses/:courseId"],
	[/^\/usage\/evolution\/[^/]+/i, "/usage/evolution/:evolutionId"],
];

/**
 * Invite routes inside any text, including percent-encoded copies of them in another URL.
 * Nothing else is looked for there: a percent-encoded copy of a sign-in URL or its parameters,
 * or of another private route, inside other text or a path segment stays as it is.
 */
const EMBEDDED_INVITE = /((?:\/|%(?:25)*2F)(?:rooms(?:\/|%(?:25)*2F)(?:join|invites)|courses(?:\/|%(?:25)*2F)join)(?:\/|%(?:25)*2F))[^/?#&%\s"'<>\\]+/gi;
/** An absolute URL with an authority, or a path from the root. */
const URL_VALUE = /^(?:[a-z][a-z\d+.-]*:\/\/|\/)\S*$/i;
/** Where posthog-js keeps the landing page and referrer. */
const STORED_URL_KEYS = [
	"$initial_person_info",
	"$initial_referrer_info",
	"$initial_campaign_params",
	"$client_session_props",
	"$referrer",
	"$stored_person_properties",
];

const maskInvites = (text: string) => text.replace(EMBEDDED_INVITE, "$1:token");

/**
 * The app's router matches routes whatever their letter case, after percent-decoding, and with a
 * doubled leading slash, so masking reads a path the same way. Segments stay in step with the original.
 */
export function analyticsPath(pathname: string): string {
	const segments = pathname.replace(/\/{2,}/g, "/").split("/");
	const route = segments.map((segment) => {
		try {
			return decodeURIComponent(segment).replaceAll("/", "%2F");
		} catch {
			return segment;
		}
	}).join("/");
	for (const [pattern, replacement] of PRIVATE_ROUTE_PATTERNS) {
		if (pattern.test(route)) return [replacement, ...segments.slice(replacement.split("/").length)].join("/");
	}
	return pathname;
}

const LOCAL_ORIGIN = "https://keating.invalid";
/** `//x/...` is a URL on the host `x` to a URL parser, and a path with a doubled slash to the router. */
const DOUBLED_ROOT = /^[/\\]{2}/;

/**
 * Parses a URL or path and masks its route. A value with a doubled root is masked under both
 * readings, since nothing says which was meant; it becomes a path if the path reading is private.
 */
function maskedUrl(value: string): URL {
	const url = new URL(value, LOCAL_ORIGIN);
	url.pathname = analyticsPath(url.pathname);
	if (!DOUBLED_ROOT.test(value)) return url;
	const path = `/${url.host}${url.pathname}`;
	const masked = analyticsPath(path);
	if (masked === path) return url;
	const local = new URL(masked, LOCAL_ORIGIN);
	local.search = url.search;
	return local;
}

/** Remove query strings, hashes, share IDs, invite tokens, and course IDs. */
export function analyticsUrl(value: unknown): unknown {
	if (typeof value !== "string" || !value) return value;
	try {
		const url = maskedUrl(value);
		url.search = "";
		url.hash = "";
		return url.origin === LOCAL_ORIGIN ? url.pathname : url.toString();
	} catch {
		return value.split(/[?#]/, 1)[0];
	}
}

/**
 * Applies `text` to every string and key in plain data. posthog-js puts URLs under
 * many names (`$session_entry_*`, `$initial_*`, heatmap keys), so none are listed.
 */
function mapStrings(value: unknown, text: (value: string) => string): unknown {
	if (typeof value === "string") return text(value);
	if (Array.isArray(value)) return value.map((item) => mapStrings(item, text));
	if (!value || typeof value !== "object") return value;
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) return value;
	const mapped: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value)) {
		const name = text(key);
		// Replay snapshots mask their own URLs; rewriting recorded markup would break playback.
		const next = key === "$snapshot_data" ? item : mapStrings(item, text);
		const previous = mapped[name];
		mapped[name] = Array.isArray(previous) && Array.isArray(next) ? [...previous, ...next] : next;
	}
	return mapped;
}

const eventText = (value: string) => maskInvites(URL_VALUE.test(value) ? String(analyticsUrl(value)) : value);

/** Like `eventText`, but keeps the campaign parameters posthog-js later reads out of a stored URL. */
function storedText(value: string): string {
	if (!URL_VALUE.test(value)) return maskInvites(value);
	try {
		const url = maskedUrl(value);
		for (const [name, param] of [...url.searchParams]) {
			// `<masked>` marks a click id posthog-js has already redacted.
			if (!/^(utm_\w+|gad_source|mc_cid)$/.test(name) && param !== "<masked>") url.searchParams.delete(name);
		}
		url.hash = "";
		return maskInvites(url.origin === LOCAL_ORIGIN ? `${url.pathname}${url.search}` : url.toString());
	} catch {
		return maskInvites(value.split(/[?#]/, 1)[0]);
	}
}

function storedProperties(properties: Properties): Properties {
	const sanitized: Properties = { ...properties };
	for (const key of STORED_URL_KEYS) {
		if (key in sanitized) sanitized[key] = mapStrings(sanitized[key], storedText) as Properties[string];
	}
	return sanitized;
}

interface AnalyticsStore {
	props: Properties;
	register(properties: Properties, days?: number): unknown;
	register_once(properties: Properties, defaultValue?: unknown, days?: number): unknown;
}

/**
 * posthog-js writes the landing URL to its storage and cookie, and sends it with
 * `/flags` without calling `before_send`. Sanitize it on the way into storage.
 */
export function protectAnalyticsStore(store: AnalyticsStore | undefined): void {
	if (!store) return;
	const register = store.register.bind(store);
	const registerOnce = store.register_once.bind(store);
	store.register = (properties, days) => register(storedProperties(properties), days);
	store.register_once = (properties, defaultValue, days) => registerOnce(storedProperties(properties), defaultValue, days);
	// Rewrite what was stored before this call, including by an earlier visit.
	const existing: Properties = {};
	for (const key of STORED_URL_KEYS) {
		if (store.props[key] !== undefined) existing[key] = store.props[key];
	}
	if (Object.keys(existing).length) store.register(existing);
}

export function sanitizeAnalyticsProperties(properties: Properties): Properties {
	const sanitized: Properties = { ...properties };
	for (const key of PRIVATE_CONTENT_PROPERTIES) delete sanitized[key];
	if (Array.isArray(sanitized.$exception_list)) {
		sanitized.$exception_list = sanitized.$exception_list.map((exception: unknown) => {
			if (!exception || typeof exception !== "object") return exception;
			const item = exception as Record<string, unknown>;
			return {
				...item,
				value: typeof item.type === "string" ? `[${item.type}]` : "[redacted]",
			};
		});
	}

	return mapStrings(sanitized, eventText) as Properties;
}

export function sanitizePostHogEvent(event: CaptureResult | null): CaptureResult | null {
	if (!event) return null;
	return {
		...event,
		properties: sanitizeAnalyticsProperties(event.properties ?? {}),
		...(event.$set ? { $set: sanitizeAnalyticsProperties(event.$set) } : {}),
		...(event.$set_once ? { $set_once: sanitizeAnalyticsProperties(event.$set_once) } : {}),
	};
}

export function sanitizeReplayRequest<T extends { name?: string }>(request: T): T {
	const sanitized = {
		...request,
		// The same fallback as event text: a name the URL reading leaves alone can still carry an invite route.
		...(request.name ? { name: maskInvites(String(analyticsUrl(request.name))) } : {}),
	} as T & Record<string, unknown>;
	delete sanitized.requestHeaders;
	delete sanitized.responseHeaders;
	delete sanitized.requestBody;
	delete sanitized.responseBody;
	return sanitized;
}
