import { TALL, WIDE, redrawFace, type Drawn, type Stroke } from "./faces";
import type { LiveFace, LivePose } from "./PixelScreen";

/** The live face in the terms a set works from: the classic eyes and mouth, where they are now. */
function drawnFrom({ gx, gy, blink, near, watching }: LivePose): Drawn {
	const x = gx / 32, y = gy / 24, eye = { y: 0.42 + y, width: 0.1, height: 0.17 };
	return {
		expression: blink ? "d" : near ? "r" : "o",
		eyes: [{ ...eye, x: 0.33 + x }, { ...eye, x: 0.67 + x }],
		mouth: { x: 0.516 + x / 2, y: 0.7 + y / 2, width: near ? 0.12 : watching ? 0.18 : 0.28, height: watching ? 0.04 : 0.13 },
	};
}

/** Puts one mark on a canvas that has been scaled to the 64 by 48 glass. */
export function drawStroke(c: CanvasRenderingContext2D, stroke: Stroke) {
	c.fillStyle = c.strokeStyle = `rgb(${stroke.color.join(" ")})`;
	c.beginPath();
	switch (stroke.kind) {
		case "block":
			c.roundRect(stroke.x - stroke.width / 2, stroke.y - stroke.height / 2, stroke.width, stroke.height, stroke.corner);
			c.fill();
			break;
		case "ring":
			c.lineWidth = stroke.thick;
			c.arc(stroke.x, stroke.y, stroke.radius, 0, Math.PI * 2);
			c.stroke();
			break;
		case "line":
			c.lineWidth = stroke.thick;
			c.lineCap = c.lineJoin = "round";
			for (const [x, y] of stroke.points) c.lineTo(x, y);
			c.stroke();
			break;
	}
}

/** Leaves only what falls on the pins of a dot matrix, one to each pixel of the classic screen. */
function pins(c: CanvasRenderingContext2D) {
	c.save();
	c.globalCompositeOperation = "destination-in";
	c.beginPath();
	for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) {
		c.moveTo(x + 0.96, y + 0.5);
		c.arc(x + 0.5, y + 0.5, 0.46, 0, Math.PI * 2);
	}
	c.fill();
	c.restore();
}

function setOf(face: string): LiveFace {
	return {
		draw(c, pose, classic) {
			const next = redrawFace(face, drawnFrom(pose), pose.time * 4);
			if (next?.wipe !== "all") classic("mouth");
			if (!next || next.wipe === "none") classic("eyes");
			c.save();
			c.scale(32 / WIDE, 24 / TALL);
			for (const stroke of next?.strokes ?? []) drawStroke(c, stroke);
			c.restore();
		},
		finish: face === "face:dotmatrix" ? pins : undefined,
	};
}

const sets = new Map<string, LiveFace>();
/** A face set for the blank screens. The same object each time, so it can be a hook's dependency. */
export function liveFace(face: string): LiveFace {
	let set = sets.get(face);
	if (!set) sets.set(face, set = setOf(face));
	return set;
}
