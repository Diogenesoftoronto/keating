import { expect, test } from "bun:test";
import { openBrowserPage } from "./fixtures/browser-page";

test("on a phone Recess says how to fly by finger, its log can be read to the top, and a miss leads back to the chat", async () => {
	const { page, errors, close } = await openBrowserPage("recess-strip", `
		import "../base.css";
		import { useState } from "react";
		import { createRoot } from "react-dom/client";
		import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
		import ChatRecess from "../components/recess/ChatRecess";

		const lesson = [
			{ role: "learner", text: "What is the difference between mitosis and meiosis?" },
			{ role: "tutor", text: "**Mitosis** produces two identical daughter cells, whereas **meiosis** produces four genetically different gametes.\\n\\nMitosis happens in four stages:\\n\\n1. **Prophase** condenses the chromosomes.\\n2. **Metaphase** lines the chromosomes up in the middle.\\n3. **Anaphase** pulls the sister chromatids apart.\\n4. **Telophase** forms two new nuclei.\\n\\nYour body uses mitosis for growth and repair, for example healing a cut. Meiosis makes sex cells, for example sperm and egg cells." },
			{ role: "learner", text: "Why are the gametes different from each other?" },
			{ role: "tutor", text: "Gametes differ because **crossing over** swaps DNA between paired chromosomes. Meiosis halves the chromosome number, so a fertilised egg ends up with a full set. Prophase, metaphase and anaphase all happen in meiosis too, but twice. A common mistake is to think meiosis copies cells; it is not copying but reshuffling." },
		];
		function Chat() {
			const [host, setHost] = useState(null);
			return <div ref={setHost} data-chat-thread="" style={{ position: "relative", height: "100dvh", overflowY: "auto" }}>
				{lesson.map(({ text }, index) => <div key={index} className="keating-bubble" style={{ minHeight: 500 }}>{text.replaceAll("*", "")}</div>)}
				<div style={{ position: "sticky", bottom: 0, paddingBlock: 12 }}>{host && <ChatRecess lesson={lesson} sessionId="chat-1" mode="off" host={host} onDraft={() => {}} onClose={() => {}} />}</div>
			</div>;
		}
		const router = createRouter({ routeTree: createRootRoute({ component: Chat }), history: createMemoryHistory() });
		createRoot(document.querySelector("main")).render(<RouterProvider router={router} />);
	`, {
		device: { viewport: { width: 390, height: 640 }, hasTouch: true, isMobile: true },
		files: {
			"components/recess/assets.ts": "export const sittingBot = undefined; export const loadRecessArt = async () => ({});",
			// A flight that ends at once, with every question missed.
			"components/recess/RecessFlight.tsx": `
				import { useEffect } from "react";
				export const RecessIcon = () => null;
				export function RecessFlight({ pack, onEnd }) {
					useEffect(() => { onEnd({ won: false, quit: false, score: 1200, kills: 9, grazes: 1, rattled: 0, hearts: 0, myths: [], wind: null, tldr: null, care: { used: 0, cogs: 0, sparks: 0 },
						gates: pack.gates.map(({ id, q, a, kind }) => ({ id, q, kind, picked: a[1], right: a[0], ok: false })) }); }, []);
					return null;
				}
			`,
		},
	});
	try {
		await page.getByText("Drag anywhere to fly. Keating fires on his own.").waitFor();
		await page.getByRole("button", { name: "Start Recess" }).tap();
		await page.getByRole("button", { name: "Quiz me on what I missed" }).waitFor();
		const top = (name: string) => page.getByRole("button", { name }).first().evaluate((button: HTMLElement) => button.getBoundingClientRect().top);
		for (const size of ["100%", "150%"]) {
			await page.evaluate((size: string) => { document.documentElement.style.fontSize = `calc(20.8px * ${parseFloat(size) / 100})`; }, size);
			expect(await top("Close Recess and return to the chat")).toBeGreaterThanOrEqual(0);
			expect(await top("Fly again")).toBeLessThan(640);
		}
		// The log would cover the words it points to, so it stands aside for them.
		const show = page.getByRole("button", { name: "Show me in chat" }).first();
		await show.tap();
		await page.getByText("This is where Keating taught it.").waitFor();
		const taught = await page.locator(".recess-cited").evaluate((bubble: HTMLElement) => bubble.getBoundingClientRect().top);
		expect(taught).toBeLessThan(await top("Back to the flight log"));
		await page.getByRole("button", { name: "Back to the flight log" }).tap();
		await show.waitFor();
		expect(await show.evaluate((button: HTMLElement) => button === document.activeElement)).toBe(true);
		// He has flown on this device, so it is not said again.
		expect(await page.evaluate(() => JSON.parse(localStorage.getItem("keating:recess-settings")!).flown)).toBe(true);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, 60_000);
