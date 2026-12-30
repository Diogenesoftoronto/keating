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
	[/^\/learn\/[^/]+/i, "/learn/:courseId"],
	[/^\/u\/[^/]+/i, "/u/:did"],
	[/^\/review\/sessions\/[^/]+/i, "/review/sessions/:sessionId"],
];

/** Routes whose whole rest says what somebody is reading, however many segments that takes. */
const READING_ROUTE_PATTERNS: ReadonlyArray<[RegExp, string]> = [
	[/^\/code\/[^/]/i, "/code/:repository"],
	[/^\/codebases\/(?!index\.json$)[^/]/i, "/codebases/:repository"],
	[/^\/papers\/(?!index\.json$)[^/]/i, "/papers/:paper"],
];
/** Where the pages for repositories and papers ask for them. A knot or a seed can be anybody's own server, and is known by its paths. */
const SOURCE_HOST = /(?:^|\.)(?:github\.com|githubusercontent\.com|tangled\.org|radicle\.(?:network|garden|xyz)|arxiv\.org|doi\.org|crossref\.org|datacite\.org|biorxiv\.org|medrxiv\.org|europepmc\.org|ebi\.ac\.uk|ncbi\.nlm\.nih\.gov|aclanthology\.org|openreview\.net)$/i;
const SOURCE_PATH = /^\/(?:xrpc|api\/v1\/repos)\//i;

/**
 * Invite routes inside any text, matched on its decoded reading with `\` for `/` and separators
 * possibly doubled. Dot segments after the route (`./`, `%2E/`) belong to the separator, since URL
 * parsing removes them and would otherwise keep the real token; so do the tab, CR and LF that URL parsing
 * drops from inside them (`.\t/`). The match is the separator alone, so routes that overlap are each found.
 * Nothing else is looked for this way: a percent-encoded copy of a sign-in URL or its parameters,
 * or of another private route, inside other text or a path segment stays as it is.
 */
const EMBEDDED_INVITE = /\/(?=((?:rooms\/+(?:join|invites)|courses\/+join)\/+(?:[\t\n\r]*\.[\t\n\r]*(?:\.[\t\n\r]*)?\/+)*))/gi;
/** An absolute URL with an authority, or a path from the root. */
const URL_VALUE = /^(?:[a-z][a-z\d+.-]*:\/\/|\/)\S*$/i;
/** Event properties that always hold a page URL or path. */
const PAGE_URL_KEYS = ["$current_url", "$referrer", "$pathname", "$prev_pageview_pathname"];
/** Where posthog-js keeps the landing page and referrer. */
const STORED_URL_KEYS = [
	"$initial_person_info",
	"$initial_referrer_info",
	"$initial_campaign_params",
	"$client_session_props",
	"$referrer",
	"$stored_person_properties",
];

/** A character of decoded text, the span of the original that spells it, and how often it was encoded. */
interface DecodedChar {
	char: string;
	start: number;
	end: number;
	depth: number;
}

/**
 * Percent-decodes until nothing is left to decode. It takes one pass however deep the encoding
 * is: each decoding turns three characters into one, so the length of the text bounds the work.
 */
function decodedChars(text: string): DecodedChar[] {
	const chars: DecodedChar[] = [];
	for (let index = 0; index < text.length; index++) {
		chars.push({ char: text.charAt(index), start: index, end: index + 1, depth: 0 });
		while (chars[chars.length - 3]?.char === "%") {
			const [percent, high, low] = chars.slice(-3) as [DecodedChar, DecodedChar, DecodedChar];
			const hex = high.char + low.char;
			if (!/^[\da-f]{2}$/i.test(hex)) break;
			chars.length -= 3;
			chars.push({
				char: String.fromCharCode(Number.parseInt(hex, 16)),
				start: percent.start,
				end: low.end,
				depth: Math.max(percent.depth, high.depth, low.depth) + 1,
			});
		}
	}
	return chars;
}

/**
 * Replaces the whole token segment of every invite route, however the route is spelled, and
 * leaves the rest of the text as written. Tokens are base64url, but any of their characters can
 * arrive encoded. A separator, `?` or `#` ends one only if it is encoded no deeper than the
 * separator before the token; the characters that end a URL in running text only if literal.
 */
function maskInvites(text: string): string {
	if (!/%|join|invites/i.test(text)) return text;
	const chars = decodedChars(text);
	const reading = chars.map(({ char }) => (char === "\\" ? "/" : char)).join("");
	let masked = "";
	let copied = 0;
	for (const match of reading.matchAll(EMBEDDED_INVITE)) {
		const first = match.index + 1 + match[1]!.length;
		const depth = chars[first - 1]!.depth;
		let next = first;
		while (next < chars.length) {
			const ends = chars[next]!.depth <= depth && /[/?#]/.test(reading[next]!);
			if (ends || (chars[next]!.depth === 0 && /[&\s"'<>]/.test(reading[next]!))) break;
			next++;
		}
		// An empty segment has no token, and one inside an earlier token is already gone.
		if (next === first || chars[first]!.start < copied) continue;
		masked += `${text.slice(copied, chars[first]!.start)}:token`;
		copied = chars[next - 1]!.end;
	}
	return masked + text.slice(copied);
}

/**
 * The app's router matches routes whatever their letter case, after percent-decoding, and with a
 * doubled leading slash, so masking reads a path the same way. Segments stay in step with the original.
 */
export function analyticsPath(pathname: string): string {
	return privatePath(pathname) ?? pathname;
}

/** The masked path, or null if no private route matches. */
function privatePath(pathname: string): string | null {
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
	return READING_ROUTE_PATTERNS.find(([pattern]) => pattern.test(route))?.[1] ?? null;
}

const LOCAL_ORIGIN = "https://keating.invalid";
/** `//x/...` is a URL on the host `x` to a URL parser, and a path with a doubled slash to the router. */
const DOUBLED_ROOT = /^[/\\]{2}/;

/** How many literal route words a masked path starts with, when it starts with a private route. */
function leadingRouteWords(parts: string[]): number {
	for (const [, replacement] of [...PRIVATE_ROUTE_PATTERNS, ...READING_ROUTE_PATTERNS]) {
		const words = replacement.split("/").filter(Boolean);
		if (words.every((word, index) => (word.startsWith(":") ? parts[index] === word : parts[index]?.toLowerCase() === word))) return words.length - 1;
	}
	return 0;
}

/**
 * Masking first takes `..` after an invite route for part of the separator, and parsing then climbs
 * above the route words, so that reading can miss the route the value really reaches:
 * `/rooms/join/../../s/<id>` is `/s/<id>`, which the parsed path masks as `/s/:shareId`. Each segment
 * keeps a mask from either reading, so neither loses what the other found.
 */
function withRouteMasks(masked: string, parsed: string): string {
	const routed = analyticsPath(maskInvites(parsed));
	if (routed === parsed) return masked;
	// Compared by non-empty segment, since `analyticsPath` folds doubled slashes.
	const [maskedParts, parsedParts, routedParts] = [masked, parsed, routed].map((path) => path.split("/").filter(Boolean));
	// The literal words of the private route the parsed path starts with keep their place (`/s/:shareId`,
	// not `/:token/:shareId`); any other segment takes a placeholder from the masked reading.
	const routeWords = leadingRouteWords(routedParts);
	const parts = maskedParts.length === routedParts.length && parsedParts.length === routedParts.length
		? routedParts.map((part, index) => (index >= routeWords && part === parsedParts[index] && maskedParts[index]!.startsWith(":") ? maskedParts[index]! : part))
		: routedParts;
	// Nothing new masked (the readings differ only in folded slashes): keep the masked reading as it was.
	if (parts.join("/") === maskedParts.join("/")) return masked;
	return `/${parts.join("/")}${parts.length && routed.endsWith("/") ? "/" : ""}`;
}

/**
 * Parses a URL or path and masks its route. A value with a doubled root is masked under both
 * readings, since nothing says which was meant; it becomes a path if the path reading is private.
 */
function maskedUrl(raw: string): URL {
	// The parser drops tab, CR and LF wherever they stand, so the invite mask must read the value without them.
	const value = raw.replace(/[\t\n\r]/g, "");
	const parsed = new URL(value, LOCAL_ORIGIN);
	// Invites are masked before parsing too: masking another route can remove the words that mark one.
	// A route in the user-info part (`https://rooms%2Fjoin%2F<t>@host/...`) masks to a value that no longer
	// parses; the path is then masked from the value as written.
	let url: URL;
	try {
		url = new URL(maskInvites(value), LOCAL_ORIGIN);
	} catch {
		url = new URL(value, LOCAL_ORIGIN);
	}
	// Credentials never belong in analytics, and an invite route can hide there.
	url.username = "";
	url.password = "";
	url.pathname = analyticsPath(url.pathname);
	url.pathname = withRouteMasks(url.pathname, parsed.pathname);
	if (!DOUBLED_ROOT.test(value)) return url;
	const path = `/${url.host}${url.pathname}`;
	const masked = privatePath(path);
	// Not a comparison with `path`: an invite masked above already reads as its own mask.
	if (masked === null) return url;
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
		// Not a URL even as written (`https://u:p\rooms\join\<t>@h/`): masked as text.
		return maskInvites(value.split(/[?#]/, 1)[0]!);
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

	// The page fields are URLs whatever they look like, as production treated them: `eventText` would leave a
	// value with whitespace or a leading backslash unparsed. `$direct` is posthog-js's mark for no referrer.
	for (const key of PAGE_URL_KEYS) {
		if (typeof sanitized[key] === "string" && sanitized[key] !== "$direct") sanitized[key] = analyticsUrl(sanitized[key]);
	}
	// The title of a page whose address is masked names the same thing.
	if ([sanitized.$current_url, sanitized.$pathname].some((page) => typeof page === "string" && page.includes("/:"))) delete sanitized.title;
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

/** A request for a repository or a paper, without which one it is. Null when it is for something else. */
function maskedSource(name: string): string | null {
	const url = URL.canParse(name) ? new URL(name) : null;
	if (!url) return null;
	if (SOURCE_HOST.test(url.hostname)) return `${url.origin}/:source`;
	return SOURCE_PATH.test(url.pathname) ? "https://:server/:source" : null;
}

export function sanitizeReplayRequest<T extends { name?: string }>(request: T): T {
	const sanitized = {
		...request,
		// The same fallback as event text: a name the URL reading leaves alone can still carry an invite route.
		...(request.name ? { name: maskedSource(request.name) ?? maskInvites(String(analyticsUrl(request.name))) } : {}),
	} as T & Record<string, unknown>;
	delete sanitized.requestHeaders;
	delete sanitized.responseHeaders;
	delete sanitized.requestBody;
	delete sanitized.responseBody;
	return sanitized;
}
