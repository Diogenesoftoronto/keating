import { expect, test } from "bun:test";
import { openBrowserPage } from "./fixtures/browser-page";

const quiz = {
	topic: "Mitosis", slug: "mitosis", totalPoints: 3,
	questions: [
		{ id: "a", type: "multiple_choice", level: "recall", question: "Which stage lines the chromosomes up?", options: ["Prophase", "Metaphase", "Anaphase"], correctAnswer: "Metaphase", explanation: "They wait at the middle of the cell." },
		{ id: "b", type: "fill_in", level: "recall", question: "Meiosis halves the number of ____.", correctAnswer: "chromosomes", explanation: "" },
		{ id: "c", type: "true_false", level: "recall", question: "Meiosis makes two identical cells.", correctAnswer: "False", explanation: "It makes four, and they differ." },
	],
};

test("a whole quiz is answered from the keyboard, though every step disables the button just pressed", async () => {
	const { page, errors, close } = await openBrowserPage("quiz-keyboard", `
		import { createRoot } from "react-dom/client";
		import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
		import { QuizSessionPanel } from "../components/QuizSessionPanel";

		const Quiz = () => <QuizSessionPanel quiz={${JSON.stringify(quiz)}} onSubmit={result => { window.submitted = result.answers; return true; }} onDismiss={() => {}} />;
		const router = createRouter({ routeTree: createRootRoute({ component: Quiz }), history: createMemoryHistory() });
		createRoot(document.querySelector("main")).render(<RouterProvider router={router} />);
	`);
	try {
		await page.getByRole("button", { name: /Start Quiz/ }).focus();
		await page.keyboard.press("Enter");
		await page.getByText("Which stage lines the chromosomes up?").waitFor();
		await page.keyboard.press("b");
		expect(await page.getByRole("button", { name: /Metaphase/ }).getAttribute("aria-pressed")).toBe("true");
		await page.keyboard.press("Enter");

		// The first letter typed starts the written answer.
		await page.getByText("Meiosis halves the number of").waitFor();
		await page.keyboard.type("chromosomes");
		expect(await page.getByRole("textbox").inputValue()).toBe("chromosomes");
		await page.getByRole("button", { name: /Lock in/ }).focus();
		await page.keyboard.press("Enter");

		// Here that button waits for the last answer, disabled, and the letters still work.
		await page.getByText("Meiosis makes two identical cells.").waitFor();
		await page.keyboard.press("a");
		expect(await page.getByRole("button", { name: /True/ }).getAttribute("aria-pressed")).toBe("true");
		await page.keyboard.press("Enter");

		// The results open on what was missed, with the reason.
		await page.getByText("Go over this one").waitFor();
		await page.getByText("It makes four, and they differ.").first().waitFor();
		expect(await page.evaluate(() => (window as unknown as { submitted: Record<string, string> }).submitted)).toEqual({ a: "Metaphase", b: "chromosomes", c: "True" });
		expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, 60_000);
