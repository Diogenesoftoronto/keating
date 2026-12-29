import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { initialSrsState } from "../keating/srs";
import { KeatingStorage } from "../keating/storage";

if (typeof (globalThis as { DOMMatrix?: unknown }).DOMMatrix === "undefined") {
	(globalThis as { DOMMatrix: new () => unknown }).DOMMatrix = class DOMMatrix {};
}

describe("deck tool", () => {
	test("is registered and emits an inline deck payload", async () => {
		const { createKeatingTools } = await import("../keating/browser-tools");
		let savedDeck: any = null;
		const storage = {
			getDeckBySlug: async () => null,
			saveDeck: async (deck: Record<string, unknown>) => {
				savedDeck = {
					...deck,
					id: "deck-1",
					createdAt: 1,
					updatedAt: 2,
				};
				return savedDeck;
			},
		} as any;

		const tools = await createKeatingTools(storage);
		const deckTool = tools.find((tool) => tool.name === "deck");
		expect(deckTool).toBeDefined();

		const result = await deckTool!.execute("tool-call-1", {
			topic: "DNS",
			title: "DNS retrieval deck",
			cards: [
				{ front: "What does a recursive resolver do?", back: "It performs the iterative lookups on the learner's behalf." },
				{ front: "What does the TLD server return?", back: "A referral to the authoritative nameserver for the domain." },
			],
		});

		const text = result.content
			.filter((entry): entry is { type: "text"; text: string } => entry.type === "text")
			.map((entry) => entry.text)
			.join("\n");

		expect(text).toContain("Created deck **DNS retrieval deck** with 2 cards.");
		expect(text).toContain("<keating-deck json=");
		expect(savedDeck).not.toBeNull();
		const cards = (savedDeck?.cards as Array<Record<string, unknown>>) ?? [];
		expect(cards).toHaveLength(2);
		expect(cards[0]?.srs).toMatchObject({
			ease: 2.5,
			intervalDays: 0,
			reps: 0,
			lapses: 0,
			lastReviewedAt: 0,
			lastRating: null,
		});
	});

	async function deckAuthor() {
		Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
		const { createTeachingTools } = await import("../keating/browser-tools/teaching");
		const storage = new KeatingStorage();
		const deck = createTeachingTools(storage).find((tool) => tool.name === "deck")!;
		const author = (title: string, ...cards: Array<[front: string, back: string]>) =>
			deck.execute("call", { topic: title, title, cards: cards.map(([front, back]) => ({ front, back })) });
		return { storage, author };
	}

	test("a deck titled in another script does not replace the last one", async () => {
		const { storage, author } = await deckAuthor();
		await author("微积分", ["什么是导数?", "瞬时变化率"], ["什么是极限?", "趋近的值"]);
		await author("物理学", ["什么是力?", "质量乘以加速度"], ["什么是能量?", "做功的能力"]);
		await author("Алгебра", ["Что такое группа?", "Множество с операцией"], ["Что такое кольцо?", "Две операции"]);

		const decks = await storage.getDecks();
		expect(decks.map((deck) => deck.title).sort()).toEqual(["Алгебра", "微积分", "物理学"]);
		expect(new Set(decks.flatMap((deck) => deck.cards.map((card) => card.id))).size).toBe(6);
	});

	test("a deck saved under the slug other scripts used to share is found by its title", async () => {
		const { storage, author } = await deckAuthor();
		const now = Date.now();
		const card = { id: "-flashcards-1", front: "什么是导数?", back: "瞬时变化率", srs: { ...initialSrsState(now), reps: 2 }, createdAt: now, updatedAt: now };
		const saved = await storage.saveDeck({ topic: "微积分", slug: "-flashcards", title: "微积分", cards: [card] });

		await author("物理学", ["什么是力?", "质量乘以加速度"], ["什么是能量?", "做功的能力"]);
		await author("微积分", ["什么是导数?", "切线的斜率"], ["什么是极限?", "趋近的值"]);

		const decks = await storage.getDecks();
		expect(decks).toHaveLength(2);
		const calculus = decks.find((deck) => deck.title === "微积分")!;
		expect(calculus).toMatchObject({ id: saved.id, slug: "微积分" });
		expect(calculus.cards[0]).toMatchObject({ id: "-flashcards-1", back: "切线的斜率", srs: { reps: 2 } });
	});

	test("rewriting a deck keeps each card's own schedule", async () => {
		const { storage, author } = await deckAuthor();
		await author("Derivatives", ["What is a derivative?", "A rate of change."], ["State the power rule.", "n x^(n-1)"]);
		const [before] = await storage.getDecks();
		const known = before.cards.find((card) => card.front === "What is a derivative?")!;
		await storage.reviewDeckCard(before, known, 3);

		await author("Derivatives", ["What is a limit?", "The value approached."], ["What is a derivative?", "The slope of the tangent."]);

		const [after] = await storage.getDecks();
		expect(after.id).toBe(before.id);
		const [limit, derivative] = after.cards;
		expect(derivative).toMatchObject({ id: known.id, back: "The slope of the tangent.", srs: { reps: 1 } });
		// A question the learner has not seen yet starts from nothing.
		expect(limit.srs).toMatchObject({ reps: 0, lastReviewedAt: 0 });
		expect(before.cards.map((card) => card.id)).not.toContain(limit.id);
	});

	test("surfaces underspecified card drafts as tool failures", async () => {
		const { createKeatingTools } = await import("../keating/browser-tools");
		const tools = await createKeatingTools({
			getDeckBySlug: async () => null,
			saveDeck: async () => {
				throw new Error("should not save invalid deck");
			},
		} as any);
		const deckTool = tools.find((tool) => tool.name === "deck");
		expect(deckTool).toBeDefined();

		await expect(
			deckTool!.execute("tool-call-2", {
				topic: "DNS",
				cards: [{ front: "Q?", back: "A." }],
			}),
		).rejects.toThrow("Author at least 2 cards");
	});

	test("grades pending free-text diagnostic checks by exact question", async () => {
		const { createKeatingTools } = await import("../keating/browser-tools");
		const graded: Array<{ id: string; score: number; misconception?: string }> = [];
		const tools = await createKeatingTools({
			getQuestionChecks: async () => [{
				id: "check-1",
				topic: "DNS",
				question: "Why does a recursive resolver cache answers?",
				answer: "It makes DNS faster.",
				grading: "pending",
				createdAt: 1,
			}],
			gradeQuestionCheck: async (id: string, grade: { score: number; misconception?: string }) => {
				graded.push({ id, ...grade });
				return null;
			},
		} as any);
		const tool = tools.find((candidate) => candidate.name === "grade_question_checks");
		expect(tool).toBeDefined();

		const result = await tool!.execute("tool-call-3", {
			topic: "DNS",
			results: [{
				question: "Why does a recursive resolver cache answers?",
				verdict: "partial",
				misconception: "Treats caching as only a speed feature.",
			}],
		});
		const text = result.content
			.filter((entry): entry is { type: "text"; text: string } => entry.type === "text")
			.map((entry) => entry.text)
			.join("\n");

		expect(text).toContain("Recorded 1 graded diagnostic check");
		expect(graded).toEqual([{
			id: "check-1",
			score: 0.5,
			misconception: "Treats caching as only a speed feature.",
		}]);
	});
});
