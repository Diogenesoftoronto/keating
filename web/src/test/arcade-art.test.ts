import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

test.each(["arcade", "trace", "misprint", "bookmoth"])("%s art matches its recipe and download budget", game => {
  const folder = resolve(import.meta.dir, "../../public/games", game);
  const manifest = JSON.parse(readFileSync(resolve(folder, "manifest.json"), "utf8"));
  const names = Object.keys(manifest.files).sort();
  expect(readdirSync(folder).sort()).toEqual(["manifest.json", ...names].sort());
  const recipes = Object.values<{ prompt: string; crops: [string, ...number[]][] }>(manifest.sources);
  expect(recipes.flatMap(recipe => recipe.crops.map(([name]) => name + ".webp")).sort()).toEqual(names);
  for (const { prompt } of recipes) expect(prompt.length).toBeGreaterThan(30);
  let bytes = 0;
  for (const name of names) {
    expect(name).toMatch(/-\d+\.webp$/);
    const data = readFileSync(resolve(folder, name));
    expect(data.toString("ascii", 8, 12)).toBe("WEBP");
    expect(manifest.files[name]).toEqual({ bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") });
    bytes += data.length;
  }
  expect(bytes).toBeLessThanOrEqual(game === "arcade" ? 150_000 : 700_000);
});
