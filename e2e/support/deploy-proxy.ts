/**
 * A loopback proxy in front of the app under test that can "deploy" a second build while a browser is
 * using the first. The service worker's own update fetch is not visible to page.route, so the changed
 * bytes have to come from a real server.
 *
 * Version 1 passes everything through. Version 2 behaves like a new build in which every hashed asset
 * changed name: assets live under /assets-v2/, /assets/ is gone, index.html points at the new names and
 * carries <meta name="qa-deploy" content="v2">, and sw.js precaches the new list. The built output on
 * disk is never modified.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

export const NEW_ASSETS = "/assets-v2/";

export async function startDeployProxy(appUrl: string) {
	const upstream = new URL(appUrl);
	let version = 1;

	const server = http.createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://proxy");
		let path = url.pathname;
		if (version === 2) {
			if (path.startsWith(NEW_ASSETS)) path = `/assets/${path.slice(NEW_ASSETS.length)}`;
			// The old files are gone; let the real server answer as it does for any missing asset.
			else if (path.startsWith("/assets/")) path = `${path}.removed-by-deploy.js`;
		}
		const headers = { ...request.headers };
		delete headers["accept-encoding"];
		if (version === 2) { delete headers["if-none-match"]; delete headers["if-modified-since"]; }
		const forward = http.request({ host: upstream.hostname, port: upstream.port, method: request.method, path: path + url.search, headers }, answer => {
			const type = String(answer.headers["content-type"] ?? "");
			const rewrite = version === 2 && answer.statusCode === 200 && /html|javascript|text\/css/.test(type);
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
		forward.on("error", () => { response.writeHead(502); response.end(); });
		request.pipe(forward);
	});
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	return {
		origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		deploy: () => { version = 2; },
		close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
	};
}
