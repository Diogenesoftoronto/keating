/**
 * Loopback HTTPS gateway for the Nitro server under test (opt-in: KEATING_E2E_HTTPS_GATEWAY=1).
 *
 * The server verifies a learner's account itself (POST /api/courses/account-session →
 * GET ${NOTORGANIC_ISSUER}/v1/account) and refuses a plain-http issuer, so rooms and courses need an
 * HTTPS gateway it trusts. A throwaway CA and 127.0.0.1 certificate are generated per run with
 * node:crypto (no openssl on the test machine), kept in a temp directory that is deleted when the run
 * ends, and trusted only by the server process under test through NODE_EXTRA_CA_CERTS. Nothing is
 * installed in any trust store and nothing leaves loopback.
 */
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";

// ---- Minimal DER encoding, just enough for two X.509 v3 certificates ----

function der(tag: number, ...parts: Buffer[]): Buffer {
	const body = Buffer.concat(parts);
	const length: number[] = [];
	if (body.length < 128) length.push(body.length);
	else {
		for (let n = body.length; n > 0; n >>= 8) length.unshift(n & 0xff);
		length.unshift(0x80 | length.length);
	}
	return Buffer.concat([Buffer.from([tag, ...length]), body]);
}
const sequence = (...parts: Buffer[]) => der(0x30, ...parts);
const oid = (dotted: string) => {
	const [a, b, ...rest] = dotted.split(".").map(Number);
	const bytes = [a! * 40 + b!];
	for (let value of rest) {
		const chunk = [value & 0x7f];
		while ((value >>= 7) > 0) chunk.unshift((value & 0x7f) | 0x80);
		bytes.push(...chunk);
	}
	return der(0x06, Buffer.from(bytes));
};
const integer = (bytes: Buffer) => der(0x02, bytes[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
const boolean = (value: boolean) => der(0x01, Buffer.from([value ? 0xff : 0]));
const octets = (value: Buffer) => der(0x04, value);
const bits = (value: Buffer, unused = 0) => der(0x03, Buffer.from([unused]), value);
const utcTime = (date: Date) => der(0x17, Buffer.from(`${date.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));
const name = (commonName: string) => sequence(der(0x31, sequence(oid("2.5.4.3"), der(0x0c, Buffer.from(commonName)))));
const ecdsaWithSha256 = sequence(oid("1.2.840.10045.4.3.2"));
const extension = (id: string, critical: boolean, value: Buffer) => sequence(oid(id), ...(critical ? [boolean(true)] : []), octets(value));
const pem = (label: string, bytes: Buffer) => `-----BEGIN ${label}-----\n${bytes.toString("base64").replace(/(.{64})/g, "$1\n").trimEnd()}\n-----END ${label}-----\n`;

function certificate(options: { subject: string; issuer: string; publicKey: KeyObject; signer: KeyObject; extensions: Buffer[] }): string {
	const serial = randomBytes(16);
	serial[0] = (serial[0]! & 0x7f) | 0x01;
	const tbs = sequence(
		der(0xa0, integer(Buffer.from([2]))),
		integer(serial),
		ecdsaWithSha256,
		name(options.issuer),
		sequence(utcTime(new Date(Date.now() - 3_600_000)), utcTime(new Date(Date.now() + 24 * 3_600_000))),
		name(options.subject),
		options.publicKey.export({ type: "spki", format: "der" }),
		der(0xa3, sequence(...options.extensions)),
	);
	return pem("CERTIFICATE", sequence(tbs, ecdsaWithSha256, bits(sign("sha256", tbs, options.signer))));
}

function writeCertificates(dir: string) {
	const ca = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const leaf = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const caName = "Keating e2e throwaway CA";
	fs.writeFileSync(path.join(dir, "ca.pem"), certificate({
		subject: caName, issuer: caName, publicKey: ca.publicKey, signer: ca.privateKey,
		extensions: [
			extension("2.5.29.19", true, sequence(boolean(true))), // basicConstraints CA:TRUE
			extension("2.5.29.15", true, bits(Buffer.from([0x06]), 1)), // keyUsage keyCertSign, cRLSign
		],
	}));
	fs.writeFileSync(path.join(dir, "leaf.pem"), certificate({
		subject: "127.0.0.1", issuer: caName, publicKey: leaf.publicKey, signer: ca.privateKey,
		extensions: [
			extension("2.5.29.19", true, sequence()),
			extension("2.5.29.15", true, bits(Buffer.from([0x80]), 7)), // digitalSignature
			extension("2.5.29.37", false, sequence(oid("1.3.6.1.5.5.7.3.1"))), // serverAuth
			extension("2.5.29.17", false, sequence(der(0x87, Buffer.from([127, 0, 0, 1])))), // SAN IP:127.0.0.1
		],
	}));
	fs.writeFileSync(path.join(dir, "leaf.key"), leaf.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
}

/**
 * Called from playwright.config.ts. The first call (the runner process) generates the certificates and
 * picks a free loopback port; workers inherit both through the environment.
 */
export function prepareHttpsGateway(): { origin: string; caFile: string } {
	if (!process.env.KEATING_E2E_TLS_DIR) {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keating-e2e-tls-"));
		writeCertificates(dir);
		process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
		const probe = spawnSync(process.execPath, ["-e", "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})"], { encoding: "utf8" });
		const port = Number(probe.stdout);
		if (!port) throw new Error("no free loopback port for the HTTPS gateway");
		process.env.KEATING_E2E_TLS_DIR = dir;
		process.env.KEATING_E2E_HTTPS_PORT = String(port);
	}
	return {
		origin: `https://127.0.0.1:${process.env.KEATING_E2E_HTTPS_PORT}`,
		caFile: path.join(process.env.KEATING_E2E_TLS_DIR!, "ca.pem"),
	};
}

export interface GatewayAccount { id: string; did: string }
export interface GatewayRequest { method: string; path: string; status: number; did?: string }

/**
 * The only gateway call Keating's server makes for rooms and courses is GET /v1/account with the
 * browser's DPoP token and proof. The proof is checked the way a real resource server would check it
 * (signature, htm, htu, ath, single use), so a client that signed for the wrong URL fails here.
 */
export class HttpsGateway {
	readonly requests: GatewayRequest[] = [];
	readonly failures: string[] = [];
	private accounts = new Map<string, GatewayAccount>();
	private seen = new Set<string>();
	private server?: https.Server;

	/** `proofOrigin`: the gateway origin the browser bundle signs proofs for (the baked issuer). */
	constructor(private readonly proofOrigin: string) {}

	reset() {
		this.requests.length = 0;
		this.failures.length = 0;
		this.accounts.clear();
		this.seen.clear();
	}

	register(accessToken: string, account: GatewayAccount) {
		this.accounts.set(accessToken, account);
	}

	private proofProblem(proof: string, accessToken: string): string | undefined {
		try {
			const [head, body, signature] = proof.split(".");
			const header = JSON.parse(Buffer.from(head!, "base64url").toString()) as { typ: string; alg: string; jwk: JsonWebKey };
			const claims = JSON.parse(Buffer.from(body!, "base64url").toString()) as Record<string, unknown>;
			if (header.typ !== "dpop+jwt" || header.alg !== "ES256") return "wrong proof header";
			const key = createPublicKey({ key: header.jwk as Record<string, unknown>, format: "jwk" });
			if (!verify("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))) return "bad signature";
			if (claims.htm !== "GET") return "wrong htm";
			if (claims.htu !== `${this.proofOrigin}/v1/account`) return `htu is ${String(claims.htu)}`;
			if (claims.ath !== createHash("sha256").update(accessToken).digest("base64url")) return "wrong ath";
			if (typeof claims.jti !== "string" || this.seen.has(claims.jti)) return "replayed or missing jti";
			this.seen.add(claims.jti);
		} catch {
			return "unreadable proof";
		}
		return undefined;
	}

	async listen(): Promise<void> {
		const dir = process.env.KEATING_E2E_TLS_DIR!;
		this.server = https.createServer({ cert: fs.readFileSync(path.join(dir, "leaf.pem")), key: fs.readFileSync(path.join(dir, "leaf.key")) }, (request, response) => {
			const url = new URL(request.url ?? "/", "https://127.0.0.1");
			const reply = (status: number, payload: unknown, did?: string) => {
				this.requests.push({ method: request.method ?? "GET", path: url.pathname, status, ...(did ? { did } : {}) });
				response.writeHead(status, { "content-type": "application/json" });
				response.end(JSON.stringify(payload));
			};
			if (url.pathname !== "/v1/account" || request.method !== "GET") {
				this.failures.push(`unexpected server call ${request.method} ${url.pathname}`);
				return reply(404, { error: { code: "not_found" } });
			}
			const token = String(request.headers.authorization ?? "").replace(/^DPoP /, "");
			const account = this.accounts.get(token);
			const problem = account ? this.proofProblem(String(request.headers.dpop ?? ""), token) : "unknown access token";
			if (problem) {
				this.failures.push(`/v1/account: ${problem}`);
				return reply(401, { error: { code: "invalid_authorization" } });
			}
			reply(200, { account: { id: account!.id, did: account!.did, emailVerificationStatus: "confirmed", emailConfirmed: true } }, account!.did);
		});
		await new Promise<void>((resolve, reject) => {
			this.server!.once("error", reject);
			this.server!.listen(Number(process.env.KEATING_E2E_HTTPS_PORT), "127.0.0.1", resolve);
		});
	}

	close(): Promise<void> {
		return new Promise(resolve => {
			if (!this.server) return resolve();
			this.server.closeAllConnections();
			this.server.close(() => resolve());
		});
	}
}
