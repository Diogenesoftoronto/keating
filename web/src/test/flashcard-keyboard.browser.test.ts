import { expect, test } from "bun:test";
import { openBrowserPage } from "./fixtures/browser-page";

const srs = { ease: 2.5, intervalDays: 0, reps: 0, lapses: 0, dueAt: 0, lastReviewedAt: 0, lastRating: null };
const card = (id: string, front: string, back: string, rest = {}) => ({ id, front, back, srs, createdAt: 0, updatedAt: 0, ...rest });
const deck = {
	id: "deck-1", topic: "Cells", slug: "cells", title: "Cells", createdAt: 0, updatedAt: 0,
	cards: [
		card("a", "Where does the **light reaction** happen?", "In the thylakoid"),
		card("b", "What builds an object in Python?", "__init__", { anki: { noteGuid: "q8Lw", noteId: 1, cardId: 1, deckId: 1 } }),
	],
};

test("a round of flashcards is played from the keyboard, wherever the focus is", async () => {
	const { page, errors, close } = await openBrowserPage("flashcard-keyboard", `
		import { createRoot } from "react-dom/client";
		import { FlashcardRenderer } from "../components/FlashcardRenderer";
		window.graded = [];
		createRoot(document.querySelector("main")).render(<FlashcardRenderer deck={${JSON.stringify(deck)}} onReview={({ cardId, rating }) => window.graded.push([cardId, rating])} />);
	`);
	try {
		const face = page.locator(".lesson-face"), graded = () => page.evaluate(() => (window as unknown as { graded: [string, number][] }).graded);
		// A click shows the answer and leaves the focus on the card, where its rating key works.
		await face.click();
		await page.getByText("In the thylakoid").waitFor();
		await page.keyboard.press("1");
		await page.getByText("What builds an object in Python?").waitFor();

		// The button that reveals goes once it has. An imported card keeps the marks it was written with.
		await page.getByRole("button", { name: "Reveal" }).focus();
		await page.keyboard.press("Enter");
		await page.getByText("__init__").waitFor();
		await page.keyboard.press("3");

		// A card graded Again comes back once. Space opens the details, and does not turn the card.
		await page.getByText("You missed this one. Try it again").waitFor();
		await page.getByText("Card details").focus();
		await page.keyboard.press("Space");
		await page.getByRole("button", { name: "Open practice arena" }).waitFor();
		expect(await face.getAttribute("aria-pressed")).toBe("false");
		await face.focus();
		await page.keyboard.press("Space");
		expect(await face.getAttribute("aria-pressed")).toBe("true");
		// A shortcut of the browser's is not a grade.
		await page.keyboard.press("Control+3");
		expect(await graded()).toEqual([["a", 0], ["b", 2]]);
		await page.keyboard.press("3");
		await page.getByText("Round complete").waitFor();
		expect(await graded()).toEqual([["a", 0], ["b", 2], ["a", 2]]);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, 60_000);
