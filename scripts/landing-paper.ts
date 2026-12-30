/**
 * Writes the page of a real paper that the landing page opens: as Keating's reader lays it out,
 * with the sources and figures it points to, and the questions of the index that it settles.
 *
 *   curl -o ashton-2014.pdf <the address of its PDF in data/open-papers/sources.json>
 *   bun scripts/landing-paper.ts ashton-2014.pdf
 *
 * Needs `pdftoppm` (Poppler) and `magick` (ImageMagick) to cut out the figures. Afterwards run
 * `bun test web/src/test/landing-paper.test.ts`: it holds what the landing page says to this file.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mentionReader, readLayout, readSections, readText, sectionAt, type PaperPage, type PaperQuestion, type PdfTextSource } from "../shared/papers/index.js";
import { PAPER, PAPER_FILE, type LandingPaper } from "../web/src/components/landing-paper";

const ROOT = resolve(import.meta.dir, "..");
const OUT = join(ROOT, "web/public", PAPER_FILE);
/** Dots to an inch at which the figures are drawn before they are made smaller. */
const DRAWN = 300;
/** Pixels across: the figure on the page itself is shown large, the others in a card. */
const WIDE = { own: 1400, other: 800 };

const read = <T>(path: string): T => JSON.parse(readFileSync(join(ROOT, path), "utf8")) as T;

/** The page that is shown, whole, and of the others only what it points to, each still on its own page. */
export function cutPages(pages: readonly PaperPage[]): PaperPage[] {
	const mentions = mentionReader(pages);
	const shown = pages[PAPER.page - 1]!;
	const kept = new Set(shown.blocks.flatMap((block) => mentions(block.text, block.raised)).map((mention) => pages[mention.page - 1]!.blocks[mention.block]!));
	return pages.map((page) => page === shown ? page : {
		...page,
		blocks: page.blocks.filter((block) => kept.has(block) || block.kind === "figure" && [...kept].some((caption) => caption.kind === "caption" && caption.label === block.label && page.blocks.includes(caption))),
	});
}

/** Cuts each figure out of its page, without the white around it. */
function drawFigures(pdf: string, pages: readonly PaperPage[]): LandingPaper["pictures"] {
	const work = mkdtempSync(join(tmpdir(), "landing-paper-"));
	const pictures: LandingPaper["pictures"] = {};
	const px = (points: number) => Math.round(points * DRAWN / 72);
	try {
		for (const { number, blocks } of pages) for (const { kind, box } of blocks) {
			if (kind !== "figure") continue;
			const drawn = join(work, `${number}`);
			execFileSync("pdftoppm", ["-png", "-singlefile", "-r", `${DRAWN}`, "-f", `${number}`, "-l", `${number}`, "-x", `${px(box.x)}`, "-y", `${px(box.y)}`, "-W", `${px(box.width)}`, "-H", `${px(box.height)}`, pdf, drawn]);
			const file = `${basename(PAPER_FILE, ".json")}-p${number}.webp`;
			const size = execFileSync("magick", [`${drawn}.png`, "-fuzz", "2%", "-trim", "+repage", "-write", "mpr:cut", "-format", "%w %h", "-write", "info:-", "+delete", "mpr:cut", "-resize", `${number === PAPER.page ? WIDE.own : WIDE.other}x>`, "-quality", "76", join(dirname(OUT), file)], { encoding: "utf8" });
			const [width, height] = size.trim().split(" ").map((side) => Math.round(Number(side) * 72 / DRAWN)) as [number, number];
			pictures[number] = { file: `${dirname(PAPER_FILE)}/${file}`, width, height };
		}
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
	return pictures;
}

if (import.meta.main) {
	const pdf = process.argv[2];
	if (!pdf) throw new Error(`Give the PDF of ${PAPER.slug}.`);
	const bytes = readFileSync(pdf);
	const { sha256 } = read<Record<string, { pdf: { sha256: string } }>>("data/open-papers/sources.json")[PAPER.slug]!.pdf;
	if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("This is not the file that the index was made from.");

	const pdfjs = await import(pathToFileURL(createRequire(join(ROOT, "web/package.json")).resolve("pdfjs-dist/legacy/build/pdf.mjs")).href);
	const task = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
	const text = await readText(await task.promise as PdfTextSource);
	await task.destroy();
	const all = readLayout(text.pages, text.bookmarks);
	const sections = readSections(all);
	const { questions } = read<{ questions: PaperQuestion[] }>(`web/public/papers/${PAPER.slug}/questions.json`);

	mkdirSync(dirname(OUT), { recursive: true });
	const pages = cutPages(all);
	const paper: LandingPaper = {
		section: sections[sectionAt(sections, PAPER.page, 0)]!.title,
		questions: PAPER.asks.map((id) => questions.find((question) => question.id === id)!),
		pictures: drawFigures(resolve(pdf), pages),
		pages,
	};
	writeFileSync(OUT, JSON.stringify(paper));
	const kb = (size: number) => `${Math.round(size / 1024)} KB`;
	console.log(`${basename(OUT)}: page ${PAPER.page} of ${pages.length}, ${paper.section}, ${kb(JSON.stringify(paper).length)}, ${kb(Bun.gzipSync(JSON.stringify(paper)).length)} compressed`);
	for (const { file, width, height } of Object.values(paper.pictures)) console.log(`  ${file}  ${width} × ${height} pt, ${kb(Bun.file(join(ROOT, "web/public", file)).size)}`);
}
