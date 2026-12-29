import { expect } from "bun:test";
import type { UiQuestion } from "@keating/learner-contracts";
import type { ArrangeActivity, CheckedActivity, CheckpointSet, CodeActivity, CodebaseQuestion, CourseLesson, TraceActivity, TryActivity } from "../../../../shared/codebase/index.js";
import { withoutCodeSpans } from "../../components/lesson/CodeSpans";

/** What is written on a page of the course, answered with the course in hand: rightly or wrongly, as the test wants it. */
export interface Knowing {
	/** Files that the change of a change step touched. */
	touched?: readonly string[];
}

const NEXT = /^(?:Next|Finish the lesson)$/;

/** Does on the page what a learner does there, with the controls they have. */
export class CourseLearner {
	readonly #page: any;
	readonly #knowing: Knowing;
	constructor(page: any, knowing: Knowing = {}) {
		this.#page = page;
		this.#knowing = knowing;
	}

	press(name: string | RegExp): Promise<void> {
		return this.#page.getByRole("button", { name, exact: typeof name === "string" }).first().click();
	}

	// ---- Answers ----

	async #choose(at: number, label: string): Promise<void> {
		const choice = this.#page.locator(".shared-activity__choice").nth(at);
		expect(await choice.innerText()).toContain(withoutCodeSpans(label));
		await choice.click();
	}

	async #answerQuestion({ kind, code, question }: CodebaseQuestion, right: boolean): Promise<void> {
		if (kind !== "bug-hunt") return this.answerQuestion(question, right);
		const line = Number(/\d+/.exec(question.choices!.find((choice) => (choice.id === question.correctAnswer) === right)!.id)![0]);
		const row = this.#page.locator(".cb-excerpt [role=radio]").nth(line - code!.startLine);
		expect(await row.innerText()).toStartWith(String(line));
		return row.click();
	}

	/** Puts an answer to a question that has a key on its own controls. */
	async answerQuestion(question: UiQuestion, right: boolean): Promise<void> {
		const { choices = [], items = [], correctAnswer, correctAnswers = [], correctMatches = [] } = question;
		if (question.kind === "fill_in") {
			for (const [at, answer] of correctAnswers.entries()) await this.#page.getByRole("textbox").nth(at).fill(right ? answer : `not ${answer}`);
			return;
		}
		if (question.kind === "multiple_choice") {
			const at = choices.findIndex((choice) => (choice.id === correctAnswer) === right);
			return this.#choose(at, choices[at]!.label);
		}
		if (question.kind === "multi_select") {
			for (const [at, choice] of choices.entries()) if (correctAnswers.includes(choice.id) === right) await this.#choose(at, choice.label);
			return;
		}
		if (question.kind === "ordering") {
			const wanted = (right ? correctAnswers : [...correctAnswers].reverse()).map(withoutCodeSpans);
			const rows = this.#page.locator(".shared-order__text");
			for (const [place, item] of wanted.entries()) {
				for (let at = (await rows.allInnerTexts() as string[]).indexOf(item); at > place; at -= 1) await this.press(`Move ${item} up`);
			}
			expect(await rows.allInnerTexts()).toEqual(wanted);
			return;
		}
		if (question.kind !== "matching") throw new Error(`No learner knows how to answer ${question.kind}.`);
		// A match belongs to one row at a time, so a wrong answer gives each row the match of the next.
		const wanted = right ? correctMatches : [...correctMatches.slice(1), ...correctMatches.slice(0, 1)];
		for (const [at, item] of items.entries()) {
			const match = choices.find((choice) => choice.id === wanted[at])!;
			await this.#page.getByRole("combobox", { name: `${question.choiceLabel ?? "Choice"} for ${withoutCodeSpans(item)}`, exact: true }).click();
			await this.#page.getByRole("option", { name: withoutCodeSpans(match.label), exact: true }).click();
		}
	}

	async #arrange({ blocks, order }: ArrangeActivity, right: boolean): Promise<void> {
		const now = blocks.map((block) => block.id);
		const wanted = right ? order : [...order].reverse();
		const rows = this.#page.locator(".cc-arrange li");
		for (const [place, id] of wanted.entries()) {
			for (let at = now.indexOf(id); at > place; at -= 1) {
				await rows.nth(at).getByRole("button", { name: "Move it up" }).click();
				now.splice(at - 1, 0, ...now.splice(at, 1));
			}
		}
	}

	/** Puts an answer on the board, and leaves it at that. */
	async answer(activity: CheckedActivity, right: boolean): Promise<void> {
		if (activity.kind === "question") return this.#answerQuestion(activity.question, right);
		if (activity.kind === "arrange") return this.#arrange(activity, right);
		if (activity.kind === "impact") {
			for (const { path, use } of activity.candidates) if (Boolean(use) === right) await this.#page.locator(".cc-files li", { hasText: path }).getByRole("checkbox").check();
			return;
		}
		for (const { from, to } of activity.missing) for (const node of right ? [from, to] : [to, from]) await this.#page.locator(`[data-node="${node}"]`).click();
	}

	// ---- Lessons ----

	async #verdict(words: string): Promise<void> {
		expect(await this.#page.locator(".cb-verdict b").first().innerText()).toBe(words);
	}

	async #trace({ steps, end }: TraceActivity): Promise<void> {
		for (const [position, step] of steps.entries()) {
			// The code never shows the name that is asked for.
			const right = step.choices.findIndex((choice) => choice.id === step.answer);
			await this.#choose(right, step.choices[right]!.label);
			await this.press("Check");
			await this.#verdict("Right.");
			await this.press(position === steps.length - 1 ? "See where it ends" : "Go there");
		}
		expect(await this.#page.getByRole("list", { name: "The path so far" }).innerText()).toContain(end.symbol);
		await this.#verdict("Right.");
	}

	async #try({ helpers, source, entrypoint }: TryActivity): Promise<void> {
		const whole = [helpers, source].filter(Boolean).join("\n\n");
		const field = this.#page.getByRole("textbox", { name: /^Your (?:Type|Java)Script solution$/ });
		await field.waitFor();
		expect(await field.inputValue()).not.toBe(whole);
		await field.fill(whole);
		await this.press("Run tests");
		await this.#page.getByText("Repaired.").waitFor();
		const script = new Bun.Transpiler({ loader: "ts" }).transformSync(whole).replace(/^export\s*\{[^}]*\};?$/gm, "").replace(/^export /gm, "");
		const call = (text: string): unknown => new Function(`${script}\nreturn ${text};`)();
		for (const asked of await this.#page.locator(".cc-predict label").all()) {
			const text = await asked.innerText();
			expect(text).toStartWith(entrypoint);
			await this.#page.getByRole("textbox", { name: text, exact: true }).fill(JSON.stringify(call(text)));
		}
		await this.press("Check");
		await this.#verdict("Right.");
	}

	/** Does one step of a lesson as it should be done, and goes on to the next. */
	async take(activity: CodeActivity): Promise<void> {
		const page = this.#page;
		switch (activity.kind) {
			case "read": await page.getByRole("article", { name: "What to read here" }).waitFor(); break;
			case "account": await page.locator(".cc-account").waitFor(); break;
			case "question": case "arrange": case "wire": case "impact":
				await this.answer(activity, true);
				await this.press("Check");
				await this.#verdict("Right.");
				break;
			case "trace": await this.#trace(activity); break;
			case "try": await this.#try(activity); break;
			case "explain":
				await page.getByRole("textbox", { name: "Your explanation" }).fill("It reads the options first, opens the notes, and then does what it was asked to.");
				await this.press("Compare with the code");
				for (const point of await page.locator(".cc-points").getByRole("checkbox").all()) await point.check();
				break;
			case "cards":
				for (const { front } of activity.cards) await this.press(new RegExp(`^${withoutCodeSpans(front).replace(/[^\w ]/g, "\\$&")}.*Turn over$`, "s"));
				return this.press("Keep them for review");
			case "change":
				for (const path of this.#knowing.touched ?? []) await page.locator(".cc-files li", { hasText: path }).getByRole("checkbox").check();
				await this.press("Compare with what happened");
				await this.#verdict("Right.");
		}
		await this.press(NEXT);
	}

	/** Goes through a lesson from its first step, as it should be done. */
	async takeLesson(lesson: CourseLesson, look?: (activity: CodeActivity) => Promise<void>): Promise<void> {
		for (const [at, activity] of lesson.activities.entries()) {
			await this.#page.getByText(`Step ${at + 1} of ${lesson.activities.length}`).first().waitFor();
			await look?.(activity);
			await this.take(activity);
		}
		await this.#page.getByRole("article", { name: "How the lesson went" }).waitFor();
	}

	// ---- Checkpoints ----

	/** Answers every question of a checkpoint that was begun. The first `wrong` of them get a wrong answer. */
	async sit(set: CheckpointSet, wrong = 0): Promise<void> {
		for (const [at, activity] of set.activities.entries()) {
			await this.#page.getByRole("article", { name: `Question ${at + 1} of ${set.activities.length}` }).waitFor();
			await this.answer(activity, at >= wrong);
			await this.press(at === set.activities.length - 1 ? "Answer and finish" : "Answer and go on");
		}
		await this.#page.getByRole("article", { name: "How the checkpoint went" }).waitFor();
	}
}
