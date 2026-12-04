import { describe, expect, it, spyOn } from "bun:test";
import { createKeatingTools, executeRawKeatingTool } from "../keating/browser-tools";
import { authorKeatingBrowserAgent } from "../keating/portable-agent/keating-browser-agent";
import { AuthorizedToolExecutor } from "../keating/security/authorized-execution";
import { CourseAccountBridge } from "../courses/account-session";
import type { KeatingStorage } from "../keating/storage";

/**
 * The tool objects the live voice bridge executes are the agent's own, after
 * authoring. `executeRawKeatingTool` only knows the exact objects
 * `createKeatingTools` secured, so a step that copied them would silently break
 * every lesson action from voice.
 */
describe("tools handed to live voice", () => {
	it("keeps the read-only lesson tool executable through agent authoring", async () => {
		const accountSession = spyOn(CourseAccountBridge.prototype, "ensure").mockImplementation(async () => {});
		const originalFetch = globalThis.fetch;
		const requests: string[] = [];
		globalThis.fetch = (async (url: string) => {
			requests.push(String(url));
			return new Response(JSON.stringify({ courses: [{ id: "c-limits", title: "Limits and continuity", lessonCount: 6, role: "owner" }] }));
		}) as unknown as typeof fetch;
		try {
			const executor = new AuthorizedToolExecutor();
			const context = { sessionId: "voice-test", surface: "voice" as const, provenance: { trust: "unknown" as const, userAuthorized: false } };
			const secured = await createKeatingTools({} as KeatingStorage, { security: { executor, getContext: () => context } } as never);
			const authored = await authorKeatingBrowserAgent({
				instanceId: "voice-test",
				modelKey: "openai/gpt-test",
				systemPrompt: "Teach.",
				tools: secured,
				hosts: { delegate: async () => "", resolveMcpConnection: async () => [] },
			});
			const course = authored.tools.find((tool) => tool.name === "course_list")!;
			const result = await executor.execute({
				toolName: course.name,
				arguments: {},
				context,
				run: () => executeRawKeatingTool(course, ["call_1", {}, undefined, () => {}]),
			});
			expect(requests).toEqual(["/api/courses"]);
			expect(JSON.stringify(result)).toContain("Limits and continuity");
		} finally {
			globalThis.fetch = originalFetch;
			accountSession.mockRestore();
		}
	});
});
