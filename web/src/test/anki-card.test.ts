import { describe, expect, it } from "bun:test";

import { ankiHtmlToText, ankiNoteType, cardSides, gapNumbers, plainSides } from "../keating/anki-card";

/** The sides of the card that one template makes of the fields. */
const sides = (fields: Record<string, string>, question: string, answer: string, ord = 0) =>
	cardSides(Object.values(fields), ankiNoteType(Object.keys(fields), [{ question, answer }]), ord);

describe("the text of a field", () => {
	it("puts blocks on lines of their own, as a browser does", () => {
		expect(ankiHtmlToText("How are you?<div>a</div><div>b</div>")).toBe("How are you?\na\nb");
		expect(ankiHtmlToText("a<br><div>b</div>")).toBe("a\nb");
		expect(ankiHtmlToText("a<div><br></div><div>b</div>")).toBe("a\n\nb");
		expect(ankiHtmlToText("<ul>\n  <li>one</li>\n  <li>two</li>\n</ul>after")).toBe("one\ntwo\nafter");
		expect(ankiHtmlToText("<table><tr><td>1</td><td>2</td></tr><tr><td>3</td></tr></table>")).toBe("1 2\n3");
		expect(ankiHtmlToText("one<br><br>two")).toBe("one\n\ntwo");
	});

	it("keeps signs that are no tags, and leaves out what is not meant to be read", () => {
		expect(ankiHtmlToText("2 < 3 and 5 > 4, <3")).toBe("2 < 3 and 5 > 4, <3");
		expect(ankiHtmlToText("a<!-- <b>not</b> this -->b<script>if (a<b) run()</script><style>.b{}</style>c")).toBe("abc");
		expect(ankiHtmlToText("a comment begins with <!--")).toBe("a comment begins with <!--");
		expect(ankiHtmlToText("&#99999999; &#x41;")).toBe("&#99999999; A");
	});

	it("reads text that was made to be slow in one pass", () => {
		const start = performance.now();
		for (const part of ["<a", "<!--", "<script", "[sound:", "<br>   ", "{{c1::", "&#x"]) {
			ankiHtmlToText(part.repeat(100_000));
			plainSides([part.repeat(100_000), "x"], 1);
		}
		expect(performance.now() - start).toBeLessThan(5_000);
	});
});

describe("the sides of a card", () => {
	it("shows on each side what its template shows", () => {
		const note = { Front: "perro", Back: "dog" };
		expect(sides(note, "{{Front}}", "{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}")).toEqual({ front: "perro", back: "dog" });
		expect(sides(note, "{{Back}}", "{{FrontSide}}\n\n<hr id=answer>\n\n{{Front}}")).toEqual({ front: "dog", back: "perro" });
		// The front is not said again on the back, and a word that only begins like it stays whole.
		expect(sides(note, "{{Front}}\n\n{{type:Back}}", "{{Front}}\n\n<hr id=answer>\n\n{{type:Back}}")).toEqual({ front: "perro", back: "dog" });
		expect(sides({ Front: "a", Back: "apple" }, "{{Front}}", "{{Back}}")).toEqual({ front: "a", back: "apple" });
	});

	it("keeps the words of a template, and shows its sections only when they apply", () => {
		const question = "<div>What is the capital of {{Country}}?</div>\n{{#Note}}<p>{{Note}}</p>{{/Note}}{{^Note}}<p>(no note)</p>{{/Note}}";
		expect(sides({ Country: "Peru", City: "Lima", Note: "" }, question, "{{City}}")).toEqual({ front: "What is the capital of Peru?\n(no note)", back: "Lima" });
		expect(sides({ Country: "Peru", City: "Lima", Note: "by the sea" }, question, "{{City}}")?.front).toBe("What is the capital of Peru?\nby the sea");
		expect(sides({ Country: "Peru", City: "Lima", Note: "<br>" }, question, "{{City}}")?.front).toEndWith("(no note)");
	});

	it("does not give the answer away on the front", () => {
		const note = { Word: "漢字[かんじ]", Meaning: "characters", Tip: "Think of paper." };
		expect(sides(note, "{{kanji:Word}}{{hint:Tip}}", "{{kana:Word}}<br>{{Meaning}}")).toEqual({ front: "漢字", back: "かんじ\ncharacters\nThink of paper." });
		expect(sides(note, "{{Meaning}}{{tts en_US:Word}}", "{{hint:Tip}}")).toEqual({ front: "characters", back: "Think of paper." });
	});

	it("hides one gap for each card and fills in the others", () => {
		const text = "The {{c1::mitochondria::organelle}} makes {{c2::ATP}}.";
		const card = (ord: number) => sides({ Text: text, Extra: "In every cell." }, "{{cloze:Text}}", "{{cloze:Text}}<br>\n{{Extra}}", ord);
		expect(card(0)).toEqual({ front: "The [organelle] makes ATP.", back: "The mitochondria makes ATP.\nIn every cell." });
		expect(card(1)).toEqual({ front: "The mitochondria makes […].", back: "The mitochondria makes ATP.\nIn every cell." });
		expect(card(2)).toBeNull();
		const nested = "{{c1::The {{c2::left}} ventricle}} pumps blood, the {{c2,3::right}} one too.";
		expect(gapNumbers(nested)).toEqual([1, 2, 3]);
		expect([1, 2, 3].map((gap) => plainSides([nested], gap)?.front)).toEqual([
			"[…] pumps blood, the right one too.", "The […] ventricle pumps blood, the […] one too.", "The left ventricle pumps blood, the […] one too.",
		]);
	});

	it("knows a gap by its filter, and not by the name of the field", () => {
		expect(sides({ "cloze text": "", Front: "vaca", Back: "cow" }, "{{Front}}{{cloze text}}", "{{Back}}")).toEqual({ front: "vaca", back: "cow" });
		expect(sides({ Header: "Peru", Text: "{{c1::Lima}}" }, "{{Header}}{{ cloze:Text }}", "{{cloze:Text}}", 1)).toBeNull();
	});

	it("shows the section of a gap on the card of that gap alone", () => {
		const text = { Text: "{{c1::Lima}} is in {{c2::Peru}}." };
		const card = (ord: number) => sides(text, "{{cloze:Text}}{{#c2}} (a country){{/c2}}", "{{cloze:Text}}", ord);
		expect(card(0)?.front).toBe("[…] is in Peru.");
		expect(card(1)?.front).toBe("Lima is in […]. (a country)");
		// A field can have such a name too.
		expect(sides({ c1: "Lima", Back: "Peru" }, "{{#c1}}{{c1}}{{/c1}}", "{{Back}}")).toEqual({ front: "Lima", back: "Peru" });
	});

	it("is no card when a side has no words of the note", () => {
		expect(sides({ Word: "vaca", Sound: "[sound:vaca.mp3]" }, "Listen: {{Sound}}", "{{Word}}")).toBeNull();
		expect(sides({ Word: "vaca", Sound: "[sound:vaca.mp3]" }, "{{Word}}", "{{FrontSide}}<hr id=answer>Sound: {{Sound}}")).toBeNull();
		const covered = { Parts: "{{c1::image-occlusion:rect:left=.1:top=.1:width=.2:height=.2:oi=1}}<br>", Header: "The heart", Extra: "The left side is thicker." };
		expect(sides(covered, "<div>{{Header}}</div>{{cloze:Parts}}", "<div>{{Header}}</div>{{cloze:Parts}}{{Extra}}")).toBeNull();
	});

	it("stops a template that repeats a long field without end", () => {
		const card = sides({ Front: "x".repeat(400_000), Back: "y" }, "{{Front}}".repeat(10_000), "{{Back}}");
		expect(card?.front.length).toBe(800_000);
	});
});
