import type { PaperCard, PaperFacts } from "../../../../shared/papers/cards.js";

/** Files made here, so that a test can open a paper without one that belongs to somebody. */

const [WIDTH, HEIGHT] = [612, 792];
const FONTS = { plain: "Helvetica", bold: "Helvetica-Bold" } as const;

/** One page of a file. Places are points from the top left corner; `y` is the baseline. */
export interface Drawn {
	runs: Array<{ text: string; x: number; y: number; size: number; font?: keyof typeof FONTS }>;
	/** Lines of a drawing, each from one point to another. */
	lines?: Array<[number, number, number, number]>;
	/** A black area, as a picture in the coding of a fax: its left, top, width and height. */
	faxed?: [number, number, number, number];
}

/** Eight black lines of eight dots. The first says "none white, eight black", the others "as the line above". */
const FAXED = String.fromCharCode(...`001${"00110101"}000101${"11".repeat(7)}${"000000000001".repeat(2)}0`.match(/.{8}/g)!.map((byte) => Number.parseInt(byte, 2)));

/** Writes a small PDF: one content stream for each page, and two fonts every reader has. */
export function pdfFile(pages: readonly Drawn[]): Uint8Array {
	const text = (value: string) => value.replace(/[\\()]/g, "\\$&");
	const names = Object.keys(FONTS);
	const pageAt = (index: number) => 3 + names.length + index * 2;
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${pageAt(index)} 0 R`).join(" ")}] >>`,
		...Object.values(FONTS).map((name) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`),
		...pages.flatMap(({ runs, lines = [], faxed }, index) => {
			const stream = [
				...(faxed ? [`q ${faxed[2]} 0 0 ${faxed[3]} ${faxed[0]} ${HEIGHT - faxed[1] - faxed[3]} cm BI /W 8 /H 8 /BPC 1 /CS /G /F /CCF /DP << /K -1 /Columns 8 /Rows 8 >> ID ${FAXED}\nEI Q`] : []),
				...lines.map(([x1, y1, x2, y2]) => `${x1} ${HEIGHT - y1} m ${x2} ${HEIGHT - y2} l S`),
				...runs.map(({ text: words, x, y, size, font = "plain" }) => `BT /${font} ${size} Tf ${x} ${HEIGHT - y} Td (${text(words)}) Tj ET`),
			].join("\n");
			return [
				`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Resources << /Font << ${names.map((name, at) => `/${name} ${3 + at} 0 R`).join(" ")} >> >> /Contents ${pageAt(index) + 1} 0 R >>`,
				`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
			];
		}),
	];
	let file = "%PDF-1.4\n";
	const places = objects.map((object, index) => { const at = file.length; file += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
	const table = file.length;
	file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
	return Uint8Array.from(file, (letter) => letter.charCodeAt(0));
}

const LEFT = 80;
/** Letters that fit on a line of ordinary text. */
const LINE = 92;

type Part = { heading: string } | { text: string } | { entry: string } | { figure: string };

/** Sets a paper in one column, page by page, the way a word processor would. */
function typeset(front: { title: string; authors: string }, pages: ReadonlyArray<readonly Part[]>): Drawn[] {
	return pages.map((parts, index) => {
		const page: Drawn & { lines: NonNullable<Drawn["lines"]> } = { runs: [], lines: [] };
		let y = 80;
		const write = (text: string, size: number, more: { font?: "bold"; hang?: number } = {}) => {
			let line = "";
			const flush = () => { page.runs.push({ text: line, x: LEFT + (more.hang && page.runs.length && !/^\[/.test(line) ? more.hang : 0), y, size, ...(more.font ? { font: more.font } : {}) }); y += size * 1.3; line = ""; };
			for (const word of text.split(" ")) {
				if (`${line} ${word}`.length > LINE * 10 / size) flush();
				line = line ? `${line} ${word}` : word;
			}
			flush();
		};
		if (index === 0) { write(front.title, 18, { font: "bold" }); y += 4; write(front.authors, 10); y += 14; }
		for (const part of parts) {
			if ("heading" in part) { y += 8; write(part.heading, 13, { font: "bold" }); y += 2; }
			else if ("figure" in part) {
				page.lines.push([LEFT + 20, y, LEFT + 20, y + 110], [LEFT + 20, y + 110, LEFT + 320, y + 110], [LEFT + 20, y + 30, LEFT + 320, y + 90]);
				y += 134;
				write(part.figure, 9);
				y += 12;
			} else if ("entry" in part) { write(part.entry, 9, { hang: 14 }); y += 2; }
			else { write(part.text, 10); y += 8; }
		}
		return page;
	});
}

export const BREAKS = { title: "Short breaks and the memory of a map", authors: ["Ada Example", "Ben Sample"] };

/** Three pages about an experiment nobody made. */
export const BREAKS_PAGES = typeset({ title: BREAKS.title, authors: BREAKS.authors.join(", ") }, [
	[
		{ heading: "Abstract" },
		{ text: "People who learn a route from a map often forget parts of it within an hour. We asked whether a short break right after learning helps them to keep it. We found that ten quiet minutes helped, while ten minutes of reading a story did not." },
		{ heading: "1 Introduction" },
		{ text: "Memory for places has mostly been studied in the minutes after learning. Less is known about the hour that follows, when a person walks off and does something else. Earlier work on lists of words found that rest after learning protects what was learned [1]." },
		{ text: "Two accounts of this effect disagree. One says that new material overwrites what came just before it. The other says that a tired learner simply stops trying. The two accounts expect different results when the break is filled with something easy but new." },
		{ text: "We therefore compared a quiet break with a break filled by an easy story. If only effort mattered, both groups should remember the map equally well, because neither task is hard." },
	],
	[
		{ heading: "2 Method" },
		{ text: "Sixty visitors of a public library took part. Each of them studied the map of a village for five minutes. A coin decided who then sat quietly for ten minutes and who read a short story for the same time." },
		{ text: "One hour later everyone drew the map again from memory. Two judges counted the streets that were in the right place. The judges did not know which break a visitor had taken, so their hopes could not change the count." },
		{ figure: "Figure 1: Streets in the right place after one hour, for each of the two breaks." },
		{ heading: "3 Results" },
		{ text: "Visitors who had rested placed fourteen of twenty streets correctly. Those who had read a story placed nine. The difference did not depend on age, and it was as large for people who knew the village." },
		{ text: "The judges agreed on ninety-five of every hundred streets. Both groups said afterwards that their break had been easy, and neither group had expected a second test." },
	],
	[
		{ heading: "4 Discussion" },
		{ text: "A quiet break protected the map, and an easy story did not. This speaks for the first account, in which new material disturbs what was learned just before, and against the idea that only effort counts." },
		{ text: "The study leaves open how long the benefit lasts. We tested everyone after one hour, and nobody came back on another day. It also used one map, so other maps may give other results." },
		{ heading: "References" },
		{ entry: "[1] Example, A. and Other, C. (2011). Rest after learning a list of words. Journal of Examples, 3, 14-29." },
		{ entry: "[2] Sample, B. (2015). How visitors learn the map of a village they have never seen. Journal of Examples, 7, 101-118." },
	],
]);

/** What somebody who read it would write about it for the open index. */
export const BREAKS_CARD: PaperCard = {
	key: "arxiv:2601.00001", writer: { name: "Claude", is: "model", on: "2026-12-29" }, readers: [], field: "Psychology of learning", level: 1, summary: "People forget parts of a route soon after they learn it. This study asks whether what you do in the first ten minutes matters.",
	before: ["What a control group is for"], after: ["Why the story had to be easy", "Why the judges did not know who had rested", "What a test after one hour cannot show"],
	about: { who: "Two people who study how visitors learn a village.", why: "Rest had helped people to keep lists of words, and nobody had tried a map." },
	sections: { Method: "Says who did what in the ten minutes, and how the drawings were counted." },
	terms: [{ term: "quiet break", meaning: "Ten minutes of sitting without anything to read or do." }],
	questions: [
		{ id: "guess", kind: "predict", ask: "One group rests for ten minutes after learning a map. The other reads an easy story. What do you expect an hour later?", options: ["Those who rested remember more of the map", "Both groups remember the map equally well", "Those who read the story remember more"], why: "Rest protected the map, and the easy story did not.", quotes: ["Visitors who had rested placed fourteen of twenty streets correctly. Those who had read a story placed nine."] },
		{ id: "easy", kind: "passage", ask: "Why did the second group read an easy story, and not a hard one?", options: ["So that tiredness could not explain a difference", "So that everyone would finish it in time", "So that the readers would enjoy the study"], why: "Neither break was hard, so if only effort mattered both groups would have done equally well.", quotes: ["If only effort mattered, both groups should remember the map equally well, because neither task is hard."] },
		{ id: "blind", kind: "passage", ask: "A judge learns who had rested before she counts the streets. What could go wrong?", options: ["What she hopes for could change what she counts", "She would need more time for each drawing", "The visitors would draw their maps differently"], why: "The judges were kept from knowing it for that reason.", quotes: ["The judges did not know which break a visitor had taken, so their hopes could not change the count."] },
		{ id: "lasting", kind: "passage", ask: "A teacher wants to know whether rest helps children to remember a map next week. What does this study tell her?", options: ["Nothing yet, because everyone was tested after an hour", "Yes, because the difference was large after an hour", "No, because memory for places is gone after a day"], why: "Nobody was tested on another day, so the study cannot say.", quotes: ["We tested everyone after one hour, and nobody came back on another day."] },
		{ id: "order", kind: "argument", ask: "Put the steps of the reasoning in order.", steps: ["Rest is known to protect lists of words", "Two accounts explain why, and they disagree about an easy task", "So a quiet break is compared with an easy story", "Only the quiet break protects the map, which fits the first account"], why: "Each step needs the one before it.", quotes: ["The two accounts expect different results when the break is filled with something easy but new."] },
	],
};

/** What arXiv's register would say about it. */
export const BREAKS_RECORD = { data: { attributes: {
	doi: "10.48550/arxiv.2601.00001", titles: [{ title: BREAKS.title }], creators: BREAKS.authors.map((name) => ({ name })), publisher: "arXiv", publicationYear: 2026, dates: [{ date: "2026-01-05", dateType: "Submitted" }],
	rightsList: [{ rightsUri: "https://creativecommons.org/licenses/by/4.0/legalcode" }], descriptions: [{ descriptionType: "Abstract", description: "People who learn a route from a map often forget parts of it within an hour. We asked whether a short break right after learning helps them to keep it. We found that ten quiet minutes helped." }],
} } };

export const breaksFacts = (file: Uint8Array): PaperFacts => ({
	also: [], title: BREAKS.title, authors: BREAKS.authors, year: 2026, venue: "arXiv", source: "https://arxiv.org/abs/2601.00001",
	licence: { id: "cc-by-4.0", name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/", readAt: "https://arxiv.org/abs/2601.00001", checked: "2026-12-29" },
	pdf: { url: "https://arxiv.org/pdf/2601.00001v1", bytes: file.byteLength, sha256: new Bun.CryptoHasher("sha256").update(file).digest("hex") },
});

/** A file that holds a picture of each page and not one letter. */
export const SCAN = pdfFile([{ runs: [], faxed: [80, 100, 420, 200] }, { runs: [], lines: [[80, 100, 500, 100]] }]);
