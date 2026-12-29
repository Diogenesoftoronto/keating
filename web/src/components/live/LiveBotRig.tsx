import { useEffect, useRef, type RefObject } from "react";

import {
	LIVE_ONE_SHOT_STATES,
	liveFace,
	rigClipFor,
	type KeatingBotRigManifest,
	type LiveAttention,
	type LiveCharacterState,
	type LiveLevels,
} from "../../keating/live-character";
import type { LiveBoardKind } from "../../keating/live-board";
import { STANDARD_LOOK, type CurrentBotLook } from "../../keating/habits/bot-look";
import { dressModel } from "../companion/bot-model";
import { redrawFace } from "../companion/faces";
import { useBotLook } from "../companion/use-bot-look";
import { attachBotTools } from "./bot-tools";
import { drawSurprise, surpriseFrame, type Surprise } from "./bot-surprises";
import { BOT_FACE_SIZE, BOT_SCREEN, drawBotFace, drawnFace, screenPose } from "./bot-face";

/**
 * The rigged Keating Bot, in WebGL.
 *
 * This is the slot the 3D model goes into. It is given a manifest and a GLB and
 * needs nothing else from the artwork: it frames whatever it loads by its
 * bounding box, plays the clip the manifest names for each state, paints the
 * face onto the model's blank screen, and turns the head towards whatever the
 * bot is attending to. Loaded lazily, so three.js is only fetched for a call
 * that has a model to show.
 */
export interface LiveBotRigProps {
	manifest: KeatingBotRigManifest;
	/** The directory the manifest came from, with a trailing slash. */
	baseUrl: string;
	state: LiveCharacterState;
	card?: LiveBoardKind;
	attention: LiveAttention;
	/** False under reduced motion: each state is shown as a still pose. */
	motion: boolean;
	readLevels: () => LiveLevels;
	onReady: () => void;
	/** The model could not be shown; the stage goes back to the sprites. */
	onUnavailable: (reason: string) => void;
}

type Three = typeof import("three");
type Live = RefObject<LiveBotRigProps & { look: CurrentBotLook }>;

/** How far the head turns towards the board or the learner's shared view, in radians. */
const LOOK = { board: { yaw: 0.44, pitch: 0.04 }, shared: { yaw: -0.34, pitch: 0.2 }, learner: { yaw: 0, pitch: 0 } } as const;

async function startRig(THREE: Three, canvas: HTMLCanvasElement, live: Live, cancelled: () => boolean, controls: HTMLDivElement | null = null, boots: HTMLButtonElement | null = null): Promise<() => void> {
	const [{ GLTFLoader }, { RoomEnvironment }, { MeshoptDecoder }] = await Promise.all([
		import("three/addons/loaders/GLTFLoader.js"),
		import("three/addons/environments/RoomEnvironment.js"),
		import("three/addons/libs/meshopt_decoder.module.js"),
	]);
	const { manifest, baseUrl } = live.current;
	// Meshopt is the one compression the stage reads: its decoder is a few kilobytes. Draco and KTX2 are not loaded.
	const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(baseUrl + manifest.model);
	if (cancelled()) return () => {};

	const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "low-power" });
	renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	renderer.toneMapping = THREE.NeutralToneMapping;
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = THREE.PCFShadowMap;

	const scene = new THREE.Scene();
	const pmrem = new THREE.PMREMGenerator(renderer);
	const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
	scene.environment = environment;
	scene.environmentIntensity = 0.48;

	// Whatever the model's size and origin, stand it on the ground at the centre.
	const model = gltf.scene;
	scene.add(model);
	model.updateMatrixWorld(true);
	const bounds = new THREE.Box3().setFromObject(model);
	const size = bounds.getSize(new THREE.Vector3());
	const centre = bounds.getCenter(new THREE.Vector3());
	if (!(size.y > 0)) throw new Error("The model has no geometry.");
	model.position.set(model.position.x - centre.x, model.position.y - bounds.min.y, model.position.z - centre.z);
	const height = size.y;
	model.traverse((object) => {
		if ((object as import("three").Mesh).isMesh) { object.castShadow = true; object.frustumCulled = false; }
	});

	const head = model.getObjectByName(manifest.nodes.head);
	if (!head) throw new Error(`The model has no node named ${manifest.nodes.head}.`);
	const screen = model.getObjectByName(manifest.nodes.faceScreen) as import("three").Mesh | undefined;
	if (!screen?.isMesh) throw new Error(`The model has no mesh named ${manifest.nodes.faceScreen}.`);
	const antenna = manifest.nodes.antenna ? model.getObjectByName(manifest.nodes.antenna) : undefined;
	const ears = [manifest.nodes.earLeft, manifest.nodes.earRight].flatMap((name) => {
		const ear = name ? model.getObjectByName(name) : undefined;
		return ear ? [{ ear, turn: new THREE.Quaternion() }] : [];
	});

	// Track the dividing line between the physical keys. The transparent
	// hit areas extend outwards so even a small bot has two usable targets.
	const aquarium = model.getObjectByName("Aquarium");
	const disco = model.getObjectByName("Disco");
	const keys = aquarium && disco ? [aquarium, disco].map(node => ({ node, z: node.position.z })) : [];
	const centreKey = new THREE.Vector3();
	const edge = new THREE.Vector3();
	let active: { name: Surprise; start: number } | undefined;
	const surprise = (event: MouseEvent) => {
		const name = (event.target as HTMLElement).closest("button")?.value;
		if (name === "Aquarium" || name === "Disco") {
			active = { name, start: performance.now() };
			if (!frameId) paint(0, false);
		}
	};

	// The face: a canvas the stage paints, shown on the screen and lit from within.
	const faceCanvas = document.createElement("canvas");
	faceCanvas.width = BOT_FACE_SIZE.width;
	faceCanvas.height = BOT_FACE_SIZE.height;
	const faceContext = faceCanvas.getContext("2d");
	if (!faceContext) throw new Error("No 2D canvas for the face.");
	const faceTexture = new THREE.CanvasTexture(faceCanvas);
	faceTexture.colorSpace = THREE.SRGBColorSpace;
	faceTexture.flipY = false; // glTF texture coordinates start at the top.
	const faceMaterial = new THREE.MeshPhysicalMaterial({ specularIntensity: 0.14, map: faceTexture, emissive: 0xffffff, emissiveMap: faceTexture, emissiveIntensity: 0.5, roughness: 0.38, metalness: 0 });
	screen.material = faceMaterial;
	screen.castShadow = false;

	const key = new THREE.DirectionalLight(0xfff5e7, 2.25);
	key.position.set(height * 0.85, height * 2.1, height * 1.8);
	key.castShadow = true;
	key.shadow.mapSize.set(1024, 1024);
	key.shadow.camera.left = key.shadow.camera.bottom = -height * 1.3;
	key.shadow.camera.right = key.shadow.camera.top = height * 1.3;
	key.shadow.camera.near = height * 0.1;
	key.shadow.camera.far = height * 8;
	key.shadow.bias = -0.0008;
	key.shadow.radius = 5;
	scene.add(key);
	// Only the shadow is drawn on the ground: the desk itself belongs to the page behind the canvas.
	const ground = new THREE.Mesh(new THREE.PlaneGeometry(height * 8, height * 8), new THREE.ShadowMaterial({ opacity: 0.16 }));
	ground.rotation.x = -Math.PI / 2;
	ground.receiveShadow = true;
	scene.add(ground);

	// The same framing as the sprites, so swapping one for the other never moves the bot: feet near
	// the bottom of the box, room above the antenna, and a slight look down onto the desk.
	const frame = height * 1.26;
	const fov = 26;
	const camera = new THREE.PerspectiveCamera(fov, 1, height * 0.05, height * 60);
	const distance = frame / 2 / Math.tan((fov / 2) * Math.PI / 180);
	camera.position.set(0, frame * 0.42 + height * 0.14, distance);
	camera.lookAt(0, frame * 0.42, 0);

	const updateTools = attachBotTools(model, faceTexture);
	const outfit = dressModel(model, BOT_SCREEN);
	scene.add(...outfit.pieces);
	const mixer = new THREE.AnimationMixer(model);
	// Walk is optional and owns separate joints, so a lap can run under
	// speech, gaze and gestures without becoming a conversation state.
	const walkClip = THREE.AnimationClip.findByName(gltf.animations, "Walk");
	const walk = walkClip && model.getObjectByName("Walker")
		? mixer.clipAction(walkClip).setLoop(THREE.LoopOnce, 1) : null;
	const grounded = () => !["arriving", "leaving", "connecting", "troubled"].includes(live.current.state);
	const walkAround = () => {
		if (live.current.motion && grounded() && walk && !walk.isRunning()) walk.reset().play();
	};
	const actions = new Map<string, import("three").AnimationAction>();
	const actionFor = (state: LiveCharacterState) => {
		const { clip: name, from } = rigClipFor(manifest, state);
		const clip = THREE.AnimationClip.findByName(gltf.animations, name) ?? THREE.AnimationClip.findByName(gltf.animations, manifest.clips.idle);
		if (!clip) throw new Error(`The model has no clip named ${name}, and no ${manifest.clips.idle} to fall back to.`);
		let action = actions.get(clip.name);
		if (!action) { action = mixer.clipAction(clip); actions.set(clip.name, action); }
		const once = clip.name === name && LIVE_ONE_SHOT_STATES.has(from);
		action.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
		action.clampWhenFinished = true;
		return { action, once, clip };
	};
	actionFor("idle"); // Fail now, not mid-call, if the one required clip is missing.

	let shown: LiveCharacterState | null = null;
	let current: import("three").AnimationAction | null = null;
	const show = (state: LiveCharacterState, moving: boolean) => {
		const { action, once, clip } = actionFor(state);
		if (action !== current || once) {
			action.reset();
			if (moving) { action.fadeIn(0.28).play(); current?.fadeOut(0.28); }
			else { mixer.stopAllAction(); action.play(); action.time = once ? clip.duration : 0; }
			current = action;
		}
		shown = state;
	};

	// What the stage adds on top of the clips. The mixer only writes a joint when its animated value
	// changes, so each frame first takes last frame's addition back off, then lays the new one on.
	const look = { yaw: 0, pitch: 0 };
	const headTurn = new THREE.Quaternion();
	const antennaTurn = new THREE.Quaternion();
	const undo = new THREE.Quaternion();
	const euler = new THREE.Euler();
	let faceKey = "";
	let display: ReturnType<typeof screenPose> | undefined;
	let seconds = 0;
	const paint = (delta: number, moving: boolean) => {
		const { state, attention, readLevels, look: worn } = live.current;
		if (state !== shown) show(state, moving);
		if (outfit.wear(worn)) faceKey = "";
		const effect = surpriseFrame(active, performance.now(), moving);
		if (!effect) active = undefined;
		for (const { node, z } of keys) {
			node.position.z = z - (effect?.name === node.name && effect.pressed ? 3 : 0);
		}
		const levels = moving ? readLevels() : { input: 0, output: 0 };
		head.quaternion.multiply(undo.copy(headTurn).invert());
		antenna?.quaternion.multiply(undo.copy(antennaTurn).invert());
		for (const { ear, turn } of ears) ear.quaternion.multiply(undo.copy(turn).invert());
		if (walk?.isRunning() && (!live.current.motion || !grounded())) walk.stop();
		mixer.update(moving ? delta : 0);
		if (boots) boots.hidden = !walk || !live.current.motion || !grounded() || walk.isRunning();
		updateTools?.(state, live.current.card, seconds, moving ? delta : 0);

		// On top of the clip: the head follows attention and nods a little with the voice.
		const target = LOOK[attention];
		const ease = moving ? 1 - Math.exp(-delta * 6) : 1;
		look.yaw += (target.yaw - look.yaw) * ease;
		look.pitch += (target.pitch - look.pitch) * ease;
		euler.set(look.pitch + levels.output * 0.05 + Math.sin(seconds * 8.5) * 0.025 * levels.output, look.yaw, Math.sin(seconds * 5.3) * 0.02 * levels.output + (effect?.beat ?? 0) * 0.105);
		head.quaternion.multiply(headTurn.setFromEuler(euler)).normalize();
		if (antenna) {
			euler.set(0, 0, Math.sin(seconds * 13) * 0.14 * levels.output + Math.sin(seconds * 5) * 0.06 * levels.input);
			antenna.quaternion.multiply(antennaTurn.setFromEuler(euler)).normalize();
		}
		for (const { ear, turn } of ears) ear.quaternion.multiply(turn.setFromEuler(euler.set(levels.input * 0.5, 0, 0))).normalize();

		display = screenPose(liveFace(state, attention, seconds, levels, !moving), state, display, moving ? delta : 0);
		const face = display;
		// A face set may have a movement of its own, which the classic face has no need to redraw for.
		const beat = worn.face === STANDARD_LOOK.face ? 0 : Math.floor(seconds * 12) / 3;
		const nextKey = `${beat}:${effect?.name}:${effect?.time}:${face.arc.toFixed(2)}:${face.lift.toFixed(2)}:${face.widen.toFixed(2)}:${face.eyeOpen.toFixed(1)}:${face.gazeX.toFixed(2)}:${face.gazeY.toFixed(2)}:${face.mouthOpen.toFixed(2)}:${face.smile.toFixed(1)}`;
		if (nextKey !== faceKey) {
			faceKey = nextKey;
			drawBotFace(faceContext, BOT_FACE_SIZE.width, BOT_FACE_SIZE.height, face, outfit.light, redrawFace(worn.face, drawnFace(face), beat));
			if (effect) drawSurprise(faceContext, effect.name, effect.time);
			faceTexture.needsUpdate = true;
		}
		outfit.follow(camera);
		renderer.render(scene, camera);
		if (controls && aquarium && disco) {
			centreKey.setFromMatrixPosition(aquarium.matrixWorld).lerp(edge.setFromMatrixPosition(disco.matrixWorld), 0.5).project(camera);
			controls.style.left = ((1 + centreKey.x) * 50).toFixed(2) + "%";
			controls.style.top = ((1 - centreKey.y) * 50).toFixed(2) + "%";
			controls.hidden = false;
		}
	};

	const resize = () => {
		const width = Math.max(1, canvas.clientWidth);
		const heightPx = Math.max(1, canvas.clientHeight);
		renderer.setSize(width, heightPx, false);
		camera.aspect = width / heightPx;
		camera.updateProjectionMatrix();
	};
	resize();

	let frameId = 0;
	let last = performance.now();
	let visible = true;
	const running = () => live.current.motion && visible && !document.hidden;
	const tick = (now: number) => {
		const delta = Math.min((now - last) / 1000, 0.1);
		last = now;
		seconds += delta;
		paint(delta, live.current.motion);
		frameId = running() ? requestAnimationFrame(tick) : 0;
	};
	const wake = () => {
		cancelAnimationFrame(frameId);
		frameId = 0;
		last = performance.now();
		if (running()) frameId = requestAnimationFrame(tick);
		else paint(0, false);
	};
	const resizer = new ResizeObserver(() => { resize(); if (!frameId) paint(0, false); });
	resizer.observe(canvas);
	const watcher = new IntersectionObserver((entries) => { visible = entries.some((entry) => entry.isIntersecting); wake(); });
	watcher.observe(canvas);
	document.addEventListener("visibilitychange", wake);
	const lost = (event: Event) => { event.preventDefault(); live.current.onUnavailable("The graphics context was lost."); };
	canvas.addEventListener("webglcontextlost", lost);
	// Without motion nothing ticks, so a change of state or attention has to be painted when it happens.
	const still = window.setInterval(() => {
		if (frameId) return;
		if (running()) wake();
		else if (live.current.state !== shown || !live.current.motion) paint(0, false);
	}, 250);

	boots?.addEventListener("click", walkAround);
	controls?.addEventListener("click", surprise);
	wake();
	live.current.onReady();

	return () => {
		cancelAnimationFrame(frameId);
		boots?.removeEventListener("click", walkAround);
		if (boots) boots.hidden = true;
		controls?.removeEventListener("click", surprise);
		if (controls) controls.hidden = true;
		window.clearInterval(still);
		resizer.disconnect();
		watcher.disconnect();
		document.removeEventListener("visibilitychange", wake);
		canvas.removeEventListener("webglcontextlost", lost);
		mixer.stopAllAction();
		scene.traverse((object) => {
			const mesh = object as import("three").Mesh;
			if (!mesh.isMesh) return;
			if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
			mesh.geometry.dispose();
			for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.dispose();
		});
		outfit.dispose();
		faceTexture.dispose();
		environment.dispose();
		pmrem.dispose();
		renderer.dispose();
	};
}

export default function LiveBotRig(props: LiveBotRigProps) {
	const boots = useRef<HTMLButtonElement>(null);
	const controls = useRef<HTMLDivElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const look = useBotLook();
	const live = useRef({ ...props, look });
	live.current = { ...props, look };
	const { manifest, baseUrl } = props;

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		let cancelled = false;
		let dispose = () => {};
		void (async () => {
			try {
				const THREE = await import("three");
				if (cancelled) return;
				const stop = await startRig(THREE, canvas, live, () => cancelled, controls.current, boots.current);
				if (cancelled) stop(); else dispose = stop;
			} catch (error) {
				if (!cancelled) live.current.onUnavailable(error instanceof Error ? error.message : String(error));
			}
		})();
		return () => { cancelled = true; dispose(); };
	}, [manifest, baseUrl]);

	return <>
		<canvas ref={canvasRef} className="lv-rig" aria-hidden="true"/>
		<button ref={boots} type="button" className="lv-boots" hidden aria-label="Take Keating Bot for a walk" title="Take a walk"/>
		<div ref={controls} className="lv-chest" hidden>
			<button type="button" value="Aquarium" aria-label="Keating Bot aquarium" title="Go fishing"/>
			<button type="button" value="Disco" aria-label="Keating Bot disco" title="Disco break"/>
		</div>
	</>;
}
