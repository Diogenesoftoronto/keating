/**
 * Builds the program that reads codebases for a desktop app (contract/reader)
 * into one file, dist/reader/reader.js. An app needs this file and a Node binary.
 *
 * Run with Bun:
 *   bun scripts/build-reader.mjs [destination folder]
 */
import { mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The rules of the web app keep repositories in the browser's database. Here a folder takes its place. */
const shelfForStore = {
  name: "shelf",
  setup(build) {
    build.onResolve({ filter: /(?:^|\/)store$/ }, ({ importer }) =>
      /[\\/]web[\\/]src[\\/]keating[\\/]codebase[\\/][^\\/]+$/.test(importer) ? { path: join(desktopRoot, "contract/reader/shelf.ts") } : undefined);
  },
};

export async function bundleReader(destination = join(desktopRoot, "dist/reader")) {
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  const result = await Bun.build({
    entrypoints: [join(desktopRoot, "contract/reader/reader.ts")],
    outdir: destination, target: "node", format: "esm", naming: "[name].js", plugins: [shelfForStore],
  });
  if (!result.success) throw new AggregateError(result.logs, "The reader of codebases could not be bundled.");
  return destination;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`Built the reader: ${await bundleReader(process.argv[2] ? resolve(process.argv[2]) : undefined)}`);
}
