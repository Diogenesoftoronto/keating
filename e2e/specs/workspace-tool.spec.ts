import { test, expect } from "../fixtures/test";
import { reachComposer, replyBubbles, send, settled } from "../fixtures/app";
import { start } from "../fixtures/chat-helpers";
import type { ModelCall } from "../fixtures/authority";

// NodePod registers the production worker as part of boot. Keep fixture networking enabled.
test.use({ serviceWorkers: "allow" });

const lesson = "Teach me how Keating organizes its source. List the files in src/core before explaining.";
const answer = "The source listing includes the project module.";
const callId = "qa_source_listing";

function hasListing(call: ModelCall) {
  const body = JSON.parse(call.raw);
  return (body.input ?? []).some((item: { type?: string; call_id?: string; output?: unknown }) =>
    item.type === "function_call_output" && item.call_id === callId
      && typeof item.output === "string" && item.output.includes("Remote Execution Result (NodePod)")
      && item.output.includes("fs.list") && item.output.includes("project.ts"));
}

test("first workspace inspection returns bundled source to the tutor", async ({ page, authority }, info) => {
  await start(page);
  await page.goto("/chat?settings=models.checking");
  await page.getByLabel("Choose a judgement model").selectOption("off");
  await expect(page.getByText("Model reviews are off. Built-in checks remain available.")).toBeVisible();
  await page.goto("/chat");
  await reachComposer(page);

  // Observe the advertised tool without invoking it or manually starting the sandbox.
  await expect.poll(() => page.evaluate(() =>
    Boolean((window as Window & { webMCP?: { availableTools: Map<string, unknown> } })
      .webMCP?.availableTools?.has("keating.workspace_inspect"))), { timeout: 60000 }).toBe(true);
  authority.onModel(c => c.tools.includes("workspace_inspect") && c.lastUserText.endsWith(lesson), {
    toolCalls: [{ name: "workspace_inspect", arguments: { requests: [{ operation: "list", path: "src/core" }] }, callId }],
  }, 1);
  authority.onModel(hasListing, { text: answer }, 1);
  try {
    await send(page, lesson);
    await expect(replyBubbles(page).filter({ hasText: answer })).toHaveCount(1, { timeout: 45000 });
    await settled(page);
    const rounds = authority.modelCalls.filter(c => c.raw.includes(lesson) && (c.tools.includes("workspace_inspect") || hasListing(c)));
    expect(rounds).toHaveLength(2);
    expect(hasListing(rounds[1])).toBe(true);
  } finally {
    await info.attach("workspace-calls.json", { contentType: "application/json", body: JSON.stringify(
      authority.modelCalls.map(c => ({ tools: c.tools, hasListing: hasListing(c) }))) });
  }
});
