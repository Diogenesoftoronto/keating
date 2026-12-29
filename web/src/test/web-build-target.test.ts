import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { isApplicationPublicAsset, webBuildTarget } from "../../scripts/web-build-target";

describe("application build assets", () => {
  test("includes the scoped learning-profile OAuth client metadata", () => {
    expect(isApplicationPublicAsset("learning-profile-client-metadata.json")).toBe(true);
    expect(isApplicationPublicAsset("private-client-metadata.json")).toBe(false);
  });
  test("keeps assets required by chat, activities, status and local runtimes", () => {
    for (const path of ["brand/logo-lockup-compact.avif", "brand/mascot-full.avif", "brand/stop-motion-v1/keatingbot-body-thinking.avif", "brand/bot-status-v1/loading.avif", "brand/keatingbot-insufficient-funds-v3.png", "textures/recall-felt-v1.webp", "sounds/mallet.mp3", "vendor/strudel-web-1.3.0/index.js", "needle-wasm/needle.wasm", "models/keating-bot/manifest.json", "models/keating-bot/keating-bot.glb", "models/keating-bot/meshy-trial.manifest.json", "pwa-192x192.png", "favicon.svg", "sw-update-reload.js", "papers/index.json", "papers/karpicke-2016/outline.json", "papers/karpicke-2016/questions.json"]) {
      expect(isApplicationPublicAsset(path)).toBe(true);
    }
  });
  test("keeps every document of a ready repository and every picture of a game", async () => {
    const shipped = resolve(import.meta.dir, "../../public");
    const needed = [...new Glob("codebases/**/*.json").scanSync(shipped), ...new Glob("games/**/*.webp").scanSync(shipped)];
    expect(needed.length).toBeGreaterThan(200);
    expect(needed.filter((path) => !isApplicationPublicAsset(path))).toEqual([]);
  });
  test("excludes video, reports, tutorials, downloads and source artwork", () => {
    for (const path of ["tapes/launch.mp4", "posters/launch.jpg", "reports/evaluation.json", "tutorial/chat.webp", "downloads/installer.deb", "landing/hero.png", "brand/masters/source.png", "brand/mascot-full.png", "keating-metaharness.pdf", "papers/karpicke-2016/paper.pdf", "papers/karpicke-2016/notes.json", "sitemap.xml", "models/keating-bot/source.glb", "games/recess/manifest.json", "codebases/notes.md"]) {
      expect(isApplicationPublicAsset(path)).toBe(false);
    }
  });
  test("rejects accidental unsupported build targets", () => {
    const previous = process.env.KEATING_WEB_BUILD_TARGET;
    try {
      process.env.KEATING_WEB_BUILD_TARGET = "invalid";
      expect(webBuildTarget).toThrow("Unknown KEATING_WEB_BUILD_TARGET");
      process.env.KEATING_WEB_BUILD_TARGET = "app";
      expect(webBuildTarget()).toBe("app");
      delete process.env.KEATING_WEB_BUILD_TARGET;
      expect(webBuildTarget()).toBe("site");
    } finally {
      if (previous === undefined) delete process.env.KEATING_WEB_BUILD_TARGET;
      else process.env.KEATING_WEB_BUILD_TARGET = previous;
    }
  });
});
