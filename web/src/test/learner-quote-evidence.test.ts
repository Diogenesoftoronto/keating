/** A note about the learner has to quote what the learner wrote, on the web as in the terminal. */
import "fake-indexeddb/auto";
import { expect, test } from "bun:test";
import { createTeachingTools } from "../keating/browser-tools/teaching";
import { KeatingStorage, type ConversationMessage } from "../keating/storage";

const learner = (content: string, timestamp = 1): ConversationMessage => ({ role: "user", content, timestamp });

async function remember(conversation: ConversationMessage[] | undefined, evidence: string) {
	const storage = new KeatingStorage(`quote-${crypto.randomUUID()}`);
	storage.setCurrentSessionId("chat");
	const tool = createTeachingTools(storage, conversation && { getConversation: () => conversation }).find(({ name }) => name === "remember_learner_profile")!;
	const outcome = await tool.execute("call", { category: "interest", value: "Repairs bicycles", source: "explicit", evidence }).then(() => "saved", (error: Error) => error.message);
	return { outcome, beliefs: (await storage.getLearnerState()).profileBeliefs };
}

test("an exact quote is saved with the message it came from", async () => {
	const { outcome, beliefs } = await remember([learner("Hello", 1), learner("I repair bicycles on weekends, mostly old ones.", 2)], "I repair bicycles on weekends");
	expect(outcome).toBe("saved");
	expect(beliefs).toMatchObject([{ evidence: "I repair bicycles on weekends", quotedFrom: { sessionId: "chat", messageAt: 2 } }]);
});

for (const [name, conversation, evidence] of [
	["a summary", [learner("I repair bicycles on weekends.")], "The learner repairs bicycles"],
	["the tutor's words", [{ role: "assistant", content: "You repair bicycles." }], "You repair bicycles."],
	["an attached file", [learner(`Please read this.\n<attachment name="notes.txt" type="text/plain">I repair bicycles.</attachment>`)], "I repair bicycles."],
	["a report the app wrote", [learner("I finished the bicycles quiz: 2/3 correct (67% with partial credit).")], "I finished the bicycles quiz"],
	["no conversation at all", undefined, "I repair bicycles."],
] as Array<[string, ConversationMessage[] | undefined, string]>) {
	test(`${name} is not evidence, and nothing is saved`, async () => {
		const { outcome, beliefs } = await remember(conversation, evidence);
		expect(outcome).toContain("exact quote from a message the learner wrote");
		expect(beliefs).toEqual([]);
	});
}

test("a quoted note replaces what an older version noted without checking it", async () => {
	const storage = new KeatingStorage(`quote-${crypto.randomUUID()}`);
	storage.setCurrentSessionId("chat");
	const said = learner("I repair bicycles on weekends.", 5);
	const note = { category: "interest" as const, value: "Repairs bicycles" };
	await storage.rememberLearnerProfileBelief({ ...note, source: "explicit", evidence: "I repair bicycles" }, [said]);
	const asWrittenBefore = (await storage.getLearnerState()).profileBeliefs.map(({ quotedFrom: _, ...belief }) => ({ ...belief, evidence: "They seem to like bicycles." }));
	await storage.forgetLearnerProfileBeliefs();
	await storage.importPortableData({ learnerState: { ...await storage.getLearnerState(), profileBeliefs: asWrittenBefore } });
	expect((await storage.getLearnerState()).profileBeliefs[0]!.quotedFrom).toBeUndefined();

	await storage.rememberLearnerProfileBelief({ ...note, source: "observed", evidence: "I repair bicycles on weekends." }, [said]);
	expect((await storage.getLearnerState()).profileBeliefs).toMatchObject([{ source: "observed", confidence: 0.45, evidence: "I repair bicycles on weekends.", quotedFrom: { messageAt: 5 } }]);
	await storage.importPortableData({ learnerState: { ...await storage.getLearnerState(), profileBeliefs: asWrittenBefore } });
	expect((await storage.getLearnerState()).profileBeliefs).toMatchObject([{ quotedFrom: { messageAt: 5 } }]);
	// What the learner said themselves stays, now that it is quoted.
	await storage.rememberLearnerProfileBelief({ ...note, source: "explicit", evidence: "I repair bicycles" }, [said]);
	await storage.rememberLearnerProfileBelief({ ...note, source: "observed", evidence: "on weekends" }, [said]);
	expect((await storage.getLearnerState()).profileBeliefs).toMatchObject([{ source: "explicit", evidence: "I repair bicycles" }]);
});
