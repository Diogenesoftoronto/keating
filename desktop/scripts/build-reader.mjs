/**
 * Builds the program that reads codebases and papers for a desktop app
 * (contract/reader) into dist/reader. It starts with reader.js. What only papers
 * need is in files of its own, which are not read before a paper is opened, and
 * public/ holds the papers of the web app. An app needs this folder and a Node
 * binary.
 *
 * Run with Bun:
 *   bun scripts/build-reader.mjs [destination folder]
 */
import { cp, mkdir, rename, rm, writeFile } from "node:fs/promises";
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
  // Made beside its place first, so that nobody starts half of it.
  const making = `${destination}.${process.pid}`;
  await rm(making, { recursive: true, force: true });
  await mkdir(join(making, "public"), { recursive: true });
  const result = await Bun.build({
    entrypoints: ["reader", "diff"].map(name => join(desktopRoot, `contract/reader/${name}.ts`)),
    outdir: making, target: "node", format: "esm", splitting: true, naming: { entry: "[name].js", chunk: "[name]-[hash].js" }, plugins: [shelfForStore],
  });
  if (!result.success) throw new AggregateError(result.logs, "The desktop reader could not be bundled.");
  await writeFile(join(making, "package.json"), `${JSON.stringify({ private: true, type: "module" })}\n`);
  const web = join(desktopRoot, "../web/public");
  await cp(join(web, "papers"), join(making, "public/papers"), { recursive: true });
  await cp(join(web, "keating-metaharness.pdf"), join(making, "public/keating-metaharness.pdf"));
  await rm(destination, { recursive: true, force: true });
  await rename(making, destination);
  return destination;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`Built the reader: ${await bundleReader(process.argv[2] ? resolve(process.argv[2]) : undefined)}`);
}
