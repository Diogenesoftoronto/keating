import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { keatingStorage } from "../hooks/keating-storage";
import { getTailoredOpening } from "../keating/tailored-opening";

const model = { provider: "openai", id: "fixture" } as Model<Api>;
const restore: (() => void)[] = [];
function provide(name: string, value: unknown) {
	const original = Object.getOwnPropertyDescriptor(globalThis, name);
	Object.defineProperty(globalThis, name, { configurable: true, value });
	restore.push(() => original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name));
}
afterEach(() => { for (const undo of restore.splice(0).reverse()) undo(); });

describe("tailored opening offline", () => {
	it("makes no model request and keeps today's cached opening while the browser is offline", async () => {
		const saved = new Map<string, string>();
		provide("localStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
		provide("navigator", { onLine: false });
		// The provider-key lookup needs IndexedDB, which this test has none of, so
		// reaching it (the path before this change) fails the test by itself.
		const history = spyOn(keatingStorage, "getLearnerState");
		restore.push(() => history.mockRestore());

		expect(await getTailoredOpening(model)).toBeNull();
		const opening = { greeting: "Welcome back", prompts: [] };
		saved.set("keating:tailored-opening", JSON.stringify({ day: new Date().toISOString().slice(0, 10), modelKey: "openai/fixture", opening }));
		expect(await getTailoredOpening(model)).toEqual(opening);
		expect(history).not.toHaveBeenCalled();
	});
});
