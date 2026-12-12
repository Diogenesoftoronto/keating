import { createError, defineEventHandler, getHeader, getRouterParam, readRawBody, setResponseHeader, setResponseStatus } from "h3";

/**
 * Same-origin relay for Not Organic's email-confirmation endpoints, used only
 * when the browser cannot call the gateway directly (CORS). It forwards the
 * learner's own `Verification <ticket>` credential and never logs, stores or
 * echoes it. No server credential is added.
 */
const ACTIONS = {
	status: { method: "GET", path: "/v1/account/verification" },
	resend: { method: "POST", path: "/v1/account/verification/resend" },
	confirm: { method: "POST", path: "/v1/account/verification/confirm" },
	email: { method: "POST", path: "/v1/account/verification/email" },
} as const;

export function verificationGateway(env: NodeJS.ProcessEnv = process.env): string | null {
	const raw = (env.NOTORGANIC_ISSUER ?? env.VITE_NOTORGANIC_PUBLIC_ISSUER)?.trim().replace(/\/+$/, "");
	if (!raw) return null;
	try {
		const url = new URL(raw);
		return url.protocol === "https:" && url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password ? url.origin : null;
	} catch {
		return null;
	}
}

export default defineEventHandler(async (event) => {
	const name = getRouterParam(event, "action");
	const action = name && Object.hasOwn(ACTIONS, name) ? ACTIONS[name as keyof typeof ACTIONS] : null;
	if (!action) throw createError({ statusCode: 404, statusMessage: "Not found" });
	if (event.method !== action.method) throw createError({ statusCode: 405, statusMessage: "Method not allowed" });
	const authorization = getHeader(event, "authorization") ?? "";
	if (!/^Verification [\x21-\x7e]{1,4096}$/u.test(authorization)) {
		throw createError({ statusCode: 401, statusMessage: "A verification ticket is required." });
	}
	const gateway = verificationGateway();
	if (!gateway) throw createError({ statusCode: 503, statusMessage: "Not Organic is not configured." });
	const body = action.method === "POST" ? await readRawBody(event, "utf8") : undefined;
	if (body && body.length > 4_096) throw createError({ statusCode: 413, statusMessage: "Request too large" });
	let response: Response;
	try {
		response = await fetch(`${gateway}${action.path}`, {
			method: action.method,
			headers: { authorization, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
			...(body ? { body } : {}),
			redirect: "error",
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		throw createError({ statusCode: 502, statusMessage: "Not Organic could not be reached." });
	}
	setResponseStatus(event, response.status);
	setResponseHeader(event, "cache-control", "no-store");
	const retryAfter = response.headers.get("retry-after");
	if (retryAfter) setResponseHeader(event, "retry-after", retryAfter);
	setResponseHeader(event, "content-type", "application/json");
	return await response.text();
});
