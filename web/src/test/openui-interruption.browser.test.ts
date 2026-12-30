import { expect, test } from "bun:test";
import { openBrowserPage } from "./fixtures/browser-page";

type TestWindow = typeof window & { repairs: string[] };

test("chat repairs only a normally finished reply when several quizzes end mid-question", async () => {
	const partial = 'Try this.\n\n```openui id=tides\nroot = Quiz("tides", [';
	const { page, errors, close } = await openBrowserPage("openui-interruption", `
		import { createRef } from "react";
		import { createRoot } from "react-dom/client";
		import { flushSync } from "react-dom";
		import { AssistantChatPanel } from "../components/AssistantChatPanel";

		const model = { api: "openai-completions", provider: "openai", id: "fixture", name: "Fixture", input: ["text"] };
		const messages = ["aborted", "error", "stop"].flatMap((stopReason, i) => [
			{ role: "user", content: "A quiz", timestamp: 1000 + 2 * i },
			{ role: "assistant", content: [{ type: "text", text: ${JSON.stringify(partial)} }], stopReason,
				model: model.id, provider: model.provider, api: model.api, timestamp: 1001 + 2 * i },
		]);
		window.repairs = [];
		window.addEventListener("keating:openui-action", ({ detail: { action } }) => {
			if (action.type === "regenerate-interaction") window.repairs.push(action.document.id);
		});
		const ref = createRef();
		const root = createRoot(document.querySelector("main"));
		flushSync(() => root.render(<AssistantChatPanel ref={ref} />));
		ref.current.setConversation({
			context: { messages, model, isStreaming: false },
			getSnapshot: () => ({ running: false }),
			subscribe: () => () => {},
		});
	`);
	try {
		await page.waitForFunction(() => (window as TestWindow).repairs?.length > 0);
		const documents = await page.locator("[data-openui-document]").evaluateAll((nodes: Element[]) =>
			nodes.map(node => node.getAttribute("data-openui-document")));
		expect(new Set(documents).size).toBe(3);
		expect(await page.evaluate(() => (window as TestWindow).repairs)).toEqual([documents[2]]);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, 60_000);
