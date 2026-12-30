import initSqlJs, { type Database, type SqlJsStatic, type SqlValue } from "sql.js";
import sqlWasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { decompress } from "fzstd";
import { strToU8, unzipSync, zipSync } from "fflate";

import { ankiHtmlToText, ankiNoteType, cardSides, gapNumbers, plainSides, type AnkiNoteType, type CardSides } from "./anki-card";
import { NEVER_DUE } from "./srs";
import type { Flashcard, FlashcardDeck, FlashcardSrsState } from "./storage";

export { ankiHtmlToText } from "./anki-card";

const FIELD_SEPARATOR = "\x1f";
const MS_PER_DAY = 86_400_000;
const MAX_PACKAGE_BYTES = 128 * 1024 * 1024;
const MAX_COLLECTION_BYTES = 256 * 1024 * 1024;
const MAX_IMPORTED_CARDS = 50_000;
/** Letters on all cards of one file. Many cards can be made of one long note. */
const MAX_IMPORTED_TEXT = 256 * 1024 * 1024;
const MAX_MEDIA_INDEX_BYTES = 4 * 1024 * 1024;
const BASIC_MODEL_NAME = "Keating Basic";

let sqlPromise: Promise<SqlJsStatic> | null = null;

function getSql(): Promise<SqlJsStatic> {
	if (!sqlPromise) sqlPromise = initSqlJs({ locateFile: () => sqlWasmUrl });
	return sqlPromise;
}

export interface AnkiImportResult {
	decks: FlashcardDeck[];
	cardCount: number;
	mediaCount: number;
	warnings: string[];
	collectionFormat: "collection.anki2" | "collection.anki21" | "collection.anki21b" | "text";
}

export interface AnkiMergeResult {
	deck: FlashcardDeck;
	added: number;
	updated: number;
	unchanged: number;
}

/** `queue` of a card that Anki does not ask for until the learner says so. */
const SUSPENDED = -1;

interface AnkiCardRow {
	card_id: number;
	/** The deck and the due date. A card in a filtered deck keeps its own ones as `odid` and `odue`. */
	did: number;
	odid: number;
	odue: number;
	ord: number;
	type: number;
	queue: number;
	due: number;
	ivl: number;
	factor: number;
	reps: number;
	lapses: number;
	note_id: number;
	mid: number;
	guid: string;
	tags: string;
	flds: string;
	note_mod: number;
}

function asNumber(value: SqlValue | undefined, fallback = 0): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asString(value: SqlValue | undefined): string {
	return typeof value === "string" ? value : "";
}

function resultRows(db: Database, sql: string): AnkiCardRow[] {
	const result = db.exec(sql)[0];
	if (!result) return [];
	return result.values.map((values) => {
		const row = Object.fromEntries(result.columns.map((column, index) => [column, values[index]]));
		return {
			card_id: asNumber(row.card_id),
			did: asNumber(row.did),
			odid: asNumber(row.odid),
			odue: asNumber(row.odue),
			ord: asNumber(row.ord),
			type: asNumber(row.type),
			queue: asNumber(row.queue),
			due: asNumber(row.due),
			ivl: asNumber(row.ivl),
			factor: asNumber(row.factor),
			reps: asNumber(row.reps),
			lapses: asNumber(row.lapses),
			note_id: asNumber(row.note_id),
			mid: asNumber(row.mid),
			guid: asString(row.guid),
			tags: asString(row.tags),
			flds: asString(row.flds),
			note_mod: asNumber(row.note_mod),
		};
	});
}

/** Anki reads its fields as HTML. */
function textToAnkiHtml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>");
}

function safeDeckName(value: unknown, deckId: number): string {
	if (!value || typeof value !== "object") return `Anki deck ${deckId}`;
	const name = (value as { name?: unknown }).name;
	return typeof name === "string" && name.trim() ? name.trim() : `Anki deck ${deckId}`;
}

function slugify(value: string): string {
	return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "anki-deck";
}

function importedDueAt(row: AnkiCardRow, collectionCreatedSeconds: number, now: number): number {
	if (row.queue === SUSPENDED) return NEVER_DUE;
	if (row.type === 0) return now;
	const due = row.odid ? row.odue : row.due;
	// The steps of a card that is being learned are moments, within one day. Everything else is a day of the collection.
	const seconds = due > 1_000_000_000 ? due : collectionCreatedSeconds + due * 86_400;
	return Math.min(Math.max(0, seconds * 1000), NEVER_DUE);
}

function importedSrs(row: AnkiCardRow, collectionCreatedSeconds: number, now: number): FlashcardSrsState {
	return {
		ease: row.factor >= 1300 ? row.factor / 1000 : 2.5,
		intervalDays: Math.max(0, row.ivl),
		reps: Math.max(0, row.reps),
		lapses: Math.max(0, row.lapses),
		dueAt: importedDueAt(row, collectionCreatedSeconds, now),
		lastReviewedAt: 0,
		lastRating: null,
	};
}

function parseJsonRecord(value: string): Record<string, unknown> {
	try {
		const parsed = JSON.parse(value);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

/** Counts the text that comes out of a file, and refuses one that was made to fill the memory. */
function countedSides(): (sides: CardSides | null) => CardSides | null {
	let room = MAX_IMPORTED_TEXT;
	return (sides) => {
		room -= sides ? sides.front.length + sides.back.length : 0;
		if (room < 0) throw new Error("The cards in this file are too large to import safely.");
		return sides;
	};
}

/** The question and the answer of a template, which are the first two texts of a protobuf message. */
function templateTexts(message: Uint8Array): { question: string; answer: string } {
	const texts = ["", ""];
	let at = 0;
	for (let tag = message[at++]; tag === 0x0a || tag === 0x12; tag = message[at++]) {
		let length = 0;
		let byte = 0x80;
		for (let shift = 0; byte >= 0x80 && shift < 35; shift += 7) {
			byte = message[at++] ?? 0;
			length += (byte & 0x7f) * 2 ** shift;
		}
		texts[tag === 0x0a ? 0 : 1] = new TextDecoder().decode(message.subarray(at, at + length));
		at += length;
	}
	return { question: texts[0], answer: texts[1] };
}

/** The note types by number. Anki kept them as JSON in one cell, and now keeps them in tables of their own. */
function readNoteTypes(db: Database, models: string, hasTables: boolean): Map<number, AnkiNoteType> {
	const found = new Map<number, { names: string[]; templates: { question: string; answer: string }[] }>();
	const at = (id: number) => {
		if (!found.has(id)) found.set(id, { names: [], templates: [] });
		return found.get(id)!;
	};
	if (hasTables) {
		db.each("SELECT ntid, name FROM fields ORDER BY ntid, ord", (row) => at(asNumber(row.ntid)).names.push(asString(row.name)), () => {});
		db.each("SELECT ntid, config FROM templates ORDER BY ntid, ord", (row) => {
			at(asNumber(row.ntid)).templates.push(templateTexts(row.config instanceof Uint8Array ? row.config : new Uint8Array()));
		}, () => {});
	} else {
		type Part = Partial<Record<"ord" | "name" | "qfmt" | "afmt", SqlValue>> | null;
		const inOrder = (list: unknown): Part[] => Array.isArray(list) ? [...list].sort((left: Part, right: Part) => asNumber(left?.ord) - asNumber(right?.ord)) : [];
		for (const [id, model] of Object.entries(parseJsonRecord(models))) {
			const { flds, tmpls } = (model ?? {}) as { flds?: unknown; tmpls?: unknown };
			at(Number(id)).names.push(...inOrder(flds).map((field) => asString(field?.name)));
			at(Number(id)).templates.push(...inOrder(tmpls).map((template) => ({ question: asString(template?.qfmt), answer: asString(template?.afmt) })));
		}
	}
	return new Map(Array.from(found, ([id, { names, templates }]) => [id, ankiNoteType(names, templates)]));
}

function mediaCount(bytes: Uint8Array | undefined): number {
	if (!bytes) return 0;
	try {
		const parsed = JSON.parse(new TextDecoder().decode(bytes));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed).length : 0;
	} catch {
		return 0;
	}
}

export async function parseAnkiPackage(bytes: Uint8Array, now: number = Date.now()): Promise<AnkiImportResult> {
	if (bytes.byteLength === 0) throw new Error("This Anki package is empty.");
	if (bytes.byteLength > MAX_PACKAGE_BYTES) throw new Error("This Anki package is larger than the 128 MB import limit.");

	const extracted = unzipSync(bytes, {
		filter: (file) => {
			const allowed = ["collection.anki2", "collection.anki21", "collection.anki21b"].includes(file.name);
			if (allowed && file.originalSize > MAX_COLLECTION_BYTES) throw new Error("The Anki collection is too large to import safely.");
			return allowed || (file.name === "media" && file.originalSize <= MAX_MEDIA_INDEX_BYTES);
		},
	});
	const collectionFormat = (["collection.anki21b", "collection.anki21", "collection.anki2"] as const)
		.find((name) => extracted[name]);
	if (!collectionFormat) throw new Error("No Anki collection database was found in this package.");
	const compressedCollection = extracted[collectionFormat];
	const collection = collectionFormat === "collection.anki21b" ? decompress(compressedCollection) : compressedCollection;
	if (collection.byteLength > MAX_COLLECTION_BYTES) throw new Error("The expanded Anki collection is too large to import safely.");

	const SQL = await getSql();
	const db = new SQL.Database(collection);
	try {
		const tables = db.exec("SELECT name FROM sqlite_master WHERE type='table'")[0]?.values.flat() ?? [];
		if (!tables.includes("col") || !tables.includes("notes") || !tables.includes("cards")) {
			throw new Error("This package does not contain a compatible Anki collection.");
		}
		const col = db.exec("SELECT crt, decks, models FROM col LIMIT 1")[0]?.values[0];
		if (!col) throw new Error("The Anki collection metadata is missing.");
		const collectionCreatedSeconds = asNumber(col[0], Math.floor(now / 1000 / 86_400) * 86_400);
		const deckMetadata = tables.includes("decks")
			? Object.fromEntries((db.exec("SELECT id, name FROM decks")[0]?.values ?? []).map(([id, name]) => [id, { name: asString(name).replaceAll(FIELD_SEPARATOR, "::") }]))
			: parseJsonRecord(asString(col[1]));
		const noteTypes = readNoteTypes(db, asString(col[2]), tables.includes("fields") && tables.includes("templates"));
		const rows = resultRows(db, `
			SELECT c.id AS card_id, c.did, c.odid, c.odue, c.ord, c.type, c.queue, c.due, c.ivl, c.factor, c.reps, c.lapses,
				n.id AS note_id, n.mid, n.guid, n.tags, n.flds, n.mod AS note_mod
			FROM cards c JOIN notes n ON n.id = c.nid
			ORDER BY c.did, c.id
			LIMIT ${MAX_IMPORTED_CARDS + 1}
		`);
		if (rows.length > MAX_IMPORTED_CARDS) throw new Error(`This package has more than ${MAX_IMPORTED_CARDS.toLocaleString()} cards, above Keating's import limit.`);

		const warnings: string[] = [];
		const grouped = new Map<number, Flashcard[]>();
		let skipped = 0;
		let suspended = 0;
		const counted = countedSides();
		const sides = rows.map((row) => {
			const type = noteTypes.get(row.mid);
			const fields = row.flds.split(FIELD_SEPARATOR);
			return counted(type ? cardSides(fields, type, row.ord) : plainSides(fields, row.ord + 1));
		});
		const readableNotes = new Set(rows.filter((_row, index) => sides[index]).map((row) => row.note_id));
		for (const [index, row] of rows.entries()) {
			// A note whose cards show only sounds or pictures still comes along once, with the words of its fields.
			const text = sides[index] ?? (readableNotes.has(row.note_id) ? null : plainSides(row.flds.split(FIELD_SEPARATOR), row.ord + 1));
			if (!text) {
				skipped += 1;
				continue;
			}
			readableNotes.add(row.note_id);
			if (row.queue === SUSPENDED) suspended += 1;
			const deckId = row.odid || row.did;
			const card: Flashcard = {
				id: `anki-card-${row.card_id}`,
				front: text.front,
				back: text.back,
				tags: row.tags.trim().split(/\s+/).filter(Boolean),
				anki: { noteGuid: row.guid, noteId: row.note_id, cardId: row.card_id, deckId },
				srs: importedSrs(row, collectionCreatedSeconds, now),
				createdAt: row.note_mod > 0 ? row.note_mod * 1000 : now,
				updatedAt: row.note_mod > 0 ? row.note_mod * 1000 : now,
			};
			const cards = grouped.get(deckId) ?? [];
			cards.push(card);
			grouped.set(deckId, cards);
		}
		if (skipped > 0) warnings.push(`${skipped.toLocaleString()} card${skipped === 1 ? " was" : "s were"} skipped because a front or back has no text.`);
		if (suspended > 0) warnings.push(`${suspended.toLocaleString()} card${suspended === 1 ? " is suspended in Anki. It was" : "s are suspended in Anki. They were"} imported, but ${suspended === 1 ? "is" : "are"} not due.`);
		const importedMedia = mediaCount(extracted.media);
		if (importedMedia > 0 || collectionFormat === "collection.anki21b") {
			warnings.push("Card media and template styling were not imported; Keating keeps the review text safe and local.");
		}
		const decks = [...grouped.entries()].map(([deckId, cards]) => {
			const title = safeDeckName(deckMetadata[String(deckId)], deckId);
				return {
					id: `anki-deck-${deckId}`,
				topic: title.split("::").at(-1) || title,
				slug: `anki-${slugify(title)}-${deckId}`,
				title,
					description: `Imported from Anki · ${cards.length.toLocaleString()} cards`,
					anki: { deckId },
				cards,
				createdAt: Math.min(...cards.map((card) => card.createdAt), now),
				updatedAt: Math.max(...cards.map((card) => card.updatedAt), now),
			} satisfies FlashcardDeck;
		});
		return { decks, cardCount: decks.reduce((sum, deck) => sum + deck.cards.length, 0), mediaCount: importedMedia, warnings, collectionFormat };
	} finally {
		db.close();
	}
}

function fnvChecksum(value: string): number {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

function stableAnkiId(value: string, prefix: "deck" | "card" | "note", used: Set<number>): number {
	const imported = prefix === "deck"
		? /^anki-deck-(\d+)$/.exec(value)?.[1]
		: prefix === "card"
			? /^anki-card-(\d+)$/.exec(value)?.[1]
			: undefined;
	let candidate = imported ? Number(imported) : 1_000_000_000_000 + fnvChecksum(`${prefix}:${value}`);
	if (!Number.isSafeInteger(candidate) || candidate <= 0) candidate = 1_000_000_000_000 + fnvChecksum(`${prefix}:fallback:${value}`);
	while (used.has(candidate)) candidate += 1;
	used.add(candidate);
	return candidate;
}

function exportModel(modelId: number, nowSeconds: number): Record<string, unknown> {
	return {
		id: modelId, name: BASIC_MODEL_NAME, type: 0, mod: nowSeconds, usn: -1, sortf: 0, did: null,
		tmpls: [{ name: "Card 1", ord: 0, qfmt: "{{Front}}", afmt: "{{FrontSide}}<hr id=answer>{{Back}}", bqfmt: "", bafmt: "", did: null }],
		flds: ["Front", "Back"].map((name, ord) => ({ name, ord, sticky: false, rtl: false, font: "Arial", size: 20, description: "", plainText: false, collapsed: false, excludeFromSearch: false })),
		css: ".card { font-family: Arial; font-size: 20px; text-align: left; white-space: pre-wrap; color: black; background-color: white; }",
		latexPre: "", latexPost: "", latexsvg: false, req: [[0, "all", [0]]],
	};
}

function exportDeck(deckId: number, title: string, nowSeconds: number): Record<string, unknown> {
	return {
		id: deckId, name: title, mod: nowSeconds, usn: -1, desc: "Exported from Keating", dyn: 0, collapsed: false, browserCollapsed: false, conf: 1, extendNew: 0, extendRev: 0,
		newToday: [0, 0], revToday: [0, 0], lrnToday: [0, 0], timeToday: [0, 0],
	};
}

/** Anki's own choices for a new deck. Its import wants all of them. */
function exportDeckOptions(nowSeconds: number): Record<string, unknown> {
	return {
		id: 1, name: "Default", mod: nowSeconds, usn: -1, maxTaken: 60, autoplay: true, timer: 0, replayq: true, dyn: false,
		new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 0], order: 1, perDay: 20 },
		rev: { bury: false, ease4: 1.3, ivlFct: 1, maxIvl: 36500, perDay: 200, hardFactor: 1.2 },
		lapse: { delays: [10], leechAction: 1, leechFails: 8, minInt: 1, mult: 0 },
	};
}

/** A day in Anki begins at four in the morning by the learner's clock. */
const ANKI_DAY_START = 4 * 3_600_000;

const SCHEMA_SQL = `
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn ON notes (usn); CREATE INDEX ix_cards_usn ON cards (usn); CREATE INDEX ix_cards_nid ON cards (nid); CREATE INDEX ix_cards_sched ON cards (did, queue, due); CREATE INDEX ix_revlog_cid ON revlog (cid); CREATE INDEX ix_notes_csum ON notes (csum);
`;

export async function buildAnkiPackage(decks: FlashcardDeck[], now: number = Date.now(), minutesWest: number = new Date(now).getTimezoneOffset()): Promise<Uint8Array> {
	if (decks.length === 0 || decks.every((deck) => deck.cards.length === 0)) throw new Error("There are no flashcards to export.");
	const totalCards = decks.reduce((sum, deck) => sum + deck.cards.length, 0);
	if (totalCards > MAX_IMPORTED_CARDS) throw new Error(`Anki exports are limited to ${MAX_IMPORTED_CARDS.toLocaleString()} cards.`);
	const SQL = await getSql();
	const db = new SQL.Database();
	try {
		db.run(SCHEMA_SQL);
		const nowSeconds = Math.floor(now / 1000);
		const dayStart = ANKI_DAY_START + minutesWest * 60_000;
		const ankiDay = (moment: number) => Math.floor((moment - dayStart) / MS_PER_DAY);
		const today = ankiDay(now);
		const usedDeckIds = new Set<number>();
		const usedCardIds = new Set<number>();
		const usedNoteIds = new Set<number>();
		const usedGuids = new Set<string>();
		const modelId = 1_000_000_000_000 + fnvChecksum("keating-basic-model");
		const deckIds = new Map(decks.map((deck) => {
			const sourceId = deck.anki?.deckId;
			const id = sourceId && Number.isSafeInteger(sourceId) && sourceId > 0 && !usedDeckIds.has(sourceId)
				? sourceId
				: stableAnkiId(deck.id, "deck", usedDeckIds);
			usedDeckIds.add(id);
			return [deck.id, id];
		}));
		const models = { [modelId]: exportModel(modelId, nowSeconds) };
		const ankiDecks = Object.fromEntries(decks.map((deck) => {
			const id = deckIds.get(deck.id)!;
			return [id, exportDeck(id, deck.title, nowSeconds)];
		}));
		const conf = { schedVer: 2, sched2021: true, creationOffset: minutesWest };
		// Anki brings a file of version 11 up to date itself. A newer version would need tables that are not here.
		db.run("INSERT INTO col VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [1, (today * MS_PER_DAY + dayStart) / 1000, now, now, 11, 0, -1, 0, JSON.stringify(conf), JSON.stringify(models), JSON.stringify(ankiDecks), JSON.stringify({ 1: exportDeckOptions(nowSeconds) }), "{}"]);

		const noteStatement = db.prepare("INSERT INTO notes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
		const cardStatement = db.prepare("INSERT INTO cards VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
		let cardIndex = 0;
		for (const deck of decks) {
			const did = deckIds.get(deck.id)!;
			for (const card of deck.cards) {
				const sourceNoteId = card.anki?.noteId;
				const sourceCardId = card.anki?.cardId;
				const nid = sourceNoteId && Number.isSafeInteger(sourceNoteId) && sourceNoteId > 0 && !usedNoteIds.has(sourceNoteId)
					? sourceNoteId
					: stableAnkiId(card.id, "note", usedNoteIds);
				const cid = sourceCardId && Number.isSafeInteger(sourceCardId) && sourceCardId > 0 && !usedCardIds.has(sourceCardId)
					? sourceCardId
					: stableAnkiId(card.id, "card", usedCardIds);
				usedNoteIds.add(nid);
				usedCardIds.add(cid);
				const mod = Math.floor((card.updatedAt || now) / 1000);
				const tags = card.tags?.length ? ` ${card.tags.join(" ")} ` : "";
				// Anki takes two notes with one guid for the same note. An imported note can have more than one card.
				const sourceGuid = card.anki?.noteGuid;
				const guid = sourceGuid && !usedGuids.has(sourceGuid) ? sourceGuid : `keating-${card.id}`;
				usedGuids.add(guid);
				const fields = [card.front, card.back].map(textToAnkiHtml).join(FIELD_SEPARATOR);
				noteStatement.run([nid, guid, modelId, mod, -1, tags, fields, card.front, fnvChecksum(card.front), 0, ""]);
				const type = card.srs.reps === 0 ? 0 : 2;
				const isSuspended = card.srs.dueAt >= NEVER_DUE;
				const due = type === 0 ? cardIndex : isSuspended ? 0 : ankiDay(card.srs.dueAt) - today;
				cardStatement.run([cid, nid, did, 0, mod, -1, type, isSuspended ? SUSPENDED : type, due, Math.max(0, Math.round(card.srs.intervalDays)), Math.max(1300, Math.round(card.srs.ease * 1000)), Math.max(0, card.srs.reps), Math.max(0, card.srs.lapses), 0, 0, 0, 0, ""]);
				cardIndex += 1;
			}
		}
		noteStatement.free();
		cardStatement.free();
		return zipSync({ "collection.anki21": db.export(), media: strToU8("{}") }, { level: 6 });
	} finally {
		db.close();
	}
}

/**
 * When a schedule was last set by a review. An imported one only says when the card is due again; a card never studied has none.
 * A suspended card comes before all of these: it takes nothing from a card that is asked for, and is asked for again when Anki says so.
 */
function scheduledAt({ lastReviewedAt, reps, dueAt, intervalDays }: FlashcardSrsState): number {
	if (dueAt >= NEVER_DUE) return -1;
	return lastReviewedAt || (reps > 0 ? dueAt - intervalDays * MS_PER_DAY : 0);
}

/** Take the newer wording and the later review of each card. They can come from different sides. */
export function mergeAnkiDeck(existing: FlashcardDeck | null, incoming: FlashcardDeck): AnkiMergeResult {
	if (!existing) return { deck: incoming, added: incoming.cards.length, updated: 0, unchanged: 0 };
	const byId = new Map(existing.cards.map((card) => [card.id, card]));
	let added = 0;
	let updated = 0;
	let unchanged = 0;
	for (const card of incoming.cards) {
		const current = byId.get(card.id);
		if (!current) {
			byId.set(card.id, card);
			added += 1;
			continue;
		}
		const merged: Flashcard = {
			...(card.updatedAt > current.updatedAt ? card : current),
			srs: scheduledAt(card.srs) > scheduledAt(current.srs) ? card.srs : current.srs,
			createdAt: current.createdAt,
			updatedAt: Math.max(card.updatedAt, current.updatedAt),
		};
		const contents = ({ front, back, tags, srs }: Flashcard) => JSON.stringify([front, back, tags ?? [], srs]);
		if (contents(merged) === contents(current)) {
			unchanged += 1;
		} else {
			byId.set(card.id, merged);
			updated += 1;
		}
	}
	return {
		deck: { ...existing, title: incoming.title, topic: incoming.topic, description: incoming.description, cards: [...byId.values()], updatedAt: Math.max(existing.updatedAt, incoming.updatedAt) },
		added,
		updated,
		unchanged,
	};
}

function parseDelimitedRows(text: string, delimiter: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	for (let index = 0; index < text.length; index += 1) {
		const char = text[index];
		// A quote inside a field that has begun without one is a letter like any other.
		if (char === '"' && (quoted || !field.trim())) {
			if (quoted && text[index + 1] === '"') { field += '"'; index += 1; }
			else quoted = !quoted;
		} else if (char === delimiter && !quoted) {
			row.push(field); field = "";
		} else if ((char === "\n" || char === "\r") && !quoted) {
			if (char === "\r" && text[index + 1] === "\n") index += 1;
			row.push(field); field = "";
			if (row.some((cell) => cell.trim())) rows.push(row);
			row = [];
		} else field += char;
	}
	row.push(field);
	if (row.some((cell) => cell.trim())) rows.push(row);
	return rows;
}

const SEPARATORS: Record<string, string> = { tab: "\t", comma: ",", semicolon: ";", space: " ", pipe: "|", colon: ":" };
const FILE_NOTE = /^#(separator|html|tags|columns|notetype|deck|if matches|match scope|(?:guid|notetype|deck|tags) column):(.*)(?:\r?\n|$)/i;

/** What the first lines of a text file from Anki say about its rows, by name, and the rows. */
function readFileNotes(text: string): { notes: Map<string, string>; rest: string } {
	const notes = new Map<string, string>();
	let rest = text;
	for (let line = FILE_NOTE.exec(rest); line; line = FILE_NOTE.exec(rest)) {
		notes.set(line[1].toLowerCase(), line[2]);
		rest = rest.slice(line[0].length);
	}
	return { notes, rest };
}

export function parseAnkiText(text: string, filename: string, now: number = Date.now()): AnkiImportResult {
	const { notes, rest } = readFileNotes(text.replace(/^\uFEFF/, ""));
	const separator = notes.get("separator") ?? (filename.toLowerCase().endsWith(".csv") ? "comma" : "tab");
	const delimiter = SEPARATORS[separator.trim().toLowerCase()] ?? separator[0] ?? "\t";
	const rows = parseDelimitedRows(rest, delimiter);
	if (rows.length === 0) throw new Error("This text export has no cards.");
	const listed = notes.get("columns")?.split(delimiter);
	const names = (listed ?? rows[0]).map((cell) => cell.trim().replace(/^#/, "").toLowerCase());
	const hasNames = names.includes("front") && names.includes("back");
	const sourceRows = hasNames && !listed ? rows.slice(1) : rows;
	const column = (name: string) => Number.parseInt(notes.get(`${name} column`) ?? "", 10) - 1;
	const special = ["guid", "notetype", "deck", "tags"].map(column);
	const readRow = (row: string[]): { fields: string[]; tags?: string } => {
		const tags = row[column("tags")];
		if (hasNames) return { fields: [row[names.indexOf("front")] ?? "", row[names.indexOf("back")] ?? ""], tags: tags ?? row[names.indexOf("tags")] };
		const cells = row.filter((_cell, index) => !special.includes(index));
		if (notes.has("tags column") || notes.has("notetype column")) return { fields: cells, tags };
		return { fields: cells.slice(0, 2), tags: cells[2] };
	};
	const isPlain = notes.get("html")?.trim().toLowerCase() === "false";
	const toText = isPlain ? (cell: string) => cell.replace(/\r\n?/g, "\n").trim() : ankiHtmlToText;
	const counted = countedSides();
	const fileTitle = filename.replace(/\.(csv|tsv|txt)$/i, "").trim() || "Imported cards";
	const grouped = new Map<string, Flashcard[]>();
	let skipped = Math.max(0, sourceRows.length - MAX_IMPORTED_CARDS);
	for (const [index, row] of sourceRows.slice(0, MAX_IMPORTED_CARDS).entries()) {
		const { fields, tags } = readRow(row);
		const gaps = gapNumbers(fields[0] ?? "");
		const cards = (gaps.length ? gaps : [0]).flatMap((gap): Flashcard[] => {
			const sides = counted(plainSides(fields, gap, toText));
			return sides ? [{
				id: `anki-text-${fnvChecksum(`${sides.front}\n${sides.back}`)}`,
				...sides,
				tags: `${notes.get("tags") ?? ""} ${tags ?? ""}`.split(/[ ,]+/).filter(Boolean),
				srs: { ease: 2.5, intervalDays: 0, reps: 0, lapses: 0, dueAt: now, lastReviewedAt: 0, lastRating: null },
				createdAt: now + index,
				updatedAt: now + index,
			}] : [];
		});
		if (cards.length === 0) {
			skipped += 1;
			continue;
		}
		const title = row[column("deck")]?.trim() || notes.get("deck")?.trim() || fileTitle;
		grouped.set(title, grouped.get(title) ?? []);
		grouped.get(title)!.push(...cards);
	}
	if (grouped.size === 0) throw new Error("No cards with both a front and back were found.");
	const decks = [...grouped].map(([title, cards]): FlashcardDeck => ({
		id: `anki-text-deck-${fnvChecksum(title)}`,
		topic: title.split("::").at(-1) || title,
		slug: title === fileTitle ? `anki-${slugify(title)}` : `anki-${slugify(title)}-${fnvChecksum(title)}`,
		title,
		description: `Imported from ${filename}`,
		cards,
		createdAt: now,
		updatedAt: now,
	}));
	return {
		decks,
		cardCount: decks.reduce((sum, deck) => sum + deck.cards.length, 0),
		mediaCount: 0,
		warnings: skipped > 0 ? [`${skipped} row${skipped === 1 ? " was" : "s were"} skipped because a front or back has no text.`] : [],
		collectionFormat: "text",
	};
}

/** All cards as text that Anki reads: its first lines say where the tags and the decks are. A line with "#" is a note to Anki, and names the columns in a spreadsheet. */
export function buildAnkiTsv(decks: FlashcardDeck[]): string {
	const cell = (value: string) => /^#|["\t\r\n]/.test(value) ? `"${value.replace(/\r\n?/g, "\n").replaceAll('"', '""')}"` : value;
	return [
		"#separator:tab", "#html:false", "#tags column:3", "#deck column:4", "#Front\tBack\tTags\tDeck",
		...decks.flatMap((deck) => deck.cards.map((card) => [card.front, card.back, (card.tags ?? []).join(" "), deck.title].map(cell).join("\t"))),
	].join("\n");
}
