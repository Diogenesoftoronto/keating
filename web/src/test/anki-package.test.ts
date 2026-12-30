import { describe, expect, it } from "bun:test";
import { unzipSync, zipSync } from "fflate";
import initSqlJs from "sql.js";

import { ankiHtmlToText, buildAnkiPackage, buildAnkiTsv, mergeAnkiDeck, parseAnkiPackage, parseAnkiText } from "../keating/anki-package";
import { applyReview, getDueCards, MS_PER_DAY as DAY, NEVER_DUE } from "../keating/srs";
import type { FlashcardDeck } from "../keating/storage";

const NOW = Date.UTC(2026, 7, 3, 12);

function sampleDeck(): FlashcardDeck {
	return {
		id: "deck-1",
		topic: "Calculus",
		slug: "calculus",
		title: "Calculus::Derivatives",
		description: "Rates of change",
		cards: [
			{ id: "c1", front: "What is a derivative?", back: "An instantaneous rate of change.", tags: ["calculus", "core"], srs: { ease: 2.35, intervalDays: 6, reps: 2, lapses: 1, dueAt: NOW + 2 * 86_400_000, lastReviewedAt: NOW - 4 * 86_400_000, lastRating: 2 }, createdAt: NOW - 10, updatedAt: NOW - 5 },
			{ id: "c2", front: "State the power rule.", back: "d/dx x^n = nx^(n-1)", srs: { ease: 2.5, intervalDays: 0, reps: 0, lapses: 0, dueAt: NOW, lastReviewedAt: 0, lastRating: null }, createdAt: NOW, updatedAt: NOW },
		],
		createdAt: NOW - 10,
		updatedAt: NOW,
	};
}

/** One small collection, written by Anki 26.11 in its present format, in its older one, and as text. Its empty stand-in for old versions is left out. */
const written = async (name: string) => new Uint8Array(await Bun.file(new URL(`./fixtures/anki/${name}`, import.meta.url)).arrayBuffer());
/** The day that this collection began, at four in the morning, and a moment on this day. */
const FIRST_DAY = Date.UTC(2026, 11, 29, 4);
const WRITTEN_AT = Date.UTC(2026, 11, 30, 3);
const facesByDeck = (decks: FlashcardDeck[]) => Object.fromEntries(decks.map((deck) => [deck.title, deck.cards.map(({ front, back }) => [front, back])]));

describe("files that Anki wrote", () => {
	for (const name of ["current.apkg", "older.apkg"]) {
		it(`reads each card of ${name} as Anki shows it, in the deck where it belongs`, async () => {
			const { decks, cardCount, warnings } = await parseAnkiPackage(await written(name), WRITTEN_AT);
			expect(facesByDeck(decks)).toEqual({
				"Languages::Español": [
					["¿Qué\u00a0tal?\nsecond line", "How are you? <informal> & more\na\n\nb"],
					["perro", "dog"], ["dog", "perro"],
					["gato", "cat"], ["cat", "gato"], ["pez", "fish"],
					["pájaro", "bird"],
					["What does it mean?\nvaca\nLa vaca come hierba.", "cow\nIt gives milk."], ["cow", "vaca"],
					["What does it mean?\noveja", "sheep"], ["sheep (no example)", "oveja"],
				],
				Biology: [
					["The [organelle] makes ATP.", "The mitochondria makes ATP.\nExtra words"],
					["The mitochondria makes […].", "The mitochondria makes ATP.\nExtra words"],
					["The […] ventricle pumps blood, the […] one too.", "The left ventricle pumps blood, the right one too."],
					["[…] pumps blood, the right one too.", "The left ventricle pumps blood, the right one too."],
					["a heart What is this?", "A heart"],
					["Seen before", "Yes"], ["Overdue", "Yes"], ["Learned a minute ago", "Yes"], ["Learned yesterday", "Yes"],
					["Suspended", "Yes"], ["Suspended before it was learned", "Yes"], ["Buried", "Yes"], ["Crammed", "Yes"],
				],
				Default: [["Plain question", "Plain answer"]],
			});
			expect(cardCount).toBe(25);
			// Two cards only play a sound, one has no back, and one hides a part of a picture.
			expect(warnings.slice(0, 2)).toEqual([
				"4 cards were skipped because a front or back has no text.",
				"2 cards are suspended in Anki. They were imported, but are not due.",
			]);
		});

		it(`keeps the due date of each card in ${name}`, async () => {
			const { decks } = await parseAnkiPackage(await written(name), WRITTEN_AT);
			const biology = decks.find((deck) => deck.title === "Biology")!;
			const dueAt = Object.fromEntries(biology.cards.map((card) => [card.front, card.srs.dueAt]));
			expect(dueAt).toMatchObject({
				"Seen before": FIRST_DAY + 3 * DAY, Overdue: FIRST_DAY - 2 * DAY, "Learned a minute ago": 1_798_603_241_000, "Learned yesterday": FIRST_DAY + DAY,
				Buried: FIRST_DAY, Suspended: NEVER_DUE, "Suspended before it was learned": NEVER_DUE,
				// This one lies in a filtered deck, which holds it only for a while.
				Crammed: FIRST_DAY + 8 * DAY,
				"a heart What is this?": WRITTEN_AT,
			});
			expect(biology.cards.find((card) => card.front === "Suspended")!.srs).toMatchObject({ intervalDays: 9, reps: 2, ease: 2.5 });
			expect(getDueCards(biology, WRITTEN_AT).map((card) => card.front)).not.toContain("Suspended");
		});
	}

	it("reads notes that were exported as text, with their decks, tags and gaps", async () => {
		const { decks, warnings } = parseAnkiText(new TextDecoder().decode(await written("notes.txt")), "notes.txt", NOW);
		const faces = facesByDeck(decks);
		expect(Object.keys(faces)).toEqual(["Before the exam", "Languages::Español", "Biology"]);
		expect(faces["Languages::Español"].slice(0, 3)).toEqual([["¿Qué\u00a0tal?\nsecond line", "How are you? <informal> & more\na\n\nb"], ["perro", "dog"], ["gato", "cat\n\ny"]]);
		expect(faces.Biology.slice(0, 2)).toEqual([["The [organelle] makes ATP.", "The mitochondria makes ATP.\n\nExtra words"], ["The mitochondria makes […].", "The mitochondria makes ATP.\n\nExtra words"]]);
		expect(decks[1].cards[0].tags).toEqual(["es", "saludos::a"]);
		expect(warnings).toEqual(["2 rows were skipped because a front or back has no text."]);
	});

	it("asks for a suspended card again only when Anki does, and never writes over a review", async () => {
		const { decks } = await parseAnkiPackage(await written("current.apkg"), WRITTEN_AT);
		const asleep = { ...decks[1], cards: decks[1].cards.filter((card) => card.srs.dueAt === NEVER_DUE) };
		expect(mergeAnkiDeck(asleep, asleep)).toMatchObject({ updated: 0, unchanged: 2 });

		const reviewed = { ...asleep, cards: asleep.cards.map((card) => ({ ...card, srs: applyReview(card.srs, 2, WRITTEN_AT).next })) };
		expect(mergeAnkiDeck(reviewed, asleep).deck).toEqual(reviewed);
		const active = { ...asleep, cards: asleep.cards.map((card) => ({ ...card, srs: { ...card.srs, dueAt: WRITTEN_AT } })) };
		expect(mergeAnkiDeck(active, asleep).deck).toEqual(active);
		expect(mergeAnkiDeck(asleep, active).deck.cards.map((card) => card.srs.dueAt)).toEqual([WRITTEN_AT, WRITTEN_AT]);

		const back = await parseAnkiPackage(await buildAnkiPackage([asleep], WRITTEN_AT), WRITTEN_AT);
		expect(back.decks[0].cards.map((card) => card.srs)).toEqual(asleep.cards.map((card) => card.srs));
	});
});

describe("Anki package portability", () => {
	it("round-trips decks, tags, and scheduling through a native APKG", async () => {
		const bytes = await buildAnkiPackage([sampleDeck()], NOW);
		const imported = await parseAnkiPackage(bytes, NOW);

		expect(imported.collectionFormat).toBe("collection.anki21");
		expect(imported.cardCount).toBe(2);
		expect(imported.decks[0].title).toBe("Calculus::Derivatives");
		expect(imported.decks[0].cards[0]).toMatchObject({ front: "What is a derivative?", back: "An instantaneous rate of change.", tags: ["calculus", "core"] });
		expect(imported.decks[0].cards[0].srs).toMatchObject({ ease: 2.35, intervalDays: 6, reps: 2, lapses: 1 });
		expect(imported.decks[0].anki?.deckId).toBeNumber();
		expect(imported.decks[0].cards[0].anki?.noteGuid).toBe("keating-c1");

		const secondBytes = await buildAnkiPackage(imported.decks, NOW + 5_000);
		const secondImport = await parseAnkiPackage(secondBytes, NOW + 5_000);
		expect(secondImport.decks[0].anki).toEqual(imported.decks[0].anki);
		expect(secondImport.decks[0].cards.map((card) => card.anki)).toEqual(imported.decks[0].cards.map((card) => card.anki));
	});

	it("writes a collection that Anki's own import accepts", async () => {
		const SQL = await initSqlJs();
		const db = new SQL.Database(unzipSync(await buildAnkiPackage([sampleDeck()], NOW))["collection.anki21"]);
		const [version, conf, models, decks, options] = db.exec("SELECT ver, conf, models, decks, dconf FROM col")[0].values[0];
		db.close();
		// Anki's import upgrades a collection of version 11, and refuses it when one of these is missing.
		expect(version).toBe(11);
		expect(JSON.parse(conf as string)).toMatchObject({ schedVer: 2, sched2021: true });
		const [deck] = Object.values(JSON.parse(decks as string)) as object[];
		for (const name of ["id", "mod", "name", "usn", "collapsed", "desc", "dyn", "conf", "lrnToday", "revToday", "newToday", "timeToday"]) expect(deck).toHaveProperty(name);
		const [choices] = Object.values(JSON.parse(options as string)) as object[];
		for (const name of ["id", "mod", "name", "usn", "maxTaken", "autoplay", "timer", "replayq", "new", "rev", "lapse"]) expect(choices).toHaveProperty(name);
		const [model] = Object.values(JSON.parse(models as string)) as object[];
		for (const name of ["id", "name", "type", "mod", "usn", "sortf", "tmpls", "flds"]) expect(model).toHaveProperty(name);
	});

	it("keeps signs of HTML, line breaks and indentation in the text of a card", async () => {
		const deck = sampleDeck();
		deck.cards[0] = { ...deck.cards[0], front: "Is a < b && b > a?\n\tif (a &lt; b)", back: "for i in x:\n    print(i)\n\n<br> is a tag" };
		const { decks } = await parseAnkiPackage(await buildAnkiPackage([deck], NOW), NOW);
		expect(decks[0].cards[0]).toMatchObject({ front: deck.cards[0].front, back: deck.cards[0].back });
	});

	it("counts days as Anki does, from four in the morning by the learner's clock", async () => {
		const at = (day: number, hour: number) => Date.UTC(2026, 7, day, hour);
		const dueDays = async (now: number, minutesWest: number, moments: number[]) => {
			const deck = sampleDeck();
			deck.cards = moments.map((dueAt, index) => ({ ...deck.cards[0], id: `c${index}`, srs: { ...deck.cards[0].srs, dueAt } }));
			const { decks } = await parseAnkiPackage(await buildAnkiPackage([deck], now, minutesWest), now);
			return decks[0].cards.map((card) => card.srs.dueAt);
		};
		expect(await dueDays(at(3, 12), 0, [at(4, 3), at(4, 5), at(5, 23)])).toEqual([at(3, 4), at(4, 4), at(5, 4)]);
		// In New York it is still the evening of the second.
		expect(await dueDays(at(3, 3), 240, [at(3, 7), at(3, 9)])).toEqual([at(2, 8), at(3, 8)]);
	});

	it("keeps both cards of one imported note", async () => {
		const deck = sampleDeck();
		deck.cards = deck.cards.map((card, index) => ({ ...card, anki: { noteGuid: "guid", noteId: 7, cardId: 70 + index, deckId: 5 } }));
		const { decks } = await parseAnkiPackage(await buildAnkiPackage([deck], NOW), NOW);
		expect(decks[0].cards.map((card) => card.anki?.noteGuid)).toEqual(["guid", "keating-c2"]);
	});

	it("turns Anki HTML and cloze notes into inert review text", () => {
		expect(ankiHtmlToText('<div>Rate &amp; change</div><img src="x" alt="diagram">[sound:a.mp3]')).toBe("Rate & change\ndiagram");
		const parsed = parseAnkiText('Front\tBack\tTags\n"<b>Question</b>"\t"Safe <i>answer</i>"\tcore', "cards.tsv", NOW);
		expect(parsed.decks[0].cards[0]).toMatchObject({ front: "Question", back: "Safe answer", tags: ["core"] });
	});

	it("imports CSV quoting and provides a simple TSV fallback export", () => {
		const parsed = parseAnkiText('Front,Back,Tags\n"Comma, question","Line one\nline two","one two"', "cards.csv", NOW);
		expect(parsed.cardCount).toBe(1);
		expect(parsed.decks[0].cards[0].front).toBe("Comma, question");
		expect(buildAnkiTsv(parsed.decks)).toContain("Front\tBack\tTags\tDeck");
	});

	it("writes text that says where tags and decks are, and reads the same cards from it", () => {
		const deck = sampleDeck();
		deck.cards = [
			{ ...deck.cards[0], front: "Is a < b & b > a?\nSay \"why\".", back: "#include\tcomes first &lt;" },
			{ ...deck.cards[1], front: "#hashtag", back: "\"quoted\"" },
		];
		const other = { ...sampleDeck(), id: "deck-2", title: "Moon 🌙", cards: [{ ...sampleDeck().cards[1], front: "x" }] };
		const text = buildAnkiTsv([deck, other]);
		expect(text.split("\n").slice(0, 5)).toEqual(["#separator:tab", "#html:false", "#tags column:3", "#deck column:4", "#Front\tBack\tTags\tDeck"]);
		// Anki takes a line that begins with "#" for a note, so such a card is quoted.
		expect(text).toContain('\n"#hashtag"\t"""quoted"""\t\tCalculus::Derivatives\n');
		const { decks, warnings } = parseAnkiText(text, "keating-review-decks.tsv", NOW);
		expect(warnings).toEqual([]);
		expect(facesByDeck(decks)).toEqual({ [deck.title]: deck.cards.map(({ front, back }) => [front, back]), "Moon 🌙": [["x", other.cards[0].back]] });
		expect(decks[0].cards[0].tags).toEqual(["calculus", "core"]);
		expect(new Set(decks.map((found) => found.slug)).size).toBe(2);
	});

	it("follows what the first lines of a text file say", () => {
		const faces = (text: string, name = "cards.txt") => parseAnkiText(text, name, NOW).decks.map((deck) => [deck.title, ...deck.cards.map(({ front, back, tags }) => [front, back, ...tags!])]);
		expect(faces("#separator:Semicolon\n#html:false\n#tags:all of them\n#deck:Signs\n<b>;bold text;html\n")).toEqual([["Signs", ["<b>", "bold text", "all", "of", "them", "html"]]]);
		expect(faces("#separator:,\r\n#columns:Back,Extra,Front\r\ndog,x,perro\r\n")).toEqual([["cards", ["perro", "dog"]]]);
		expect(faces("#tags column:1\nes\tperro\tdog\tThey bark.")).toEqual([["cards", ["perro", "dog\n\nThey bark.", "es"]]]);
		// A file of somebody's own can begin with this sign. Its lines are cards, as before.
		expect(faces("#ff0000\tred\n#00ff00\tgreen")).toEqual([["cards", ["#ff0000", "red"], ["#00ff00", "green"]]]);
		// A quote in the middle of a cell is a sign for inches here, and swallows nothing.
		expect(faces("5\" pipe\tfive inches\nsix\t6")).toEqual([["cards", ['5" pipe', "five inches"], ["six", "6"]]]);
	});

	it("names a note by its first field when no card of it can be read", async () => {
		const SQL = await initSqlJs();
		const files = unzipSync(await buildAnkiPackage([sampleDeck()], NOW));
		const db = new SQL.Database(files["collection.anki21"]);
		const [[models]] = db.exec("SELECT models FROM col")[0].values;
		db.run("UPDATE col SET models = ?", [(models as string).replaceAll("{{Front}}", "[sound:front.mp3]")]);
		const { decks, warnings } = await parseAnkiPackage(zipSync({ "collection.anki21": db.export() }), NOW);
		db.close();
		expect(decks[0].cards.map((card) => card.front)).toEqual(sampleDeck().cards.map((card) => card.front));
		expect(warnings).toEqual([]);
	});

	it("merges repeat imports without overwriting newer local review state", () => {
		const existing = sampleDeck();
		const incoming = sampleDeck();
		incoming.cards[0] = { ...incoming.cards[0], back: "Older source answer", updatedAt: NOW - 100 };
		incoming.cards.push({ ...incoming.cards[1], id: "c3", front: "New question", updatedAt: NOW + 1 });
		const merged = mergeAnkiDeck(existing, incoming);
		expect(merged).toMatchObject({ added: 1, updated: 0, unchanged: 2 });
		expect(merged.deck.cards.find((card) => card.id === "c1")?.back).toBe("An instantaneous rate of change.");
	});

	it("keeps the learner's schedule when the same text file is imported again", () => {
		const file = "Front\tBack\tTags\nWhat is a derivative?\tA rate of change.\nState the power rule.\tnx^(n-1)";
		const { deck } = mergeAnkiDeck(null, parseAnkiText(file, "calculus.tsv", NOW).decks[0]);
		const learned = applyReview(applyReview(deck.cards[0].srs, 2, NOW).next, 2, NOW + DAY).next;
		deck.cards[0] = { ...deck.cards[0], srs: learned, updatedAt: NOW + DAY };

		const again = mergeAnkiDeck(deck, parseAnkiText(file, "calculus.tsv", NOW + 2 * DAY).decks[0]);
		expect(again).toMatchObject({ added: 0, updated: 0, unchanged: 2 });
		expect(again.deck.cards[0].srs).toEqual(learned);

		const tagged = mergeAnkiDeck(deck, parseAnkiText(file.replace("change.", "change.\tcore"), "calculus.tsv", NOW + 2 * DAY).decks[0]);
		expect(tagged).toMatchObject({ added: 0, updated: 1, unchanged: 1 });
		expect(tagged.deck.cards[0]).toMatchObject({ tags: ["core"], srs: learned });
	});

	it("takes the newer wording and the later review, whichever side each comes from", () => {
		const existing = sampleDeck();
		const reviewedHere = applyReview(existing.cards[0].srs, 2, NOW).next;
		existing.cards[0] = { ...existing.cards[0], srs: reviewedHere, updatedAt: NOW };

		// Anki's file says when a card is due again, never when it was reviewed.
		const inAnki = (reviewedAt: number, intervalDays: number) => ({ ease: 2.5, intervalDays, reps: 9, lapses: 0, dueAt: reviewedAt + intervalDays * DAY, lastReviewedAt: 0, lastRating: null });
		const incoming = sampleDeck();
		incoming.cards[0] = { ...incoming.cards[0], back: "Clearer answer", updatedAt: NOW + 1, srs: inAnki(NOW - 30 * DAY, 20) };
		expect(mergeAnkiDeck(existing, incoming).deck.cards[0]).toMatchObject({ back: "Clearer answer", srs: reviewedHere });

		const reviewedThere = inAnki(NOW + DAY, 20);
		incoming.cards[0] = { ...incoming.cards[0], back: "Older answer", updatedAt: NOW - 100, srs: reviewedThere };
		const merged = mergeAnkiDeck(existing, incoming);
		expect(merged).toMatchObject({ updated: 1, unchanged: 1 });
		expect(merged.deck.cards[0]).toMatchObject({ back: "An instantaneous rate of change.", srs: reviewedThere });
	});
});
