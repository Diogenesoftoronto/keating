import { expect, test } from "bun:test";
import type { UiAction, UiDocument } from "@keating/learner-contracts";
import { openBrowserPage } from "./fixtures/browser-page";

const AT = "2026-12-29T00:00:00.000Z";
const tides: UiDocument = {
	schemaVersion: 1, id: "tides", revision: 1, lifecycle: "ready", supportedSurfaces: ["web"], createdAt: AT, updatedAt: AT,
	nodes: [{
		type: "quiz", id: "quiz", title: "Tides",
		questions: [
			{ id: "pull", kind: "multiple_choice", prompt: "What pulls the sea most?", choices: [{ id: "moon", label: "The Moon" }, { id: "sun", label: "The Sun" }], correctAnswer: "moon", explanation: "It is much closer." },
			{ id: "count", kind: "multiple_choice", prompt: "How many high tides are there in a day?", choices: [{ id: "one", label: "One" }, { id: "two", label: "Two" }], correctAnswer: "two", explanation: "One on each side." },
			{ id: "why", kind: "short_answer", prompt: "Why are there two?", correctAnswer: "The pull differs across the Earth.", explanation: "The far side is pulled less." },
		],
	}],
};

test("a quiz is handed in with a skipped question, and with one that was skipped first and answered later", async () => {
	const { page, errors, close } = await openBrowserPage("quiz-skip", `
		import { createRoot } from "react-dom/client";
		import { dispatchSharedUiAction } from "../keating/openui/shared-actions";
		import { SharedUiDocumentRenderer } from "../keating/openui/shared-renderer";

		const tides = ${JSON.stringify(tides)};
		const save = ({ intent }) => { window.saved = dispatchSharedUiAction(localStorage, tides, intent).action; return true; };
		createRoot(document.querySelector("main")).render(<SharedUiDocumentRenderer document={tides} onAction={save} />);
	`);
	try {
		const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
		await page.getByText("What pulls the sea most?").waitFor();
		await press("Skip");
		await page.getByText("Two", { exact: true }).click();
		await press("Check");
		await press("Next");
		await page.getByText("Why are there two?").waitFor();
		await press("Skip");

		await page.getByRole("button", { name: /What pulls the sea most\?/ }).click();
		await page.getByText("The Moon").click();
		for (const name of ["Check", "Next", "Check", "Next", "Review", "Submit quiz"]) await press(name);
		await page.getByText("Round complete").waitFor({ timeout: 5_000 });

		const { answers, skippedQuestionIds, score } = await page.evaluate(() => (window as unknown as { saved: Extract<UiAction, { type: "complete-quiz" }> }).saved);
		expect(answers).toEqual([{ questionId: "pull", answer: "moon" }, { questionId: "count", answer: "two" }]);
		expect(skippedQuestionIds).toEqual(["why"]);
		expect(score).toBe(2);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, 60_000);
