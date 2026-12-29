import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { toolExecutionSucceeded } from "../tool-result";
import { playCue } from "./cue";

/**
 * Turns one conversation's events into cues: the reply starting to appear, each tool that finishes, and how the run ended.
 * A run the learner stopped ends in silence, because they already know.
 */
export function observeChatSounds(): (event: AgentEvent) => void {
	let replying = false;
	return (event) => {
		if (event.type === "agent_start") {
			replying = false;
		} else if (event.type === "message_update" && !replying && event.assistantMessageEvent.type === "text_delta") {
			replying = true;
			playCue("chat.reply.start");
		} else if (event.type === "tool_execution_end" && toolExecutionSucceeded(event)) {
			playCue("chat.tool.complete");
		} else if (event.type === "agent_end") {
			const last = event.messages.at(-1), ended = last?.role === "assistant" ? last.stopReason : undefined;
			if (ended === "error") playCue("chat.error");
			else if (replying && ended !== "aborted") playCue("chat.reply.complete");
		}
	};
}
