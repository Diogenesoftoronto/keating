/**
 * Builds the contract's host program (contract/host) into dist/host, with every
 * file it loads. A shell needs this folder, a Node binary and dist/nitro.
 *
 * Run with Bun, after the P2P package has been built:
 *   bun scripts/stage-host.mjs [destination]
 */
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildNeedleRuntime } from "./build-needle-runtime.mjs";
import { pruneNativePrebuilds } from "./prune-native-prebuilds.mjs";
import { stageOnnxRuntime } from "./stage-onnx-runtime.mjs";
import { stageProductionDependencies } from "./stage-production-dependencies.mjs";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const p2pSource = resolve(desktopRoot, "../packages/p2p-core");

/** The host's own code. The native packages stay outside: they find their binaries relative to where they are installed. */
export async function bundleHost(destination) {
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  const result = await Bun.build({
    entrypoints: [resolve(desktopRoot, "contract/host/host.ts")],
    outdir: destination, target: "node", format: "esm", splitting: true,
    naming: { entry: "host.js", chunk: "[name]-[hash].js" },
    external: ["@keating/p2p-core", "onnxruntime-node"],
  });
  if (!result.success) throw new AggregateError(result.logs, "The desktop host could not be bundled.");
  await buildNeedleRuntime(join(destination, "needle-node-runtime.js"));
}

export async function stageHost({ destination = join(desktopRoot, "dist/host"), platform = process.platform, arch = process.arch } = {}) {
  await bundleHost(destination);
  const { version, license } = JSON.parse(await readFile(join(desktopRoot, "package.json"), "utf8"));
  await writeFile(join(destination, "package.json"), `${JSON.stringify({ name: "@keating/desktop-host", version, license, private: true, type: "module", main: "host.js" }, null, 2)}\n`);

  const stagedP2P = join(destination, "node_modules/@keating/p2p-core");
  await cp(join(p2pSource, "dist"), join(stagedP2P, "dist"), { recursive: true, dereference: true });
  await cp(join(p2pSource, "package.json"), join(stagedP2P, "package.json"), { dereference: true });
  await stageProductionDependencies({ packageDirectory: p2pSource, appDirectory: destination });
  await stageOnnxRuntime({ appDirectory: destination, platform, arch });
  await cp(resolve(desktopRoot, "../node_modules/@huggingface/tokenizers/LICENSE"), join(destination, "JULIA-TOKENIZER-LICENSE.txt"));
  await pruneNativePrebuilds({ directories: [join(destination, "node_modules")], platform, arch });
  return destination;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const destination = process.argv[2];
  console.log(`Staged desktop host: ${await stageHost(destination ? { destination: resolve(destination) } : {})}`);
}
