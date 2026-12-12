// Run with node web/artwork/keating-bot-rig/build.mjs. Dimensions in mm, +Z faces the learner.
import { readFileSync, writeFileSync } from "node:fs";
import * as T from "three";
import { leg, standingHeight, walkClip } from "./walk.mjs";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";

globalThis.FileReader ??= class {
	async readAsArrayBuffer(blob) {
		this.result = await blob.arrayBuffer();
		this.onloadend?.();
	}
};

const steel = 0x857869, graphite = 0x49453f;
const ivory = 0xf5dfbe, ink = 0x292824, rubber = 0x171916, jade = 0x26b04e, brass = 0x827260;
const shell = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.28 });
const joint = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.23 });
const batches = new Map();
function pivot(parent, name, x, y, z = 0) {
	const group = new T.Group();
	group.name = name;
	group.position.set(x, y, z);
	parent?.add(group);
	batches.set(group, []);
	return group;
}

// Bake trim and hardware in local space. One draw per moving assembly.
function piece(parent, geometry, color, x, y, z = 0, rz = 0, rx = 0) {
	const g = geometry.index ? geometry.toNonIndexed() : geometry;
	g.deleteAttribute("uv");
	g.rotateX(rx).rotateZ(rz).translate(x, y, z);
	const rgb = new T.Color(color);
	const colors = new Float32Array(g.attributes.position.count * 3);
	for (let i = 0; i < colors.length; i += 3) rgb.toArray(colors, i);
	g.setAttribute("color", new T.BufferAttribute(colors, 3));
	batches.get(parent).push({ g, material: color === ink || color === rubber || color === steel || color === graphite ? joint : shell });
}
const box = (w, h, d, r, n = 1) => new RoundedBoxGeometry(w, h, d, n, r);
const oval = (x, y = x, z = x) => new T.SphereGeometry(1, 16, 12).scale(x, y, z);
const barrel = (r, h, base = r) => new T.CylinderGeometry(r, base, h, 24);
const quarter = Math.PI / 2;
const root = pivot(null, "KeatingBot", 0, 0);
root.scale.setScalar(0.001);
// Keep the lap separate from the vertical jetpack track on Hips.
const walker = pivot(root, "Walker", 0, 0);
const hips = pivot(walker, "Hips", 0, standingHeight + 9 + 34);
const bronze = 0xc99151, enamel = 0x168849;
const pin = (r, h, n = 12) => new T.CylinderGeometry(r, r, h, n);
piece(hips, mould([[0,0,-15],[34,28,-15],[39,31,-12],[40,32,-8],[35,29,1],[31,27,7],[22,21,15],[0,0,16]], 2.45), ivory, 0, 0, 0, 0, quarter);
// Rotating waist bearing, two inset shell seams and a recessed belt gauge.
piece(hips, barrel(36, 8, 34), ink, 0, 18);
piece(hips, pin(36.5, 1.6, 32), bronze, 0, 17);
for (const [y,w,d] of [[2,36,30], [-6,32,28]]) {
	piece(hips, pin(w,1.6,32).scale(1,1,d/w), brass, 0, y);
}
piece(hips, box(33,14,6,2), bronze, 0, 6, 30);
piece(hips, box(30,11,5,2), ink, 0, 6, 31.5);
for (let i=-1; i<=1; i++) piece(hips, new T.BoxGeometry(5,5,1), i===1 ? 0xffb847 : 0x5de893, i*8, 6, 34);
for (const sign of [-1,1]) piece(hips, pin(2.3,5), graphite, sign*22, 8, 27.5, 0, quarter);
const torso = pivot(hips, "Torso", 0, 20);
pivot(torso, "JetDock", 0, 41, -55);
piece(torso, box(105, 76, 78, 15, 3), ivory, 0, 39);
// Use the original printed mark above the physical cassette controls.
// The lower part of the source PNG depicts the same controls, so crop in UVs.
const decal = new T.PlaneGeometry(56,31);
const badgeUV = decal.attributes.uv;
for (let i=0; i<badgeUV.count; i++) badgeUV.setY(i,(1-badgeUV.getY(i))*0.645);
const badgeMaterial = new T.MeshStandardMaterial({transparent:true, roughness:0.48});
const badge = new T.Mesh(decal, badgeMaterial);
badge.name = "KeatingBadge";
badge.position.set(1,51,39.15);
torso.add(badge);
piece(torso, box(36, 13, 4, 2), brass, -18, 25, 39);
piece(torso, box(33, 10, 4, 2), ivory, -18, 25, 40);
piece(torso, box(6, 2, 1, 0.4), ink, -18, 25, 42);
for (const sign of [-1, 1]) {
	piece(torso, barrel(4, 4), ink, -18 + sign * 11, 25, 41, 0, quarter);
	const button = pivot(torso, sign < 0 ? "Aquarium" : "Disco", 19 + sign * 8, 24, 43);
	piece(button, box(12, 10, 6, 2), jade, 0, 0);
}
piece(torso, box(33, 15, 4, 2), ink, 19, 26, 39);
piece(torso, barrel(24, 15, 25), rubber, 0, 82);
piece(torso, barrel(21, 3), brass, 0, 83);
const neck = pivot(torso, "LookAhead", 0, 83);
const head = pivot(neck, "Head", 0, 0);
// Rear louvres like the walking sprite, and a socket for the jetpack.
for (let i = -1.5; i <= 1.5; i++) piece(head, box(33, 5, 5, 2), ink, -22, 61 + i*10, -55.5);
piece(torso, box(55, 41, 6, 3), brass, 0, 39, -38);
piece(torso, box(51, 37, 5, 2), ivory, 0, 39, -40);
piece(torso, box(31, 11, 4, 2), ink, 0, 39, -42);
for (const x of [-8,0,8]) piece(torso, new T.BoxGeometry(4,6,2), bronze, x, 39, -44);

// A series of superellipse sections describes the moulding, the gasket
// and the convex glass. All three meet on precisely the same rim.
function mould(sections, exponent = 4.6) {
	const count = exponent < 3 ? 32 : 64, xyz = [], indices = [], tex = [];
	for (const [i, [w, h, z]] of sections.entries()) {
		for (let j = 0; j < count; j++) {
			const angle = j * Math.PI * 2 / count;
			const x = Math.cos(angle), y = Math.sin(angle);
			const r = (Math.abs(x) ** exponent + Math.abs(y) ** exponent) ** (-1 / exponent);
			xyz.push(x*w*r, y*h*r, z);
			tex.push(0.5 + x*w*r/114, 0.5 - y*h*r/84);
			if (i === 0) continue;
			const a = (i - 1) * count + j, b = (i - 1) * count + (j + 1) % count;
			indices.push(a,b,a+count,b,b+count,a+count);
		}
	}
	const g = new T.BufferGeometry();
	g.setAttribute("position", new T.Float32BufferAttribute(xyz, 3));
	g.setAttribute("uv", new T.Float32BufferAttribute(tex, 2));
	g.setIndex(indices);
	g.computeVertexNormals();
	return g;
}
piece(head, mould([
	[0,0,-57],[56,40,-55],[66,48,-52],[74,56,-44],[78,60,-32],[79,61,12],
	[78,60,35],[76,58,43],[72,54,48],[67,50,50],[65,48,49],[64,47,46],
]), ivory, 0, 61);
piece(head, mould([
	[66,49,44],[65,48,49],[63,46,51],[60,44,51],[58,43,49],[57,42,46],
]), rubber, 0, 61);
piece(head, barrel(16, 5), ink, 0, 122);
const screen = mould(Array.from({ length: 13 }, (_, i) => {
	const r = 1 - i / 12;
	return [57*r, 42*r, 46 + 8*(1-r*r)];
}));
const face = new T.Mesh(screen, new T.MeshBasicMaterial({ color: jade }));
face.name = "FaceScreen";
face.position.set(0, 61, 0);
head.add(face);
const antenna = pivot(head, "Antenna", -48, 116);
piece(antenna, barrel(5, 7, 8), brass, 0, 3);
piece(antenna, barrel(2, 38), ink, -3, 21, 0, 0.16);
piece(antenna, oval(8), ink, -6, 42);

for (const [side, s] of [["Left", 1], ["Right", -1]]) {
	const ear = pivot(head, "Ear" + side, s * 78, 60);
	piece(ear, barrel(32, 7), ink, 0, 0, 0, quarter);
	piece(ear, barrel(30, 12), ivory, s * 8, 0, 0, quarter);
	piece(ear, oval(9, 24, 24), jade, s * 14, 0);
	piece(ear, barrel(13, 5), jade, s * 22, 0, 0, quarter);
	piece(ear, barrel(4, 6), brass, s * 22, 0, 0, quarter);
	piece(ear, box(3, 8, 3, 1), ivory, s * 25, 9);

	const swing = pivot(torso, "Swing" + side, s * 57, 46);
	const arm = pivot(swing, "Arm" + side, 0, 0);
	arm.rotation.z = s * 0.38;
	piece(arm, oval(18), ink, 0, 0);
	piece(arm, barrel(12, 30, 10), ink, 0, -23);
	piece(arm, barrel(12, 4), rubber, 0, -29);
	const elbow = pivot(arm, "Elbow" + side, 0, -35);
	piece(elbow, oval(12), rubber, 0, 0);
	piece(elbow, mould([[0,0,-17],[16,16,-17],[20,20,-15],[22,22,-11],[22,22,10],[20,20,15],[16,16,17],[0,0,17]], 2), ivory, 0, -19, 0, 0, quarter);
	piece(elbow, oval(7), jade, s * 7, -19, 20);
	piece(elbow, oval(6), jade, s * 20, -19, 0);
	const wrist = pivot(elbow, "Wrist" + side, 0, -33);
	// With fingers down and palms facing +Z, thumbs sit on the outer edge.
	// Turning the palms inward brings the thumbs forward. The fingertips
	// share a knuckle axle so they can unfold without stretching the palm.
	const palm = pivot(wrist, "Palm" + side, 0, 0);
	palm.rotation.y = -s * T.MathUtils.degToRad(108);
	wrist.rotation.z = -s * T.MathUtils.degToRad(14);
	piece(palm, box(28, 21, 18, 8, 2), ink, 0, -8);
	piece(palm, barrel(4.3, 25), ink, 0, -16.5, 0, quarter);
	const grip = pivot(palm, "Grip" + side, 0, -18);
	grip.rotation.x = -0.23;
	for (const j of [-1,0,1]) {
		const length = j === 0 ? 22 : j === -s ? 16 : 20;
		const finger = new T.CatmullRomCurve3([[0,0],[0.48,0.5],[0.8,2.6],[1,6]].map(([t,z]) => new T.Vector3(j*(9+t),-t*length,z)));
		piece(grip, new T.TubeGeometry(finger, 7, 4, 8), ink, 0, 0);
		piece(grip, new T.SphereGeometry(4,8,6), ink, j*10, -length, 6);
	}
	const base = pivot(palm, "Thumb" + side, s*8, -6, 3);
	const thumb = new T.CatmullRomCurve3([[0,0,0],[8,-4,4],[13,-12,7],[13,-20,8]].map(([x,y,z]) => new T.Vector3(s*x,y,z)));
	piece(base, new T.TubeGeometry(thumb, 8, 4.8, 8), ink, 0, 0);
	piece(base, new T.SphereGeometry(4.8,8,6), ink, s*13,-20,8);
	// +Y of the socket follows the thumb. Centre the shaft between the
	// palm pad and the three curved fingertips.
	pivot(palm, "Socket" + side, 0, -13, 16).quaternion.copy(handBasis(s)).invert();
	// A ball in the pelvis, a narrower shaft and a banded collar.
	const thigh = pivot(hips, "Thigh" + side, s * leg.hipX, -9);
	thigh.rotation.z = s * leg.spread;
	piece(thigh, oval(16.5), ink, 0, 0);
	piece(thigh, pin(12.5, 28, 16), graphite, 0, -19);
	piece(thigh, pin(14, 5, 16), rubber, 0, -16);
	piece(thigh, pin(14, 2, 16), steel, 0, -20);

	// The axle passes through the centre of the circular outer cap.
	const knee = pivot(thigh, "Knee" + side, 0, -leg.length);
	knee.rotation.z = -s * leg.spread;
	piece(knee, oval(14), rubber, 0, 0);
	const cuff = pivot(knee, "Cuff" + side, 0, 0);
	piece(cuff, mould([[0,0,-12],[19,19,-12],[24,24,-10],[26,26,-6],[26,26,6],[24,24,10],[19,19,12],[0,0,12]], 2), ivory, 0, 0, 0, 0, quarter);
	piece(knee, pin(12, 6, 20), ink, s*25, 0, 0, quarter);
	piece(cuff, pin(9, 3, 20), bronze, s*28, 0, 0, quarter);
	piece(cuff, pin(6, 3, 16), jade, s*30, 0, 0, quarter);
	piece(cuff, new T.BoxGeometry(1,2,7), enamel, s*31.5, 0);
	piece(cuff, box(20, 13, 4, 2), enamel, 0, 0, 25);
	piece(cuff, box(16, 10, 4, 2), jade, 0, 0, 26.5);
	for (const i of [-1,0,1]) piece(cuff, new T.BoxGeometry(13, 1.7, 2), 0x343330, 0, i*4, -25);
	piece(knee, pin(13, 20, 16), ink, 0, -23);
	piece(knee, pin(14, 2, 16), steel, 0, -17);

	// Independent ankles keep the sole level as the knee folds. The dark
	// tread and the heel guard travel with the boot, never with the shin.
	const ankle = pivot(knee, "Ankle" + side, 0, -leg.length);
	ankle.rotation.y = s * leg.toeOut;
	const boot = pivot(ankle, "Boot" + side, 0, -10);
	piece(boot, new T.SphereGeometry(13, 12, 8), rubber, 0, 10);
	piece(boot, pin(16, 4, 16), graphite, 0, 15);
	piece(boot, pin(16.5, 2, 16), steel, 0, 13);
	piece(boot, mould([[0,0,-21],[13,15,-20],[21,24,-17],[26,32,-10],[29,36,-3],[29,37,8],[27,35,12],[0,0,12]], 2.45), ivory, 0, -4, 9, 0, quarter);
	piece(boot, mould([[0,0,-7],[29,37,-7],[31,39,-5],[31,39,3],[29,37,5],[0,0,5]], 2.45), rubber, 0, -17, 9, 0, quarter);
	piece(boot, mould([[28,36,-1],[30,38,-1],[30,38,1],[28,36,1]], 2.45), bronze, 0, -10.5, 9, 0, quarter);
	for (const j of [-1,0,1]) {
		piece(boot, new T.BoxGeometry(3, 6, 3), brass, s*28, -4, 5 + j*6, s*0.05, -0.25);
	}
	piece(boot, box(24, 16, 6, 3), enamel, 0, -3, -26);
	piece(boot, new T.BoxGeometry(13,3,2), jade, 0, -3, -29);
	for (let i=-3; i<=3; i++) {
		const width = [57,55,49,35][Math.abs(i)];
		piece(boot, new T.BoxGeometry(width, 3, 7), graphite, 0, -22.5, 9+i*10);
	}
}

for (const [assembly, parts] of batches) {
	for (const material of new Set(parts.map(part => part.material))) {
		const group = parts.filter(part => part.material === material).map(part => part.g);
		const mesh = new T.Mesh(mergeVertices(mergeGeometries(group)), material);
		mesh.name = assembly.name + (material === shell ? "Shell" : "Hardware");
		assembly.add(mesh);
	}
}

// Approximate short-range ambient occlusion using the solid angle of
// neighbouring triangles. Bake only into vertex colour, never the display.
// Work in millimetres and pose the arms clear of the body while sampling.
function shadeCreases() {
	const surfaces = [];
	const triangles = [];
	const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3();
	root.updateMatrixWorld(true);
	root.traverse(mesh => {
		if (!mesh.isMesh || mesh === face || mesh === badge) return;
		const g = mesh.geometry;
		const matrix = new T.Matrix4().makeScale(1000,1000,1000).multiply(mesh.matrixWorld);
		const p = g.attributes.position.clone().applyMatrix4(matrix);
		const n = g.attributes.normal.clone().applyNormalMatrix(new T.Matrix3().getNormalMatrix(matrix));
		surfaces.push({p,n,color:g.attributes.color});
		for (let i=0; i<g.index.count; i+=3) {
			a.fromBufferAttribute(p,g.index.getX(i));
			b.fromBufferAttribute(p,g.index.getX(i+1));
			c.fromBufferAttribute(p,g.index.getX(i+2));
			const centre = a.clone().add(b).add(c).divideScalar(3);
			const normal = b.sub(a).cross(c.sub(a));
			const area = normal.length() / 2;
			if (area > 0.01) triangles.push({centre, normal: normal.normalize(), area});
		}
	});
	for (const {p,n,color} of surfaces) {
		for (let i=0; i<p.count; i++) {
			a.fromBufferAttribute(p,i);
			b.fromBufferAttribute(n,i);
			let shade = 0;
			for (const {centre, normal, area} of triangles) {
				c.subVectors(centre,a);
				const d = c.lengthSq();
				if (d > 900 || d < 0.01) continue;
				const facing = Math.max(0,b.dot(c)) * Math.max(0,-normal.dot(c)) / d;
				shade += facing * (1-d/900) ** 2 * area / (Math.PI*d + area);
			}
			const light = Math.max(0.44, 1 - shade * 0.82);
			color.setXYZ(i,color.getX(i)*light,color.getY(i)*light,color.getZ(i)*light);
		}
	}
}
shadeCreases();

// Each cue is [time, pitch, yaw, roll]. Repeated poses hold perfectly still.
// Sample a smooth servo ramp on the short travel between detents.
function motion(name, seconds, poses) {
	const tracks = [];
	for (const [joint, cues] of Object.entries({ ArmLeft: [[0,0,0,24]], ArmRight: [[0,0,0,-24]], ...poses })) {
		const times = [], values = [];
		let last;
		for (const [t, x = 0, y = 0, z = 0] of cues) {
			const next = new T.Quaternion().setFromEuler(new T.Euler(...[x,y,z].map(T.MathUtils.degToRad)));
			const start = times.at(-1) ?? t;
			const steps = last && !last.equals(next) ? Math.max(1, Math.floor((t-start)*30)) : 1;
			for (let k = 1; k <= steps; k++) {
				const u = k / steps;
				times.push(start + (t-start)*u);
				values.push(...(last ?? next).clone().slerp(next, u*u*(3-2*u)).toArray());
			}
			last = next;
		}
		if (times.at(-1) < seconds) {
			times.push(seconds);
			values.push(...last.toArray());
		}
		tracks.push(new T.QuaternionKeyframeTrack(joint + ".quaternion", times, values));
	}
	return new T.AnimationClip(name, seconds, tracks);
}

// With the tool upright, the thumb points up and fingertips face +Z.
function handBasis(sign) {
	return new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(
		new T.Vector3(0, sign, 0), new T.Vector3(0, 0, -1), new T.Vector3(-sign, 0, 0),
	));
}

// Keep the held object level independently of the elbow. The final three
// angles aim the tool in torso space. All rotations are baked into the GLB.
function hold(side, poses) {
	const sign = side === "Left" ? 1 : -1;
	const q = (x, y, z) => new T.Quaternion().setFromEuler(new T.Euler(...[x,y,z].map(T.MathUtils.degToRad)));
	const wrist = poses.map(([time, pitch, yaw, spread, bend, x, y, z]) => {
		const forearm = q(pitch,sign*yaw,sign*spread).multiply(q(bend,0,0));
		const rotation = forearm.invert().multiply(q(x,y,z)).multiply(handBasis(sign));
		const angles = new T.Euler().setFromQuaternion(rotation);
		return [time,...[angles.x,angles.y,angles.z].map(T.MathUtils.radToDeg)];
	});
	return {
		["Arm"+side]: poses.map(([t,x,y,z]) => [t,x,sign*y,sign*z]),
		["Elbow"+side]: poses.map(([t,,,,bend]) => [t,bend]),
		["Wrist"+side]: wrist,
		["Palm"+side]: [[0]],
		["Grip"+side]: [[0,-56]],
		["Thumb"+side]: [[0,-52,0,-sign*22]],
	};
}

const clips = [
	walkClip(),
	motion("Idle", 5.8, {
		Head: [[0], [2], [2.28,-2,7], [3.5,-2,7], [3.8]],
		ElbowLeft: [[0,-12], [4,-12], [4.18,-21], [4.75,-21], [5,-12]],
	}),
	motion("Listen", 4.8, {
		Torso: [[0,4]],
		Head: [[0,-3,0,-7], [1.4,-3,0,-7], [1.58,4,0,-7], [1.86,-3,0,-7]],
		ElbowRight: [[0,-19]],
	}),
	motion("Think", 4, {
		Head: [[0,-7,-9,4], [1.8,-7,-9,4], [2.08,-8,5,4], [3.4,-8,5,4], [3.7,-7,-9,4]],
		...hold("Right", [
			[0,-62,9,29,-76,2,-6,-24], [1,-62,9,29,-76,2,-6,-24],
			[1.18,-58,10,35,-70,0,-6,-4], [1.42,-62,9,29,-76,2,-6,-24],
		]),
	}),
	motion("Talk", 5.6, {
		ArmLeft: [[0,-8,0,18],[.38,-32,0,32],[1.2,-32,0,32],[1.6,-8,0,18]],
		ElbowLeft: [[0,-24],[.24,-24],[.53,-63],[.95,-63],[1.22,-46],[1.55,-46],[1.83,-24]],
		WristLeft: [[0],[.4],[.65,0,0,36],[1.1,0,0,36],[1.52]],
		Head: [[0],[1.85],[2.13,3,-6],[2.5,3,-6],[2.75],[4.36],[4.52,5],[4.76]],
		ElbowRight: [[0,-18],[3,-18],[3.3,-69],[3.8,-69],[4,-48],[4.23,-62],[4.65,-18]],
	}),
	motion("Watch", 4, {
		Head: [[0,-5,0,4],[2,-5,0,4],[2.25,-6,0,-2],[3,-6,0,-2],[3.3,-5,0,4]],
		...hold("Right", [
			[0,-102,0,7,-42,8,-5,-2], [1.8,-102,0,7,-42,8,-5,-2],
			[2.15,-97,0,10,-43,8,-9,-7], [3,-97,0,10,-43,8,-9,-7],
			[3.35,-102,0,7,-42,8,-5,-2],
		]),
		ArmLeft: [[0,-10,0,32]],
	}),
	motion("Connect", 3, {
		Head: [[0,0,-12],[.8,0,-12],[1.16,-5,13],[2.4,-5,13],[2.8,0,-12]],
		Antenna: [[0,0,0,11],[.6,0,0,11],[.82,0,0,-15],[2,0,0,-15],[2.26,0,0,11]],
	}),
	motion("Greet", 2.28, {
		Hips: [[0],[.45,0,20],[.78,0,20],[1.48,0,-7],[1.86]],
		ThighLeft: [[0,0,0,9],[.48,-36,0,13],[1.3,-36,0,13],[1.82,0,0,9]],
		KneeLeft: [[0,0,0,-9],[.48,57,0,-9],[1.3,57,0,-9],[1.82,0,0,-9]],
		ThighRight: [[0,0,0,-9],[.56,16,0,-12],[1.35,16,0,-12],[1.82,0,0,-9]],
		KneeRight: [[0,0,0,9],[.56,19,0,9],[1.35,19,0,9],[1.82,0,0,9]],
		ArmRight: [[0,0,0,-24],[.42,0,0,-118],[1.48,0,0,-118],[1.93,0,0,-24]],
		ElbowRight: [[0],[.23],[.54,0,0,-27],[1.44,0,0,-27],[1.77]],
		PalmRight: [[0,0,108],[.45],[1.45],[1.84,0,108]],
		GripRight: [[0,-13],[.4,9],[1.4,9],[1.75,-13]],
		WristRight: [[0,0,0,14],[.44],[.62,0,0,-20],[.86,0,0,24],[1.1,0,0,-20],[1.34,0,0,18],[1.58],[1.93,0,0,14]],
		Head: [[0],[.25,-3,0,-6],[1.5,-3,0,-6],[1.83]],
	}),
	motion("Present", 1.6, {
		Torso: [[0],[.32,0,6]],
		...hold("Left", [
			[0,-20,9,28,-75,2,0,-8], [.15,-20,9,28,-75,2,0,-8],
			[.61,-60,28,60,-64,2,0,-56], [.89,-55,24,55,-63,2,0,-44],
			[1.2,-55,24,55,-63,2,0,-44], [1.46,-58,25,60,-60,2,0,-52],
		]),
		...hold("Right", [
			[0,-20,6,32,-75,0,0,3], [.42,-47,10,45,-65,0,4,9], [.7,-43,10,44,-66,0,4,5],
		]),
	}),
	motion("Troubled", 1.25, {
		Head: [[0],[.2,0,9],[.48,0,-8],[.7],[1,10,0,5]],
		ArmLeft: [[0,0,0,24],[.65,0,0,24],[.96,0,0,12]],
		ArmRight: [[0,0,0,-24],[.65,0,0,-24],[.96,0,0,-12]],
	}),
	motion("Celebrate", 1.85, {
		Head: [[0],[.21,5],[.46,-7],[.92,-7],[1.2]],
		ArmLeft: [[0,0,0,24],[.14,0,0,24],[.48,0,0,128],[.96,0,0,128],[1.42,0,0,24]],
		...hold("Right", [
			[0,-26,5,33,-70,0,0,8], [.2,-26,5,33,-70,0,0,8],
			[.6,-94,12,59,-35,0,0,16], [.81,-87,14,62,-45,0,0,10],
			[1.36,-87,14,62,-45,0,0,10], [1.8,-51,10,47,-55,0,0,14],
		]),
	}),
	motion("Goodbye", .88, {
		Hips: [[0],[.24],[.84,0,-22]],
		KneeRight: [[0,0,0,9],[.28,0,0,9],[.7,48,0,9]],
		ArmLeft: [[0,0,0,24],[.32,0,0,126]],
		ElbowLeft: [[0],[.35,0,0,19]],
		GripLeft: [[0,-13],[.3,8]],
		PalmLeft: [[0,0,-108],[.28]],
		WristLeft: [[0,0,0,-14],[.27],[.42,0,0,21],[.62,0,0,-28],[.82,0,0,24]],
		Head: [[0],[.4,4,0,5]],
	}),
];

// Jetpack flight is a rigid translation of the hips. The runtime uses the
// same track to retract the engines on landing, even during an interruption.
for (const [name, path] of [
	["Greet", [[0,0],[.13,0],[.26,13],[.45,45],[.62,56],[.82,52],[1.22,52],[1.46,44],[1.79,8],[1.89,0],[2.28,0]]],
	["Goodbye", [[0,0],[.22,0],[.36,7],[.58,30],[.88,57]]],
]) {
	const clip = clips.find(c => c.name === name);
	clip.tracks.push(new T.VectorKeyframeTrack("Hips.position", path.map(([t]) => t), path.flatMap(([,lift]) => [0,hips.position.y + lift,0])));
}

// Embed the PNG unchanged without a browser canvas or external texture request.
const badgePNG = readFileSync(new URL("../../public/brand/logo-badge.png", import.meta.url));
const exporter = new GLTFExporter().register(writer => ({
	async writeMaterialAsync(material, definition) {
		if (material !== badgeMaterial) return;
		const bufferView = await writer.processBufferViewImage(new Blob([badgePNG]));
		const images = writer.json.images ??= [];
		const textures = writer.json.textures ??= [];
		const source = images.push({bufferView, mimeType:"image/png"}) - 1;
		definition.pbrMetallicRoughness.baseColorTexture = {index: textures.push({source}) - 1};
	},
}));
const model = await exporter.parseAsync(root, { binary: true, animations: clips });
writeFileSync(new URL("../../public/models/keating-bot/keating-bot.glb", import.meta.url), Buffer.from(model));
