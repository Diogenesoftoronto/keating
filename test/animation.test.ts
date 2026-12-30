import { afterEach, beforeEach, test, expect } from "bun:test";
import * as fc from "fast-check";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { animationSceneSource, buildAnimationManifest, writeLessonAnimation } from "../src/core/animation.js";
import { artifactThemeTokens } from "../src/core/artifact-theme.js";
import { lessonPlanToMermaid } from "../src/core/map.js";
import { DEFAULT_POLICY, clampPolicy } from "../src/core/policy.js";
import { arbPolicy, CANONICAL_TOPICS, suppressConsoleError } from "./helpers.js";
import { standInPi } from "./stand-in-pi.js";

// ─── Mermaid diagram properties (pure, no I/O) ─────────────────────────────

test("ALWAYS: mermaid output contains required subgraphs for any policy+topic", () => {
  fc.assert(fc.property(
    arbPolicy,
    fc.constantFrom(...CANONICAL_TOPICS),
    (policy, topic) => {
      const p = clampPolicy(policy);
      const mermaid = lessonPlanToMermaid(topic, p);
      expect(mermaid.startsWith("graph TD")).toBe(true);
      expect(mermaid.includes('subgraph pedagogy["Teaching Loop"]')).toBe(true);
      expect(mermaid.includes('subgraph meaning["Meaning Map"]')).toBe(true);
      expect(mermaid.includes('subgraph friction["Misconceptions And Practice"]')).toBe(true);
      expect(mermaid.includes('subgraph transfer["Transfer Hooks"]')).toBe(true);
    }
  ));
});

// ─── Animation manifest properties ─────────────────────────────────────────

test("ALWAYS: animation manifest has sufficient rationale and 4 focus moments", () => {
  fc.assert(fc.property(
    arbPolicy,
    fc.constantFrom(...CANONICAL_TOPICS),
    (policy, topic) => {
      const p = clampPolicy(policy);
      const manifest = buildAnimationManifest(topic, p);
      expect(manifest.rationale.length).toBeGreaterThanOrEqual(4);
      expect(manifest.focusMoments.length).toBe(4);
    }
  ));
});

test("ALWAYS: animation scene kind is never empty", () => {
  fc.assert(fc.property(
    arbPolicy,
    fc.constantFrom(...CANONICAL_TOPICS),
    (policy, topic) => {
      const p = clampPolicy(policy);
      const manifest = buildAnimationManifest(topic, p);
      expect(manifest.sceneKind.length).toBeGreaterThan(0);
    }
  ));
});

test("ALWAYS: animation manifest slug is non-empty and valid", () => {
  fc.assert(fc.property(
    arbPolicy,
    fc.constantFrom(...CANONICAL_TOPICS),
    (policy, topic) => {
      const p = clampPolicy(policy);
      const manifest = buildAnimationManifest(topic, p);
      expect(manifest.slug.length).toBeGreaterThan(0);
      expect(manifest.domain.length).toBeGreaterThan(0);
    }
  ));
});

// ─── Canonical topic → scene-kind mapping (deterministic) ───────────────────

test("ALWAYS: canonical topics select distinct animation grammars", () => {
  expect(buildAnimationManifest("derivative", DEFAULT_POLICY).sceneKind).toBe("function-graph");
  expect(buildAnimationManifest("entropy", DEFAULT_POLICY).sceneKind).toBe("distribution-bars");
  expect(buildAnimationManifest("bayes-rule", DEFAULT_POLICY).sceneKind).toBe("belief-update");
  expect(buildAnimationManifest("stoicism", DEFAULT_POLICY).sceneKind).toBe("concept-card");
});

test("ALWAYS: animation manifest is deterministic for same inputs", () => {
  fc.assert(fc.property(
    arbPolicy,
    fc.constantFrom(...CANONICAL_TOPICS),
    (policy, topic) => {
      const p = clampPolicy(policy);
      const m1 = buildAnimationManifest(topic, p);
      const m2 = buildAnimationManifest(topic, p);
      expect(m1).toEqual(m2);
    }
  ));
});

// ─── Scene source generation (involves I/O) ─────────────────────────────────

const AUTHORED = "<!doctype html><html><body><h1>One secant becomes a tangent</h1></body></html>";
let workdir: string;
beforeEach(async () => { workdir = await mkdtemp(join(tmpdir(), "keating-animation-")); });
afterEach(async () => { await rm(workdir, { recursive: true, force: true }); });

test("the scene a model wrote is the scene that is saved", async () => {
  const pi = await standInPi(workdir, [{ to: "expert Hyperframes animation developer", say: "```html\n" + AUTHORED + "\n```" }]);
  try {
    const artifact = await writeLessonAnimation(workdir, "derivative", DEFAULT_POLICY);
    expect((await readFile(artifact.scenePath, "utf8")).trim()).toBe(AUTHORED);
    const prompts = await pi.prompts();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('explaining the academic topic: "Derivative"');
  } finally { pi.restore(); }
}, 30_000);

test("without an answer from a model the scene keeps its expected boilerplate", async () => {
  const pi = await standInPi(workdir, []);
  try {
    await suppressConsoleError(async () => {
      const scene = await animationSceneSource(workdir, "derivative", DEFAULT_POLICY);
      expect(scene.includes("<!doctype html>")).toBe(true);
      expect(scene.includes("gsap")).toBe(true);
      expect(scene.includes("#0c1510")).toBe(true);
    });
  } finally { pi.restore(); }
}, 30_000);

test("animation player generation hooks in the shared artifact theme before local CSS", async () => {
  const pi = await standInPi(workdir, [{ to: "expert Hyperframes animation developer", say: AUTHORED }]);
  try {
    const artifact = await writeLessonAnimation(workdir, "derivative", DEFAULT_POLICY);
    const html = await readFile(artifact.playerPath, "utf8");
    const themeCss = await readFile(join(artifact.topicDir, "keating-artifact-theme.css"), "utf8");

    expect(html.includes('rel="stylesheet" href="./keating-artifact-theme.css"')).toBe(true);
    expect(html.indexOf("keating-artifact-theme.css")).toBeLessThan(html.indexOf("<style>"));
    expect(html.includes('class="keating-artifact keating-artifact-shell"')).toBe(true);
    expect(html.includes('data-action="toggle"')).toBe(true);
    expect(html.includes('data-action="replay"')).toBe(true);
    expect(html.includes('data-action="loop" aria-pressed="true"')).toBe(true);
    expect(artifact.scenePath.endsWith("scene.html")).toBe(true);
    expect(html.includes('data-keating-artifact-theme=')).toBe(true);
    expect(themeCss.includes(".keating-artifact-shell")).toBe(true);
    // A development checkout copies Panda's `--colors-accent` output, while a
    // clean package/CI checkout intentionally falls back to the standalone
    // `--accent` theme. Both must carry the same canonical colour token.
    expect(themeCss.includes(artifactThemeTokens.accent)).toBe(true);
  } finally { pi.restore(); }
}, 30_000);
