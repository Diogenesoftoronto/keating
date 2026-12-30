#!/usr/bin/env bun
/** Restore the public subset of bucket media needed by GitHub runners without giving them bucket credentials. */
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { isApplicationPublicAsset } from "../web/scripts/web-build-target.js";
import { filmPath } from "../web/scripts/restore-staging-film.js";

const target = process.argv[2];
if (!["root", "app", "test"].includes(target ?? "")) throw new Error("Expected root, app or test");
const fixtures = new Set([
  "landing/walkthroughs/media/lesson-in-chat-preview.mp4",
  "landing/walkthroughs/media/lesson-in-chat-preview.webm",
]);
const prefix = "web/public/";
const { files } = await Bun.file("media.manifest.json").json() as {
  files: Record<string, { oid: string; size: number }>;
};
const paths = Object.keys(files).filter(path => {
  if (!path.startsWith(prefix)) return false;
  const name = path.slice(prefix.length);
  return (target !== "root" && isApplicationPublicAsset(name))
    || (target !== "app" && path === `web/${filmPath}`)
    || (target === "test" && fixtures.has(name));
});

for (const path of paths) {
  const { oid, size } = files[path]!;
  const name = path.slice(prefix.length);
  if (!/^[a-zA-Z0-9_./-]+$/.test(name) || name.split("/").some(part => !part || part === "..")) {
    throw new Error(`Invalid public media path: ${path}`);
  }
  const matches = (bytes: Uint8Array) => bytes.length === size
    && createHash("sha1").update(`blob ${size}\0`).update(bytes).digest("hex") === oid;
  const file = Bun.file(path);
  if (await file.exists()) {
    if (matches(await file.bytes())) continue;
    throw new Error(`Local media differs from the manifest: ${path}`);
  }
  const url = `https://keating.help/${name}`;
  const download = Bun.spawn(["curl", "--fail", "--silent", "--show-error", "--retry", "3", "--max-time", "120", url],
    { stdout: "pipe", stderr: "inherit" });
  const bytes = await new Response(download.stdout).bytes();
  if (await download.exited || !matches(bytes)) throw new Error(`Missing or changed public media: ${path}`);
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, bytes);
}
console.log(`Verified ${paths.length} public media files for ${target}.`);
