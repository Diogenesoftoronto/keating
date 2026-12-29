import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import manifest from "../components/recess/art-manifest.json";

test("the public cast matches the flight atlas and excludes the pilot's workshop sheets", () => {
  const names = [
    manifest.fx.src, ...Object.values(manifest.rivals),
    ...Object.values(manifest.toys).map(toy => toy.src),
    ...Object.values(manifest.poses).flatMap(poses => Object.values(poses)),
  ];
  const directory = new URL("../../public/games/recess/cast-1/", import.meta.url);
  expect(readdirSync(directory).sort()).toEqual([...new Set(names)].sort());
  expect(names).not.toContain(manifest.sit);
  expect(names).not.toContain(manifest.sheet);
});
