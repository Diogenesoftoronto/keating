import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { isApplicationPublicAsset, OFFLINE_AFTER_ONE_VISIT, webBuildTarget } from "../../scripts/web-build-target";

describe("application build assets", () => {
  test("leaves superseded credit sheets out of the installed app", () => {
    for (const version of [1, 2]) {
      expect(isApplicationPublicAsset(`brand/keatingbot-insufficient-funds-v${version}.png`)).toBe(false);
    }
  });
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
  test("one visit keeps every picture and sound of the games, on the site and in the packaged app, and stays small", () => {
    const shipped = resolve(import.meta.dir, "../../public"), kept = OFFLINE_AFTER_ONE_VISIT.map((pattern) => new Glob(pattern));
    const games = [...new Glob("games/**/*.webp").scanSync(shipped), ...new Glob("sounds/**/*.mp3").scanSync(shipped)];
    expect(games.length).toBeGreaterThan(150);
    expect(games.filter((path) => !isApplicationPublicAsset(path) || !kept.some((glob) => glob.match(path)))).toEqual([]);
    expect(games.reduce((bytes, path) => bytes + Bun.file(resolve(shipped, path)).size, 0)).toBeLessThan(8_000_000);
    expect(kept.some((glob) => glob.match("landing/games/recess-dark.mp4") || glob.match("tutorial/chat.webp"))).toBe(false);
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
