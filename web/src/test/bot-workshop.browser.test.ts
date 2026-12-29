import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { basename, resolve } from "node:path";
import { collectionPiece, crateHoldings } from "../keating/habits/collection";
import { CRATE_NAMES } from "../keating/habits/look-catalog";

const nameOf = (id: string) => collectionPiece(id)!.name;
const web = resolve(import.meta.dir, "../..");
const shared = {
	target: "browser" as const, publicPath: "/",
	external: ["@huggingface/*", "onnxruntime-web/*", "*?url", "/textures/*", "/fonts/*"],
	define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
};

/** Storage brings in a text encoder that nothing here calls on. */
const html = `<!doctype html><html lang="en"><script type="importmap">{"imports":{"@huggingface/tokenizers":"data:text/javascript,export const Tokenizer=null"}}</script>
	<main></main><script type="module" src="/bot-workshop-fixture.js"></script>`;

test("the bot dressed in the workshop is the one met everywhere else", async () => {
	const entry = resolve(import.meta.dir, "bot-workshop-fixture.tsx");
	const page = await Bun.build({
		...shared, entrypoints: [entry],
		files: {
			[entry]: `
			import { createRoot } from "react-dom/client";
			import { KeatingBot } from "../components/KeatingBot";
			import { botPicture } from "../components/companion/sprites";
			import { kitPicture } from "../components/habits/kit-picture";
			import StudyGameDialog from "../components/habits/StudyGameDialog";
			import "../hooks/keating-storage";
			import { getAppStorage } from "../keating/app-storage";
			import { currentBotLook } from "../keating/habits/bot-look";
			import { createHabitsState } from "../keating/habits/engine";
			import { registerCuePlayer } from "../keating/sound/cue";

			// What the page knows of him before any storage has been opened.
			window.atFirst = currentBotLook();
			window.lookNow = currentBotLook;
			window.pictures = { botPicture, kitPicture };
			window.cues = [];
			registerCuePlayer(id => { window.cues.push(id); });
			if (!sessionStorage.getItem("seeded")) {
				const now = Date.now();
				await getAppStorage().backend.set("settings", "keating:habits:v1:device", {
					...createHabitsState(now, "lively", "workshop"), cosmetics: ["paint:ink", "paint:chalk"],
					crates: ["common", "uncommon"].map(rarity => ({ id: rarity, rarity, gift: 0, unlockAt: now - 1, expiresAt: now + 86_400_000 })),
				});
				sessionStorage.setItem("seeded", "1");
			}
			createRoot(document.querySelector("main")).render(<>
				<div id="elsewhere"><KeatingBot variant="body" size={108} label="" /></div>
				<StudyGameDialog initialArea="workshop" mode="lively" context={{ lesson: [] }} onClose={() => {}} onDraft={() => {}} />
			</>);
		` },
	});
	const dresser = await Bun.build({ ...shared, entrypoints: [resolve(web, "src/components/companion/dresser.worker.ts")] });
	if (!page.success || !dresser.success) throw new AggregateError([...page.logs, ...dresser.logs], "Workshop fixture build failed");
	const files = new Map(page.outputs.map(output => [`/${basename(output.path)}`, output]));
	let workers = true;
	const server = Bun.serve({
		hostname: "127.0.0.1", port: 0,
		async fetch(request) {
			const { pathname } = new URL(request.url);
			if (pathname === "/") return new Response(html, { headers: { "content-type": "text/html" } });
			if (pathname === "/dresser.worker.ts") return workers ? new Response(dresser.outputs[0]) : new Response(null, { status: 404 });
			const built = files.get(pathname), art = Bun.file(resolve(web, "public", `.${pathname}`));
			return built ? new Response(built) : await art.exists() ? new Response(art) : new Response(null, { status: 404 });
		},
	});
	const { chromium } = createRequire(resolve(web, "../spikes/flue-host/package.json"))("playwright");
	const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
	try {
		const page = await browser.newPage();
		const errors: string[] = [];
		page.on("pageerror", (error: Error) => errors.push(error.message));
		await page.goto(server.url.href);

		/** How bright he is outside the workshop, averaged over the first frame of whatever picture he is showing there. */
		const brightness = async (after?: string): Promise<{ url: string; light: number }> => {
			const sprite = page.locator("#elsewhere .keating-bot__sprite");
			await page.waitForFunction((after?: string) => {
				const sprite = document.querySelector<HTMLElement>("#elsewhere .keating-bot__sprite");
				return sprite && !document.querySelector('#elsewhere [data-changing="true"]') && sprite.style.backgroundImage !== after;
			}, after);
			return sprite.evaluate(async (element: HTMLElement) => {
				const url = element.style.backgroundImage, image = new Image();
				image.src = url.slice(5, -2);
				await image.decode();
				const canvas = document.createElement("canvas"), context = canvas.getContext("2d")!;
				canvas.width = image.naturalWidth / 4; canvas.height = image.naturalHeight / 2;
				context.drawImage(image, 0, 0);
				const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
				let sum = 0, count = 0;
				for (let i = 0; i < data.length; i += 4) if (data[i + 3]! > 250) { sum += data[i]! + data[i + 1]! + data[i + 2]!; count++; }
				return { url, light: sum / count / 3 };
			});
		};
		const now = (key: string) => page.evaluate((key: string) => (window as never as { lookNow(): Record<string, unknown> }).lookNow()[key], key);
		const onStage = page.locator(".workshop-stage").getByRole("img").first();
		const note = page.locator(".workshop-note").getByRole("status");
		const tile = (id: string) => page.locator(".workshop-grid").getByRole("button", { name: nameOf(id) });

		// A piece he does not own goes on for the preview alone, and comes off without a trace.
		await tile("paint:gilded").waitFor();
		const stock = await brightness();
		await tile("paint:gilded").click();
		await note.getByText(`Trying on: ${nameOf("paint:gilded")}.`).waitFor();
		expect(await onStage.getAttribute("aria-label")).toBe(`Keating, painted ${nameOf("paint:gilded")} with ${nameOf("trim:green")} trim`);
		expect(await now("paint")).toBe("paint:cream");
		await page.getByRole("button", { name: "Put it back" }).click();
		expect(await onStage.getAttribute("aria-label")).toBe(`Keating, painted ${nameOf("paint:cream")} with ${nameOf("trim:green")} trim`);
		expect(await tile("paint:gilded").evaluate((element: HTMLElement) => element === document.activeElement)).toBe(true);
		expect((await brightness()).url).toBe(stock.url);

		// The card scrolls where there is little room. Another piece still starts at its own name.
		const card = page.getByRole("region", { name: "About this piece" });
		await card.evaluate((element: HTMLElement) => { element.style.cssText = "height: 3rem; overflow: auto"; element.scrollTop = 20; });
		await tile("paint:rose").click();
		await card.getByRole("heading", { name: nameOf("paint:rose") }).waitFor();
		expect(await card.evaluate((element: HTMLElement) => element.scrollTop)).toBe(0);

		// One he owns goes on at once, here and everywhere else.
		await tile("paint:ink").click();
		const dark = await brightness(stock.url);
		expect(await now("paint")).toBe("paint:ink");
		expect(dark.light).toBeLessThan(stock.light * 0.75);

		// A game shows its picture of him by address. That stays good while the kit is seen in one colour after another.
		expect(await page.evaluate(async (paints: string[]) => {
			const { lookNow, pictures } = window as never as { lookNow(): object; pictures: Record<"botPicture" | "kitPicture", (from: string, look?: object) => Promise<HTMLImageElement>> };
			const { src } = await pictures.botPicture("/brand/mascot-full.avif"), shown = new Image();
			for (const paint of paints) await Promise.all(["toppers", "packs", "blasters", "hats", "antenna", "extras"].map(sheet => pictures.kitPicture(sheet, { ...lookNow(), paint })));
			shown.src = src;
			return src.startsWith("blob:") && await shown.decode().then(() => true, () => false);
		}, ["paint:typewriter", "paint:duckegg", "paint:copper", "paint:rose", "paint:slate"])).toBe(true);

		await page.getByLabel("His name").fill("  Biscuit ");
		await page.getByRole("button", { name: "Rename" }).click();
		await page.getByRole("region", { name: "Biscuit, as he looks now" }).waitFor();
		await page.getByLabel("Name this outfit").fill("Night shift");
		await page.getByRole("button", { name: "Save outfit" }).click();
		const outfit = page.getByRole("region", { name: "Loadouts" }).getByRole("listitem").filter({ hasText: "Night shift" });
		await outfit.getByRole("button", { name: "On him now" }).waitFor();
		await tile("paint:chalk").click();
		await outfit.getByRole("button", { name: "Put it on" }).click();
		await outfit.getByRole("button", { name: "On him now" }).waitFor();
		expect(await now("paint")).toBe("paint:ink");

		// A crate shows what was in it until it is put away, which leaves the focus beside the next one.
		await page.getByRole("button", { name: "Habits", exact: true }).click();
		const open = async (rarity: "common" | "uncommon") => {
			const found = crateHoldings(rarity).find(({ id }) => id !== "paint:chalk")!;
			await page.getByRole("listitem").filter({ hasText: CRATE_NAMES[rarity] }).getByRole("button", { name: "Open crate" }).click();
			await page.getByRole("heading", { name: `Inside the ${CRATE_NAMES[rarity]}` }).waitFor();
			await page.getByText(found.lore).waitFor();
			return found;
		};
		await open("common");
		await page.getByRole("button", { name: "Put the crate away" }).press("Enter");
		expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Mystery crates");
		const found = await open("uncommon");
		await page.getByRole("button", { name: "See it in the workshop" }).click();
		await card.getByRole("heading", { name: found.name }).waitFor();
		expect(await page.evaluate(() => document.activeElement?.className)).toBe("habit-content");
		expect(await page.evaluate(() => (window as never as { cues: string[] }).cues)).toEqual(["kit.paint", "kit.paint", "kit.equip", "kit.crate.open.common", "kit.crate.open.uncommon"]);

		// After a reload he is himself before storage has answered. With no worker to dress him, the page does it.
		workers = false;
		await page.reload();
		const { name, paint } = await page.evaluate(() => (window as never as { atFirst: Record<string, string> }).atFirst);
		expect({ name, paint }).toEqual({ name: "Biscuit", paint: "paint:ink" });
		expect((await brightness()).light).toBeCloseTo(dark.light, 0);
		await page.getByRole("region", { name: "Loadouts" }).getByText("Night shift").waitFor();
		expect(errors).toEqual([]);
	} finally {
		await browser.close();
		server.stop(true);
	}
}, 60_000);
