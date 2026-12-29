import { expect, test } from "bun:test";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { observeChatSounds } from "../keating/sound/chat-cues";
import { registerCuePlayer } from "../keating/sound/cue";

function heard(events: object[]): string[] {
	const cues: string[] = [];
	const remove = registerCuePlayer((id) => { cues.push(id); });
	const listen = observeChatSounds();
	try {
		for (const event of events) listen(event as AgentEvent);
	} finally {
		remove();
	}
	return cues;
}
const text = { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "a" } };
const thinking = { type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "a" } };
const tool = (isError: boolean) => ({ type: "tool_execution_end", toolName: "plan", isError, result: { content: [], details: {} } });
const end = (stopReason: string) => ({ type: "agent_end", messages: [{ role: "assistant", stopReason }] });

test("a reply announces its first word, its tools and its end", () => {
	expect(heard([{ type: "agent_start" }, thinking, text, text, tool(false), text, end("stop")]))
		.toEqual(["chat.reply.start", "chat.tool.complete", "chat.reply.complete"]);
});
test("each reply is announced again", () => {
	expect(heard([{ type: "agent_start" }, text, end("stop"), { type: "agent_start" }, text, end("stop")]))
		.toEqual(["chat.reply.start", "chat.reply.complete", "chat.reply.start", "chat.reply.complete"]);
});
test("a reply the learner stops ends in silence", () => {
	expect(heard([{ type: "agent_start" }, text, end("aborted")])).toEqual(["chat.reply.start"]);
});
test("a run that fails says so, whether or not it had begun to answer", () => {
	expect(heard([{ type: "agent_start" }, end("error")])).toEqual(["chat.error"]);
	expect(heard([{ type: "agent_start" }, text, end("error")])).toEqual(["chat.reply.start", "chat.error"]);
});
test("a failed tool is not announced as finished, and a run without an answer is not a reply", () => {
	expect(heard([{ type: "agent_start" }, tool(true), end("stop")])).toEqual([]);
});
