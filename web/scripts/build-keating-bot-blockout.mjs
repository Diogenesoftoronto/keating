#!/usr/bin/env node
// Build the stand-in rig for Keating Bot: web/public/models/keating-bot/blockout.glb and its manifest.
//
// This is not the character model. It is a jointed blockout made of rounded primitives in the bot's
// colours, with the node names, clip names and blank face screen the live stage expects. It exists so
// the 3D stage can be run and tested before the real model is delivered, and so whoever makes that
// model has a working file to compare against: same hierarchy, same clip names, better artwork.
//
// Usage: node web/scripts/build-keating-bot-blockout.mjs
// Check the result (or any other rig) with: bun web/scripts/check-keating-bot-rig.ts <manifest.json>
// The contract this file implements is written up in docs/live-stage/keating-bot-rig.md.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";

// GLTFExporter reads its binary chunks through FileReader, which Node does not have.
globalThis.FileReader ??= class {
	readAsArrayBuffer(blob) { void blob.arrayBuffer().then((buffer) => { this.result = buffer; this.onloadend?.(); }); }
};

const out = join(dirname(fileURLToPath(import.meta.url)), "../public/models/keating-bot");
mkdirSync(out, { recursive: true });

// Metres. The bot is a desk toy about 30 cm tall, standing on y = 0, facing +Z, its left hand on +X.
const cream = new THREE.MeshStandardMaterial({ name: "Cream", color: 0xeadfc6, roughness: 0.42, metalness: 0 });
const black = new THREE.MeshStandardMaterial({ name: "Joint", color: 0x1b1d1c, roughness: 0.5, metalness: 0.1 });
const green = new THREE.MeshStandardMaterial({ name: "Green", color: 0x2fbf52, roughness: 0.35, metalness: 0 });
const dark = new THREE.MeshStandardMaterial({ name: "Bezel", color: 0x141816, roughness: 0.3, metalness: 0.2 });
const screen = new THREE.MeshStandardMaterial({ name: "Screen", color: 0x2fd257, roughness: 0.22, metalness: 0 });

const node = (name, parent, x = 0, y = 0, z = 0) => {
	const group = new THREE.Group();
	group.name = name;
	group.position.set(x, y, z);
	parent.add(group);
	return group;
};
const part = (name, parent, geometry, material, x = 0, y = 0, z = 0) => {
	const mesh = new THREE.Mesh(geometry, material);
	mesh.name = name;
	mesh.position.set(x, y, z);
	parent.add(mesh);
	return mesh;
};
// Only the face screen is textured, so nothing else carries texture coordinates.
const plain = (geometry) => { geometry.deleteAttribute("uv"); return geometry; };
const box = (w, h, d, r) => plain(new RoundedBoxGeometry(w, h, d, 2, r));
const ball = (r) => plain(new THREE.SphereGeometry(r, 14, 10));
const tube = (top, bottom, h) => plain(new THREE.CylinderGeometry(top, bottom, h, 16));

const scene = new THREE.Scene();
const root = node("KeatingBot", scene);
const hips = node("Hips", root, 0, 0.105, 0);
part("HipsMesh", hips, box(0.085, 0.03, 0.06, 0.012), black);

const torso = node("Torso", hips, 0, 0.018, 0);
part("TorsoMesh", torso, box(0.11, 0.085, 0.078, 0.02), cream, 0, 0.045, 0);
const chest = part("ChestPanel", torso, box(0.06, 0.036, 0.004, 0.0018), cream, 0, 0.05, 0.039);
part("ChestLogo", chest, box(0.024, 0.014, 0.003, 0.001), green, -0.012, 0.006, 0.002);
part("ChestDeck", chest, box(0.05, 0.007, 0.003, 0.001), dark, 0, -0.009, 0.002);

const neck = node("Neck", torso, 0, 0.088, 0);
part("NeckMesh", neck, tube(0.014, 0.016, 0.014), black, 0, 0.005, 0);
const head = node("Head", neck, 0, 0.012, 0);
part("HeadMesh", head, box(0.15, 0.115, 0.1, 0.028), cream, 0, 0.06, 0);
part("ScreenBezel", head, box(0.118, 0.088, 0.012, 0.016), dark, 0, 0.06, 0.048);
// The face screen: a blank plane the stage paints. Its texture coordinates run left to right and top
// to bottom across the whole screen (glTF's convention), which is the one thing the stage relies on.
const face = new THREE.PlaneGeometry(0.1, 0.075);
const uv = face.attributes.uv;
for (let index = 0; index < uv.count; index += 1) uv.setY(index, 1 - uv.getY(index));
part("FaceScreen", head, face, screen, 0, 0.06, 0.0546);
for (const [name, side] of [["EarLeft", 1], ["EarRight", -1]]) {
	const ear = node(name, head, side * 0.078, 0.06, 0);
	const dial = part(`${name}Mesh`, ear, tube(0.026, 0.026, 0.016), green);
	dial.rotation.z = Math.PI / 2;
	const rim = part(`${name}Rim`, ear, tube(0.031, 0.031, 0.006), cream, side * -0.006, 0, 0);
	rim.rotation.z = Math.PI / 2;
}
const antenna = node("Antenna", head, -0.045, 0.116, 0);
part("AntennaStem", antenna, tube(0.0022, 0.0022, 0.04), black, 0, 0.02, 0);
part("AntennaTip", antenna, ball(0.0075), black, 0, 0.043, 0);

const limbs = {};
for (const [side, sign] of [["Left", 1], ["Right", -1]]) {
	const arm = node(`Arm${side}`, torso, sign * 0.066, 0.068, 0);
	part(`Shoulder${side}`, arm, ball(0.015), black);
	part(`UpperArm${side}`, arm, tube(0.009, 0.009, 0.034), black, 0, -0.024, 0);
	const forearm = node(`Forearm${side}`, arm, 0, -0.044, 0);
	part(`Elbow${side}`, forearm, ball(0.011), black);
	part(`ForearmMesh${side}`, forearm, box(0.03, 0.034, 0.032, 0.01), cream, 0, -0.024, 0);
	part(`ForearmDot${side}`, forearm, ball(0.005), green, sign * 0.014, -0.024, 0.008);
	const hand = node(`Hand${side}`, forearm, 0, -0.046, 0);
	part(`HandMesh${side}`, hand, ball(0.014), black);

	const leg = node(`Leg${side}`, hips, sign * 0.026, -0.012, 0);
	part(`Thigh${side}`, leg, tube(0.011, 0.011, 0.03), black, 0, -0.018, 0);
	const shin = node(`Shin${side}`, leg, 0, -0.036, 0);
	part(`Knee${side}`, shin, ball(0.012), black);
	part(`ShinMesh${side}`, shin, box(0.036, 0.03, 0.038, 0.011), cream, 0, -0.02, 0);
	const foot = node(`Foot${side}`, shin, 0, -0.04, 0.006);
	part(`Boot${side}`, foot, box(0.046, 0.026, 0.062, 0.012), cream, 0, -0.004, 0.004);
	part(`Sole${side}`, foot, box(0.048, 0.008, 0.064, 0.003), black, 0, -0.0165, 0.004);
	limbs[side] = { arm, forearm, hand, leg, shin };
}

// Clips. Every track is a joint rotation (or the hips' height), so the artwork can be replaced
// without touching them. Angles are degrees about X (nod), Y (turn), Z (lean); positive Z on the
// left arm lifts it out to the side.
const quaternion = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x * Math.PI / 180, y * Math.PI / 180, z * Math.PI / 180));
const rotate = (target, times, angles) => new THREE.QuaternionKeyframeTrack(`${target.name}.quaternion`, times, angles.flatMap((angle) => quaternion(...angle).toArray()));
const lift = (times, heights) => new THREE.VectorKeyframeTrack("Hips.position", times, heights.flatMap((height) => [0, 0.105 + height, 0]));
const clip = (name, duration, tracks) => new THREE.AnimationClip(name, duration, tracks);
const { Left, Right } = limbs;
const rest = { armL: [0, 0, 8], armR: [0, 0, -8] };

const clips = [
	clip("Idle", 4, [
		lift([0, 2, 4], [0, 0.0025, 0]),
		rotate(torso, [0, 2, 4], [[0, 0, -1], [1, 0, 1], [0, 0, -1]]),
		rotate(head, [0, 1.4, 2.8, 4], [[0, 0, 0], [-2, 4, 1], [1, -3, -1], [0, 0, 0]]),
		rotate(Left.arm, [0, 2, 4], [rest.armL, [3, 0, 11], rest.armL]),
		rotate(Right.arm, [0, 2, 4], [rest.armR, [-3, 0, -11], rest.armR]),
	]),
	clip("Listen", 3, [
		lift([0, 1.5, 3], [0, 0.0015, 0]),
		rotate(torso, [0, 1.5, 3], [[5, 0, 0], [7, 0, 1], [5, 0, 0]]),
		rotate(head, [0, 1.5, 3], [[2, 0, 9], [0, 0, 11], [2, 0, 9]]),
		rotate(Left.arm, [0, 3], [[-6, 0, 10], [-6, 0, 10]]),
		rotate(Right.arm, [0, 3], [[-6, 0, -10], [-6, 0, -10]]),
	]),
	clip("Think", 3.6, [
		rotate(torso, [0, 1.8, 3.6], [[-2, 0, 2], [-3, 0, 3], [-2, 0, 2]]),
		rotate(head, [0, 1.2, 2.4, 3.6], [[-12, -14, -4], [-14, -4, -2], [-12, -18, -5], [-12, -14, -4]]),
		rotate(Right.arm, [0, 3.6], [[-58, 0, -6], [-58, 0, -6]]),
		rotate(Right.forearm, [0, 1.8, 3.6], [[-104, 0, 0], [-96, 0, 0], [-104, 0, 0]]),
		rotate(Left.arm, [0, 3.6], [[0, 0, 9], [0, 0, 9]]),
	]),
	clip("Talk", 2.4, [
		lift([0, 0.6, 1.2, 1.8, 2.4], [0, 0.002, 0, 0.002, 0]),
		rotate(torso, [0, 1.2, 2.4], [[1, -3, 0], [2, 3, 0], [1, -3, 0]]),
		rotate(head, [0, 0.6, 1.2, 1.8, 2.4], [[0, 0, 0], [3, 2, 2], [0, 0, 0], [3, -2, -2], [0, 0, 0]]),
		rotate(Left.arm, [0, 0.6, 1.2, 2.4], [[-12, 0, 12], [-34, 0, 22], [-12, 0, 12], [-12, 0, 12]]),
		rotate(Left.forearm, [0, 0.6, 1.2, 2.4], [[-30, 0, 0], [-68, 0, 0], [-30, 0, 0], [-30, 0, 0]]),
		rotate(Right.arm, [0, 1.2, 1.8, 2.4], [[-12, 0, -12], [-12, 0, -12], [-34, 0, -22], [-12, 0, -12]]),
		rotate(Right.forearm, [0, 1.2, 1.8, 2.4], [[-30, 0, 0], [-30, 0, 0], [-68, 0, 0], [-30, 0, 0]]),
	]),
	// Points to the viewer's right, which is the bot's left. The stage turns the head itself.
	clip("Present", 1.1, [
		rotate(torso, [0, 0.5, 1.1], [[0, 0, 0], [0, 16, -3], [0, 13, -2]]),
		rotate(Left.arm, [0, 0.45, 0.7, 1.1], [rest.armL, [-20, 0, 96], [-14, 0, 84], [-16, 0, 88]]),
		rotate(Left.forearm, [0, 0.45, 1.1], [[0, 0, 0], [-12, 0, 0], [-8, 0, 0]]),
		rotate(Right.arm, [0, 1.1], [rest.armR, [-10, 0, -12]]),
	]),
	clip("Watch", 3, [
		rotate(torso, [0, 1.5, 3], [[9, -6, 0], [11, -6, 0], [9, -6, 0]]),
		rotate(head, [0, 1.5, 3], [[6, 0, -6], [8, 0, -8], [6, 0, -6]]),
		rotate(Right.arm, [0, 3], [[-52, 0, -10], [-52, 0, -10]]),
		rotate(Right.forearm, [0, 1.5, 3], [[-86, 0, 0], [-80, 0, 0], [-86, 0, 0]]),
	]),
	clip("Greet", 1.8, [
		lift([0, 0.25, 0.5, 1.8], [0, 0.012, 0, 0]),
		rotate(head, [0, 0.5, 1.8], [[0, 0, 0], [-4, 0, -7], [0, 0, -4]]),
		rotate(Right.arm, [0, 0.4, 1.8], [rest.armR, [0, 0, -150], [0, 0, -150]]),
		rotate(Right.forearm, [0, 0.4, 0.7, 1.0, 1.3, 1.6, 1.8], [[0, 0, 0], [0, 0, 22], [0, 0, -22], [0, 0, 22], [0, 0, -22], [0, 0, 10], [0, 0, 0]]),
		rotate(Left.arm, [0, 1.8], [rest.armL, rest.armL]),
	]),
	// Short on purpose: the stage holds the goodbye for 0.9 s, and the room is closing for the last third of it.
	clip("Goodbye", 0.85, [
		rotate(torso, [0, 0.4, 0.85], [[0, 0, 0], [10, 0, 0], [6, 0, 0]]),
		rotate(Left.arm, [0, 0.25, 0.85], [rest.armL, [0, 0, 150], [0, 0, 150]]),
		rotate(Left.forearm, [0, 0.25, 0.45, 0.65, 0.85], [[0, 0, 0], [0, 0, -22], [0, 0, 22], [0, 0, -22], [0, 0, 10]]),
	]),
	clip("Celebrate", 1.4, [
		lift([0, 0.2, 0.4, 0.6, 0.8, 1.4], [0, 0.018, 0, 0.012, 0, 0]),
		rotate(head, [0, 0.4, 1.4], [[0, 0, 0], [-10, 0, 0], [-6, 0, 0]]),
		rotate(Left.arm, [0, 0.3, 1.4], [rest.armL, [0, 0, 158], [0, 0, 150]]),
		rotate(Right.arm, [0, 0.3, 1.4], [rest.armR, [0, 0, -158], [0, 0, -150]]),
	]),
	clip("Troubled", 1.4, [
		rotate(torso, [0, 0.5, 1.4], [[0, 0, 0], [8, 0, 0], [8, 0, 0]]),
		rotate(head, [0, 0.3, 0.55, 0.8, 1.05, 1.4], [[0, 0, 0], [8, 16, 0], [8, -16, 0], [8, 12, 0], [8, -8, 0], [10, 0, 0]]),
		rotate(Left.arm, [0, 1.4], [rest.armL, [6, 0, 3]]),
		rotate(Right.arm, [0, 1.4], [rest.armR, [6, 0, -3]]),
	]),
	clip("Connect", 2.8, [
		rotate(head, [0, 0.7, 1.4, 2.1, 2.8], [[-4, -22, 0], [-8, 0, 0], [-4, 22, 0], [-8, 0, 0], [-4, -22, 0]]),
		rotate(antenna, [0, 0.7, 1.4, 2.1, 2.8], [[0, 0, -16], [0, 0, 16], [0, 0, -16], [0, 0, 16], [0, 0, -16]]),
		rotate(Left.arm, [0, 2.8], [rest.armL, rest.armL]),
		rotate(Right.arm, [0, 2.8], [rest.armR, rest.armR]),
	]),
];

const manifest = {
	version: 1,
	name: "Keating Bot blockout",
	model: "blockout.glb",
	clips: {
		arriving: "Greet", connecting: "Connect", idle: "Idle", listening: "Listen", thinking: "Think", speaking: "Talk",
		presenting: "Present", watching: "Watch", celebrating: "Celebrate", troubled: "Troubled", leaving: "Goodbye",
	},
	nodes: { head: "Head", faceScreen: "FaceScreen", antenna: "Antenna", earLeft: "EarLeft", earRight: "EarRight" },
};

const glb = await new GLTFExporter().parseAsync(root, { binary: true, animations: clips, onlyVisible: false });
writeFileSync(join(out, "blockout.glb"), Buffer.from(glb));
writeFileSync(join(out, "blockout.manifest.json"), `${JSON.stringify(manifest, null, "\t")}\n`);
process.stdout.write(`blockout.glb ${(glb.byteLength / 1024).toFixed(0)} KB, ${clips.length} clips, written to ${out}\n`);
