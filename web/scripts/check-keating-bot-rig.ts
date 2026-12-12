#!/usr/bin/env bun
// Check a rigged Keating Bot against what the live stage needs.
//
// Usage: bun web/scripts/check-keating-bot-rig.ts [path/to/manifest.json]
//        (default: web/public/models/keating-bot/manifest.json)
//
// Exits 0 when the stage will use the model, 1 when it would fall back to the stop-motion bot.
// The contract is written up in docs/live-stage/keating-bot-rig.md.
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

import { parseRigManifest, rigManifestIsPlaceholder } from "../src/keating/live-character";
import { checkRig, describeRigReport } from "../src/keating/live-rig-check";

const fallback = join(dirname(fileURLToPath(import.meta.url)), "../public/models/keating-bot/manifest.json");
const manifestPath = resolve(process.argv[2] ?? fallback);

let manifest: unknown;
try {
	manifest = JSON.parse(await readFile(manifestPath, "utf8"));
} catch (error) {
	console.error(`Could not read ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
}

if (rigManifestIsPlaceholder(manifest)) {
	console.error(`${manifestPath}\n\nNo model is installed: this is the placeholder. The stage shows the stop-motion bot.\nReplace it with the model's manifest (docs/live-stage/keating-bot-rig.md) and run this again.`);
	process.exit(1);
}

const parsed = parseRigManifest(manifest);
let model = new Uint8Array();
if ("manifest" in parsed) {
	const modelPath = join(dirname(manifestPath), parsed.manifest.model);
	try {
		model = new Uint8Array(await readFile(modelPath));
	} catch {
		console.error(`The manifest names ${parsed.manifest.model}, but ${modelPath} could not be read.`);
		process.exit(1);
	}
}

// The stage reads meshopt-compressed models, so the check unpacks them the same way.
await MeshoptDecoder.ready;
const report = checkRig(manifest, model, { meshopt: (target, count, size, source, mode, filter) => MeshoptDecoder.decodeGltfBuffer(target, count, size, source, mode, filter) });
console.log(`${manifestPath}\n`);
console.log(describeRigReport(report));
process.exit(report.ok ? 0 : 1);
