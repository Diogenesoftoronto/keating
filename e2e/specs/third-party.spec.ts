/**
 * Matrix TP1: which third-party hosts a first lesson contacts on the production build, and what the
 * learner loses when each is blocked (the suite blocks every non-app, non-authority host).
 * Known on base d22b203f: fonts.googleapis.com (web fonts) and cdn.jsdelivr.net (Nodepod's wa-sqlite.wasm, KQ-002).
 * A new third-party host appearing fails the first test so it gets reviewed.
 */
import { test, expect } from "../fixtures/test";
import { DEFAULT_LESSON } from "../fixtures/authority";
import { reachComposer, replyBubbles, send, settled, signIn } from "../fixtures/app";

// The app also sends a one-shot topic classification for a new learner turn ("You classify learning topics");
// it quotes the turn but not the conversation, so it must not stand in for the lesson call.
type Authority = { callsFor(ref: string): { raw: string }[] };
const lessonCall = (authority: Authority) => authority.callsFor("five eighths").filter(call => !call.raw.includes("You classify learning topics")).at(-1)!;

const KNOWN_THIRD_PARTY = new Set(["fonts.googleapis.com", "fonts.gstatic.com", "cdn.jsdelivr.net"]);

test("TP1 first lesson completes with every third-party host blocked; hosts contacted are only the known ones", async ({ page, network }, testInfo) => {
	await signIn(page);
	await reachComposer(page);
	await send(page, "Teach me to compare one half and three eighths, then give me a practice question.");
	await expect(page.getByText(DEFAULT_LESSON, { exact: true })).toHaveCount(1, { timeout: 90_000 });
	await settled(page);
	const hosts = [...new Set(network.blocked.map(entry => new URL(entry.url).hostname))].sort();
	await testInfo.attach("third-party-hosts.json", { body: JSON.stringify({ hosts, requests: network.blocked }, null, 2), contentType: "application/json" });
	expect(hosts.filter(host => !KNOWN_THIRD_PARTY.has(host)), "new third-party hosts contacted during a first lesson").toEqual([]);
});

test("TP1 with the CDN SQLite blocked, the lesson survives a reload and a second turn sends the first exchange as history", async ({ page, authority }) => {
	await signIn(page);
	await reachComposer(page);
	await send(page, "Teach me to compare one half and three eighths, then give me a practice question.");
	await expect(page.getByText(DEFAULT_LESSON, { exact: true })).toHaveCount(1, { timeout: 90_000 });
	await settled(page);
	await page.reload();
	await reachComposer(page);
	await expect(page.getByText(DEFAULT_LESSON, { exact: true }), "the delivered lesson is still shown after reload").toHaveCount(1, { timeout: 30_000 });
	const before = await replyBubbles(page).count();
	authority.onModel(call => call.lastUserText.includes("five eighths"), { text: "Five eighths is greater than one half, because one half is four eighths." });
	await send(page, "Which is greater, one half or five eighths?");
	await expect(replyBubbles(page).filter({ hasText: /Five eighths is greater than one half/ }), "the second reply, counted inside reply bubbles only").toHaveCount(1, { timeout: 90_000 });
	await settled(page);
	await expect(page.getByText("This response did not finish")).toHaveCount(0);
	await expect(replyBubbles(page)).toHaveCount(before + 1);
	const second = lessonCall(authority);
	expect(second.raw, "second turn carries the first exchange").toContain("compare one half and three eighths");
});

// Control for the reload case above: the same two turns without a reload. If this passes and the reload case
// fails, the defect is in resuming a reloaded conversation, not in second turns generally.
test("TP1 control: a second turn without a reload ends in exactly one complete reply", async ({ page, authority }) => {
	await signIn(page);
	await reachComposer(page);
	await send(page, "Teach me to compare one half and three eighths, then give me a practice question.");
	await expect(page.getByText(DEFAULT_LESSON, { exact: true })).toHaveCount(1, { timeout: 90_000 });
	await settled(page);
	const before = await replyBubbles(page).count();
	authority.onModel(call => call.lastUserText.includes("five eighths"), { text: "Five eighths is greater than one half, because one half is four eighths." });
	await send(page, "Which is greater, one half or five eighths?");
	await expect(replyBubbles(page).filter({ hasText: /Five eighths is greater than one half/ }), "the second reply, counted inside reply bubbles only").toHaveCount(1, { timeout: 90_000 });
	await settled(page);
	await expect(page.getByText("This response did not finish")).toHaveCount(0);
	await expect(replyBubbles(page)).toHaveCount(before + 1);
	expect(lessonCall(authority).raw, "second turn carries the first exchange").toContain("compare one half and three eighths");
});

// Variant of the reload case with the production service worker running (KQ-D5 found NodePod never finishes
// booting when service workers are blocked, the suite default). Separates KQ-012 from that harness condition.
test.describe("with service workers allowed", () => {
	test.use({ serviceWorkers: "allow" });
	test("TP1 SW: the lesson survives a reload and a second turn ends in exactly one complete reply", async ({ page, authority }) => {
		await signIn(page);
		await reachComposer(page);
		await send(page, "Teach me to compare one half and three eighths, then give me a practice question.");
		await expect(page.getByText(DEFAULT_LESSON, { exact: true })).toHaveCount(1, { timeout: 90_000 });
		await settled(page);
		await page.reload();
		await reachComposer(page);
		await expect(page.getByText(DEFAULT_LESSON, { exact: true })).toHaveCount(1, { timeout: 30_000 });
		const before = await replyBubbles(page).count();
		authority.onModel(call => call.lastUserText.includes("five eighths"), { text: "Five eighths is greater than one half, because one half is four eighths." });
		await send(page, "Which is greater, one half or five eighths?");
		await expect(replyBubbles(page).filter({ hasText: /Five eighths is greater than one half/ }), "the second reply, counted inside reply bubbles only").toHaveCount(1, { timeout: 90_000 });
		await settled(page);
		await expect(page.getByText("This response did not finish")).toHaveCount(0);
		await expect(replyBubbles(page)).toHaveCount(before + 1);
		expect(lessonCall(authority).raw, "second turn carries the first exchange").toContain("compare one half and three eighths");
	});
});
