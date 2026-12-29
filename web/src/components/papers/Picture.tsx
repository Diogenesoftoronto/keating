import { useEffect, useRef, useState } from "react";
import type { Box, PaperPage } from "../../../../shared/papers/index.js";
import { Sheet } from "../../design-system/kit";
import type { PdfPages } from "../../keating/documents/pdf-pages";

/** Screen pixels for one point of the page, so that the small print inside a figure can be read. */
const SCALE = 1.9;
const density = () => Math.min(2, window.devicePixelRatio || 1);

/** One area of a page, drawn from the file. */
function Drawing({ pdf, page: { number, turned }, area, scale, label }: { pdf: PdfPages; page: PaperPage; area: Box; scale: number; label: string }) {
	const frame = useRef<HTMLSpanElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const [near, setNear] = useState(false);
	const [failed, setFailed] = useState(false);
	const [size, setSize] = useState({ width: area.width, height: area.height });
	useEffect(() => {
		const observer = new IntersectionObserver((entries) => setNear(entries.at(-1)!.isIntersecting), { rootMargin: "700px" });
		observer.observe(frame.current!);
		return () => observer.disconnect();
	}, []);
	useEffect(() => {
		const target = canvas.current!;
		// A long paper has more pictures than memory for them, so only those close by are kept.
		if (!near) { target.width = 0; return; }
		let stale = false;
		const sheet = document.createElement("canvas");
		pdf.drawArea(number, sheet, area, scale * density(), turned).then((drawn) => {
			if (stale) return;
			setSize(drawn);
			setFailed(false);
			target.width = sheet.width;
			target.height = sheet.height;
			target.getContext("2d")!.drawImage(sheet, 0, 0);
		}, () => { if (!stale) setFailed(true); });
		return () => { stale = true; };
	}, [pdf, number, turned, area, scale, near]);
	return <span ref={frame} className="pp-drawing" style={{ width: `${size.width * scale}px`, aspectRatio: `${size.width} / ${size.height}` }}>
		<canvas ref={canvas} role="img" aria-label={label} />
		{failed && <span role="alert">This picture could not be drawn. It is on page {number} of the PDF.</span>}
	</span>;
}

/** A figure, a table or a formula as the paper prints it. A press shows it larger. */
export function Picture({ pdf, page, area, name, text }: { pdf: PdfPages; page: PaperPage; area: Box; name?: string; text?: string }) {
	const [open, setOpen] = useState(false);
	const label = name ? `${name}, on page ${page.number}` : text ? `Formula: ${text}` : `Picture on page ${page.number}`;
	const drawing = (scale: number) => <Drawing pdf={pdf} page={page} area={area} scale={scale} label={label} />;
	if (!name && text) return <span className="pp-picture" data-formula="">{drawing(SCALE * .8)}</span>;
	return <>
		<button type="button" className="pp-picture" aria-label={`Show ${name ?? "this picture"} larger`} onClick={() => setOpen(true)}>{drawing(SCALE)}</button>
		{open && <Sheet open className="pp-larger" title={name ?? `Page ${page.number}`} onClose={() => setOpen(false)}>{drawing(Math.max(SCALE, Math.min(4, (window.innerWidth - 80) / area.width)))}</Sheet>}
	</>;
}
