import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isApplicationPath } from "../lib/hosted-navigation";

const root = new URL("../../../", import.meta.url).pathname;
const read = (path: string) => readFileSync(`${root}${path}`, "utf8");
const addresses = (text: string) => [...text.matchAll(/https:\/\/[^\s`<>"]+/g)].map(([address]) => address.replace(/[.,]$/, ""));

/** The pages of the website itself; everything else on it moves to the app. */
const PUBLIC = new Set(["/", "/download", "/pricing", "/paper", "/terms", "/privacy"]);
function hasPage(address: string): boolean {
	const { hostname, pathname } = new URL(address);
	if (hostname === "keating.help") return PUBLIC.has(pathname);
	return hostname === "chat.keating.help" && (pathname === "/" || isApplicationPath(pathname));
}

describe("what the website says about itself", () => {
	const llms = read("web/public/llms.txt");

	test("says the same in both places where a program looks", () => {
		expect(read("web/public/.well-known/llms.txt")).toBe(llms);
	});

	test("names only pages, guides and files that exist", () => {
		const guides = new Set(readdirSync(`${root}scripts/docs-site/content`).flatMap((file) => [...read(`scripts/docs-site/content/${file}`).matchAll(/"slug":\s*"([\w-]+)"/g)].map(([, slug]) => slug)));
		const missing = addresses(llms).filter((address) => {
			const { hostname, pathname } = new URL(address);
			if (hostname === "docs.keating.help") return !guides.has(pathname.slice(1, -1));
			if (hostname.endsWith("keating.help") && hostname !== "dev.keating.help") return !hasPage(address);
			const file = /^\/Diogenesoftoronto\/keating\/(?:(?:blob|tree)\/)?main\/(.+)$/.exec(pathname)?.[1];
			return file !== undefined && !existsSync(`${root}${file}`);
		});
		expect(missing).toEqual([]);
		const files = [...llms.matchAll(/`([\w./-]+\.tsx?)`/g)].map(([, file]) => file);
		expect(files.length).toBeGreaterThan(5);
		expect(files.filter((file) => !existsSync(`${root}${file}`))).toEqual([]);
	});

	test("lists only pages of its own in the sitemap", () => {
		const listed = [...read("web/public/sitemap.xml").matchAll(/<loc>(.+?)<\/loc>/g)].map(([, address]) => address);
		expect(listed.length).toBeGreaterThan(5);
		expect(listed.filter((address) => !hasPage(address))).toEqual([]);
	});

	test("gives a shared link the words that the page itself uses", () => {
		const head = read("web/index.html"), page = read("web/src/pages/Landing.tsx");
		const [, title] = /<title>(.+?)<\/title>/.exec(head)!, [, about] = /<meta name="description" content="(.+?)">/.exec(head)!;
		expect(page).toContain(`title: "${title}"`);
		expect(page).toContain(`description: "${about}"`);
		for (const place of ["og", "twitter"]) {
			expect(head).toMatch(new RegExp(`"${place}:title" content="${title.replace("|", "\\|")}"`));
			expect(head).toContain(`"${place}:description" content="${about}"`);
		}
	});
});
