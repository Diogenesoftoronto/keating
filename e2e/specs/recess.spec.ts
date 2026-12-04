/**
 * Recess quizzes whose questions need their picture (matrix R1–R3). The scripted model teaches, then
 * answers Recess's question generator and its checker; the flight itself is the production engine.
 */
import type { Page } from "@playwright/test";
import { test, expect, composer, APP_URL } from "../fixtures/test";
import type { FixtureAuthority, JudgementOverride, ModelCall } from "../fixtures/authority";
import { reachComposer, settled, signIn } from "../fixtures/app";
import { attach, sendButton, standInForMissingSpriteSheet, twoColourPng } from "../fixtures/content-helpers";

const REF = "violet-lynx";
const PICTURE_QUESTION = "True or false: the left half of this picture is blue.";
const REMOTE_PICTURE = "https://pictures.example.test/half-square.png";
const LESSON = [
	"A **fraction** names equal parts of one whole. The **denominator** counts how many equal parts the whole is split into, and the **numerator** counts how many of those parts you take.",
	"A **half** is one of two equal parts, because the denominator is two and the numerator is one. Equal parts must cover the same area, so a **boundary** drawn off centre does not make halves.",
	"For example, a square cut down the middle gives two halves. A **quarter** is one of four equal parts, which means two quarters cover the same area as one half.",
].join("\n\n");

const generator = (call: ModelCall) => call.raw.includes("Turn the latest completed tutoring");
const checker = (call: ModelCall) => call.raw.includes("Independently check this candidate arcade lesson");

/** Script the question writer. With `pictureFromRequest` it names the id of the picture it was shown. */
function scriptRecess(authority: FixtureAuthority, pictureFromRequest: boolean) {
	authority.onModel(checker, { text: JSON.stringify({ mythsCorrected: true, summaryAccurate: true, subjectAccurate: true,
		questions: Array.from({ length: 3 }, () => ({ singleCorrect: true, supported: true })) }) });
	authority.onModel(generator, call => {
		const image = /Picture (img_[0-9a-f]+):/.exec(call.raw)?.[1];
		return { text: JSON.stringify({
			subject: "maths", title: "Equal parts", tldr: "A half is one of two equal parts.", myths: [],
			gates: [
				{ kind: "truefalse", q: PICTURE_QUESTION, a: ["True", "False"], ...(pictureFromRequest && image ? { image } : {}) },
				{ q: "How many equal parts make a whole split into halves?", a: ["Two", "Three", "Five"] },
			],
			revive: [{ q: "What must equal parts cover?", a: ["The same area", "The same colour", "The same corner"] }],
			wall: ["Fractions", "Equal parts", "Halves", "Quarters", "Numerator", "Denominator"],
			boss: { name: "The Uneven Cut", taunts: { intro: "Slice me.", phase: [], low: "Crooked.", defeat: "Divided." } },
		}) };
	});
}

async function openChat(page: Page) {
	await standInForMissingSpriteSheet(page, APP_URL, () => {
		if (!test.info().annotations.some(note => note.type === "stand-in")) {
			test.info().annotations.push({ type: "stand-in", description: "build has no art/sheet.webp (media bucket); blank sprite sheet served" });
		}
	});
	// Calm flight effects: fewer hazards and less drawing on a loaded machine.
	await page.addInitScript(() => localStorage.setItem("keating:recess-settings", JSON.stringify({ calm: true })));
	await signIn(page);
	await reachComposer(page);
}

async function teach(page: Page, authority: FixtureAuthority, reply: string, picture?: Buffer) {
	authority.onModel(call => call.lastUserText.includes(REF), { text: reply });
	if (picture) await attach(page, { name: "half-square.png", mimeType: "image/png", buffer: picture });
	await composer(page).fill(`Teach me what a half is. Ref ${REF}.`);
	await sendButton(page).click();
	await expect(page.getByText("covers the same area as one half", { exact: false }).or(page.getByText("cover the same area as one half", { exact: false })).first()).toBeVisible({ timeout: 90_000 });
	await settled(page);
}

const recess = (page: Page) => page.getByRole("region", { name: "Recess" });
const gate = (page: Page) => page.locator(".recess-gate");

/** Open Recess and wait until the model's questions are written and checked and every picture is tried. */
async function prepare(page: Page, authority: FixtureAuthority) {
	await page.getByRole("button", { name: "Recess", exact: true }).click();
	const start = recess(page).getByRole("button", { name: "Start Recess" });
	await expect.poll(() => authority.modelCalls.filter(checker).length, { timeout: 60_000, message: "the model's questions were written and checked" }).toBeGreaterThan(0);
	await expect(recess(page)).not.toContainText(/writing more|Jev is choosing/, { timeout: 60_000 });
	await expect(start).toBeEnabled({ timeout: 60_000 });
	return start;
}

/**
 * Fly to the first question gate, about half a minute of game time. An idle bot is shot down on the
 * way, so this plays like a learner would: weave along the bottom, use the bomb now and then, answer
 * Second Wind, and fly again if the run ends first. A new run asks the same first question.
 */
async function firstGate(page: Page) {
	const flight = page.getByLabel(/^Recess flight over/);
	const wind = page.getByRole("region", { name: "Second Wind" });
	const again = recess(page).getByRole("button", { name: "Fly again" });
	const deadline = Date.now() + 200_000;
	for (let step = 0; Date.now() < deadline; step++) {
		if (await gate(page).isVisible()) return gate(page);
		if (await wind.isVisible()) {
			await wind.getByRole("button", { name: /Two|The same area/ }).or(wind.getByRole("button").first()).first().click({ timeout: 2_000 }).catch(() => {});
		} else if (await again.isVisible()) {
			await again.click({ timeout: 2_000 }).catch(() => {});
		} else {
			const box = await flight.boundingBox().catch(() => null);
			if (box) await page.mouse.move(box.x + box.width * (0.5 + 0.38 * Math.sin(step / 2.5)), box.y + box.height * (0.72 + 0.1 * Math.cos(step / 4)), { steps: 4 });
			if (step % 24 === 23) await page.keyboard.press("Space");
		}
		// Pace of the input loop; the game itself runs on animation frames.
		await page.waitForTimeout(150);
	}
	throw new Error("no question gate appeared in the flight");
}

/**
 * Answer the gates until the picture question comes up (at most four gates). Quality-ranked curation can
 * keep several questions, so the picture need not be the first gate.
 */
async function pictureGate(page: Page) {
	for (let asked = 0; asked < 4; asked++) {
		const current = await firstGate(page);
		const text = (await current.textContent()) ?? "";
		if (text.includes("left half of this picture")) return current;
		await current.getByRole("button", { name: /^Answer 1:/ }).click();
		// Wait for this gate to leave before looking for the next one.
		await expect(gate(page).filter({ hasText: text.slice(0, 40) })).toHaveCount(0, { timeout: 15_000 });
	}
	throw new Error("the picture question was not among the first four gates");
}

/**
 * Jev soundness for Recess curation is a noul whose `true` means sound, so the fixture's default (0.001)
 * rejects every candidate. Mark the picture question and the two three-choice controls sound; every other
 * candidate keeps the default. Items are read from the decoded state.
 */
const SOUND_ITEMS = [/left half of this picture/, /How many equal parts make a whole/, /What must equal parts cover/];
const recessSoundness: JudgementOverride = (key, _question, state) => {
	const index = /^recess\.item\.(\d+)\.sound$/.exec(key)?.[1];
	if (index === undefined) return undefined;
	const items = (state?.items ?? []) as Array<{ id?: number; question?: string }>;
	const item = items.find(entry => String(entry.id) === index);
	return { type: "noul", noul: SOUND_ITEMS.some(pattern => pattern.test(item?.question ?? "")) ? 0.99 : 0.001 };
};

async function expectPictureShown(page: Page) {
	const picture = gate(page).getByRole("img");
	await expect(picture).toBeVisible();
	const seen = await picture.evaluate(async (image: HTMLImageElement) => {
		await image.decode();
		const canvas = document.createElement("canvas");
		canvas.width = image.naturalWidth;
		canvas.height = image.naturalHeight;
		const context = canvas.getContext("2d")!;
		context.drawImage(image, 0, 0);
		const data = image.src.startsWith("data:") ? Array.from(context.getImageData(10, 10, 1, 1).data) : null;
		return { width: image.naturalWidth, pixel: data };
	}).catch(error => { throw new Error(`question picture did not load: ${error}`); });
	expect(seen.width).toBeGreaterThan(0);
	return seen;
}

test.describe("Recess", () => {
	test.describe.configure({ timeout: 300_000 });

	test("R1 a question about an attached picture is asked with that picture loaded", async ({ page, authority }) => {
		// Curation asks Jev noul (soundness) and score (depth) questions; answer both so a "picked by Jev" miss is
		// the app's, not the fixture's (K, from the e4838fd7 trace).
		authority.options.judgementScores = true;
		authority.options.judgementOverride = recessSoundness;
		await openChat(page);
		scriptRecess(authority, true);
		await teach(page, authority, LESSON, twoColourPng());
		const start = await prepare(page, authority);
		const written = authority.modelCalls.filter(generator);
		expect(written.some(call => /Picture img_[0-9a-f]+:/.test(call.raw)), "the question writer was shown the picture with its id").toBe(true);
		// Jev curation (ChatRecess, separate from the model's compile and check): the real /v1/judgement payload
		// carries this question in state.items with shownWithPicture, and the ready panel credits Jev.
		// `state` is decoded: the public-account route sends nested state as a JSON string.
		const curated = authority.judgementCalls.flatMap(call => {
			const items = (call.state as { items?: Array<{ question?: string; shownWithPicture?: unknown }> } | undefined)?.items;
			return Array.isArray(items) ? items : [];
		}).filter(item => item.question?.includes("left half of this picture"));
		await test.info().attach("recess-curation-items.json", { body: JSON.stringify(curated, null, 2), contentType: "application/json" });
		expect(curated.length, "the picture question reached Jev curation in state.items").toBeGreaterThan(0);
		expect(curated.some(item => typeof item.shownWithPicture === "string" && item.shownWithPicture.length > 0),
			"its state.items entry carries shownWithPicture").toBe(true);
		await expect(recess(page).getByText(/picked by Jev/), "the ready panel says the questions were picked by Jev").toBeVisible({ timeout: 15_000 });
		await start.click();
		await pictureGate(page);
		const seen = await expectPictureShown(page);
		expect(seen.pixel, "the picture in the game is the learner's own: left half blue").toEqual([0, 0, 255, 255]);
	});

	test("R1 a question about a picture linked in the lesson is asked with that picture loaded", async ({ page, authority }) => {
		await page.route(REMOTE_PICTURE, route => route.fulfill({ status: 200, contentType: "image/png", body: twoColourPng() }));
		await openChat(page);
		scriptRecess(authority, false);
		await teach(page, authority, `${LESSON}\n\n![Half shaded square](${REMOTE_PICTURE})`);
		await (await prepare(page, authority)).click();
		const first = await firstGate(page);
		await expect(first).toContainText("left half of this picture");
		await expectPictureShown(page);
	});

	test("R2 when the picture fails to load, its question is swapped out, never asked blind", async ({ page, authority, guard }) => {
		let refused = 0;
		await page.route(REMOTE_PICTURE, route => { refused++; return route.fulfill({ status: 404, contentType: "text/plain", body: "missing" }); });
		guard.allow(/Failed to load resource.*404.*pictures\.example\.test/, "R2 makes this one picture answer 404 on purpose");
		await openChat(page);
		scriptRecess(authority, false);
		await teach(page, authority, `${LESSON}\n\n![Half shaded square](${REMOTE_PICTURE})`);
		const start = await prepare(page, authority);
		expect(refused, "the picture was requested and refused").toBeGreaterThan(0);
		await start.click();
		const first = await firstGate(page);
		// With a loadable picture this slot holds the picture question (the test above); here another takes it.
		await expect(first).not.toContainText("this picture");
		await expect(first.getByRole("img")).toHaveCount(0);
		await expect(first.getByRole("button", { name: /^Answer 1:/ })).toBeVisible();
	});

	test("R3 Recess launches from a lesson, takes an answer and lands with a flight log", async ({ page, authority }) => {
		await openChat(page);
		scriptRecess(authority, false);
		await teach(page, authority, LESSON);
		await (await prepare(page, authority)).click();
		await expect(page.getByLabel(/^Recess flight over/)).toBeVisible();
		const first = await firstGate(page);
		await first.getByRole("button", { name: /^Answer 1:/ }).click();
		await page.getByRole("button", { name: /^Land\b/ }).click();
		await expect(recess(page).getByText(/Landed early|Flight complete|Out of hearts|Defeated/)).toBeVisible({ timeout: 60_000 });
		await expect(recess(page).getByRole("img", { name: /^(Right|Missed)$/ }).first()).toBeVisible();
		await recess(page).getByRole("button", { name: "Close Recess and return to the chat" }).click();
		await expect(composer(page)).toBeVisible();
	});
});
