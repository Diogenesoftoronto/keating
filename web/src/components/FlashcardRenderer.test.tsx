import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { initialSrsState, MS_PER_DAY, NEVER_DUE, type CardSrsState } from "../keating/srs";
import { FlashcardRenderer } from "./FlashcardRenderer";

const now = Date.now();

/** What the compact cards and the arena say about when a card comes back. */
function comesBack(srs: Partial<CardSrsState>): Array<string | undefined> {
	const times = { createdAt: now, updatedAt: now };
	const card = { id: "card", front: "What pulls the sea?", back: "The moon.", srs: { ...initialSrsState(now), ...srs }, ...times };
	const deck = { id: "deck", topic: "Tides", slug: "tides", title: "Tides", cards: [card], ...times };
	return [false, true].map((arena) => {
		const html = renderToStaticMarkup(<FlashcardRenderer deck={deck} autoFocusKeyboard={arena} />);
		return /Paused|Next [^<]+/.exec(html)?.[0];
	});
}

test("a card that is suspended in Anki is paused, and has no date in the year 3000", () => {
	expect(comesBack({ reps: 3, dueAt: NEVER_DUE })).toEqual(["Paused", "Paused"]);
	expect(comesBack({ dueAt: NEVER_DUE })).toEqual(["Paused", "Paused"]);
	expect(comesBack({ reps: 3, dueAt: now + 12.25 * MS_PER_DAY })).toEqual(["Next in 12d", "Next in 12d"]);
	expect(comesBack({})).toEqual([undefined, undefined]);
});
