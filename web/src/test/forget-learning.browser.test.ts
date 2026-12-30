import { expect, test } from "bun:test";
import { openBrowserPage } from "./fixtures/browser-page";

test("a deck, and what was done with a paper, can be deleted for good, and the rest stays", async () => {
	const { page, errors, close } = await openBrowserPage("forget-learning", `
		import { createRoot } from "react-dom/client";
		import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
		import { keatingStorage } from "../hooks/keating-storage";
		import { emptyProgress, withRead } from "../keating/papers/progress";
		import { listProgress, saveProgress } from "../keating/papers/store";
		import { initialSrsState } from "../keating/srs";
		import { ComingUp } from "../pages/ComingUp";
		import { Papers } from "../pages/Papers";

		const deck = (topic) => ({ topic, slug: topic, title: topic, cards: [{ id: "c", front: "Front of " + topic, back: "Back", topic, srs: initialSrsState(1) }] });
		const root = createRoot(document.querySelector("main"));
		const show = (Page) => root.render(<RouterProvider router={createRouter({ routeTree: createRootRoute({ component: Page }), history: createMemoryHistory() })} />);
		window.fixture = {
			async review() { for (const topic of ["Tides", "Moons"]) await keatingStorage.saveDeck(deck(topic)); show(ComingUp); },
			async papers() { for (const [key, title] of [["arxiv:2401.00001", "One paper"], ["arxiv:2401.00002", "Another paper"]]) await saveProgress(withRead(emptyProgress(key, [], title, 1), "1-a", 5)); show(Papers); },
			decks: async () => (await keatingStorage.getDecks()).map((entry) => entry.title),
			records: async () => (await listProgress()).map((entry) => entry.title),
		};
	`);
	try {
		await page.waitForFunction("window.fixture");
		await page.evaluate("window.fixture.review()");
		await page.getByRole("button", { name: "Delete the deck Tides" }).first().click();
		await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
		expect(await page.evaluate("window.fixture.decks()")).toHaveLength(2);
		await page.getByRole("button", { name: "Delete the deck Tides" }).first().click();
		await page.getByRole("alertdialog").getByRole("button", { name: "Delete the deck" }).click();
		await page.getByText("Deleted “Tides”.").waitFor();
		expect(await page.evaluate("window.fixture.decks()")).toEqual(["Moons"]);

		await page.evaluate("window.fixture.papers()");
		await page.getByRole("button", { name: "Remove One paper from this device" }).click();
		await page.getByRole("alertdialog").getByRole("button", { name: "Forget it" }).click();
		await page.getByRole("button", { name: "Remove One paper from this device" }).waitFor({ state: "detached" });
		expect(await page.evaluate("window.fixture.records()")).toEqual(["Another paper"]);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, 120_000);
