import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { parseReviewNotice } from "../keating/judgement/review-notice";

export const INTERRUPTED_RESPONSE_MESSAGE =
	"The response was interrupted before it finished. Retry to generate it again.";

type AssistantLike = AgentMessage & {
	role?: unknown;
	content?: unknown;
	stopReason?: unknown;
	errorMessage?: unknown;
};

function cloneMessage(message: AgentMessage): AgentMessage {
	const content = (message as AssistantLike).content;
	return {
		...message,
		...(Array.isArray(content)
			? { content: content.map((part) => (part && typeof part === "object" ? { ...part } : part)) }
			: {}),
	} as AgentMessage;
}

/** A withheld reply is Keating's failure notice, so retrying replaces it like a failed reply. */
function isWithheldNotice(entry: AssistantLike): boolean {
	const content = entry.content;
	const text = typeof content === "string" ? content
		: Array.isArray(content) ? content.find((part) => part?.type === "text")?.text : undefined;
	const hasToolCall = Array.isArray(content) && content.some((part) => part?.type === "toolCall");
	return !hasToolCall && typeof text === "string" && parseReviewNotice(text)?.kind === "withheld";
}

export function isRetryableAssistantMessage(message: AgentMessage | undefined): boolean {
	if (!message) return false;
	const entry = message as AssistantLike;
	return entry.role === "assistant" && (entry.stopReason === "error" || entry.stopReason === "aborted" || isWithheldNotice(entry));
}

export function learnerTurnFailedBeforeSubmission(message: AgentMessage | undefined): boolean {
	return message?.role === "assistant" && "__keatingUndeliveredTurn" in message && message.__keatingUndeliveredTurn === true;
}

export function messagesForSessionSnapshot(
	messages: AgentMessage[],
	streamingMessage: AgentMessage | undefined,
): { messages: AgentMessage[]; interrupted: boolean } {
	const stableMessages = messages.map(cloneMessage);
	if (!streamingMessage || (streamingMessage as AssistantLike).role !== "assistant") {
		return { messages: stableMessages, interrupted: false };
	}

	const interrupted = cloneMessage(streamingMessage) as AssistantLike;
	interrupted.stopReason = "aborted";
	interrupted.errorMessage = INTERRUPTED_RESPONSE_MESSAGE;
	return {
		messages: [...stableMessages, interrupted as AgentMessage],
		interrupted: true,
	};
}

export function prepareMessagesForRetry(messages: AgentMessage[]): AgentMessage[] | null {
	if (!isRetryableAssistantMessage(messages.at(-1))) return null;
	// Flue tracks admitted messages by object identity. Retrying removes the
	// failure from the list; cloning retained turns makes them appear unsent.
	// Native automatic retries can leave several failed attempts for one learner.
	// A completed step still marks the boundary of an automatic follow-up.
	const previous = messages.findLastIndex(message =>
		["user", "user-with-attachments", "toolResult", "assistant"].includes(message.role) && !isRetryableAssistantMessage(message));
	if (previous < 0 || messages[previous]?.role === "assistant") return null;
	const remaining = messages.filter((message, index) => index <= previous || !isRetryableAssistantMessage(message));
	const hasUserTurn = remaining.some((message) => {
		const role = (message as { role?: unknown }).role;
		return role === "user" || role === "user-with-attachments";
	});
	return hasUserTurn ? remaining : null;
}
