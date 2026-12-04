/**
 * Disposable PDFs written byte by byte (no PDF library is installed). A page is either a line of
 * Helvetica text, or "scanned": one raster image filling the page with no text layer at all.
 * Text must not contain parentheses or backslashes.
 */
export type PdfPageSpec = { text: string } | { scanned: true };

/** A 16x16 grey picture with dark bars, hex encoded, standing in for a scan of printed lines. */
function scanImage(): string {
	let hex = "";
	for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) hex += y % 4 === 1 && x > 1 && x < 14 ? "222222" : "e8e8e8";
	return `${hex}>`;
}

export function pdfBytes(pages: readonly PdfPageSpec[]): Buffer {
	const objects: string[] = [];
	const add = (body: string) => { objects.push(body); return objects.length; };
	const stream = (dict: string, data: string) => `<< ${dict} /Length ${data.length} >>\nstream\n${data}\nendstream`;
	const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
	const image = add(stream("/Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode", scanImage()));
	const pagesId = objects.length + pages.length * 2 + 1;
	const kids = pages.map(page => {
		const content = add(stream("", "text" in page ? `BT /F1 18 Tf 54 720 Td (${page.text}) Tj ET` : "q 612 0 0 792 0 0 cm /Scan Do Q"));
		return add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R `
			+ `/Resources << /Font << /F1 ${font} 0 R >> /XObject << /Scan ${image} 0 R >> >> >>`);
	});
	add(`<< /Type /Pages /Kids [${kids.map(id => `${id} 0 R`).join(" ")}] /Count ${kids.length} >>`);
	const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
	let out = "%PDF-1.4\n";
	const offsets = objects.map((body, index) => { const at = out.length; out += `${index + 1} 0 obj\n${body}\nendobj\n`; return at; });
	const xref = out.length;
	out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
	out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, "latin1");
}

export const pdfFile = (name: string, pages: readonly PdfPageSpec[]) => ({ name, mimeType: "application/pdf", buffer: pdfBytes(pages) });
