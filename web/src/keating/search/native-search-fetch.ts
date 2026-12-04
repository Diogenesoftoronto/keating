import type { Api } from "@earendil-works/pi-ai";

type SearchStreamApi = "openai-responses" | "openai-codex-responses" | "anthropic-messages";

export function supportsSearchEvidence(api: Api): api is SearchStreamApi {
	return api === "openai-responses" || api === "openai-codex-responses" || api === "anthropic-messages";
}

function executedSearch(api: SearchStreamApi, data: string): boolean {
	try {
		const event = JSON.parse(data);
		if (api === "anthropic-messages") {
			const block = event.type === "content_block_start" && event.content_block;
			return block?.type === "web_search_tool_result" && Array.isArray(block.content)
				&& block.content.some((item: { type?: string }) => item?.type === "web_search_result");
		}
		return event.type === "response.web_search_call.completed"
			|| (event.type === "response.output_item.done" && event.item?.type === "web_search_call" && event.item.status === "completed");
	} catch {
		return false;
	}
}

/** Observe provider-owned SSE events without treating assistant text or tool availability as evidence. */
export function observeSearchFetch(api: SearchStreamApi, onExecuted: () => void, fetcher = globalThis.fetch): typeof fetch {
	const request = fetcher === globalThis.fetch ? fetcher.bind(globalThis) : fetcher;
	return (async (input, init) => {
		const response = await request(input, init);
		if (!response.ok || !response.body || !response.headers.get("content-type")?.includes("text/event-stream")) return response;
		const decoder = new TextDecoder();
		let pending = "";
		let observed = false;
		const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				if (!observed) {
					pending += decoder.decode(chunk, { stream: true });
					let boundary: RegExpExecArray | null;
					while ((boundary = /\r?\n\r?\n/.exec(pending))) {
						const frame = pending.slice(0, boundary.index);
						pending = pending.slice(boundary.index + boundary[0].length);
						const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
						if (executedSearch(api, data)) {
							observed = true;
							pending = "";
							onExecuted();
							break;
						}
					}
					// A malformed or oversized event cannot keep accumulating.
					if (pending.length > 512_000) { pending = ""; observed = true; }
				}
				controller.enqueue(chunk);
			},
		}));
		return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
	}) as typeof fetch;
}
