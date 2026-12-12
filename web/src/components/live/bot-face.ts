import type { LiveCharacterState, LiveFace } from "../../keating/live-character";

// Blend the display independently of the skeletal mixer. The eyes arrive
// before the head, while the mouth releases quickly enough for speech.
export function screenPose(face: LiveFace, state: LiveCharacterState, previous: ScreenPose | undefined, delta: number): ScreenPose {
	const blend = (from: number | undefined, to: number, rate: number) =>
		from === undefined || delta <= 0 ? to : to + (from - to) * Math.exp(-rate * delta);
	const curious = state === "thinking" || state === "connecting";
	const mouth = face.mouthOpen <= 0.12 ? 0 : face.mouthOpen;
	return {
		...face,
		gazeX: blend(previous?.gazeX, face.gazeX, 21),
		gazeY: blend(previous?.gazeY, face.gazeY, 21),
		smile: blend(previous?.smile, face.smile, 14),
		mouthOpen: blend(previous?.mouthOpen, mouth, 33),
		arc: blend(previous?.arc, face.eyes === "happy" ? (state === "speaking" || state === "presenting" ? 0.28 : 1) : 0, 16),
		lift: blend(previous?.lift, curious ? 1 : 0, 13),
		widen: blend(previous?.widen, face.eyes === "wide" ? 1 : 0, 15),
	};
}

type ScreenPose = LiveFace & { arc: number; lift: number; widen: number };

/** The face canvas. Four by three, like the screen it is painted onto. */
export const BOT_FACE_SIZE = { width: 256, height: 192 } as const;

const INK = "#0d1b14";

/**
 * Paint Keating Bot's face: the green screen, two eyes and a mouth.
 *
 * The bot's face is a screen, so nothing about it is sculpted. The rigged model
 * leaves its screen blank and the stage paints this onto it every frame, which
 * is why the mouth can follow the voice exactly and the eyes can look at the
 * card that just went up.
 */
export function drawBotFace(c: CanvasRenderingContext2D, width: number, height: number, face: ScreenPose): void {
	const screen = c.createRadialGradient(width * 0.5, height * 0.4, height * 0.08, width * 0.5, height * 0.5, width * 0.78);
	screen.addColorStop(0, "#55e663");
	screen.addColorStop(0.55, "#25c944");
	screen.addColorStop(1, "#08672c");
	c.fillStyle = screen;
	c.fillRect(0, 0, width, height);

	// Faint phosphor rows and reflected light follow the CRT surface.
	c.fillStyle = "rgba(0,49,25,0.042)";
	for (let y = 0; y < height; y += 4) c.fillRect(0, y, width, 1);
	const sheen = c.createLinearGradient(0, 0, width * 0.3, height * 0.5);
	sheen.addColorStop(0, "rgba(241,255,245,0.4)");
	sheen.addColorStop(1, "rgba(241,255,245,0)");
	c.fillStyle = sheen;
	c.fillRect(0, 0, width, height);

	const shift = face.gazeX * width * 0.105;
	const eyeY = height * (0.46 + face.gazeY * 0.09);
	for (const side of [-1, 1]) {
		const x = width * 0.5 + side * width * 0.2 + shift;
		const raise = side * face.lift;
		const y = eyeY - height * 0.022 * raise;
		const radius = width * (0.071 + face.widen * 0.01 + face.arc * 0.014);
		const open = face.eyeOpen * (1 - face.arc);
		const ry = height * (0.026 + face.arc * 0.012 + open * (0.095 + face.widen * 0.022 + raise * 0.017));
		const bow = height * (face.arc * 0.095 + (1 - face.eyeOpen) * 0.04);
		c.lineWidth = height * 0.031;
		c.strokeStyle = INK;
		c.lineCap = "round";
		const brow = y - height * (0.195 + raise * 0.049 + face.widen * 0.018);
		const tilt = side * height * (0.012 + Math.max(0, -face.smile) * 0.09);
		c.globalAlpha = Math.max(face.lift, -face.smile, 0) * (1 - face.arc);
		c.beginPath();
		c.moveTo(x - radius * 0.78, brow - tilt);
		c.quadraticCurveTo(x, brow - height * 0.038, x + radius * 0.78, brow + tilt);
		c.stroke();
		c.globalAlpha = 1;
		// Bend the whole lid into a smiling arc without swapping sprites.
		c.fillStyle = INK;
		c.beginPath();
		for (let i = 0; i <= 40; i++) {
			const angle = Math.PI * i / 20;
			const u = Math.cos(angle);
			c.lineTo(x + u * radius, y + ry * Math.sin(angle) + bow * (u * u - 0.48));
		}
		c.fill();
		if (open > 0.3) {
			c.fillStyle = "#edfff5";
			c.beginPath();
			c.arc(x - radius * 0.28, y - ry * 0.35 - bow * 0.35, radius * 0.34 * open, 0, Math.PI * 2);
			c.moveTo(x + radius * 0.32, y + ry * 0.28 - bow * 0.35);
			c.arc(x + radius * 0.32, y + ry * 0.28 - bow * 0.35, radius * 0.14 * open, 0, Math.PI * 2);
			c.fill();
		}
	}

	const mouthX = width * 0.5 + shift * 0.6;
	const mouthY = height * 0.69;
	const half = width * (0.105 + face.smile * 0.062 + 0.032 * Math.sin(face.mouthOpen * Math.PI * 1.6));
	if (face.mouthOpen < 0.1) {
		// Shut: a line that curls with the mood.
		c.strokeStyle = INK;
		c.lineWidth = height * 0.046;
		c.lineCap = "round";
		c.beginPath();
		c.moveTo(mouthX - half, mouthY - face.smile * height * 0.03);
		c.quadraticCurveTo(mouthX, mouthY + face.smile * height * 0.1, mouthX + half, mouthY - face.smile * height * 0.03);
		c.stroke();
		return;
	}
	// Open: a flat top edge and a rounded bottom that deepens with the voice, as in the artwork.
	const top = mouthY - height * 0.025;
	const depth = height * (0.025 + face.mouthOpen * 0.245);
	c.fillStyle = INK;
	c.beginPath();
	c.moveTo(mouthX - half, top);
	c.quadraticCurveTo(mouthX, top + (face.smile < 0 ? -height * 0.05 : height * 0.02), mouthX + half, top);
	c.bezierCurveTo(mouthX + half, top + depth * 1.3, mouthX - half, top + depth * 1.3, mouthX - half, top);
	c.fill();
	if (face.mouthOpen > 0.3) {
		c.save();
		c.clip();
		c.fillStyle = "#f0566a";
		c.beginPath();
		c.ellipse(mouthX, top + depth * 1.02, half * 0.62, depth * 0.5, 0, 0, Math.PI * 2);
		c.fill();
		c.restore();
	}
}
