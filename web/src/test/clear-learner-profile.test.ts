import { expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createLearnerProfileStore, TutorNotes } from "../components/LearnerProfileTab";
import { KeatingStorage } from "../keating/storage";

test("clearing the profile also forgets what the learner said about themselves in chats", async () => {
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
	const storage = new KeatingStorage();
	await storage.rememberLearnerProfileBelief({ category: "interest", value: "baking", source: "explicit", evidence: "I like baking." }, [{ role: "user", content: "I like baking." }]);
	await storage.recordQuestionCheck({ topic: "ratios", question: "2:4?", answer: "1:2", score: 1, grading: "auto" });

	await createLearnerProfileStore(storage).reset();

	const state = await storage.getLearnerState();
	expect(state.profileBeliefs).toEqual([]);
	expect(state.topicProfiles.map(({ topic }) => topic)).toEqual(["ratios"]);
});

test("the learner sees each note about them with the words it came from, and can remove it", async () => {
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
	const storage = new KeatingStorage();
	const chat = [{ role: "user", content: "I like baking. I also row on Sundays." }];
	await storage.rememberLearnerProfileBelief({ category: "interest", value: "Bakes", source: "explicit", evidence: "I like baking." }, chat);
	await Bun.sleep(2);
	const rowing = await storage.rememberLearnerProfileBelief({ category: "interest", value: "Rows", source: "explicit", evidence: "I also row on Sundays." }, chat);
	const store = createLearnerProfileStore(storage);
	const notes = await store.tutorNotes!();
	expect(notes.map(({ value }) => value)).toEqual(["Rows", "Bakes"]);
	const html = renderToStaticMarkup(createElement(TutorNotes, { notes: [...notes, { ...rowing, id: "old", value: "Dislikes proofs", quotedFrom: undefined }], onForget: () => {} }));
	expect(html).toContain("You wrote: “I also row on Sundays.”");
	expect(html).toContain("It may be wrong.");
	await store.forgetTutorNote!(rowing.id);
	expect((await store.tutorNotes!()).map(({ value }) => value)).toEqual(["Bakes"]);

	// Many notes start with the latest. A failed read is said, because it is not the same as having none.
	const many = renderToStaticMarkup(createElement(TutorNotes, { notes: Array.from({ length: 30 }, (_, index) => ({ ...rowing, id: `${index}`, value: `Note ${index}.` })), onForget: () => {} }));
	expect(many).toContain("Note 7.");
	expect(many).not.toContain("Note 8.");
	expect(many).toContain("Show all 30");
	expect(renderToStaticMarkup(createElement(TutorNotes, { notes: null, onForget: () => {}, onRetry: () => {} }))).toMatch(/could not be read.*Try again/);
	expect(renderToStaticMarkup(createElement(TutorNotes, { notes: [], onForget: () => {} }))).toBe("");
});
