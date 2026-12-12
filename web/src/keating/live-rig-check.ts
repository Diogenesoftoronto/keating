/**
 * Checks a rigged Keating Bot against what the live stage needs, without a browser.
 *
 * The stage (components/live/LiveBotRig.tsx) takes a manifest and a GLB and
 * falls back to the stop-motion sprites if either is wrong. That fallback is
 * silent on purpose, which makes it a poor way to find out what is wrong with a
 * model. This reads the same two files and says so in words: errors are things
 * that would send the stage back to the sprites or put the face on wrong;
 * warnings are things that work but are outside the budget or the conventions.
 *
 * Run it with `bun web/scripts/check-keating-bot-rig.ts <manifest.json>`.
 * The contract it checks is written up in docs/live-stage/keating-bot-rig.md.
 */
import {
	LIVE_CHARACTER_STATES,
	LIVE_MOMENT_MS,
	LIVE_ONE_SHOT_STATES,
	parseRigManifest,
	rigClipFor,
	type LiveCharacterState,
} from "./live-character";

/** What a delivered model should stay inside. Over any of these is a warning, not an error. */
export const RIG_BUDGET = { bytes: 1_500_000, triangles: 25_000, drawCalls: 40, textures: 2 } as const;

/**
 * Keating Bot is a robot: its torso, head, cuffs and boots are solid parts that do not bend. In a
 * skinned model that means each of them follows one joint alone, and only the joints between parts
 * are shared. Above this share of vertices pulled by more than one joint, hard parts are bending.
 */
export const RIG_BLENDED_SKIN_LIMIT = 0.25;

/** glTF extensions the stage's loader can read. Anything else that is required will not load. */
const LOADABLE_EXTENSIONS = new Set([
	"EXT_meshopt_compression", "KHR_mesh_quantization", "KHR_texture_transform", "KHR_materials_emissive_strength",
	"KHR_materials_clearcoat", "KHR_materials_sheen", "KHR_materials_specular", "KHR_materials_ior", "KHR_materials_unlit",
	"KHR_materials_transmission", "KHR_materials_volume", "KHR_materials_iridescence", "KHR_materials_anisotropy",
	"KHR_materials_dispersion", "KHR_materials_bump", "KHR_lights_punctual", "EXT_texture_webp", "EXT_texture_avif",
]);

/** Unpacks one meshopt-compressed block. `MeshoptDecoder.decodeGltfBuffer` from three.js or meshoptimizer fits, once it is ready. */
export type MeshoptDecode = (target: Uint8Array, count: number, size: number, source: Uint8Array, mode: string, filter?: string) => void;

export interface RigCheckOptions {
	/** Without it, a meshopt-compressed model is still checked by name and structure, but not measured. */
	meshopt?: MeshoptDecode;
}

export interface RigClipReport {
	state: LiveCharacterState;
	/** The clip the stage will play for this state. */
	clip: string;
	/** The state whose clip that is: the state itself, or the one it fell back to. */
	from: LiveCharacterState;
	seconds: number | null;
}

export interface RigReport {
	ok: boolean;
	errors: string[];
	warnings: string[];
	stats: {
		bytes: number; nodes: number; triangles: number; drawCalls: number; materials: number; textures: number; skins: number; height: number | null;
		/** In a skinned model, the share of its vertices that more than one joint pulls on. Null when there is no skin or it could not be read. */
		blended: number | null;
	};
	clips: RigClipReport[];
}

interface GltfNode { name?: string; children?: number[]; mesh?: number; skin?: number; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }
interface GltfPrimitive { attributes: Record<string, number>; indices?: number; mode?: number }
interface GltfAccessor { bufferView?: number; byteOffset?: number; componentType: number; normalized?: boolean; count: number; type: string; min?: number[]; max?: number[]; sparse?: unknown }
interface MeshoptView { buffer: number; byteOffset?: number; byteLength: number; byteStride: number; count: number; mode: string; filter?: string }
interface GltfBufferView { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; extensions?: { EXT_meshopt_compression?: MeshoptView } & Record<string, unknown> }
interface GltfAnimation {
	name?: string;
	channels: { sampler: number; target: { node?: number; path: string } }[];
	samplers: { input: number; output: number; interpolation?: string }[];
}
interface Gltf {
	scene?: number;
	scenes?: { nodes?: number[] }[];
	nodes?: GltfNode[];
	meshes?: { primitives: GltfPrimitive[] }[];
	accessors?: GltfAccessor[];
	bufferViews?: GltfBufferView[];
	animations?: GltfAnimation[];
	materials?: unknown[];
	images?: unknown[];
	skins?: { joints?: number[]; inverseBindMatrices?: number }[];
	extensionsRequired?: string[];
}

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function readGlb(bytes: Uint8Array): { json: Gltf; bin: Uint8Array | null } | { error: string } {
	if (bytes.byteLength < 20) return { error: "The model file is too short to be a GLB." };
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint32(0, true) !== GLB_MAGIC) return { error: "The model is not a binary glTF file. Export a single .glb." };
	if (view.getUint32(4, true) !== 2) return { error: "The model must be glTF 2.0." };
	let json: Gltf | null = null;
	let bin: Uint8Array | null = null;
	for (let offset = 12; offset + 8 <= bytes.byteLength;) {
		const length = view.getUint32(offset, true);
		const type = view.getUint32(offset + 4, true);
		const data = bytes.subarray(offset + 8, offset + 8 + length);
		if (type === CHUNK_JSON && !json) {
			try { json = JSON.parse(new TextDecoder().decode(data)) as Gltf; } catch { return { error: "The model's JSON chunk could not be read." }; }
		} else if (type === CHUNK_BIN && !bin) bin = data;
		offset += 8 + length;
	}
	return json ? { json, bin } : { error: "The model has no JSON chunk." };
}

type Mat = number[];
type Vec = [number, number, number];
const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a: Mat, b: Mat): Mat {
	const out = new Array<number>(16);
	for (let column = 0; column < 4; column += 1) {
		for (let row = 0; row < 4; row += 1) {
			out[column * 4 + row] = a[row] * b[column * 4] + a[4 + row] * b[column * 4 + 1] + a[8 + row] * b[column * 4 + 2] + a[12 + row] * b[column * 4 + 3];
		}
	}
	return out;
}

function localMatrix(node: GltfNode): Mat {
	if (node.matrix?.length === 16) return node.matrix;
	const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
	const [sx, sy, sz] = node.scale ?? [1, 1, 1];
	const [tx, ty, tz] = node.translation ?? [0, 0, 0];
	const xx = x * x * 2, xy = x * y * 2, xz = x * z * 2, yy = y * y * 2, yz = y * z * 2, zz = z * z * 2, wx = w * x * 2, wy = w * y * 2, wz = w * z * 2;
	return [
		(1 - yy - zz) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
		(xy - wz) * sy, (1 - xx - zz) * sy, (yz + wx) * sy, 0,
		(xz + wy) * sz, (yz - wx) * sz, (1 - xx - yy) * sz, 0,
		tx, ty, tz, 1,
	];
}

const transform = (m: Mat, [x, y, z]: Vec): Vec => [
	m[0] * x + m[4] * y + m[8] * z + m[12],
	m[1] * x + m[5] * y + m[9] * z + m[13],
	m[2] * x + m[6] * y + m[10] * z + m[14],
];

const WIDTHS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
/** How each stored number is read, and what a full-scale packed integer stands for. */
const COMPONENTS: Record<number, { bytes: number; full: number; read: (view: DataView, at: number) => number }> = {
	5120: { bytes: 1, full: 127, read: (view, at) => view.getInt8(at) },
	5121: { bytes: 1, full: 255, read: (view, at) => view.getUint8(at) },
	5122: { bytes: 2, full: 32767, read: (view, at) => view.getInt16(at, true) },
	5123: { bytes: 2, full: 65535, read: (view, at) => view.getUint16(at, true) },
	5125: { bytes: 4, full: 4294967295, read: (view, at) => view.getUint32(at, true) },
	5126: { bytes: 4, full: 1, read: (view, at) => view.getFloat32(at, true) },
};

type Numbers = { data: Float32Array; width: number } | null;

/**
 * Reads accessors as plain numbers: floats, packed integers (KHR_mesh_quantization) and, given a
 * decoder, meshopt-compressed blocks. Anything else comes back as null and is reported as unchecked.
 */
function accessorReader(json: Gltf, bin: Uint8Array | null, meshopt: MeshoptDecode | undefined) {
	const unpacked = new Map<number, Uint8Array | null>();
	let leftPacked = false;
	const bytesOf = (index: number): { bytes: Uint8Array; stride: number | undefined } | null => {
		const view = json.bufferViews?.[index];
		if (!view || !bin) return null;
		const packed = view.extensions?.EXT_meshopt_compression;
		if (!packed) {
			const from = view.byteOffset ?? 0;
			if (view.extensions || view.buffer !== 0 || from + view.byteLength > bin.byteLength) return null;
			return { bytes: bin.subarray(from, from + view.byteLength), stride: view.byteStride };
		}
		if (!unpacked.has(index)) {
			let out: Uint8Array | null = null;
			const from = packed.byteOffset ?? 0;
			if (!meshopt) leftPacked = true;
			else if (packed.buffer === 0 && from + packed.byteLength <= bin.byteLength) {
				try {
					out = new Uint8Array(packed.count * packed.byteStride);
					meshopt(out, packed.count, packed.byteStride, bin.subarray(from, from + packed.byteLength), packed.mode, packed.filter);
				} catch { out = null; }
			}
			unpacked.set(index, out);
		}
		const bytes = unpacked.get(index);
		return bytes ? { bytes, stride: packed.byteStride } : null;
	};
	const read = (index: number | undefined): Numbers => {
		const accessor = index === undefined ? undefined : json.accessors?.[index];
		const width = accessor ? WIDTHS[accessor.type] : undefined;
		const component = accessor ? COMPONENTS[accessor.componentType] : undefined;
		if (!accessor || !width || !component || accessor.sparse || accessor.bufferView === undefined || accessor.count < 1) return null;
		const source = bytesOf(accessor.bufferView);
		if (!source) return null;
		const stride = source.stride ?? width * component.bytes;
		const first = accessor.byteOffset ?? 0;
		if (first + stride * (accessor.count - 1) + width * component.bytes > source.bytes.byteLength) return null;
		const view = new DataView(source.bytes.buffer, source.bytes.byteOffset, source.bytes.byteLength);
		const scale = accessor.normalized && component.full !== 1 ? 1 / component.full : 1;
		const data = new Float32Array(accessor.count * width);
		for (let item = 0; item < accessor.count; item += 1) {
			for (let part = 0; part < width; part += 1) {
				const value = component.read(view, first + item * stride + part * component.bytes) * scale;
				data[item * width + part] = scale === 1 ? value : Math.max(value, -1);
			}
		}
		return { data, width };
	};
	return { read, leftPacked: () => leftPacked };
}

const seconds = (value: number) => `${value.toFixed(value < 10 ? 2 : 1)} s`;
const centimetres = (metres: number) => `${(metres * 100).toFixed(1)} cm`;

/**
 * Check a manifest and the GLB it names.
 *
 * @param manifestValue the parsed contents of the manifest
 * @param model the bytes of the GLB the manifest names
 * @param options a meshopt decoder, for models compressed that way
 */
export function checkRig(manifestValue: unknown, model: Uint8Array, options: RigCheckOptions = {}): RigReport {
	const errors: string[] = [];
	const warnings: string[] = [];
	const stats: RigReport["stats"] = { bytes: model.byteLength, nodes: 0, triangles: 0, drawCalls: 0, materials: 0, textures: 0, skins: 0, height: null, blended: null };
	const report = (clips: RigClipReport[] = []): RigReport => ({ ok: errors.length === 0, errors, warnings, stats, clips });

	const parsed = parseRigManifest(manifestValue);
	if ("error" in parsed) { errors.push(`Manifest: ${parsed.error}`); return report(); }
	const { manifest } = parsed;
	if (!/\.glb$/iu.test(manifest.model)) { errors.push("Deliver the model as a single .glb. A .gltf with separate files cannot be checked here."); return report(); }

	const glb = readGlb(model);
	if ("error" in glb) { errors.push(glb.error); return report(); }
	const { json, bin } = glb;
	const nodes = json.nodes ?? [];
	const { read, leftPacked } = accessorReader(json, bin, options.meshopt);
	stats.nodes = nodes.length;
	stats.materials = json.materials?.length ?? 0;
	stats.textures = json.images?.length ?? 0;
	stats.skins = json.skins?.length ?? 0;

	const unreadable = (json.extensionsRequired ?? []).filter((name) => !LOADABLE_EXTENSIONS.has(name));
	if (unreadable.length) {
		errors.push(`The model requires ${unreadable.join(", ")}, which the stage does not load. Export without it (no Draco, no KTX2 textures, no animation pointers).`);
	}

	// Where every node sits at rest.
	const world = new Array<Mat | undefined>(nodes.length);
	const parent = new Array<number | undefined>(nodes.length);
	const place = (index: number, above: Mat, from: number | undefined) => {
		const node = nodes[index];
		if (!node || world[index]) return;
		parent[index] = from;
		world[index] = multiply(above, localMatrix(node));
		for (const child of node.children ?? []) place(child, world[index]!, index);
	};
	for (const root of json.scenes?.[json.scene ?? 0]?.nodes ?? []) place(root, IDENTITY, undefined);

	// Size, weight and the box the whole model fits in. A skinned mesh is placed by its joints, not by its
	// own node: at rest every joint puts the mesh in the same place, so the first one is enough.
	const low: Vec = [Infinity, Infinity, Infinity];
	const high: Vec = [-Infinity, -Infinity, -Infinity];
	let unmeasured = false;
	const bending = { vertices: 0, shared: 0, unread: false };
	const placement = (node: GltfNode, matrix: Mat): Mat | null => {
		const skin = node.skin === undefined ? undefined : json.skins?.[node.skin];
		if (!skin) return matrix;
		const joint = world[skin.joints?.[0] ?? -1];
		if (!joint) return null;
		if (skin.inverseBindMatrices === undefined) return joint;
		const bind = read(skin.inverseBindMatrices);
		return bind?.width === 16 ? multiply(joint, Array.from(bind.data.subarray(0, 16))) : null;
	};
	const grow = (point: Vec) => {
		for (let axis = 0; axis < 3; axis += 1) { low[axis] = Math.min(low[axis], point[axis]); high[axis] = Math.max(high[axis], point[axis]); }
	};
	nodes.forEach((node, index) => {
		const matrix = world[index];
		const mesh = node.mesh === undefined ? undefined : json.meshes?.[node.mesh];
		if (!matrix || !mesh) return;
		const placed = placement(node, matrix);
		for (const primitive of mesh.primitives) {
			stats.drawCalls += 1;
			const position = json.accessors?.[primitive.attributes.POSITION];
			if ((primitive.mode ?? 4) === 4) {
				const count = primitive.indices === undefined ? position?.count : json.accessors?.[primitive.indices]?.count;
				stats.triangles += Math.floor((count ?? 0) / 3);
			}
			if (node.skin !== undefined && primitive.attributes.WEIGHTS_0 !== undefined) {
				const weights = read(primitive.attributes.WEIGHTS_0);
				if (weights?.width !== 4) bending.unread = true;
				else for (let item = 0; item < weights.data.length; item += 4) {
					bending.vertices += 1;
					if (Math.max(weights.data[item], weights.data[item + 1], weights.data[item + 2], weights.data[item + 3]) < 0.99) bending.shared += 1;
				}
			}
			const points = placed ? read(primitive.attributes.POSITION) : null;
			if (placed && points?.width === 3) {
				for (let item = 0; item < points.data.length; item += 3) grow(transform(placed, [points.data[item], points.data[item + 1], points.data[item + 2]]));
			} else if (placed && position?.componentType === 5126 && position.min?.length === 3 && position.max?.length === 3) {
				for (let corner = 0; corner < 8; corner += 1) {
					grow(transform(placed, [corner & 1 ? position.max[0] : position.min[0], corner & 2 ? position.max[1] : position.min[1], corner & 4 ? position.max[2] : position.min[2]]));
				}
			} else unmeasured = true;
		}
	});
	const height = high[1] - low[1];
	const measured = !unmeasured && height > 0;
	if (!measured && !unmeasured) { errors.push("The model has no geometry."); return report(); }
	stats.height = measured ? height : null;
	const centre: Vec = [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2];
	if (!measured) {
		warnings.push(leftPacked()
			? "The model is meshopt-compressed and this check was given no decoder, so its size, its face screen and its loops were not measured. `bun web/scripts/check-keating-bot-rig.ts` decodes it."
			: "Some of the geometry is stored in a way this check cannot read, so the model's size and where it stands were not measured.");
	}

	if (bending.vertices > 0 && !bending.unread) {
		stats.blended = bending.shared / bending.vertices;
		if (stats.blended > RIG_BLENDED_SKIN_LIMIT) {
			warnings.push(`${Math.round(stats.blended * 100)}% of the skin is pulled by more than one joint, so hard parts will bend. Keating Bot is a robot: bind the torso, head, cuffs and boots to one joint each, and leave only the joints between them shared.`);
		}
	}
	if (stats.bytes > RIG_BUDGET.bytes) warnings.push(`The file is ${(stats.bytes / 1e6).toFixed(2)} MB; the budget is ${(RIG_BUDGET.bytes / 1e6).toFixed(1)} MB. It is fetched at the start of a call.`);
	if (stats.triangles > RIG_BUDGET.triangles) warnings.push(`${stats.triangles.toLocaleString("en")} triangles; the budget is ${RIG_BUDGET.triangles.toLocaleString("en")}.`);
	if (stats.drawCalls > RIG_BUDGET.drawCalls) warnings.push(`${stats.drawCalls} draw calls (one per mesh part); the budget is ${RIG_BUDGET.drawCalls}. Join parts that never move apart and share a material.`);
	if (stats.textures > RIG_BUDGET.textures) warnings.push(`${stats.textures} textures; the budget is ${RIG_BUDGET.textures} small ones. Flat colours need none.`);
	if (measured && Math.abs(low[1]) > height * 0.02) warnings.push(`The feet are ${centimetres(Math.abs(low[1]))} ${low[1] > 0 ? "above" : "below"} y = 0. The stage stands the model on the desk anyway, but its clips are easier to author with the ground at zero.`);

	// The joints the stage reaches for by name. The loader replaces spaces and drops . : / [ ] in names, and
	// renames duplicates, so a name has to be plain and used once to be found.
	const find = (label: string, name: string | undefined, required: boolean): number | undefined => {
		if (!name) return undefined;
		const fail = (message: string) => { (required ? errors : warnings).push(message); return undefined; };
		if (!/^[\w-]+$/u.test(name)) return fail(`\`nodes.${label}\` is "${name}". Use letters, digits, _ and - only: other characters are changed when the model loads.`);
		const matches = nodes.flatMap((node, index) => (node.name === name ? [index] : []));
		if (matches.length === 0) return fail(`The model has no node named "${name}" (\`nodes.${label}\`).`);
		if (matches.length > 1) return fail(`${matches.length} nodes are named "${name}" (\`nodes.${label}\`). The name has to be unique.`);
		return matches[0];
	};
	const head = find("head", manifest.nodes.head, true);
	const screen = find("faceScreen", manifest.nodes.faceScreen, true);
	const antenna = find("antenna", manifest.nodes.antenna, false);
	const earLeft = find("earLeft", manifest.nodes.earLeft, false);
	const earRight = find("earRight", manifest.nodes.earRight, false);
	const under = (index: number | undefined, ancestor: number | undefined) => {
		for (let at = index === undefined ? undefined : parent[index]; at !== undefined; at = parent[at]) if (at === ancestor) return true;
		return false;
	};
	const position = (index: number): Vec => transform(world[index] ?? IDENTITY, [0, 0, 0]);

	if (head !== undefined && screen !== undefined && !under(screen, head)) {
		errors.push(`"${manifest.nodes.faceScreen}" is not a child of "${manifest.nodes.head}", so the face would stay behind when the head turns.`);
	}
	for (const [label, index] of [["antenna", antenna], ["earLeft", earLeft], ["earRight", earRight]] as const) {
		if (index !== undefined && head !== undefined && !under(index, head)) warnings.push(`\`nodes.${label}\` is not a child of the head, so it will not turn with it.`);
	}
	if (earLeft !== undefined && earRight !== undefined && position(earLeft)[0] <= position(earRight)[0]) {
		warnings.push("The left ear is not on +X. Left and right are the character's own: with the bot facing +Z, its left is +X (the viewer's right).");
	}

	// The face screen: a mesh with texture coordinates that cover the screen, upright and unmirrored.
	if (screen !== undefined) {
		const primitive = json.meshes?.[nodes[screen].mesh ?? -1]?.primitives[0];
		if (!primitive) errors.push(`"${manifest.nodes.faceScreen}" has no mesh. It must be the blank screen the stage paints the face on.`);
		else if (primitive.attributes.TEXCOORD_0 === undefined) errors.push(`"${manifest.nodes.faceScreen}" has no texture coordinates, so the face cannot be painted on it.`);
		else {
			if (measured && position(screen)[2] <= centre[2]) warnings.push("The face screen is not on the +Z side of the model. The bot must face +Z.");
			const uv = read(primitive.attributes.TEXCOORD_0);
			const points = read(primitive.attributes.POSITION);
			if (!uv || !points || uv.width !== 2 || points.width !== 3) warnings.push("The face screen's texture coordinates are packed or compressed and were not checked. Look at the face in the stage.");
			else {
				const count = Math.min(uv.data.length / 2, points.data.length / 3);
				const ends = { left: 0, right: 0, top: 0, bottom: 0 };
				for (let item = 1; item < count; item += 1) {
					if (uv.data[item * 2] < uv.data[ends.left * 2]) ends.left = item;
					if (uv.data[item * 2] > uv.data[ends.right * 2]) ends.right = item;
					if (uv.data[item * 2 + 1] < uv.data[ends.top * 2 + 1]) ends.top = item;
					if (uv.data[item * 2 + 1] > uv.data[ends.bottom * 2 + 1]) ends.bottom = item;
				}
				const u = [uv.data[ends.left * 2], uv.data[ends.right * 2]];
				const v = [uv.data[ends.top * 2 + 1], uv.data[ends.bottom * 2 + 1]];
				if (u[0] < -0.01 || u[1] > 1.01 || v[0] < -0.01 || v[1] > 1.01 || u[0] > 0.06 || u[1] < 0.94 || v[0] > 0.06 || v[1] < 0.94) {
					warnings.push(`The face screen's texture coordinates run ${u[0].toFixed(2)}–${u[1].toFixed(2)} across and ${v[0].toFixed(2)}–${v[1].toFixed(2)} down. They should fill 0–1 both ways, or the face is cropped or shrunk.`);
				}
				const at = (item: number): Vec => transform(world[screen]!, [points.data[item * 3], points.data[item * 3 + 1], points.data[item * 3 + 2]]);
				if (at(ends.top)[1] <= at(ends.bottom)[1]) errors.push("The face screen's texture coordinates are upside down: v = 0 must be the top edge of the screen (the glTF convention).");
				if (at(ends.left)[0] >= at(ends.right)[0]) errors.push("The face screen's texture coordinates are mirrored: u = 0 must be the viewer's left edge of the screen (−X with the bot facing +Z).");
			}
		}
	}

	// The clips. Every state resolves to something because `idle` is required; what matters is that the names exist.
	const animations = json.animations ?? [];
	const length = (animation: GltfAnimation): number | null => {
		let longest: number | null = null;
		for (const sampler of animation.samplers) {
			const end = json.accessors?.[sampler.input]?.max?.[0];
			if (typeof end === "number") longest = Math.max(longest ?? 0, end);
		}
		return longest;
	};
	const named = new Set(Object.values(manifest.clips));
	for (const name of named) {
		const matches = animations.filter((animation) => animation.name === name).length;
		if (matches === 0) errors.push(`The model has no animation named "${name}". It has: ${animations.map((animation) => animation.name ?? "(unnamed)").join(", ") || "none"}.`);
		else if (matches > 1) warnings.push(`${matches} animations are named "${name}"; the first is used.`);
	}
	const clips = LIVE_CHARACTER_STATES.map((state): RigClipReport => {
		const { clip, from } = rigClipFor(manifest, state);
		const animation = animations.find((candidate) => candidate.name === clip);
		return { state, clip, from, seconds: animation ? length(animation) : null };
	});

	for (const { state, clip, from, seconds: duration } of clips) {
		const animation = animations.find((candidate) => candidate.name === clip);
		if (from !== state || !animation) continue;
		if (animation.channels.some((channel) => channel.target.path === "weights")) {
			warnings.push(`"${clip}" animates morph targets. The stage paints the face itself, so shapes for eyes and mouth are not needed.`);
		}
		if (LIVE_ONE_SHOT_STATES.has(state)) {
			const hold = (LIVE_MOMENT_MS as Partial<Record<LiveCharacterState, number>>)[state];
			if (hold && duration !== null && duration * 1000 > hold + 50) {
				warnings.push(`"${clip}" lasts ${seconds(duration)} but the stage holds that moment for ${seconds(hold / 1000)}, so its end will be cut off.`);
			}
			continue;
		}
		// A loop has to come back to where it began, or it jumps every time round.
		const jumps = new Set<string>();
		for (const channel of animation.channels) {
			const sampler = animation.samplers[channel.sampler];
			const values = sampler ? read(sampler.output) : null;
			const keys = sampler ? json.accessors?.[sampler.input]?.count ?? 0 : 0;
			if (!values || keys < 2) continue;
			// Cubic splines store a tangent either side of each value.
			const each = sampler.interpolation === "CUBICSPLINE" ? 3 : 1;
			const first = (each === 3 ? 1 : 0) * values.width;
			const last = ((keys - 1) * each + (each === 3 ? 1 : 0)) * values.width;
			let apart = 0;
			let opposite = 0;
			for (let part = 0; part < values.width; part += 1) {
				apart = Math.max(apart, Math.abs(values.data[first + part] - values.data[last + part]));
				opposite = Math.max(opposite, Math.abs(values.data[first + part] + values.data[last + part]));
			}
			// A rotation and its negative are the same turn.
			if (channel.target.path === "rotation") apart = Math.min(apart, opposite);
			// A move is judged in the model's own size: a joint under a scaled parent counts in that parent's units.
			let allowed = 0.004;
			if (channel.target.path === "translation") {
				if (!measured) continue;
				const above = world[parent[channel.target.node ?? -1] ?? -1] ?? IDENTITY;
				allowed = height * 0.004 / (Math.hypot(above[0], above[1], above[2]) || 1);
			}
			if (apart > allowed) jumps.add(nodes[channel.target.node ?? -1]?.name ?? "a node");
		}
		if (jumps.size) warnings.push(`"${clip}" loops but does not end where it starts (${[...jumps].slice(0, 4).join(", ")}${jumps.size > 4 ? ", …" : ""}). It will jump each time round.`);
	}

	return report(clips);
}

/** The report as lines of text, for a terminal. */
export function describeRigReport(report: RigReport): string {
	const { stats } = report;
	const lines = [
		`${(stats.bytes / 1e6).toFixed(2)} MB, ${stats.triangles.toLocaleString("en")} triangles, ${stats.drawCalls} draw calls, ${stats.nodes} nodes, ${stats.materials} materials, ${stats.textures} textures${stats.skins ? `, ${stats.skins} skins` : ""}${stats.blended === null ? "" : `, ${Math.round(stats.blended * 100)}% of the skin shared between joints`}${stats.height === null ? "" : `, ${centimetres(stats.height)} tall`}`,
	];
	if (report.clips.length) {
		lines.push("", "State         Clip");
		for (const { state, clip, from, seconds: duration } of report.clips) {
			lines.push(`${state.padEnd(13)} ${clip}${duration === null ? "" : ` (${seconds(duration)})`}${from === state ? "" : `  — no clip of its own, uses ${from}`}`);
		}
	}
	if (report.errors.length) lines.push("", ...report.errors.map((error) => `ERROR    ${error}`));
	if (report.warnings.length) lines.push("", ...report.warnings.map((warning) => `WARNING  ${warning}`));
	lines.push("", report.ok ? (report.warnings.length ? "The stage will use this model. The warnings are worth fixing." : "The stage will use this model.") : "The stage would fall back to the stop-motion bot.");
	return lines.join("\n");
}
