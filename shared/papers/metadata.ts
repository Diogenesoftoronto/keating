/**
 * Reading what four public services say about a paper. Their answers are data
 * from outside: every field is checked, shortened and freed of markup here, and
 * what is missing stays missing.
 */
import { readLicence, type PaperLicence } from "./licence.js";
import { paperKey, parsePaperRef } from "./ref.js";
import type { PaperMeta } from "./types.js";

type Json = Record<string, unknown>;
const record = (value: unknown): Json => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const items = (value: unknown): unknown[] => Array.isArray(value) ? value.slice(0, 5000) : [];

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

/** A field as plain text on one line: titles and abstracts arrive with tags, entities and line breaks. */
export function plainText(value: unknown, max = 500): string {
  if (typeof value !== "string") return "";
  const text = value.slice(0, max * 4).replace(/<\/?(?:jats:)?[a-z][^<>]{0,300}>/gi, (tag) => /^<\/?(?:jats:)?(?:p|title|sec|br|h\d|li|list)\b/i.test(tag) ? " " : "")
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w{2,6}));/gi, (entity, decimal, hex, name) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? entity;
      const point = decimal ? Number(decimal) : parseInt(hex, 16);
      return point > 31 && point < 0x110000 && !(point >= 0xd800 && point < 0xe000) ? String.fromCodePoint(point) : " ";
    })
    .replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, text.lastIndexOf(" ", max) || max)} …`;
}

const year = (value: unknown): number | undefined => {
  const number = Number(typeof value === "string" ? value.slice(0, 4) : value);
  return Number.isInteger(number) && number > 1500 && number < 2200 ? number : undefined;
};
const names = (list: unknown[], read: (entry: Json) => string): string[] => list.map((entry) => read(record(entry))).filter(Boolean).slice(0, 400);
/** An abstract often repeats that it is one. */
const abstractOf = (value: unknown) => plainText(value, 6000).replace(/^(?:abstract|summary)[:.]?\s+(?=[\p{Lu}“"])/iu, "") || undefined;
const keyOf = (id: string): string | undefined => { const parsed = parsePaperRef(id); return parsed.ok ? paperKey(parsed.ref) : undefined; };

function meta(fields: { title: string; authors: string[]; year?: number; venue?: string; abstract?: string; licence?: PaperLicence; keys: Array<string | undefined> }): PaperMeta | undefined {
  if (!fields.title) return undefined;
  const { title, authors, keys } = fields;
  return {
    title: title.replace(/(?<=\p{L})\.$/u, ""), authors, keys: [...new Set(keys.filter((key) => key !== undefined))],
    ...(fields.year ? { year: fields.year } : {}), ...(fields.venue ? { venue: fields.venue } : {}),
    ...(fields.abstract ? { abstract: fields.abstract } : {}), ...(fields.licence ? { licence: fields.licence } : {}),
  };
}

/** DataCite keeps the records of arXiv. */
export function fromDataCite(value: unknown): PaperMeta | undefined {
  const paper = record(record(record(value).data).attributes);
  const abstract = items(paper.descriptions).map(record).find((entry) => entry.descriptionType === "Abstract")?.description;
  const licence = items(paper.rightsList).map(record).map((entry) => readLicence(plainText(entry.rightsUri)) ?? readLicence(plainText(entry.rights))).find(Boolean);
  const published = items(paper.relatedIdentifiers).map(record).filter((entry) => entry.relationType === "IsVersionOf" && entry.relatedIdentifierType === "DOI").map((entry) => keyOf(plainText(entry.relatedIdentifier)));
  const doi = plainText(paper.doi);
  const first = items(paper.dates).map(record).find((entry) => entry.dateType === "Submitted")?.date;
  return meta({
    title: plainText(record(items(paper.titles)[0]).title),
    authors: names(items(paper.creators), (entry) => {
      const [family, given] = [plainText(entry.familyName, 100), plainText(entry.givenName, 100)];
      return family && given ? `${given} ${family}` : plainText(entry.name, 200).replace(/^([^,]+), ([^,]+)$/, "$2 $1");
    }),
    year: year(first) ?? year(paper.publicationYear), venue: /^10\.48550\//.test(doi) ? "arXiv" : plainText(record(paper.publisher).name ?? paper.publisher, 200),
    abstract: abstractOf(abstract), licence, keys: [keyOf(doi), ...published],
  });
}

/** The first arXiv number in a DataCite search: the authors' own copy of a published paper. */
export function arxivCopy(value: unknown): string | undefined {
  for (const entry of items(record(value).data)) {
    const parsed = parsePaperRef(plainText(record(record(entry).attributes).doi));
    if (parsed.ok && parsed.ref.source === "arxiv") return parsed.ref.id;
  }
  return undefined;
}

/** Crossref keeps the records of most publishers. */
export function fromCrossref(value: unknown): PaperMeta | undefined {
  const paper = record(record(value).message);
  const [dates] = [paper.issued, paper.published, paper.created].map((entry) => items(record(entry)["date-parts"])[0]).filter(Boolean);
  // Several licences may be listed, for the manuscript and for mining. Only one for the published text counts.
  const licence = items(paper.license).map(record).filter((entry) => entry["content-version"] === "vor" || entry["content-version"] === "unspecified")
    .map((entry) => readLicence(plainText(entry.URL))).find(Boolean);
  const subtitle = plainText(items(paper.subtitle)[0]);
  const title = plainText(items(paper.title)[0]);
  return meta({
    title: subtitle && title && !title.includes(subtitle) ? `${title}: ${subtitle}` : title,
    authors: names(items(paper.author), (entry) => [plainText(entry.given, 100), plainText(entry.family ?? entry.name, 200)].filter(Boolean).join(" ")),
    year: year(items(dates)[0]), venue: plainText(items(paper["container-title"])[0], 200), abstract: abstractOf(paper.abstract), licence, keys: [keyOf(plainText(paper.DOI))],
  });
}

export interface EuropePmcRecord { meta: PaperMeta; /** PubMed Central holds a PDF of it that anyone may read. */ pdf?: string }

/** Europe PMC answers a search. The first result is the paper, as the search names it exactly. */
export function fromEuropePmc(value: unknown): EuropePmcRecord | undefined {
  const paper = record(items(record(record(value).resultList).result)[0]);
  const pmcid = /^PMC\d{1,9}$/.exec(plainText(paper.pmcid))?.[0];
  const pmid = /^\d{1,9}$/.exec(plainText(paper.pmid))?.[0];
  const doi = plainText(paper.doi);
  const journal = record(record(paper.journalInfo).journal);
  const listed = names(items(record(paper.authorList).author), (entry) => [plainText(entry.firstName, 100), plainText(entry.lastName, 100)].filter(Boolean).join(" ") || plainText(entry.collectiveName ?? entry.fullName, 200));
  const found = meta({
    title: plainText(paper.title), authors: listed.length ? listed : plainText(paper.authorString, 2000).replace(/\.$/, "").split(", ").filter(Boolean),
    year: year(paper.pubYear), venue: plainText(journal.title ?? record(paper.bookOrReportDetails).publisher, 200), abstract: abstractOf(paper.abstractText),
    licence: readLicence(plainText(paper.license)), keys: [doi ? keyOf(doi) : undefined, pmcid && `pmc:${pmcid}`, pmid && `pubmed:${pmid}`],
  });
  return found && { meta: found, ...(pmcid && paper.hasPDF === "Y" ? { pdf: pmcid } : {}) };
}

export interface PreprintRecord { meta: PaperMeta; server: "biorxiv" | "medrxiv"; doi: string; version: number }

/** bioRxiv and medRxiv list every version of a preprint, oldest first. */
export function fromBiorxiv(value: unknown, wanted?: number): PreprintRecord | undefined {
  const versions = items(record(value).collection).map(record);
  const paper = versions.find((entry) => Number(entry.version) === wanted) ?? versions.at(-1);
  const doi = plainText(paper?.doi).toLowerCase();
  if (!paper || !/^10\.\d{4,9}\/\S+$/.test(doi)) return undefined;
  const server = /med/i.test(plainText(paper.server)) ? "medrxiv" : "biorxiv";
  const version = Number(paper.version);
  const published = plainText(paper.published);
  const found = meta({
    title: plainText(paper.title), authors: plainText(paper.authors, 8000).split(/;\s*/).filter(Boolean).slice(0, 400).map((name) => name.replace(/^([^,]+), (.+)$/, "$2 $1")),
    year: year(paper.date), venue: server === "medrxiv" ? "medRxiv" : "bioRxiv", abstract: abstractOf(paper.abstract), licence: readLicence(plainText(paper.license)),
    keys: [`${server}:${doi}`, `doi:${doi}`, published && published !== "NA" ? keyOf(published) : undefined],
  });
  return found && { meta: found, server, doi, version: Number.isInteger(version) && version > 0 && version < 100 ? version : 1 };
}

/** "Yana Weinstein, Christopher Madan and Megan Sumeracki", or the first of many and how many more there are. */
export function authorLine(authors: readonly string[], most = 4): string {
  if (authors.length === 0) return "";
  if (authors.length === 1) return authors[0]!;
  if (authors.length <= most) return `${authors.slice(0, -1).join(", ")} and ${authors.at(-1)}`;
  return `${authors[0]} and ${authors.length - 1} others`;
}
