import { expect, test } from "bun:test";
import { AnimationMixer, InstancedMesh, Mesh, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { attachBotTools, toolsFor } from "../components/live/bot-tools";
import { RIG_BUDGET } from "../keating/live-rig-check";

async function rig(file = "keating-bot") {
	const glb = await Bun.file(new URL(`../../public/models/keating-bot/${file}.glb`, import.meta.url)).arrayBuffer();
	// Exercise the shipped skeleton, sockets and animations without a browser image decoder.
	const loader = new GLTFLoader().register(() => ({ name: "testBadge", loadTexture: async () => new Texture() }));
	const { scene, animations } = await loader.parseAsync(glb, "");
	const mixer = new AnimationMixer(scene);
	const screen = new Texture();
	const update = attachBotTools(scene, screen);
	function sample(name: string, seconds: number) {
		mixer.stopAllAction();
		mixer.clipAction(animations.find(clip => clip.name === name)!).play();
		mixer.update(seconds);
		scene.updateMatrixWorld(true);
	}
	return { scene, screen, sample, update };
}

test("relaxed thumbs point forward and wave thumbs point towards the head", async () => {
	const { scene, sample } = await rig();
	sample("Idle", 0);
	for (const side of ["Left", "Right"]) {
		const thumb = scene.getObjectByName("Thumb" + side)!;
		const palm = scene.getObjectByName("Palm" + side)!;
		expect(thumb.getWorldPosition(new Vector3()).z).toBeGreaterThan(palm.getWorldPosition(new Vector3()).z);
	}
	for (const [clip, side, sign] of [["Greet", "Right", -1], ["Goodbye", "Left", 1]] as const) {
		sample(clip, 0.52);
		const palm = scene.getObjectByName("Palm" + side)!;
		const thumb = scene.getObjectByName("Thumb" + side)!;
		const hand = thumb.getWorldPosition(new Vector3()).sub(palm.getWorldPosition(new Vector3()));
		expect(hand.x * sign).toBeLessThan(0);
		expect(new Vector3(0, 0, 1).transformDirection(palm.matrixWorld).z).toBeGreaterThan(0.7);
	}
});

test("the same pencil changes hands, the lens shares the live screen and the tools clear on interruption", async () => {
	const { scene, update, screen, sample } = await rig();
	sample("Think", 0.5);
	update!("thinking", undefined, 1, 0);
	const pencil = scene.getObjectByName("pencil")!;
	expect(pencil.parent?.name).toBe("SocketRight");
	sample("Present", 1);
	update!("presenting", "question", 2, 0);
	expect(pencil.parent?.name).toBe("SocketLeft");
	expect(pencil.visible).toBe(true);
	expect(scene.getObjectByName("question")?.visible).toBe(true);
	update!("presenting", "flashcards", 3, 0);
	expect(scene.getObjectByName("question")?.visible).toBe(false);
	expect(scene.getObjectByName("flashcards")?.parent?.name).toBe("SocketRight");
	expect(toolsFor("presenting", "steps")).toEqual(toolsFor("presenting", "diagram"));
	sample("Watch", 0.5);
	update!("watching", undefined, 4, 0.05);
	const lens = scene.getObjectByName("magnifier")!.children[0] as Mesh;
	expect(lens.visible).toBe(false);
	update!("watching", undefined, 4.5, 0);
	expect(lens.visible).toBe(true);
	expect(lens.material).toMatchObject({ map: screen });
	expect(pencil.visible).toBe(false);
	update!("listening", undefined, 5, 0);
	expect(lens.parent?.visible).toBe(false);
	expect((await rig("blockout")).update).toBeUndefined();
});

test("the jetpack follows the actual hip lift and retracts on landing", async () => {
	const { scene, update, sample } = await rig();
	const dock = scene.getObjectByName("JetDock")!;
	sample("Greet", 0.65);
	update!("arriving", undefined, 0.65, 0.04);
	expect(dock.children.filter(part => part.visible)).toHaveLength(2);
	expect(scene.position.z).toBeLessThan(0);
	sample("Greet", 2.1);
	update!("arriving", undefined, 2.1, 0.04);
	expect(dock.children.some(part => part.visible)).toBe(false);
	expect(scene.position.z).toBeCloseTo(0);
	sample("Goodbye", 0.76);
	update!("leaving", undefined, 3, 0);
	expect(dock.children.filter(part => part.visible)).toHaveLength(1);
});

test("each outfit fits the draw and triangle budgets, including instanced engines", async () => {
	const { scene, update, sample } = await rig();
	for (const [clip, state, card] of [
		["Greet", "arriving"], ["Present", "presenting", "note"], ["Present", "presenting", "question"],
		["Present", "presenting", "flashcards"], ["Present", "presenting", "diagram"],
		["Watch", "watching"], ["Celebrate", "celebrating"], ["Idle", "idle"],
	] as const) {
		sample(clip, 0.7);
		update!(state, card, 1, 0.3);
		let draws = 0, triangles = 0;
		scene.traverseVisible(object => {
			if (!(object instanceof Mesh)) return;
			draws++;
			const g = object.geometry;
			triangles += (g.index?.count ?? g.attributes.position.count) / 3 * (object instanceof InstancedMesh ? object.count : 1);
		});
		expect(draws).toBeLessThanOrEqual(RIG_BUDGET.drawCalls);
		expect(triangles).toBeLessThanOrEqual(RIG_BUDGET.triangles);
	}
});
