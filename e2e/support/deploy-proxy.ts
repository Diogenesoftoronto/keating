/**
 * A loopback proxy in front of the app under test that can "deploy" a second build while a browser is
 * using the first. The service worker's own update fetch is not visible to page.route, so the changed
 * bytes have to come from a real server.
 *
 * Version 1 passes everything through. Version 2 behaves like a new build in which every hashed asset
 * changed name: assets live under /assets-v2/, /assets/ is gone, index.html points at the new names and
 * carries <meta name="qa-deploy" content="v2">, and sw.js precaches the new list. The built output on
 * disk is never modified.
 *
 * `deploy({ entryUnreachable: true })` is a v2 whose entry cannot be fetched: "/", "/index.html", every
 * HTML navigation and the manifest answer 503. `offline(true)` drops every connection without an answer,
 * which also cuts off the service worker's own fetches (browser offline emulation need not reach those).
 * `deploy({ removeOnly })` is a v2 that still serves the old assets, unchanged, except the paths that match: those
 * answer as missing. The new build is under /assets-v2/ as usual.
 *
 * `requests` lists what really reached the network. Only the path and the recovery marker are kept: no
 * other query values and no headers, so sign-in codes and tokens never enter test output.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

export const NEW_ASSETS = "/assets-v2/";

export interface ProxyRequest {
	method: string;
	path: string;
	/** The URL carried the recovery marker `keating-refresh=`. */
	refresh: boolean;
	/** A document navigation (including one the service worker passed through). */
	navigation: boolean;
	/** Sent on the worker's own behalf (sw.js fetch, or referred by the worker script). Best effort. */
	serviceWorker: boolean;
	/** Which build answered. */
	version: number;
	/** 0 when the connection was dropped by `offline(true)`. */
	status: number;
}

export async function startDeployProxy(appUrl: string) {
	const upstream = new URL(appUrl);
	let version = 1;
	let entryUnreachable = false;
	let removeOnly: RegExp | undefined;
	let down = false;
	const requests: ProxyRequest[] = [];

	const server = http.createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://proxy");
		let path = url.pathname;
		const navigation = request.headers["sec-fetch-mode"] === "navigate" || String(request.headers.accept ?? "").includes("text/html");
		const entry: ProxyRequest = {
			method: request.method ?? "GET", path, refresh: url.searchParams.has("keating-refresh"), navigation,
			serviceWorker: request.headers["service-worker"] === "script" || /\/(?:sw|__sw__)\.js$/.test(String(request.headers.referer ?? "")),
			version, status: 0,
		};
		requests.push(entry);
		if (down) return request.socket.destroy();
		if (entryUnreachable && (navigation || path === "/" || path === "/index.html" || path === "/manifest.webmanifest")) {
			entry.status = 503;
			response.writeHead(503, { "content-type": "text/plain", "cache-control": "no-store" });
			return response.end("entry unreachable");
		}
		// An old file this deploy kept: served as the old build wrote it, with no renaming inside.
		let kept = false;
		if (version === 2) {
			if (path.startsWith(NEW_ASSETS)) path = `/assets/${path.slice(NEW_ASSETS.length)}`;
			else if (path.startsWith("/assets/")) {
				if (removeOnly && !removeOnly.test(path)) kept = true;
				// The old files are gone; let the real server answer as it does for any missing asset.
				else path = `${path}.removed-by-deploy.js`;
			}
		}
		const headers = { ...request.headers };
		delete headers["accept-encoding"];
		if (version === 2) { delete headers["if-none-match"]; delete headers["if-modified-since"]; }
		const forward = http.request({ host: upstream.hostname, port: upstream.port, method: request.method, path: path + url.search, headers }, answer => {
			entry.status = answer.statusCode ?? 502;
			const type = String(answer.headers["content-type"] ?? "");
			const rewrite = version === 2 && !kept && answer.statusCode === 200 && /html|javascript|text\/css/.test(type);
			if (!rewrite) {
				response.writeHead(answer.statusCode ?? 502, answer.statusMessage, answer.headers);
				return answer.pipe(response);
			}
			const chunks: Buffer[] = [];
			answer.on("data", chunk => chunks.push(chunk as Buffer));
			answer.on("end", () => {
				let body = Buffer.concat(chunks).toString("utf8").replace(/(["'`(=]\/?)assets\//g, "$1assets-v2/");
				if (type.includes("html")) body = body.replace("<head>", '<head><meta name="qa-deploy" content="v2">');
				if (url.pathname === "/sw.js") body = body.replace(/(url:"index\.html",revision:")[^"]*"/, '$1qa-deploy-v2"');
				const out: http.OutgoingHttpHeaders = { ...answer.headers, "content-length": Buffer.byteLength(body), "cache-control": "no-cache" };
				delete out.etag;
				delete out["last-modified"];
				delete out["transfer-encoding"];
				response.writeHead(answer.statusCode ?? 200, answer.statusMessage, out);
				response.end(body);
			});
		});
		forward.on("error", () => { entry.status = 502; response.writeHead(502); response.end(); });
		request.pipe(forward);
	});
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	return {
		origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		deploy: (options: { entryUnreachable?: boolean; removeOnly?: RegExp } = {}) => { version = 2; entryUnreachable = options.entryUnreachable ?? false; removeOnly = options.removeOnly; },
		offline: (value: boolean) => { down = value; if (value) server.closeAllConnections(); },
		requests,
		close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
	};
}
