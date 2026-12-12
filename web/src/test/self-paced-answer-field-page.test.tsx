import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

// The real self-paced course page in Chromium, with its real IndexedDB store and answer drafts.
// Only the model is replaced: marking waits until the test lets it succeed or fail.
// The case under test: the learner submits, closes the activity during "Marking…", reopens it and
// types more. When the first submit settles, the closed copy must not empty the newer text.

// The browser dependency lives with the existing repository browser harness.
const spike = "spikes/flue-host/package.json";
const localSpike = resolve(import.meta.dir, "../../..", spike);
const packagePath = existsSync(resolve(localSpike, "../node_modules/playwright")) ? localSpike
  : resolve(execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim(), "..", spike);
const { chromium } = createRequire(packagePath)("playwright");
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let page: Awaited<ReturnType<typeof browser.newPage>>;
const fixture = "http://self-paced.local/";
const DRAFT = "keating:self-paced-answer:c1:q1";
const SUBMITTED = "weights 0.5 and 0.5";
const NEWER = "weights 0.5 and 0.5, because the keys match";

beforeAll(async () => {
  const entry = resolve(import.meta.dir, "self-paced-page-fixture.tsx");
  const agent = resolve(import.meta.dir, "../keating/self-paced/agent.ts");
  const built = await Bun.build({
    entrypoints: [entry], target: "browser",
    files: { [entry]: `
      import { createRoot } from "react-dom/client";
      import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
      import { SelfPacedCourse } from "../pages/SelfPaced";
      import { createCourse, validateCourseSource } from "../keating/self-paced/contract";
      import { recordRead } from "../keating/self-paced/controller";
      import { selfPacedStore } from "../keating/self-paced/store";
      const plan = {
        title: "Scaled dot-product attention", promise: "Implement attention and explain why it is scaled.", prerequisites: [],
        activities: [
          { id: "idea", title: "The idea of attention", kind: "learn", purpose: "Explain query, key and value.", source: { label: "Section 3.2" }, dependsOn: [] },
          { id: "practice", title: "Compute a small example", kind: "practice", purpose: "Compute attention weights by hand.", source: { label: "Section 3.2.1" }, dependsOn: ["idea"] },
          { id: "apply", title: "Attention over a new sequence", kind: "transfer", purpose: "Apply attention to an unseen case.", source: { label: "Section 3.2.1" }, dependsOn: ["practice"] },
        ],
      };
      const store = selfPacedStore();
      if (!(await store.getCourse("c1"))) {
        const source = validateCourseSource({ kind: "paper", title: "Attention Is All You Need", excerpt: "We propose the Transformer." });
        const now = Date.now();
        await store.putCourse(createCourse(plan, source, { id: "c1", now, by: "agent", status: "active" }));
        for (const activityId of ["idea", "practice"]) await store.putMaterial({
          id: "c1:" + activityId, courseId: "c1", activityId, fingerprint: "f", preparedAt: now, model: "test-model", tokens: 100, groundedIn: "excerpt",
          explanation: "An explanation.", questions: [{ id: "q1", prompt: "Why scale?", rubric: "Mentions large dot products.", hint: "Think about softmax." }],
        });
        await recordRead(store, "c1", "idea", now);
      }
      const root = createRootRoute();
      const course = createRoute({ getParentRoute: () => root, path: "/learn/$courseId", component: SelfPacedCourse });
      const router = createRouter({ routeTree: root.addChildren([course]), history: createMemoryHistory({ initialEntries: ["/learn/c1"] }) });
      createRoot(document.body.appendChild(document.createElement("div"))).render(<RouterProvider router={router} />);
    ` },
    plugins: [{
      name: "self-paced-model-double",
      setup(build) {
        // Marking reports "waiting" once the answer is saved, then settles when the test sends "settle-marking".
        build.onResolve({ filter: /^\.\.\/keating\/self-paced\/agent$/ }, args =>
          args.importer.endsWith("/pages/SelfPaced.tsx") ? { path: "agent", namespace: "self-paced-model-double" } : undefined);
        build.onLoad({ filter: /.*/, namespace: "self-paced-model-double" }, () => ({ loader: "js", contents: `
          export * from ${JSON.stringify(agent)};
          export function browserComplete() {
            return () => new Promise((resolve, reject) => {
              document.body.dataset.marking = "waiting";
              window.addEventListener("settle-marking", event => {
                const outcome = event.detail;
                if (outcome === "fail") reject(new Error("The marking model is unavailable."));
                else resolve({ text: JSON.stringify({ verdict: "met", feedback: "Feedback." }), tokens: 50, model: "test-model" });
                // A failed marking settles the submit within microtasks; this runs after them.
                setTimeout(() => { document.body.dataset.marking = outcome; });
              }, { once: true });
            });
          }
        ` }));
      },
    }],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!built.success) throw new Error(built.logs.map(String).join("\n"));
  const js = await built.outputs.find(output => output.path.endsWith(".js"))!.text();
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  page = await browser.newPage({ reducedMotion: "reduce" });
  page.on("pageerror", (error: Error) => console.log(`page error: ${error.message}`));
  await page.route("**/*", (route: { request(): { url(): string }; fulfill(options: object): Promise<void>; abort(): Promise<void> }) => {
    const url = route.request().url();
    if (url.endsWith("/fixture.js")) return route.fulfill({ contentType: "text/javascript", body: js });
    if (url !== fixture) return route.abort();
    return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body><script type="module" src="/fixture.js"></script>' });
  });
}, 60000);

beforeEach(async () => {
  await page.goto(fixture);
  await page.evaluate(async () => {
    sessionStorage.clear();
    await new Promise((done, failed) => { const request = indexedDB.deleteDatabase("keating-self-paced"); request.onsuccess = done; request.onerror = failed; request.onblocked = done; });
  });
});
afterAll(async () => { await browser?.close(); });

const answerField = () => page.getByRole("textbox", { name: "Your answer" });
/** The practice activity's Open / Review / Close button. */
const toggle = (name: "Open" | "Close") => page.locator("li.self-paced__activity", { has: page.locator("#activity-practice") })
  .getByRole("button", { name: name === "Close" ? /^Close\b/ : /^(Open|Review)\b/ });
const draft = () => page.evaluate((key: string) => sessionStorage.getItem(key), DRAFT);

/** Submits, closes the activity while it is marked, reopens it, types more, then lets marking settle. */
async function submitCloseReopenAndType(outcome: "fail" | "met") {
  await page.goto(fixture);
  console.log(JSON.stringify({ navigatorOnLine: await page.evaluate(() => navigator.onLine) }));
  await toggle("Open").click();
  await answerField().fill(SUBMITTED);
  await page.getByRole("button", { name: "Submit answer" }).click();
  await page.locator('body[data-marking="waiting"]').waitFor();
  await toggle("Close").click();
  await answerField().waitFor({ state: "detached" });
  await toggle("Open").click();
  expect(await answerField().inputValue()).toBe(SUBMITTED);
  await answerField().fill(NEWER);
  expect(await draft()).toBe(NEWER);
  await page.evaluate((detail: string) => window.dispatchEvent(new CustomEvent("settle-marking", { detail })), outcome);
  await page.locator(`body[data-marking="${outcome}"]`).waitFor();
  if (outcome === "met") await page.getByText("Correct", { exact: true }).waitFor();
  // Let the closed copy's submit finish what it does after the store writes.
  await page.evaluate(() => new Promise(done => setTimeout(done, 250)));
}

test("text typed after reopening stays when the closed copy's answer is saved but not marked", async () => {
  await submitCloseReopenAndType("fail");
  expect(await draft()).toBe(NEWER);
  expect(await answerField().inputValue()).toBe(NEWER);
  await toggle("Close").click();
  await toggle("Open").click();
  expect(await answerField().inputValue()).toBe(NEWER);
  await page.getByRole("button", { name: "Mark this answer" }).waitFor();
}, 30000);

test("text typed after reopening stays when the closed copy's answer is marked", async () => {
  await submitCloseReopenAndType("met");
  expect(await draft()).toBe(NEWER);
  await toggle("Close").click();
  await toggle("Open").click();
  expect(await answerField().inputValue()).toBe(NEWER);
}, 30000);

test("an answer marked in an activity that stayed open empties the field", async () => {
  await page.goto(fixture);
  await toggle("Open").click();
  await answerField().fill(SUBMITTED);
  await page.getByRole("button", { name: "Submit answer" }).click();
  await page.locator('body[data-marking="waiting"]').waitFor();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("settle-marking", { detail: "met" })));
  await page.getByText("Correct", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Submit answer" }).waitFor();
  expect(await answerField().inputValue()).toBe("");
  expect(await draft()).toBeNull();
}, 30000);
