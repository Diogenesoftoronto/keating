import { expect, test } from "bun:test";
import { openBrowserPage } from "./fixtures/browser-page";

test("a run that could not be read is not called missing, and one failed read hides nothing else", async () => {
	const { page, errors, close } = await openBrowserPage("saved-runs", `
		import { createRoot } from "react-dom/client";
		import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
		import { UsageCharts } from "../components/UsageCharts";
		import { keatingStorage } from "../hooks/keating-storage";
		import { EvolutionDetail } from "../pages/EvolutionDetail";
		const open = indexedDB.open.bind(indexedDB);
		window.refuse = true;
		indexedDB.open = (name, version) => {
			if (!window.refuse || name !== "keating-teaching-evolution") return open(name, version);
			const request = {};
			setTimeout(() => { request.error = new DOMException("refused", "UnknownError"); request.onerror(); });
			return request;
		};
		await keatingStorage.recordFeedback("Entropy", "confused", { source: "explicit" });
		const run = await keatingStorage.savePromptEvolution("learn", { bestScore: 62, bestPrompt: "Teach.", report: "The whole report" });
		const root = createRootRoute();
		const routes = [
			createRoute({ getParentRoute: () => root, path: "/usage", component: () => <UsageCharts sessionMetadata={[]} onOpenSession={() => {}} /> }),
			createRoute({ getParentRoute: () => root, path: "/usage/evolution/$evolutionId", component: EvolutionDetail }),
		];
		const router = createRouter({ routeTree: root.addChildren(routes), history: createMemoryHistory({ initialEntries: ["/usage"] }) });
		window.openRun = (id = run.id) => router.navigate({ to: "/usage/evolution/$evolutionId", params: { evolutionId: id } });
		createRoot(document.querySelector("main")).render(<RouterProvider router={router} />);
	`);
	try {
		const refuse = (value: boolean) => page.evaluate((next: boolean) => { (window as unknown as { refuse: boolean }).refuse = next; }, value);
		await page.getByText("The saved runs could not be read.").waitFor();
		// The feedback comes from another record, which was read.
		await page.getByText("confusing").first().waitFor();
		expect(await page.getByText("No runs yet").count()).toBe(0);

		await page.evaluate(() => (window as unknown as { openRun(): Promise<void> }).openRun());
		await page.getByRole("heading", { name: "The saved runs could not be read" }).waitFor();
		expect(await page.getByText("not on this device").count()).toBe(0);

		await refuse(false);
		await page.getByRole("button", { name: "Try again" }).click();
		await page.getByText("The whole report").waitFor({ state: "attached" });

		// Only a complete reading says that a run is not here.
		await page.evaluate(() => (window as unknown as { openRun(id: string): Promise<void> }).openRun("elsewhere"));
		await page.getByRole("heading", { name: "This run is not on this device" }).waitFor();
		expect(errors).toEqual([]);
	} finally { await close(); }
}, 120_000);
