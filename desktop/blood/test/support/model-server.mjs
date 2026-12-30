// A provider of models that says what a test tells it to, over the interface of Anthropic's, and a server of the
// learner's own that speaks like OpenAI's.
import { createServer } from "node:http";

const event = (value) => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`;

/** The events of one reply: `parts` are texts and calls of tools. */
export function reply(...parts) {
	const events = [{ type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 1 } } }];
	parts.forEach((part, index) => {
		if (typeof part === "string") {
			events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
			for (const text of part.match(/[^]{1,12}/gu)) events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text } });
		} else {
			events.push({ type: "content_block_start", index, content_block: { type: "tool_use", id: `call_${index}`, name: part.name, input: {} } });
			events.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(part.input) } });
		}
		events.push({ type: "content_block_stop", index });
	});
	const stop_reason = parts.some((part) => typeof part !== "string") ? "tool_use" : "end_turn";
	return [...events, { type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 20 } }, { type: "message_stop" }];
}

/**
 * Starts the server. `answer(body, count)` gives what a question gets: events, `{status, body}`, or a function that
 * writes the events itself with `write(event)`.
 */
export async function startModels({ key, models, answer }) {
	const asked = [];
	const server = createServer(async (request, response) => {
		let text = "";
		for await (const part of request) text += part;
		if (request.headers["x-api-key"] !== key) {
			response.writeHead(401, { "content-type": "application/json" });
			return response.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
		}
		if (request.method === "GET" && request.url.startsWith("/v1/models")) {
			response.writeHead(200, { "content-type": "application/json" });
			return response.end(JSON.stringify({ data: models }));
		}
		const body = JSON.parse(text);
		asked.push(body);
		const given = await answer(body, asked.length);
		if (given.status) {
			response.writeHead(given.status, { "content-type": "application/json" });
			return response.end(JSON.stringify(given.body));
		}
		response.writeHead(200, { "content-type": "text/event-stream" });
		if (typeof given === "function") await given((value) => response.write(event(value)), response);
		else for (const value of given) response.write(event(value));
		response.end();
	});
	return listening(server, asked);
}

async function listening(server, asked) {
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { asked, address: `http://127.0.0.1:${server.address().port}`, stop: () => { server.closeAllConnections(); server.close(); } };
}

/** A server that lists its models under `/v1` and gives the words of `answer(body)`. `asked` has the keys as well. */
export function startServer({ models, answer }) {
	const asked = [];
	const server = createServer(async (request, response) => {
		let text = "";
		for await (const part of request) text += part;
		if (request.url === "/v1/models") {
			asked.push({ key: request.headers.authorization, list: true });
			response.writeHead(200, { "content-type": "application/json" });
			return response.end(JSON.stringify({ data: models }));
		}
		if (request.url !== "/v1/chat/completions") return response.writeHead(404).end();
		const body = JSON.parse(text);
		asked.push({ key: request.headers.authorization, body });
		response.writeHead(200, { "content-type": "text/event-stream" });
		const say = (choice) => response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, ...choice }] })}\n\n`);
		for (const content of answer(body).match(/[^]{1,12}/gu)) say({ delta: { content } });
		say({ finish_reason: "stop" });
		response.end("data: [DONE]\n\n");
	});
	return listening(server, asked);
}
