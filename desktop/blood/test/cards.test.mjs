// Everything a tutor can write into a lesson, and every kind of question, answered with the keyboard alone.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { browsed, killAll, photograph, start, startKeyring, steps } from "./support/app.mjs";
import { reply, startModels } from "./support/model-server.mjs";

const folder = process.env.APP_FOLDER;
const step = steps(test);
const key = "sk-ant-test-0123456789";
const card = (id, name, args) => `\`\`\`openui id=${id} lifecycle=resumable\npart = ${name}(${args.map((arg) => JSON.stringify(arg)).join(", ")})\nroot = LearningSurface([part])\n\`\`\``;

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
const quiz = card("tides-quiz", "Quiz", ["quiz", "Tides", [
	{ id: "all", type: "choice", multiSelect: true, question: "What pulls the water?", options: ["Moon", "Sun", "Wind"], correctAnswers: ["Moon", "Sun"] },
	{ id: "gap", type: "fill_in", question: "The force falls with the ___ of the ___.", blanks: [{ placeholder: "a power" }, { placeholder: "a length" }], correctAnswers: ["cube", "distance"] },
	{ id: "order", type: "ordering", question: "From near to far", items: ["Moon", "Sun", "Stars"], correctAnswers: ["Moon", "Sun", "Stars"] },
	{ id: "pairs", type: "matching", question: "What belongs together?", items: ["Full moon", "Half moon"], options: ["Spring tide", "Neap tide"], correctMatches: ["Spring tide", "Neap tide"] },
	{ id: "hours", type: "slider", question: "How many hours lie between two high tides?", min: 0, max: 24, step: 1, correctAnswer: "12" },
], "resumable"]);
const replies = [prose, plan, map, quiz, "All right."];
let models, keyring, app;

before(async () => {
	keyring = await startKeyring({ open: true });
	models = await startModels({ key, models: [{ id: "claude-sonnet-test", display_name: "Claude Sonnet Test" }], answer: (_, count) => reply(replies[count - 1]) });
	app = await start(folder, { env: { ANTHROPIC_BASE_URL: models.address } });
	await app.use("button", "Give Keating a key");
	await app.focus("password text", "Your key");
	await app.type(key);
	await app.press("Return");
	await app.find("radio button", "Claude Sonnet Test");
	await app.use("button", "Back to the lesson");
});
after(async () => { killAll(); models?.stop(); await keyring?.stop(); });
const ask = async (words) => { await app.find("button", "Send"); await app.focus("text", "Your question"); await app.type(words); await app.press("Return"); };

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

step("every kind of question", async () => {
	await ask("Test me");
	await app.use("check box", "Moon");
	await app.use("check box", "Sun");
	await app.focus("text", "Gap 1", "shift+Tab");
	await app.type("cube");
	await app.press("Tab");
	await app.type("distance");
	const row = async (name) => (await app.parts()).filter((part) => part.role === "button" && part.name.startsWith("Move up")).findIndex((part) => part.name.endsWith(name));
	for (const [place, name] of ["Moon", "Sun", "Stars"].entries()) {
		while ((await row(name)) > place) { await app.use("button", `Move up: ${name}`); await new Promise((resolve) => setTimeout(resolve, 60)); }
	}
	await app.use("radio button", "Full moon: Spring tide");
	await app.use("radio button", "Half moon: Neap tide");
	await app.focus("slider", /How many hours/);
	await app.press(...Array(12).fill("Right"));
	await app.reads(/^12$/m);
	await photograph("kinds-light");
	await app.use("button", "Hand in");
	await app.reads(/5 of 5 right\./);
	await app.reads(/All right\./);
	await photograph("kinds-marked-light");
	assert.deepEqual(browsed(), []);
	assert.equal(await app.close(), 0, app.errors());
});
