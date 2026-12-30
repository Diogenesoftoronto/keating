// A lesson with a tutor that says what a test tells it to, up to the point where the learner can ask.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { killAll, start, startKeyring } from "./app.mjs";
import { reply, startModels } from "./model-server.mjs";

export const KEY = "sk-ant-test-0123456789";

/** A part of a lesson as a tutor writes it. */
export const card = (id, name, args) => `\`\`\`openui id=${id} lifecycle=resumable\npart = ${name}(${args.map((arg) => JSON.stringify(arg)).join(", ")})\nroot = LearningSurface([part])\n\`\`\``;

/** Starts the app with a key in it. `replies` are what the tutor says, one after the other. */
export async function startLesson(folder, replies) {
	const keyring = await startKeyring({ open: true });
	const models = await startModels({ key: KEY, models: [{ id: "claude-sonnet-test", display_name: "Claude Sonnet Test" }], answer: (_, count) => reply(replies[count - 1]) });
	const stop = async () => { killAll(); models.stop(); await keyring.stop(); };
	const begin = () => start(folder, { env: { ANTHROPIC_BASE_URL: models.address } });
	let app = await begin();
	try {
		await app.use("button", "Give Keating a key");
		await app.focus("password text", "Your key");
		await app.type(KEY);
		await app.press("Return");
		await app.find("button", "Manage Anthropic, Key works");
		await app.use("button", "Back to the lesson");
	} catch (error) {
		// Whoever asked for the lesson has nothing yet that could be stopped, and would wait for ever.
		await stop();
		throw error;
	}
	return {
		app,
		/** Everything the tutor was asked. */
		asked: models.asked,
		/** Starts the app once more after it has been closed. */
		async again() { return app = await begin(); },
		async ask(words) {
			await app.find("button", "Send");
			await app.focus("text", "Your question");
			await app.type(words);
			await app.press("Return");
		},
		stop,
	};
}

/** What cards have sent, read from the last thing that the tutor was asked. */
export const sentCards = (asked) => asked.at(-1).messages.filter((message) => message.role === "user")
	.flatMap((message) => (typeof message.content === "string" ? [message.content] : message.content.filter((part) => part.type === "text").map((part) => part.text)))
	.flatMap((text) => /<keating-learner-response[^>]*>\n([^]*)\n<\/keating-learner-response>/.exec(text)?.slice(1) ?? []).map((text) => JSON.parse(text));

/** What the contract of all Keating apps finds wrong with these messages. */
export const againstContract = (messages) => JSON.parse(execFileSync("bun", [fileURLToPath(new URL("check-contract.ts", import.meta.url))], {
	input: JSON.stringify(messages.map((message) => message.payload)), encoding: "utf8",
}));
