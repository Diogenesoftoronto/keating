import { mock } from "bun:test";
import assert from "node:assert/strict";
import { createReactMountHarness } from "../helpers/react-mount";

let starts = 0;
let pages = 0;
let keys = 0;
let rendered = 0;
mock.module("../../design-system/glyphs", () => ({ KeatingGlyph: () => null }));
mock.module("../../components/documents/DocumentReader", () => ({ DocumentReader: () => null, DocumentViewSwitch: () => null }));
mock.module("../../hooks/useKeatingAgent", () => ({ useKeatingAgent() { starts++; throw Error("Unexpected agent"); } }));
mock.module("../../components/AssistantChatPanel", () => ({ AssistantChatPanel: () => null }));
mock.module("../../components/NotOrganicAccessPromptDialog", () => ({
	hasNotOrganicProductSession: async () => false, promptNotOrganicAccess: async () => false,
}));
mock.module("../../components/KeatingApiKeyPromptDialog", () => ({
	KeatingApiKeyPromptDialog: () => { rendered++; return null; }, promptKeatingApiKey: async () => false,
}));
mock.module("../../keating/app-storage", () => ({
	getAppStorage: () => ({ providerKeys: { get: async () => { keys++; return null; } } }),
}));
mock.module("../../keating/documents/document-store", () => ({
	documentId: async () => undefined, loadDocument: async () => undefined, saveDocument: async () => {},
}));
mock.module("../../keating/documents/pdf-pages", () => ({
	openPdfPages: async () => ({ pageCount: 15, close() {}, read(number: number) {
		pages++;
		return { number, markdown: "Page " + number, lines: [] };
	} }),
}));
Object.assign(globalThis, {
	window: Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }), clearTimeout }),
	document: new EventTarget(),
	fetch: async (url: string) => {
		assert.equal(url, "/keating-metaharness.pdf");
		return new Response("paper");
	},
});
const { PaperReader } = await import("../../pages/PaperReader");
const harness = createReactMountHarness();
await harness.render(<PaperReader />);
// The pages arrive over several turns of the event loop, which a busy machine spreads out.
for (let turn = 0; turn < 250 && (rendered < 2 || pages < 15); turn += 1) await new Promise((resolve) => setTimeout(resolve, 20));
await harness.unmount();
assert.equal(keys, 3);
assert.equal(pages, 15);
assert.ok(rendered >= 2);
assert.equal(starts, 0);
