import * as T from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { LiveBoardKind } from "../../keating/live-board";
import type { LiveCharacterState } from "../../keating/live-character";

// The sockets on the hard-shell rig use millimetres. +Y runs along the handle
// towards the thumb, and +Z points at the learner when the wrist is level.
const cream = 0xffedce, jade = 0x21b361, dark = 0x273035, gold = 0xffb525;
const coral = 0xfe6254, paper = 0xfff7df, mint = 0x82f8c0, navy = 0x254686;

type Part = [shape: T.BufferGeometry, color: number, x?: number, y?: number, z?: number, roll?: number];

// One draw per rigid object including its coloured trim.
function geometry(parts: Part[]) {
	const pieces = parts.map(([shape, color, x = 0, y = 0, z = 0, roll = 0]) => {
		const g = shape.index ? shape.toNonIndexed() : shape;
		g.deleteAttribute("uv");
		g.rotateZ(roll).translate(x, y, z);
		const rgb = new T.Color(color);
		const data = new Float32Array(g.attributes.position.count * 3);
		for (let i = 0; i < data.length; i += 3) rgb.toArray(data, i);
		g.setAttribute("color", new T.BufferAttribute(data, 3));
		return g;
	});
	return mergeGeometries(pieces);
}

function solid(parts: Part[], metalness = 0.1) {
	const mesh = new T.Mesh(geometry(parts), new T.MeshStandardMaterial({ vertexColors: true, metalness, roughness: 0.33 }));
	mesh.castShadow = true;
	return mesh;
}

const box = (w: number, h: number, d: number) => new T.BoxGeometry(w, h, d);
const cylinder = (r: number, h: number, bottom = r, sides = 16) => new T.CylinderGeometry(r, bottom, h, sides);
const ring = (r: number, width: number) => new T.TorusGeometry(r, width, 6, 24);

function pencil() {
	return solid([
		[cylinder(7, 85, 7, 6), gold, 0, 14], [box(2, 83, 1), 0xffde68, -2, 14, 6],
		[cylinder(7.3, 11), 0xc6d4ca, 0, -30], [cylinder(7.6, 2), dark, 0, -26],
		[cylinder(7, 12), coral, 0, -41], [cylinder(1.5, 16, 7, 6), cream, 0, 64],
		[cylinder(0, 6, 2), dark, 0, 74],
	]);
}

function magnifier(screen: T.Texture) {
	const handle = solid([
		[cylinder(6, 51), jade, 0, -3], [cylinder(6.5, 5), gold, 0, -28],
		[cylinder(5, 15), dark, 0, 24], [ring(29, 5), dark, 0, 61],
		[ring(29, 2.3), 0xd1dedd, 0, 61, 4], [ring(25, 1.4), jade, 0, 61, 2],
		[new T.TorusGeometry(21, 1.6, 5, 10, 0.8), 0xf6fffd, 0, 61, 5, 1.96],
	], 0.32);
	// Sample the area around the near eye on the live CRT. Sharing the
	// texture keeps the blink and gaze in sync without another render pass.
	const lens = new T.CircleGeometry(25, 32);
	const uv = lens.attributes.uv;
	for (let i = 0; i < uv.count; i++) {
		uv.setXY(i, 0.237 + (uv.getX(i) - 0.5) * 0.31, 0.50 - (uv.getY(i) - 0.5) * 0.42);
	}
	const glass = new T.Mesh(lens, new T.MeshStandardMaterial({
		color: 0xc5f8ff, map: screen, emissive: 0x82f8ff, emissiveMap: screen,
		emissiveIntensity: 0.45, roughness: 0.34,
	}));
	glass.position.y = 61;
	handle.add(glass);
	return handle;
}

function trophy() {
	const bowl = new T.LatheGeometry([[4,16],[8,21],[17,26],[23,36],[25,56],[22,56],[20,38],[14,29],[0,24]]
		.map(([x, y]) => new T.Vector2(x,y)), 24);
	const parts: Part[] = [
		[cylinder(6, 46), gold], [cylinder(13, 6, 20), gold, 0, -19],
		[cylinder(22, 12, 24), dark, 0, -28], [box(18, 7, 3), gold, 0, -28, 23.5],
		[bowl, gold], [ring(24, 2.6).rotateX(Math.PI/2), 0xffd96c, 0, 56],
	];
	for (const sign of [-1, 1]) parts.push([ring(13, 3).scale(1,1.16,1), gold, sign*24, 41]);
	const star = new T.Shape();
	for (let i = 0; i < 10; i++) {
		const angle = Math.PI * (0.5 + i / 5), radius = i % 2 ? 5 : 11;
		const x = radius*Math.cos(angle), y = radius*Math.sin(angle);
		if (i === 0) star.moveTo(x, y); else star.lineTo(x, y);
	}
	parts.push([new T.ShapeGeometry(star), cream, 0, 42, 25]);
	return solid(parts, 0.54);
}

function board(kind: LiveBoardKind) {
	// A short grip under the board keeps the sheets clear of the knuckles.
	const parts: Part[] = [[cylinder(5, 44), dark, 0, -6]];
	if (kind === "flashcards") {
		for (const [i, color] of [coral, gold, navy].entries()) {
			const angle = (1-i)*0.4;
			const x = (i-1)*18, z = i*4;
			parts.push([box(42, 57, 3), color, x, 37, z, angle], [box(36, 43, 1), paper, x, 37, z+1.6, angle]);
		}
		parts.push([ring(9, 2.5), jade, 20, 37, 11]);
	} else if (kind === "diagram" || kind === "steps") {
		parts.push([box(76, 58, 6), 0xb87842, 0, 39], [box(66, 48, 1), 0x135441, 0, 39, 3]);
		parts.push([box(18, 3, 1), paper, -19, 36, 4, 0.82], [box(17, 3, 1), paper, -6, 38, 4, -0.55],
			[box(30, 3, 1), mint, 11, 44, 4, 0.78], [box(13, 3, 1), mint, 16, 54, 4], [box(3, 13, 1), mint, 21, 49, 4]);
	} else {
		parts.push([box(54, 66, 5), jade, 0, 40], [box(46, 57, 1), paper, 0, 40, 3], [box(25, 10, 3), 0x959fa1, 0, 69, 4]);
		if (kind === "question") {
			parts.push([new T.TorusGeometry(9, 3, 6, 18, Math.PI*1.5), navy, 0, 48, 4, -Math.PI/2],
				[box(6, 9, 1), navy, 0, 35, 4], [cylinder(3.5, 2).rotateX(Math.PI/2), navy, 0, 24, 4]);
		} else {
			for (let i = 0; i < 4; i++) parts.push([box(i === 3 ? 18 : 32, 3, 1), i ? navy : coral, i === 3 ? -7 : 0, 53-i*9, 4]);
		}
	}
	return solid(parts);
}

const makers = {
	pencil, magnifier, trophy,
	flashcards: () => board("flashcards"), diagram: () => board("diagram"),
	question: () => board("question"), note: () => board("note"),
};
type Tool = keyof typeof makers;

export function toolsFor(state: LiveCharacterState, card?: LiveBoardKind): { left?: Tool; right?: Tool } {
	switch (state) {
		case "thinking": return { right: "pencil" };
		case "watching": return { right: "magnifier" };
		case "celebrating": return { right: "trophy" };
		case "presenting": return { left: "pencil", right: card === "steps" ? "diagram" : card ?? "note" };
		default: return {};
	}
}

// Two mirrored engines on sliding rails. The only variable-size part is the
// exhaust. Both nozzles share one draw, and both flame cones share another.
function jetpack(dock: T.Object3D) {
	const engine = new T.InstancedMesh(geometry([
		[box(110, 15, 12), dark, -55, 0, -6], [box(90, 6, 13), 0x95a4a5, -56, 0, -6],
		[cylinder(20, 68), cream, 0, -2], [cylinder(21, 16), jade, 0, 24],
		[new T.SphereGeometry(20, 14, 6, 0, Math.PI*2, 0, Math.PI/2), jade, 0, 32],
		[cylinder(21, 6), gold, 0, -24], [cylinder(17, 11, 21), dark, 0, -41],
		[cylinder(21, 4), 0xfd772d, 0, -47],
		[box(11, 23, 41), dark, 0, -1], [box(6, 15, 43), mint, 0, -1],
	]), new T.MeshStandardMaterial({vertexColors:true, roughness:0.32, metalness:0.2}), 2);
	const flame = new T.InstancedMesh(geometry([
		[cylinder(16, 40, 1, 14), 0xff8133, 0, -20],
		[cylinder(13, 29, 0, 10), 0xffce42, 0, -14, 6],
		[cylinder(9, 20, 0, 10), 0xfff3a6, 0, -10, 11],
	]), new T.MeshBasicMaterial({vertexColors: true, toneMapped: false}), 2);
	engine.frustumCulled = flame.frustumCulled = false;
	engine.castShadow = true;
	dock.add(engine, flame);
	const transform = new T.Object3D();
	return (lift: number, seconds: number, moving: boolean) => {
		engine.visible = lift > 0.01;
		flame.visible = engine.visible && moving;
		if (!engine.visible) return;
		const extension = T.MathUtils.smoothstep(lift, 0, 9);
		for (let i = 0; i < 2; i++) {
			const sign = i ? 1 : -1;
			transform.position.set(sign * (27 + 113 * extension), 8, 0);
			transform.rotation.set(0, i ? 0 : Math.PI, -0.1);
			transform.scale.setScalar(1);
			transform.updateMatrix();
			engine.setMatrixAt(i, transform.matrix);
			transform.translateY(-48);
			transform.rotation.set(0, 0, -0.1 * sign);
			transform.scale.y = extension * (1.12 + 0.19 * Math.sin(seconds * 25 + i));
			transform.updateMatrix();
			flame.setMatrixAt(i, transform.matrix);
		}
		engine.instanceMatrix.needsUpdate = flame.instanceMatrix.needsUpdate = true;
	};
}

/** Models without these attachment points continue to play their own clips. */
export function attachBotTools(model: T.Object3D, screen: T.Texture) {
	const left = model.getObjectByName("SocketLeft"), right = model.getObjectByName("SocketRight");
	const dock = model.getObjectByName("JetDock"), hips = model.getObjectByName("Hips");
	if (!left || !right || !dock || !hips) return;
	const ground = hips.position.y;
	const restZ = model.position.z;
	const fly = jetpack(dock);
	const props = new Map<Tool, T.Mesh>();
	const held = new Map<T.Object3D, Tool>();
	function equip(socket: T.Object3D, name: Tool | undefined, delta: number) {
		const previous = held.get(socket);
		if (previous && previous !== name) {
			const old = props.get(previous)!;
			if (old.parent === socket) old.visible = false;
			held.delete(socket);
		}
		if (!name) return;
		let prop = props.get(name);
		if (!prop) {
			prop = makers[name](screen);
			prop.name = name;
			props.set(name, prop);
		}
		if (previous !== name) {
			socket.add(prop);
			held.set(socket, name);
			prop.visible = true;
			prop.scale.setScalar(0);
		}
		prop.scale.setScalar(delta > 0 ? Math.min(1, prop.scale.x + delta / 0.28) : 1);
		// A lifted lens should only show an eye once it is over the CRT.
		if (name === "magnifier") prop.children[0].visible = prop.scale.x >= 1;
	}
	return (state: LiveCharacterState, card: LiveBoardKind | undefined, seconds: number, delta: number) => {
		const lift = Math.max(0, hips.position.y - ground);
		// Fly a little away from the camera to keep the antenna in frame.
		model.position.z = restZ - lift * 0.0036;
		fly(lift, seconds, delta > 0);
		const kit = toolsFor(state, card);
		equip(left, kit.left, delta);
		equip(right, kit.right, delta);
	};
}
