/**
 * What pdf.js asks for when a file needs it, and does without when it gets nothing:
 * readers for fax and JBIG2 pictures, which scanners write, and for JPEG 2000;
 * two old fonts of signs that a file may use without bringing them; and the tables
 * that say which bytes are which character, which many files in Chinese, Japanese
 * and Korean only name. Without its table such a file has no words at all.
 */
const FILES: Record<string, () => URL> = {
	"jbig2.wasm": () => new URL("pdfjs-dist/wasm/jbig2.wasm", import.meta.url),
	"openjpeg.wasm": () => new URL("pdfjs-dist/wasm/openjpeg.wasm", import.meta.url),
	"FoxitSymbol.pfb": () => new URL("pdfjs-dist/standard_fonts/FoxitSymbol.pfb", import.meta.url),
	"FoxitDingbats.pfb": () => new URL("pdfjs-dist/standard_fonts/FoxitDingbats.pfb", import.meta.url),
};

/** Given to pdf.js as its `BinaryDataFactory`. */
export class PdfDecoders {
	async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
		const address = kind === "cMapUrl" ? (await import("./pdf-character-tables")).CHARACTER_TABLES.get(filename) : FILES[filename]?.();
		if (!address) throw new Error(`${filename} does not come with Keating.`);
		const response = await fetch(address);
		if (!response.ok) throw new Error(`${filename} could not be loaded.`);
		return new Uint8Array(await response.arrayBuffer());
	}
}
