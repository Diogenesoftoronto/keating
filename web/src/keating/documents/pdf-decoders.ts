/**
 * What pdf.js needs to read some pictures: fax and JBIG2, which scanners write,
 * and JPEG 2000. It asks for these when a file has such a picture, and leaves
 * the picture out when it gets nothing.
 */
const DECODERS: Record<string, () => URL> = {
	"jbig2.wasm": () => new URL("pdfjs-dist/wasm/jbig2.wasm", import.meta.url),
	"openjpeg.wasm": () => new URL("pdfjs-dist/wasm/openjpeg.wasm", import.meta.url),
};

/** Given to pdf.js as its `BinaryDataFactory`. */
export class PdfDecoders {
	async fetch({ filename }: { kind: string; filename: string }): Promise<Uint8Array> {
		const address = DECODERS[filename]?.();
		if (!address) throw new Error(`${filename} does not come with Keating.`);
		const response = await fetch(address);
		if (!response.ok) throw new Error(`${filename} could not be loaded.`);
		return new Uint8Array(await response.arrayBuffer());
	}
}
