/** Silence as a sound file, so that something real keeps the time. */
export function silence(seconds: number): Uint8Array<ArrayBuffer> {
	const rate = 8_000;
	const size = Math.ceil(seconds * rate);
	const bytes = new Uint8Array(44 + size).fill(128);
	const view = new DataView(bytes.buffer);
	const text = (at: number, word: string) => { for (let index = 0; index < word.length; index++) view.setUint8(at + index, word.charCodeAt(index)); };
	text(0, "RIFF"); view.setUint32(4, 36 + size, true); text(8, "WAVEfmt "); view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate, true);
	view.setUint16(32, 1, true); view.setUint16(34, 8, true); text(36, "data"); view.setUint32(40, size, true);
	return bytes;
}
