import { expect, test } from "bun:test";
import { AnimationMixer, LoopOnce, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { attachBotTools } from "../components/live/bot-tools";

test("the desk lap keeps one sole planted, clears the desk and returns to rest without firing the jets", async () => {
	const glb = await Bun.file(new URL("../../public/models/keating-bot/keating-bot.glb", import.meta.url)).arrayBuffer();
	const loader = new GLTFLoader().register(() => ({ name: "testBadge", loadTexture: async () => new Texture() }));
	const { scene, animations } = await loader.parseAsync(glb, "");
	const clip = animations.find(c => c.name === "Walk")!;
	const updateTools = attachBotTools(scene, new Texture())!;
	const mixer = new AnimationMixer(scene);
	const walk = mixer.clipAction(clip).setLoop(LoopOnce, 1);
	walk.clampWhenFinished = true;
	const boots = ["BootLeft", "BootRight"].map(name => scene.getObjectByName(name)!);
	const hips = scene.getObjectByName("Hips")!;
	const dock = scene.getObjectByName("JetDock")!;
	const origin = hips.getWorldPosition(new Vector3());
	// Track two tread contacts per boot. A foot that spins in place still slips.
	const contacts = () => boots.map(boot => [-21, 39].map(z => new Vector3(0, -24, z).applyMatrix4(boot.matrixWorld)));
	scene.updateMatrixWorld(true);
	const start = contacts();
	let previous = start;
	let minY = 0, maxGap = 0, worstSlide = 0, excursion = 0;
	const lifts = [0, 0];
	walk.play();
	// Include interpolated poses between the 30 Hz keys in the GLB.
	for (let i = 0; i <= Math.ceil(clip.duration * 120); i++) {
		mixer.setTime(i / 120);
		updateTools("idle", undefined, i / 120, 1 / 120);
		scene.updateMatrixWorld(true);
		if (dock.children.some(part => part.visible)) throw new Error("Walk deployed the jetpack");
		const current = contacts();
		const heights = current.map(sole => Math.max(...sole.map(point => point.y)));
		const grounded = heights[0] < heights[1] ? 0 : 1;
		for (const [foot, sole] of current.entries()) {
			minY = Math.min(minY, ...sole.map(point => point.y));
			lifts[foot] = Math.max(lifts[foot], Math.min(...sole.map(point => point.y)));
		}
		maxGap = Math.max(maxGap, heights[grounded]);
		worstSlide = Math.max(worstSlide, ...current[grounded].map((point, j) => point.distanceTo(previous[grounded][j])));
		excursion = Math.max(excursion, hips.getWorldPosition(new Vector3()).distanceTo(origin));
		previous = current;
	}
	// The scene is measured in metres.
	expect(minY).toBeGreaterThan(-0.0005);
	expect(maxGap).toBeLessThan(0.0005);
	expect(worstSlide).toBeLessThan(0.0005);
	expect(Math.min(...lifts)).toBeGreaterThan(0.01);
	expect(excursion).toBeGreaterThan(0.18);
	expect(hips.getWorldPosition(new Vector3()).distanceTo(origin)).toBeLessThan(0.0001);
	for (const [foot, sole] of previous.entries()) {
		for (const [j, point] of sole.entries()) expect(point.distanceTo(start[foot][j])).toBeLessThan(0.0001);
	}
});
