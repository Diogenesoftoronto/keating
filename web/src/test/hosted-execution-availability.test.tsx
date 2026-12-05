// KQ-025: this build does not serve the hosted notebook route, so a run sent there
// answers 404. The browser must not offer one, even with Not Organic switched on.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { RunnableCodeBlock } from "../components/RunnableCodeBlock";
import * as policy from "../keating/execution-policy";
import { isNotOrganicFeatureEnabled } from "../notorganic-provider";

const DESKTOP = "Mozilla/5.0 (X11; Linux x86_64) Chrome/140 Safari/537.36";
const PHONE = "Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile Safari/537.36";
const LARGE_TYPESCRIPT = `const total: number = 1;\n// ${"x".repeat(9_000)}`;

const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
const originalFlag = process.env.VITE_NOTORGANIC_ENABLED;

function browser(userAgent: string) {
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true, userAgent } });
}

beforeEach(() => {
	process.env.VITE_NOTORGANIC_ENABLED = "true";
	browser(DESKTOP);
});
afterEach(() => {
	if (originalFlag === undefined) delete process.env.VITE_NOTORGANIC_ENABLED;
	else process.env.VITE_NOTORGANIC_ENABLED = originalFlag;
	if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
});

const pick = (language: string, code: string) => policy.chooseCodeExecutor(language, code, policy.browserExecutionSignals());
const block = (language: string, code: string) =>
	renderToStaticMarkup(<RunnableCodeBlock language={language} code={code}><pre>{code}</pre></RunnableCodeBlock>);
const runButton = (html: string) => html.match(/<button[^>]*>(?:(?!<\/button>).)*>Run<(?:(?!<\/button>).)*<\/button>/)?.[0] ?? "";

describe("hosted execution on a build without the notebook route", () => {
	test("Not Organic is on, as in production", () => {
		expect(isNotOrganicFeatureEnabled()).toBe(true);
	});

	test("Python is not sent to the hosted route", () => {
		expect(pick("python", "print(1)")).toBe("unavailable");
		expect(pick("py", "print(1)")).toBe("unavailable");
	});

	test("large TypeScript on a desktop runs on the device", () => {
		expect(pick("typescript", LARGE_TYPESCRIPT)).toBe("local");
	});

	test("TypeScript on a phone runs on the device", () => {
		browser(PHONE);
		expect(pick("ts", "const x: number = 1")).toBe("local");
	});

	test("a Python block says hosted runs are unavailable and its Run button is disabled", () => {
		const html = block("python", "print(1)");
		expect(html).toContain("Hosted runs unavailable");
		expect(html).not.toContain("Runs in Cloudflare");
		expect(runButton(html)).toContain('disabled=""');
	});

	test("a large TypeScript block offers a run on this device", () => {
		const html = block("typescript", LARGE_TYPESCRIPT);
		expect(html).toContain("Runs on this device");
		expect(runButton(html)).not.toContain('disabled=""');
	});

	// Registering the route has to come with turning hosted runs back on, and the reverse.
	test("the availability flag matches what nitro.config.ts registers", () => {
		const config = readFileSync(new URL("../../nitro.config.ts", import.meta.url), "utf8");
		const registered = /route:\s*["']\/api\/notorganic\/notebook\/runs["']/.test(config);
		expect((policy as { HOSTED_NOTEBOOK_ROUTE_SERVED?: boolean }).HOSTED_NOTEBOOK_ROUTE_SERVED).toBe(registered);
	});
});
