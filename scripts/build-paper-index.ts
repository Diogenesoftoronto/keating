#!/usr/bin/env bun
/**
 * Makes the open index of papers in `web/public/papers/` from the cards in
 * `data/open-papers/`. The guide is docs/open-papers.md.
 *
 * Usage:
 *   bun scripts/build-paper-index.ts                    write the index
 *   bun scripts/build-paper-index.ts --check            fail when the index on disk is not the one the cards give
 *   bun scripts/build-paper-index.ts sources [<slug>…]  ask each paper's own source for its title, authors and licence, and fetch its PDF
 *   bun scripts/build-paper-index.ts show <slug>        print a paper with its pages and sections, for quoting
 *   bun scripts/build-paper-index.ts try <slug>…        check cards against their papers
 *
 * What the sources said is kept in `data/open-papers/sources.json`, with the day
 * they were asked and the hash of each PDF, so the same cards always give the
 * same index. The PDFs stay in `.keating/open-papers/`, which git ignores.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import { assembleIndex, CardError, prepareCard, type IndexCard, type PaperCard, type PaperFacts } from "../shared/papers/cards.js";
import {
  fromBiorxiv, fromCrossref, fromDataCite, fromEuropePmc, isOpenLicence, isWritten, paperKey, readBookmarks, readLayout, readLicence, readPageText, readSections, refFromPath, sectionAt, sourcePage,
  type Bookmark, type IndexedPaper, type PageText, type PaperPage, type PdfTextSource,
} from "../shared/papers/index.js";
import { downloadPaper, findPaper } from "../web/src/keating/papers/sources.js";

const ROOT = join(import.meta.dirname, "..");
const CARDS = join(ROOT, "data/open-papers");
const FACTS = join(CARDS, "sources.json");
const CACHE = join(ROOT, ".keating/open-papers");
const OUT = join(ROOT, "web/public/papers");
/** The text of the papers, for the test that finds every quote again. */
const PROOF = join(ROOT, "test/fixtures/papers/open-papers.json.br");
/** Services ask for some seconds between requests; arXiv asks for the most. */
const PAUSE_MS: Record<string, number> = { "arxiv.org": 15_000, "europepmc.org": 4_000 };
/** A name that says what this is and nothing about who runs it. */
const AGENT = "Mozilla/5.0 (compatible; paper-reader/1.0)";

const json = (value: unknown) => `${JSON.stringify(value, null, "\t")}\n`;
const read = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, "utf8")) as T;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const exists = (path: string) => readFile(path).then(() => true, () => false);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const cardNames = async () => (await readdir(CARDS)).filter((name) => name.endsWith(".json") && name !== "index.json" && name !== "sources.json").map((name) => name.slice(0, -5)).sort();
const readCard = (slug: string) => read<PaperCard>(join(CARDS, `${slug}.json`));
const readFacts = async (): Promise<Record<string, PaperFacts>> => await exists(FACTS) ? read(FACTS) : {};

const lastAsked = new Map<string, number>();
/** One request at a time to each service, with the pause it asks for. */
async function politely(url: string, init: RequestInit = {}): Promise<Response> {
  const { host } = new URL(url);
  await pause(Math.max(0, (lastAsked.get(host) ?? 0) + (PAUSE_MS[host] ?? 1_000) - Date.now()));
  try { return await fetch(url, { ...init, headers: { ...init.headers as Record<string, string>, "User-Agent": AGENT } }); } finally { lastAsked.set(host, Date.now()); }
}

/** The paper as the reader lays it out. What pdf.js reads is kept beside the file, because that is the slow part. */
async function readPaper(slug: string, facts: Pick<PaperFacts, "pdf">): Promise<PaperPage[]> {
  const file = join(CACHE, slug, "paper.pdf");
  if (!await exists(file)) {
    console.log(`Fetching ${slug} from ${facts.pdf.url}`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, await downloadPaper([facts.pdf.url], { fetch: politely }));
  }
  const bytes = await readFile(file);
  if (sha256(bytes) !== facts.pdf.sha256) throw new CardError(slug, [`The PDF is not the one its card was checked against. Run “sources ${slug}” and read the card again.`]);
  const kept = join(CACHE, slug, `text-${facts.pdf.sha256.slice(0, 16)}.json`);
  if (await exists(kept)) { const { pages, bookmarks } = await read<{ pages: PageText[]; bookmarks: Bookmark[] }>(kept); return readLayout(pages, bookmarks); }
  const pdfjs = await import(pathToFileURL(createRequire(join(ROOT, "web/package.json")).resolve("pdfjs-dist/legacy/build/pdf.mjs")).href) as { getDocument(options: object): { promise: Promise<PdfTextSource & { numPages: number }>; destroy(): Promise<void> } };
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages: PageText[] = [];
    for (let number = 1; number <= pdf.numPages; number += 1) pages.push(await readPageText(pdf, number));
    const bookmarks = await readBookmarks(pdf);
    await writeFile(kept, JSON.stringify({ pages, bookmarks }));
    return readLayout(pages, bookmarks);
  } finally { await task.destroy(); }
}

/** Asks the paper's own source what it is and under which licence, and keeps the answer with the day. */
async function askSources(slugs: readonly string[]): Promise<void> {
  const facts = await readFacts();
  const checked = new Date().toISOString().slice(0, 10);
  for (const slug of slugs) {
    const card = await readCard(slug);
    const ref = refFromPath(card.key.replace(":", "/"));
    if (!ref || paperKey(ref) !== card.key) throw new CardError(slug, [`“${card.key}” is not a paper's key. It looks like doi:10.1371/journal.pone.0120644 or arxiv:2201.11903.`]);
    /** Every register that states the licence, by the address it was asked at. */
    const stated: Array<{ url: string; licence: string }> = [];
    const { meta, copies } = await findPaper(ref, { fetch: async (url, init) => {
      const response = await politely(url, init);
      const answer: unknown = await response.clone().json().catch(() => undefined);
      const licence = (fromCrossref(answer) ?? fromDataCite(answer) ?? fromEuropePmc(answer)?.meta ?? fromBiorxiv(answer)?.meta)?.licence;
      if (licence) stated.push({ url, licence: licence.url });
      return response;
    } });
    if (!meta) throw new CardError(slug, ["No register of papers knows it, or none could be reached."]);
    const known = facts[slug]?.pdf;
    const file = join(CACHE, slug, "paper.pdf");
    const url = known?.url ?? (ref.source === "acl" ? `https://aclanthology.org/${ref.id}.pdf` : copies[0]);
    if (!url || meta.year === undefined || !meta.venue) throw new CardError(slug, ["Its source gives no PDF, year or venue."]);
    if (!await exists(file)) { await mkdir(dirname(file), { recursive: true }); await writeFile(file, await downloadPaper([url], { fetch: politely })); }
    const bytes = await readFile(file);
    const pdf = { url, bytes: bytes.byteLength, sha256: sha256(bytes) };

    let licence = meta.licence;
    let readAt = licence && (stated.find((one) => one.licence === licence!.url) ?? stated[0])?.url;
    if (card.licence) {
      ({ readAt } = card.licence);
      licence = readLicence(card.licence.url);
      const page = readAt === url ? (await readPaper(slug, { pdf })).flatMap((one) => one.blocks.map((block) => block.text)).join("\n").replace(/\s+/g, "") : await politely(readAt).then((response) => response.text());
      if (!licence || !page.includes(new URL(licence.url).pathname.replace(/\/$/, ""))) throw new CardError(slug, [`${readAt} does not name the licence ${card.licence.url}.`]);
    }
    if (!licence || !readAt) throw new CardError(slug, ["Its source names no licence. When its page does, put the address of that page on the card."]);
    if (!isOpenLicence(licence)) throw new CardError(slug, [`It is under ${licence.name}, which does not let everyone share and adapt it, so the index cannot hold it. Anyone can still open it by its link.`]);

    facts[slug] = {
      also: meta.keys.filter((key) => key !== card.key), title: meta.title, authors: meta.authors, year: meta.year, venue: meta.venue,
      licence: { ...licence, readAt, checked }, source: sourcePage(ref)!, pdf,
    };
    console.log(`${slug}: ${meta.title} (${meta.venue}, ${meta.year}), ${licence.name}, stated at ${readAt}`);
    await writeFile(FACTS, json(Object.fromEntries(Object.entries(facts).sort(([a], [b]) => a < b ? -1 : 1))));
  }
}

async function factsOf(slug: string, facts: Record<string, PaperFacts>): Promise<PaperFacts> {
  const own = facts[slug];
  if (!own) throw new CardError(slug, [`Nobody has asked its source yet. Run “sources ${slug}”.`]);
  return own;
}

/** Prints a paper in the order it is read. What stands in square brackets is not part of it. */
async function show(slug: string): Promise<void> {
  const pages = await readPaper(slug, await factsOf(slug, await readFacts()));
  const sections = readSections(pages);
  let current = -1;
  for (const page of pages) {
    console.log(`\n[page ${page.number}]`);
    for (const [at, block] of page.blocks.entries()) {
      const section = sectionAt(sections, page.number, at);
      if (section !== current) { current = section; console.log(`[section “${sections[section]!.title}”${sections[section]!.back ? ", references" : ""}]`); }
      if (block.kind === "reference" || !isWritten(block)) continue;
      console.log(`${block.kind === "paragraph" ? "" : `[${block.kind}${block.label ? ` ${block.label}` : ""}] `}${block.text}`);
    }
  }
}

interface Made { files: Map<string, string>; proof: string }

async function make(): Promise<Made> {
  const facts = await readFacts();
  const files = new Map<string, string>();
  const entries = new Map<string, IndexedPaper>();
  const proof: Record<string, string[][]> = {};
  const wrong: CardError[] = [];
  for (const slug of await cardNames()) {
    try {
      const own = await factsOf(slug, facts);
      const pages = await readPaper(slug, own);
      const { entry, outline, questions } = prepareCard(slug, await readCard(slug), own, pages);
      entries.set(slug, entry);
      files.set(`${slug}/outline.json`, json(outline));
      files.set(`${slug}/questions.json`, json(questions));
      proof[slug] = pages.map((page) => page.blocks.filter((block) => block.kind !== "reference" && isWritten(block)).map((block) => block.text));
    } catch (error) { if (error instanceof CardError) wrong.push(error); else throw error; }
  }
  if (wrong.length) throw new CardError("The index was not made", wrong.map((error) => `\n\n${error.slug}\n- ${error.problems.join("\n- ")}`));
  files.set("index.json", json(assembleIndex(await read<IndexCard>(join(CARDS, "index.json")), entries)));
  return { files, proof: JSON.stringify(proof) };
}

async function write({ files, proof }: Made): Promise<void> {
  await rm(OUT, { recursive: true, force: true });
  for (const [name, text] of files) { await mkdir(dirname(join(OUT, name)), { recursive: true }); await writeFile(join(OUT, name), text); }
  await writeFile(PROOF, brotliCompressSync(proof, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(proof) } }));
  console.log(`Wrote ${files.size} files about ${(files.size - 1) / 2} papers.`);
}

async function differences({ files, proof }: Made): Promise<string[]> {
  const out: string[] = [];
  for (const [name, text] of files) if (await readFile(join(OUT, name), "utf8").catch(() => undefined) !== text) out.push(name);
  for (const entry of await readdir(OUT, { recursive: true }).catch(() => [])) if (/\.\w+$/.test(entry) && !files.has(entry.replaceAll("\\", "/"))) out.push(`${entry} (nothing makes this file)`);
  if (await readFile(PROOF).then((bytes) => brotliDecompressSync(bytes).toString(), () => undefined) !== proof) out.push("test/fixtures/papers/open-papers.json.br");
  return out;
}

async function main([command, ...slugs]: string[]): Promise<void> {
  if (command === "sources") return askSources(slugs.length ? slugs : await cardNames());
  if (command === "show" && slugs[0]) return show(slugs[0]);
  if (command === "try" && slugs.length) {
    const facts = await readFacts();
    let failed = false;
    for (const slug of slugs) {
      try {
        const own = await factsOf(slug, facts);
        const { entry, outline, questions } = prepareCard(slug, await readCard(slug), own, await readPaper(slug, own));
        console.log(`${slug}: good. ${entry.pages} pages, ${entry.words} words, ${questions.questions.length} questions, ${outline.terms.length} words explained.`);
      } catch (error) {
        if (!(error instanceof CardError)) throw error;
        failed = true;
        console.log(`${slug}:\n- ${error.problems.join("\n- ")}`);
      }
    }
    if (failed) process.exitCode = 1;
    return;
  }
  if (command === "--check") {
    const changed = await differences(await make());
    if (!changed.length) return console.log("The index is the one the cards give.");
    console.error(`These files are not what the cards give. Run bun scripts/build-paper-index.ts.\n- ${changed.join("\n- ")}`);
    process.exitCode = 1;
    return;
  }
  if (command === undefined) return write(await make());
  console.error("Usage: build-paper-index.ts [--check | sources [<slug>…] | show <slug> | try <slug>…]");
  process.exitCode = 2;
}

if (import.meta.main) await main(process.argv.slice(2)).catch((error: unknown) => {
  if (!(error instanceof CardError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
});
