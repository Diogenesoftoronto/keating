// What a tutor can write into a lesson besides questions.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { browsed, photograph, steps } from "./support/app.mjs";
import { card, startLesson } from "./support/lesson.mjs";

const step = steps(test);

const prose = `## Tides

The Moon *pulls* the water. The force falls with the **cube** of the distance, so $F \\propto 1/r^3$:

$$
\\Delta F = \\frac{2 G M m \\, R}{r^3} \\approx \\sqrt{\\left(\\frac{a}{b}\\right)^2 + \\sum_{i=1}^{n} x_i^2}
$$

1. Near side: pulled more than the Earth.
2. Far side: pulled less.
   - So there are two bulges.

> The Sun does the same, half as strongly.

| Body | Mass (kg) | Share |
|---|--:|:-:|
| Moon | 7.3 × 10²² | 2/3 |
| Sun | 2.0 × 10³⁰ | 1/3 |

\`\`\`python
def tide(mass, r):
    """The pull, falling with r cubed."""
    return 2 * mass / r ** 3  # no units
\`\`\`

Read [more about tides](https://example.org/tides).`;
const plan = card("tides-plan", "StudyPlan", ["plan", "Understand the tides", [
	{ id: "pull", title: "What pulls the water", detail: "Moon and Sun, and why the *difference* counts.", estimatedMinutes: 20, outcomes: ["Explain the two bulges"] },
	{ id: "table", title: "Read a tide table", dependsOn: ["pull"], estimatedMinutes: 15, children: [{ id: "spring", title: "Spring and neap tides" }] },
], "resumable", "Two evenings are enough."]);
const map = card("tides-map", "ConceptMap", ["flowchart LR\n  M[Moon] -->|pulls| W(Water)\n  S[Sun] -->|pulls less| W\n  W --> H{High tide?}\n  H -->|every 12 h| T[Tide table]\n  style M fill:#ff00ff", "workspace", "What moves the water"]);
const notes = card("tides-notes", "SharedNotes", ["notes", "What I know by now", "resumable", "The Moon pulls the near side **more**."]);
let lesson, app, ask;

before(async () => {
	lesson = await startLesson(process.env.APP_FOLDER, [prose, plan, map, notes]);
	({ app, ask } = lesson);
});
after(() => lesson?.stop());

step("Markdown, sums and code", async () => {
	await ask("Explain the tides");
	await app.reads(/more about tides/);
	await app.find("heading", "Tides");
	await app.find("image", /^ΔF = /);
	await app.reads(/return 2 \* mass/);
	await photograph("prose-light");
	const link = await app.find("label", /^Read more about tides\.$/);
	assert.ok(link);
	await app.press("Page_Up", "Page_Up");
	await photograph("prose-top-light");
});

step("a plan and a map", async () => {
	await ask("Make a plan");
	await app.reads(/Read a tide table/);
	await app.reads(/15 minutes · after 1/);
	await photograph("plan-light");
	await ask("Draw a map");
	await app.find("image", /Moon pulls Water\. Sun pulls less Water/);
	await photograph("map-light");
});

step("notes", async () => {
	await ask("Write it down");
	await app.reads(/The Moon pulls the near side more\./);
	await photograph("notes-light");
	assert.deepEqual(browsed(), []);
	assert.equal(await app.close(), 0, app.errors());
});
