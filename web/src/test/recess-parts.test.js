import { expect, mock, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { paintPickup, parts } from "../components/recess/engine/parts.js";

const image = { complete: true, naturalWidth: 512, naturalHeight: 512 };
test("paint is optional and a broken or incomplete atlas never reaches drawImage", () => {
  for (const atlas of [undefined, { ...image, complete: false }, { ...image, naturalWidth: 0 }, { ...image, naturalHeight: 300 }]) {
    const G = { o: { parts: atlas } };
    expect(parts(G)).toBeNull();
    expect(paintPickup({}, G, { k: "s" })).toBe(false);
  }
});

test("five different silhouettes stay still in calm mode", () => {
  const G = { o: { parts: image }, pal: { deep: "green" }, T: 1, calm: true };
  const c = { beginPath() {}, stroke() {}, arc: mock(), drawImage: mock(), rotate: mock() };
  for (const k of "scewh") expect(paintPickup(c, G, { k, x: 11 })).toBe(true);
  const drawings = c.drawImage.mock.calls;
  expect(new Set(drawings.map(([, x, y]) => [x >> 7, y >> 7].join())).size).toBe(5);
  expect(c.rotate.mock.calls.every(([angle]) => angle === 0)).toBe(true);
  const first = c.arc.mock.calls[0];
  G.T += 1;
  paintPickup(c, G, { k: "e", x: 11 });
  expect(c.arc.mock.calls[8]).toEqual(first);
});

test("every new painting has a source and the game art fits the download budget", async () => {
  const directory = new URL("../../public/games/recess/", import.meta.url);
  const { files } = await Bun.file(new URL("manifest.json", directory)).json();
  expect(Object.keys(files).sort()).toEqual(readdirSync(directory).filter(path => path.endsWith(".webp")).sort());
  let total = 0;
  for (const [name, entry] of Object.entries(files)) {
    expect(name).toMatch(/-\d+\.webp$/);
    for (const key of ["model", "date", "prompt", "processing", "licence"]) expect(entry[key]).toBeTruthy();
    const bytes = statSync(new URL(name, directory)).size;
    expect(bytes).toBe(entry.bytes);
    total += bytes;
  }
  expect(total).toBeLessThanOrEqual(700_000);
});
