/**
 * Writes what Keating's sounds are made of into `desktop/contract/sounds.json`:
 *
 *   bun desktop/scripts/record-sounds.ts
 *
 * With `--heard` and the path of Playwright (and `CHROMIUM`, when that has no browser of its own) it also plays every cue in Chromium and writes down how loud it is and when it
 * begins, into `desktop/contract/sounds-heard.json`. A player in another language is held to that.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { soundsPath, writeSounds } from "../test/support/sounds.ts";

writeFileSync(soundsPath, writeSounds());
console.log(`wrote ${soundsPath}`);

const at = process.argv.indexOf("--heard");
if (at > 0) {
  const web = resolve(import.meta.dir, "../../web");
  const built = await Bun.build({ entrypoints: [`${web}/src/test/fixtures/sound-cues.ts`], target: "browser", define: { "process.env.NODE_ENV": '"production"' } });
  if (!built.success) throw new AggregateError(built.logs, "The sounds could not be bundled.");
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname.startsWith("/sounds/")) return new Response(Bun.file(`${web}/public${pathname}`));
      if (pathname === "/fixture.js") return new Response(built.outputs[0], { headers: { "Content-Type": "text/javascript" } });
      return new Response('<!doctype html><script type="module" src="/fixture.js"></script>', { headers: { "Content-Type": "text/html" } });
    },
  });
  const { chromium } = await import(resolve(process.argv[at + 1]!));
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  try {
    const page = await browser.newPage();
    await page.goto(server.url.href);
    await page.waitForFunction("window.sound");
    const heard: { id: string; take: number; loudness: number; peak: number; begins: number }[] = await page.evaluate("window.sound.measureCues()");
    const round = (value: number) => Math.round(value * 100) / 100;
    const lines = heard.sort((a, b) => a.id.localeCompare(b.id) || a.take - b.take)
      .map(({ id, take, loudness, peak, begins }) => `  ${JSON.stringify({ id, take, loudness: round(loudness), peak: round(peak), begins })}`);
    const path = soundsPath.replace(".json", "-heard.json");
    writeFileSync(path, `[\n${lines.join(",\n")}\n]\n`);
    console.log(`wrote ${path}`);
  } finally {
    await browser.close();
    await server.stop(true);
  }
}
