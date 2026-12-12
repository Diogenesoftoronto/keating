import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

import { LIVE_CHARACTER_STATES, parseRigManifest, rigManifestIsPlaceholder } from "../keating/live-character";
import { RIG_BLENDED_SKIN_LIMIT, RIG_BUDGET, checkRig, describeRigReport } from "../keating/live-rig-check";

const folder = join(import.meta.dir, "../../public/models/keating-bot");
const manifest = JSON.parse(readFileSync(join(folder, "blockout.manifest.json"), "utf8")) as {
	model: string; clips: Record<string, string>; nodes: Record<string, string>;
};
const blockout = new Uint8Array(readFileSync(join(folder, manifest.model)));

interface Chunks { json: any; bin: Uint8Array }

function open(glb: Uint8Array): Chunks {
	const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
	const jsonLength = view.getUint32(12, true);
	const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
	const binStart = 20 + jsonLength;
	return { json, bin: glb.slice(binStart + 8, binStart + 8 + view.getUint32(binStart, true)) };
}

function close({ json, bin }: Chunks): Uint8Array {
	let text = new TextEncoder().encode(JSON.stringify(json));
	const padded = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
	padded.set(text);
	text = padded;
	const out = new Uint8Array(12 + 8 + text.length + 8 + bin.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x46546c67, true);
	view.setUint32(4, 2, true);
	view.setUint32(8, out.length, true);
	view.setUint32(12, text.length, true);
	view.setUint32(16, 0x4e4f534a, true);
	out.set(text, 20);
	view.setUint32(20 + text.length, bin.length, true);
	view.setUint32(24 + text.length, 0x004e4942, true);
	out.set(bin, 28 + text.length);
	return out;
}

/** The stand-in rig with one thing changed. */
function changed(change: (chunks: Chunks) => void): Uint8Array {
	const chunks = open(blockout);
	change(chunks);
	return close(chunks);
}

/** The stand-in rig with one of its parts hung on a skin, every vertex of it pulled by four joints in the shares given. */
function skinned(shares: [number, number, number, number]): Uint8Array {
	return changed((chunks) => {
		const { json } = chunks;
		const at = json.nodes.findIndex((node: { mesh?: number; name?: string }) => node.mesh !== undefined && node.name !== "FaceScreen");
		const primitive = json.meshes[json.nodes[at].mesh].primitives[0];
		const count = json.accessors[primitive.attributes.POSITION].count as number;
		const weights = new Float32Array(count * 4);
		for (let item = 0; item < count; item += 1) weights.set(shares, item * 4);
		const start = Math.ceil(chunks.bin.length / 4) * 4;
		const bin = new Uint8Array(start + weights.byteLength + count * 4);
		bin.set(chunks.bin);
		bin.set(new Uint8Array(weights.buffer), start);
		chunks.bin = bin;
		json.buffers[0].byteLength = bin.length;
		json.bufferViews.push({ buffer: 0, byteOffset: start, byteLength: weights.byteLength }, { buffer: 0, byteOffset: start + weights.byteLength, byteLength: count * 4 });
		json.accessors.push(
			{ bufferView: json.bufferViews.length - 2, componentType: 5126, count, type: "VEC4" },
			{ bufferView: json.bufferViews.length - 1, componentType: 5121, count, type: "VEC4" },
		);
		primitive.attributes.WEIGHTS_0 = json.accessors.length - 2;
		primitive.attributes.JOINTS_0 = json.accessors.length - 1;
		json.skins = [{ joints: [at] }];
		json.nodes[at].skin = 0;
	});
}

const nodeNamed = (json: any, name: string) => json.nodes.findIndex((node: { name?: string }) => node.name === name);

/** Rewrite one coordinate of the face screen's texture coordinates in place. */
function rewriteFaceUv(chunks: Chunks, part: 0 | 1, rewrite: (value: number) => number): void {
	const { json, bin } = chunks;
	const mesh = json.meshes[json.nodes[nodeNamed(json, "FaceScreen")].mesh];
	const accessor = json.accessors[mesh.primitives[0].attributes.TEXCOORD_0];
	const view = json.bufferViews[accessor.bufferView];
	const data = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
	const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
	const stride = view.byteStride ?? 8;
	for (let item = 0; item < accessor.count; item += 1) {
		const at = start + item * stride + part * 4;
		data.setFloat32(at, rewrite(data.getFloat32(at, true)), true);
	}
}

describe("the stand-in rig that ships with the app", () => {
	const report = checkRig(manifest, blockout);

	test("meets the contract it demonstrates, with nothing to fix", () => {
		expect(report.errors).toEqual([]);
		expect(report.warnings).toEqual([]);
		expect(report.ok).toBe(true);
	});

	test("is inside the budget a delivered model is held to", () => {
		expect(report.stats.bytes).toBeLessThan(RIG_BUDGET.bytes);
		expect(report.stats.triangles).toBeLessThan(RIG_BUDGET.triangles);
		expect(report.stats.drawCalls).toBeLessThanOrEqual(RIG_BUDGET.drawCalls);
		expect(report.stats.textures).toBe(0);
		expect(report.stats.height).toBeGreaterThan(0.2);
	});

	test("has a clip of its own for every state", () => {
		expect(report.clips.map((clip) => clip.state)).toEqual([...LIVE_CHARACTER_STATES]);
		for (const clip of report.clips) {
			expect(clip.from).toBe(clip.state);
			expect(clip.seconds).toBeGreaterThan(0);
		}
	});

	test("survives being taken apart and put back together by this test", () => {
		expect(checkRig(manifest, changed(() => {}))).toEqual(report);
	});
});

describe("the model's place in the app", () => {
	const installed = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8")) as unknown;

	test("holds either the placeholder or a model the stage will use", () => {
		if (rigManifestIsPlaceholder(installed)) return;
		const parsed = parseRigManifest(installed);
		if ("error" in parsed) throw new Error(parsed.error);
		const report = checkRig(installed, new Uint8Array(readFileSync(join(folder, parsed.manifest.model))));
		expect(report.errors).toEqual([]);
	});
});

describe("the generated trial model: skinned, packed and meshopt-compressed", () => {
	const trialManifest = JSON.parse(readFileSync(join(folder, "meshy-trial.manifest.json"), "utf8")) as { model: string };
	const trial = new Uint8Array(readFileSync(join(folder, trialManifest.model)));

	test("is one the stage will use, measured through its compression and its skin", async () => {
		await MeshoptDecoder.ready;
		const report = checkRig(trialManifest, trial, {
			meshopt: (target, count, size, source, mode, filter) => MeshoptDecoder.decodeGltfBuffer(target, count, size, source, mode, filter),
		});
		expect(report.errors).toEqual([]);
		expect(report.ok).toBe(true);
		expect(report.stats.skins).toBe(1);
		expect(report.stats.bytes).toBeLessThan(RIG_BUDGET.bytes);
		// The rig is 1.7 m tall with its feet on the ground: read from packed integers, placed by the skin's joints.
		expect(report.stats.height).toBeGreaterThan(1.6);
		expect(report.stats.height).toBeLessThan(1.8);
		expect(report.warnings.filter((warning) => !/triangles; the budget/u.test(warning))).toEqual([]);
		// A robot: its shells each follow one joint, and only the dark joints between them are shared.
		expect(report.stats.blended).toBeGreaterThan(0);
		expect(report.stats.blended).toBeLessThan(RIG_BLENDED_SKIN_LIMIT);
		// The face it was given covers the screen the right way up, and its loops close.
		expect(report.clips.find((clip) => clip.state === "speaking")?.clip).toBe("Talk");
		expect(report.clips.find((clip) => clip.state === "presenting")?.from).toBe("speaking");
	});

	test("without a decoder it is still checked by name, and says what it could not measure", () => {
		const report = checkRig(trialManifest, trial);
		expect(report.ok).toBe(true);
		expect(report.stats.height).toBeNull();
		expect(report.stats.blended).toBeNull();
		expect(report.warnings.join("\n")).toMatch(/meshopt-compressed and this check was given no decoder/u);
		expect(report.warnings.join("\n")).not.toMatch(/below y = 0|above y = 0/u);
	});

	test("a clip it does not have is still caught without a decoder", () => {
		const report = checkRig({ ...trialManifest, clips: { idle: "Idle", speaking: "Sing" } }, trial);
		expect(report.ok).toBe(false);
		expect(report.errors.join("\n")).toMatch(/no animation named "Sing"/u);
	});
});

describe("what the check says about a model that would not work", () => {
	test("a manifest fault is reported before the model is read", () => {
		const report = checkRig({ ...manifest, clips: {} }, blockout);
		expect(report.ok).toBe(false);
		expect(report.errors[0]).toMatch(/^Manifest: .*clips\.idle/);
	});

	test("a file that is not a GLB", () => {
		expect(checkRig(manifest, new TextEncoder().encode("{\"asset\":{\"version\":\"2.0\"}} not binary")).errors[0]).toMatch(/not a binary glTF/);
		expect(checkRig(manifest, new Uint8Array(4)).errors[0]).toMatch(/too short/);
	});

	test("a joint named in the manifest that the model does not have", () => {
		const report = checkRig(manifest, changed(({ json }) => { json.nodes[nodeNamed(json, "Head")].name = "Skull"; }));
		expect(report.ok).toBe(false);
		expect(report.errors.join("\n")).toMatch(/no node named "Head"/);
	});

	test("a joint name the loader would change", () => {
		const report = checkRig({ ...manifest, nodes: { ...manifest.nodes, head: "Head Joint" } }, changed(({ json }) => { json.nodes[nodeNamed(json, "Head")].name = "Head Joint"; }));
		expect(report.errors.join("\n")).toMatch(/letters, digits, _ and - only/);
	});

	test("two nodes sharing a name the stage looks up", () => {
		const report = checkRig(manifest, changed(({ json }) => { json.nodes[nodeNamed(json, "Torso")].name = "Head"; }));
		expect(report.errors.join("\n")).toMatch(/2 nodes are named "Head"/);
	});

	test("a missing optional joint is a warning, not a failure", () => {
		const report = checkRig(manifest, changed(({ json }) => { json.nodes[nodeNamed(json, "Antenna")].name = "Aerial"; }));
		expect(report.ok).toBe(true);
		expect(report.warnings.join("\n")).toMatch(/no node named "Antenna"/);
	});

	test("a clip named in the manifest that the model does not have, listing the ones it does", () => {
		const report = checkRig(manifest, changed(({ json }) => { json.animations.find((animation: { name: string }) => animation.name === "Talk").name = "Speak"; }));
		expect(report.ok).toBe(false);
		expect(report.errors.join("\n")).toMatch(/no animation named "Talk".*Speak/);
	});

	test("a face screen that is not part of the head", () => {
		const report = checkRig(manifest, changed(({ json }) => {
			const screen = nodeNamed(json, "FaceScreen");
			const head = json.nodes[nodeNamed(json, "Head")];
			head.children = head.children.filter((child: number) => child !== screen);
			json.nodes[nodeNamed(json, "Torso")].children.push(screen);
		}));
		expect(report.errors.join("\n")).toMatch(/not a child of "Head"/);
	});

	test("a face screen with nothing to paint on", () => {
		const report = checkRig(manifest, changed(({ json }) => {
			delete json.meshes[json.nodes[nodeNamed(json, "FaceScreen")].mesh].primitives[0].attributes.TEXCOORD_0;
		}));
		expect(report.errors.join("\n")).toMatch(/no texture coordinates/);
	});

	test("a face that would be painted upside down or mirrored", () => {
		const upsideDown = checkRig(manifest, changed((chunks) => rewriteFaceUv(chunks, 1, (v) => 1 - v)));
		expect(upsideDown.errors.join("\n")).toMatch(/upside down/);
		const mirrored = checkRig(manifest, changed((chunks) => rewriteFaceUv(chunks, 0, (u) => 1 - u)));
		expect(mirrored.errors.join("\n")).toMatch(/mirrored/);
	});

	test("a face that only uses a corner of the screen", () => {
		const report = checkRig(manifest, changed((chunks) => rewriteFaceUv(chunks, 0, (u) => u * 0.5)));
		expect(report.ok).toBe(true);
		expect(report.warnings.join("\n")).toMatch(/should fill 0–1 both ways/);
	});

	test("compression the stage does not load", () => {
		const report = checkRig(manifest, changed(({ json }) => { json.extensionsRequired = ["KHR_draco_mesh_compression", "EXT_meshopt_compression"]; }));
		expect(report.ok).toBe(false);
		expect(report.errors.join("\n")).toMatch(/requires KHR_draco_mesh_compression, which the stage does not load/);
		expect(report.errors.join("\n")).not.toMatch(/EXT_meshopt_compression,/);
	});

	test("a loop that does not come back to where it began", () => {
		const report = checkRig(manifest, changed(({ json, bin }) => {
			const idle = json.animations.find((animation: { name: string }) => animation.name === "Idle");
			const channel = idle.channels.find((candidate: any) => json.nodes[candidate.target.node].name === "Head" && candidate.target.path === "rotation");
			const accessor = json.accessors[idle.samplers[channel.sampler].output];
			const view = json.bufferViews[accessor.bufferView];
			const last = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0) + (accessor.count - 1) * 16;
			const data = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
			// End the head a quarter turn from where it started.
			[0, Math.SQRT1_2, 0, Math.SQRT1_2].forEach((value, part) => data.setFloat32(last + part * 4, value, true));
		}));
		expect(report.ok).toBe(true);
		expect(report.warnings.join("\n")).toMatch(/"Idle" loops but does not end where it starts \(Head\)/);
	});

	test("a gesture longer than the moment the stage gives it", () => {
		const report = checkRig(manifest, changed(({ json }) => {
			const goodbye = json.animations.find((animation: { name: string }) => animation.name === "Goodbye");
			for (const sampler of goodbye.samplers) json.accessors[sampler.input].max = [2.5];
		}));
		expect(report.warnings.join("\n")).toMatch(/"Goodbye" lasts 2\.50 s but the stage holds that moment for 0\.90 s/);
	});

	test("a skin that lets a hard part bend still loads, and is told so", () => {
		const report = checkRig(manifest, skinned([0.5, 0.3, 0.2, 0]));
		expect(report.ok).toBe(true);
		expect(report.stats.blended).toBe(1);
		expect(report.warnings.join("\n")).toMatch(/100% of the skin is pulled by more than one joint, so hard parts will bend/u);
	});

	test("a skin whose parts each follow one joint is not", () => {
		const report = checkRig(manifest, skinned([1, 0, 0, 0]));
		expect(report.stats.blended).toBe(0);
		expect(report.warnings).toEqual([]);
		expect(describeRigReport(report)).toMatch(/0% of the skin shared between joints/u);
	});

	test("a model that is not skinned has no skin to measure", () => {
		expect(checkRig(manifest, blockout).stats.blended).toBeNull();
	});

	test("a model over budget still loads, and is told so", () => {
		const report = checkRig(manifest, changed(({ json }) => { json.images = [{}, {}, {}]; }));
		expect(report.ok).toBe(true);
		expect(report.warnings.join("\n")).toMatch(/3 textures; the budget is 2/);
	});
});

describe("the printed report", () => {
	test("says plainly whether the stage will use the model", () => {
		expect(describeRigReport(checkRig(manifest, blockout))).toMatch(/The stage will use this model\.$/);
		expect(describeRigReport(checkRig({ ...manifest, clips: {} }, blockout))).toMatch(/fall back to the stop-motion bot\.$/);
	});

	test("shows which clip each state plays and which states borrow one", () => {
		const { presenting, celebrating, ...fewer } = manifest.clips;
		const text = describeRigReport(checkRig({ ...manifest, clips: fewer }, blockout));
		expect(text).toMatch(/speaking\s+Talk \(2\.40 s\)/);
		expect(text).toMatch(/presenting\s+Talk \(2\.40 s\)\s+— no clip of its own, uses speaking/);
		expect(text).toMatch(/celebrating\s+Idle \(4\.00 s\)\s+— no clip of its own, uses idle/);
	});
});
