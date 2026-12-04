/** Helpers for the PDF, share and Recess specs. */
import { deflateSync, crc32 } from "node:zlib";
import type { Page } from "@playwright/test";

function png(width: number, height: number, channels: 3 | 4, pixel: (x: number, y: number) => number[]): Buffer {
	const stride = width * channels + 1;
	const rows = Buffer.alloc(stride * height);
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(pixel(x, y), y * stride + 1 + x * channels);
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
		const length = Buffer.alloc(4), crc = Buffer.alloc(4);
		length.writeUInt32BE(data.length);
		crc.writeUInt32BE(crc32(body) >>> 0);
		return Buffer.concat([length, body, crc]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, channels === 4 ? 6 : 2, 0, 0, 0], 8);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** An 80x40 PNG: left half blue, right half red. */
export const twoColourPng = () => png(80, 40, 3, x => (x < 40 ? [0, 0, 255] : [255, 0, 0]));

/**
 * Recess's character sprite sheet (art/sheet.webp) lives in the media bucket, not in git. A build made
 * without it asks for "/undefined" and refuses to start ("Artwork didn't load"). The suite may not
 * reach the bucket, so answer that one request with a blank sheet; a build that has the real file
 * never makes it. `used` tells the report which case ran.
 */
export async function standInForMissingSpriteSheet(page: Page, appOrigin: string, used: () => void) {
	const blank = png(512, 768, 4, () => [0, 0, 0, 0]);
	await page.route(`${appOrigin}/undefined`, route => { used(); return route.fulfill({ status: 200, contentType: "image/png", body: blank }); });
}

/** Attach a file the way a learner does: the paperclip button, then the file chooser. */
export async function attach(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Attach files" }).click();
	await (await chooser).setFiles(file);
	await page.getByRole("button", { name: `Remove ${file.name}` }).waitFor();
}

/** The learner's own message bubbles. They carry no role or label, so this is the one class selector. */
export const learnerBubbles = (page: Page) => page.locator(".you-bubble");

export const sendButton = (page: Page) => page.getByRole("button", { name: "Send message", exact: true });
