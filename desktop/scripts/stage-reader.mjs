/**
 * Builds the program that reads papers (contract/reader) into dist/reader, with
 * the files of the web app that it hands out. A shell needs this folder and a
 * Node binary.
 *
 *   bun scripts/stage-reader.mjs [destination]
 */
import { cp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const webPublic = resolve(desktopRoot, "../web/public");

export async function stageReader(destination = join(desktopRoot, "dist/reader")) {
  // Made beside its place first, so that nobody starts half of it.
  const making = `${destination}.${process.pid}`;
  await rm(making, { recursive: true, force: true });
  await mkdir(join(making, "public"), { recursive: true });
  const result = await Bun.build({
    entrypoints: [resolve(desktopRoot, "contract/reader/reader.ts")],
    outdir: making, target: "node", format: "esm", splitting: true, minify: { whitespace: true, syntax: true },
    naming: { entry: "reader.js", chunk: "[name]-[hash].js" },
  });
  if (!result.success) throw new AggregateError(result.logs, "The desktop reader could not be bundled.");
  await writeFile(join(making, "package.json"), `${JSON.stringify({ name: "@keating/desktop-reader", private: true, type: "module", main: "reader.js" }, null, 2)}\n`);
  await cp(join(webPublic, "papers"), join(making, "public/papers"), { recursive: true });
  await cp(join(webPublic, "keating-metaharness.pdf"), join(making, "public/keating-metaharness.pdf"));
  await rm(destination, { recursive: true, force: true });
  await rename(making, destination);
  return destination;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const destination = process.argv[2];
  console.log(`Staged desktop reader: ${await stageReader(destination ? resolve(destination) : undefined)}`);
}
