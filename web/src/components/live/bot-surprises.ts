export type Surprise = "Aquarium" | "Disco";

export function surpriseFrame(active: { name: Surprise; start: number } | undefined, now: number, moving: boolean) {
	if (!active || now - active.start >= 4000) return;
	const elapsed = (now - active.start) / 1000;
	const time = moving ? Math.floor(elapsed * 24) / 24 : 1.5;
	const beat = moving && active.name === "Disco" ? Math.sin(time * Math.PI * 4) * Math.min(1, elapsed * 5, (4 - elapsed) * 5) : 0;
	return { name: active.name, time, beat, pressed: elapsed < 0.22 };
}

// The effects occupy the upper display so the mouth can keep following speech.
export function drawSurprise(c: CanvasRenderingContext2D, name: Surprise, time: number) {
	c.save();
	c.scale(c.canvas.width / 256, c.canvas.height / 192);
	if (name === "Aquarium") {
		c.fillStyle = "rgba(0,110,215,.45)";
		c.fillRect(0, 0, 256, 192);
		c.strokeStyle = "#d4fff9";
		c.lineWidth = 2;
		for (let i = 0; i < 9; i++) {
			c.beginPath();
			c.arc(23 + i * 26 + 6 * Math.sin(i + time * 5), 200 - (i * 47 + time * 96) % 212, 3 + i % 4, 0, Math.PI * 2);
			c.stroke();
		}
		const fish = ["   oo    ", "  ooooo o", " o#owooo ", " ooowooo ", "  ooooo o", "   oo    "];
		c.translate(280 - time * 84, 19 + Math.sin(time * Math.PI * 2) * 9);
		for (const [row, line] of fish.entries()) {
			for (const [col, pixel] of [...line].entries()) {
				if (pixel === " ") continue;
				c.fillStyle = pixel === "#" ? "#172638" : pixel === "o" ? "#ff852e" : "#fff5cc";
				c.fillRect(col * 6, row * 6 + (col === 8 ? Math.round(Math.sin(time * 15)) * 4 : 0), 6, 6);
			}
		}
	} else {
		const sky = c.createLinearGradient(0, 0, 0, 192);
		sky.addColorStop(0, "#ab72ff");
		sky.addColorStop(0.52, "#ffac88");
		sky.addColorStop(0.68, "rgba(255,172,136,0)");
		c.globalCompositeOperation = "source-atop";
		c.fillStyle = sky;
		c.fillRect(0, 0, 256, 192);
		c.fillStyle = "#251640";
		c.fillRect(36, 67, 184, 11);
		for (const x of [76, 180]) {
			c.beginPath();
			c.roundRect(x - 41, 63, 82, 48, [6, 6, 26, 26]);
			c.fill();
			const glint = 8 * Math.sin(time * Math.PI * 2);
			for (const offset of [-14, 0]) {
				c.beginPath();
				c.moveTo(x + offset + glint, 72);
				c.lineTo(x + offset + glint - 13, 92);
				c.lineWidth = 5;
				c.strokeStyle = "#7efbff";
				c.stroke();
			}
			c.fillStyle = "#251640";
		}
		for (const x of [52, 131, 205]) {
			const size = 10 + 6 * Math.sin(time * 8 + x);
			c.fillStyle = "#fff4ae";
			c.fillRect(x - 3, 34 - size, 6, 2 * size);
			c.fillRect(x - size, 31, size * 2, 6);
		}
	}
	c.restore();
}
