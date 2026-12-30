/** Turning what a learner pastes into the address of one paper, and that address into a page in Keating. */
import { isPublicHost } from "../codebase/ref.js";

export const PAPER_SOURCES = ["arxiv", "doi", "pmc", "pubmed", "biorxiv", "medrxiv", "openreview", "acl", "web", "file", "keating"] as const;
export type PaperSource = (typeof PAPER_SOURCES)[number];

export interface PaperRef {
  source: PaperSource;
  /**
   * What the source calls the paper: an arXiv number, a DOI in lower case, `PMC` and
   * digits, the digits of a PubMed record, or a key of OpenReview or the ACL
   * Anthology. For a PDF on the web, its address without `https://`. For a file from
   * the device, a hash of its contents.
   */
  id: string;
  /** The version the link names. Absent means the newest. */
  version?: number;
}

export type PaperRefRejection = "empty" | "too_long" | "list" | "title" | "number" | "private" | "page" | "unknown";
export type ParsedPaperRef = { ok: true; ref: PaperRef } | { ok: false; reason: PaperRefRejection; message: string };

/** Keating's own paper keeps the page it always had. */
export const OWN_PAPER: PaperRef = { source: "keating", id: "metaharness" };
export const OWN_PAPER_PAGE = "/paper/read";

const MAX_INPUT = 2000;
/** Archives that numbered their papers `archive/YYMMNNN` until 2007. */
const OLD_ARCHIVES = "acc-phys|adap-org|alg-geom|ao-sci|astro-ph|atom-ph|bayes-an|chao-dyn|chem-ph|cmp-lg|comp-gas|cond-mat|cs|dg-ga|funct-an|gr-qc|hep-ex|hep-lat|hep-ph|hep-th|math|math-ph|mtrl-th|nlin|nucl-ex|nucl-th|patt-sol|physics|plasm-ph|q-alg|q-bio|quant-ph|solv-int|supr-con";
const ARXIV = new RegExp(`^(\\d{2}(?:0[1-9]|1[0-2])\\.\\d{4,5}|(?:${OLD_ARCHIVES})(?:\\.[A-Za-z-]{2,})?/\\d{2}(?:0[1-9]|1[0-2])\\d{3})(?:v([1-9]\\d?))?$`, "i");
/** Older DOIs hold brackets, colons and angle brackets. */
const DOI = /^10\.\d{4,9}\/[^\s"\\^`{|}\u0000-\u001f]+$/;
const DOI_INSIDE = /10\.\d{4,9}\/[^\s"\\^`{|}?&#]+/;
const ACL = /^(?:[A-Z]\d{2}-\d{4}|\d{4}\.[a-z0-9_]+-[a-z0-9_]+\.\d{1,4})$/;
/** What publishers' pages add to a DOI. */
const AFTER_DOI = /(?:\/(?:full(?:html|text)?(?:\/(?:html|pdf|epub))?|e?pdf(?:ft|plus|direct)?|abstract|abs|meta|html|epub|references|citations?|figures|tables|summary|supplementary-material|metrics|comments|download|xml)|\.(?:full(?:-text)?(?:\.pdf)?|abstract|pdf|html|xml))$/i;
/** Site pages that are never one paper. */
const ELSEWHERE: ReadonlyArray<readonly [hosts: RegExp, message: string]> = [
  [/(?:^|\.)scholar\.google\./, "That is a page of Google Scholar, which only points to papers. Open the paper from there and paste its own address."],
  [/(?:^|\.)(?:semanticscholar\.org|researchgate\.net|academia\.edu|paperswithcode\.com|connectedpapers\.com)$/, "That site only points to the paper. Paste the paper's own address or its DOI, which that page usually shows."],
  [/(?:^|\.)(?:github\.com|gitlab\.com|codeberg\.org|tangled\.(?:org|sh))$/, "That is the address of a repository. Open it under Codebases, or paste the paper's own address here."],
  [/(?:^|\.)(?:google|bing|duckduckgo|kagi)\.[a-z.]+$/, "That is a page of search results. Open the paper from there and paste its own address."],
];

const found = (source: PaperSource, id: string, version?: number): ParsedPaperRef => ({ ok: true, ref: { source, id, ...(version ? { version } : {}) } });
const refuse = (reason: PaperRefRejection, message: string): ParsedPaperRef => ({ ok: false, reason, message });

function decoded(text: string): string {
  try { return decodeURIComponent(text); } catch { return text; }
}

function arxiv(text: string): ParsedPaperRef | undefined {
  const match = ARXIV.exec(text);
  if (!match) return undefined;
  // `math.GT/0309136` and `math/0309136` are the same paper.
  return found("arxiv", match[1]!.toLowerCase().replace(/\.[a-z-]+\//, "/"), Number(match[2]) || undefined);
}

/** A DOI without what the page around it added. Its letters are the same in either case. */
function trimmed(text: string): string {
  let doi = text.replace(/[.,;:'"*]+$/, "");
  for (let last = ""; last !== doi;) { last = doi; doi = doi.replace(AFTER_DOI, ""); }
  // A bracket that was opened belongs to it; one that only closes is from the sentence around it.
  while (/[)\]]$/.test(doi) && (doi.match(/[([]/g)?.length ?? 0) < (doi.match(/[)\]]/g)?.length ?? 0)) doi = doi.slice(0, -1);
  return doi.toLowerCase();
}

/** Some DOIs are the number a repository of papers gave, and open there directly. */
function byDoi(text: string, preprints?: "biorxiv" | "medrxiv"): ParsedPaperRef | undefined {
  const doi = trimmed(text);
  if (!DOI.test(doi)) return undefined;
  if (doi.startsWith("10.48550/arxiv.")) return arxiv(doi.slice("10.48550/arxiv.".length));
  const acl = /^10\.18653\/v1\/(.+)$/.exec(doi)?.[1];
  if (acl) { const id = /^[a-z]\d/.test(acl) ? acl.toUpperCase() : acl; if (ACL.test(id)) return found("acl", id); }
  const version = /^(10\.(?:1101|64898)\/.+?)v(\d{1,2})$/.exec(doi);
  const id = version ? version[1]! : doi;
  return found(preprints ?? "doi", id, version ? Number(version[2]) : undefined);
}

function byAddress(url: URL): ParsedPaperRef {
  const host = url.hostname.replace(/^www\./, "");
  const path = decoded(url.pathname).replace(/\/+$/, "");
  const on = (...names: string[]) => names.some((name) => host === name || host.endsWith(`.${name}`));

  if (on("arxiv.org", "alphaxiv.org", "arxiv-vanity.com") || host === "ar5iv.org") {
    const id = /^\/(?:abs|pdf|html|format|e-print|ps|src|papers|overview)\/(.+?)(?:\.pdf)?$/.exec(path)?.[1];
    return (id && arxiv(id)) || refuse("list", "That page of arXiv lists papers or explains the site. Open one paper and paste its address.");
  }
  if (host === "huggingface.co" && path.startsWith("/papers/")) return arxiv(path.slice("/papers/".length)) ?? refuse("list", "That page lists papers. Open one and paste its address.");
  if (on("ncbi.nlm.nih.gov", "europepmc.org")) {
    const pmc = /\/(PMC\d{1,9})(?:\D|$)/i.exec(`${path}/`)?.[1] ?? /\bPMC\d{1,9}\b/i.exec(url.searchParams.get("pmcid") ?? "")?.[0];
    if (pmc) return found("pmc", pmc.toUpperCase());
    const record = /^\/(?:pubmed\/|(?:article|abstract)\/med\/)?(\d{1,9})$/i.exec(path)?.[1];
    return record ? found("pubmed", record) : refuse("list", "That page of PubMed lists papers. Open one and paste its address.");
  }
  if (on("openreview.net")) {
    const id = url.searchParams.get("id") ?? "";
    return /^[\w-]{6,24}$/.test(id) && /^\/(?:forum|pdf|attachment)$/.test(path) ? found("openreview", id) : refuse("list", "That page of OpenReview lists papers. Open one and paste its address.");
  }
  if (on("aclanthology.org") || (on("aclweb.org") && path.startsWith("/anthology/"))) {
    const id = path.replace(/^\/anthology/, "").replace(/^\//, "").replace(/(?:v\d+)?\.pdf$/, "");
    return ACL.test(id) ? found("acl", id) : refuse("list", "That page of the ACL Anthology lists papers. Open one and paste its address.");
  }
  for (const site of ["biorxiv", "medrxiv"] as const) {
    if (!on(`${site}.org`)) continue;
    // Addresses from before 2018 hold only the number that ends the DOI.
    const early = /^\/content\/(?:\w+\/)?early\/.*\/(\d{4,8})(?:\.|$)/.exec(path)?.[1];
    const inside = DOI_INSIDE.exec(path)?.[0];
    return (inside && byDoi(inside, site)) || (early && found(site, `10.1101/${early}`)) || refuse("list", `That page of ${site === "biorxiv" ? "bioRxiv" : "medRxiv"} lists papers. Open one and paste its address.`);
  }

  const article = host === "nature.com" ? /^\/articles\/([a-z]*\d[\w.-]*?)(?:_reference)?(?:\.pdf)?$/i.exec(path)?.[1] : undefined;
  if (article) return found("doi", `10.1038/${article.toLowerCase()}`);
  const elife = host === "elifesciences.org" ? /^\/(?:articles|reviewed-preprints)\/(\d{4,7})/.exec(path)?.[1] : undefined;
  if (elife) return found("doi", `10.7554/elife.${elife}`);
  const inside = DOI_INSIDE.exec(path)?.[0] ?? [...url.searchParams.values()].map((value) => DOI_INSIDE.exec(value)?.[0]).find(Boolean);
  const doi = inside && byDoi(inside);
  if (doi) return doi;

  for (const [hosts, message] of ELSEWHERE) if (hosts.test(url.hostname)) return refuse("list", message);
  if (!isPublicHost(url.host)) return refuse("private", "That address is on a private network or this device. Open the file itself instead.");
  if (/\.pdf$/i.test(path) || /\bpdf\b/i.test(url.pathname.split("/").at(-1) ?? "")) return found("web", `${url.host}${url.pathname}${url.search}`);
  return refuse("page", "Keating could not find a paper in that address. Paste the paper's DOI, which is usually near its title, or the address of its PDF.");
}

/** Reads a link, a DOI, or the number a repository of papers uses. Never guesses: what it does not know, it says. */
export function parsePaperRef(input: string): ParsedPaperRef {
  if (input.length > MAX_INPUT) return refuse("too_long", "That is too long to be the address of a paper.");
  const text = input.trim().replace(/^[<("'“]+/, "").replace(/[>"'”]+$/, "").trim();
  if (!text) return refuse("empty", "Paste a link to a paper, its DOI, or its arXiv number.");

  const named = /^(arxiv|doi|pmid|pmcid|pubmed|openreview|acl)\s*:\s*(\S+)$/i.exec(text);
  if (named) {
    const [, name, value] = named as unknown as [string, string, string];
    const read = { arxiv, doi: byDoi, pmcid: pmc, pmid: pubmed, pubmed, openreview: (id: string) => /^[\w-]{6,24}$/.test(id) ? found("openreview", id) : undefined, acl: (id: string) => ACL.test(id) ? found("acl", id) : undefined }[name.toLowerCase()]!;
    const ref = read(value);
    if (ref) return ref;
  }
  const bare = arxiv(text) ?? byDoi(text) ?? pmc(text) ?? (ACL.test(text) ? found("acl", text) : undefined);
  if (bare) return bare;

  const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : /^[\w-]+(?:\.[\w-]+)+(?::\d+)?\/\S+$/.test(text) ? `https://${text}` : undefined;
  if (address && URL.canParse(address)) {
    const url = new URL(address);
    if (url.protocol === "file:") return refuse("private", "That is a file on a device. Use the button for opening a file.");
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) {
      if (isOwnPaper(url)) return { ok: true, ref: OWN_PAPER };
      return byAddress(url);
    }
  }
  if (/^\d+$/.test(text)) return refuse("number", "A number alone could mean many things. If it is from PubMed, write PMID: before it.");
  if (/\s/.test(text) && /\p{L}{3}/u.test(text)) return refuse("title", "That looks like a title. Keating opens papers by their address, so paste a link or the DOI.");
  return refuse("unknown", "Keating does not know that kind of address. Paste a link to a paper, a DOI such as 10.1371/journal.pone.0120644, an arXiv number such as 1602.03837, or the address of a PDF.");
}

function pmc(text: string): ParsedPaperRef | undefined {
  return /^PMC\d{1,9}$/i.test(text) ? found("pmc", text.toUpperCase()) : undefined;
}

function pubmed(text: string): ParsedPaperRef | undefined {
  return /^\d{1,9}$/.test(text) ? found("pubmed", text) : undefined;
}

const isOwnPaper = (url: URL) => /(?:^|\.)keating\.help$/.test(url.hostname) && /^\/(?:paper(?:\/read)?|keating-metaharness\.pdf)\/?$/.test(url.pathname);

/** What tells one paper from another. Every version of a paper has the same one. */
export const paperKey = ({ source, id }: PaperRef): string => `${source}:${id}`;

/** The keys a paper is known by from its address alone: a preprint server's own number is also a DOI. */
export function keysOf(ref: PaperRef): string[] {
  const own = paperKey(ref);
  if (ref.source === "arxiv") return [own, `doi:10.48550/arxiv.${ref.id}`];
  if (ref.source === "acl") return [own, `doi:10.18653/v1/${ref.id.toLowerCase()}`];
  return ref.source === "biorxiv" || ref.source === "medrxiv" ? [own, `doi:${ref.id}`] : [own];
}

/** The page that opens a paper: `/papers/arxiv/2401.12345v2`. */
export function paperPath(ref: PaperRef): string {
  if (ref.source === "keating") return OWN_PAPER_PAGE;
  return `/papers/${ref.source}/${encodeURI(`${ref.id}${ref.version ? `v${ref.version}` : ""}`).replace(/[?#]/g, encodeURIComponent)}`;
}

/** Reads what follows `/papers/` in an address. It is checked as strictly as something pasted. */
export function refFromPath(path: string): PaperRef | undefined {
  const at = path.indexOf("/");
  const source = PAPER_SOURCES.find((name) => name === path.slice(0, at).toLowerCase());
  const rest = path.slice(at + 1);
  // A slash at the end means nothing, unless it belongs to the query of an address on the web.
  const id = rest.includes("?") ? rest : rest.replace(/\/+$/, "");
  if (at < 1 || !source || !id || id.length > MAX_INPUT) return undefined;
  if (source === "file") return /^[0-9a-f]{32}$/.test(id) ? { source, id } : undefined;
  if (source === "keating") return id === OWN_PAPER.id ? OWN_PAPER : undefined;
  if (source === "web") {
    const parsed = parsePaperRef(`https://${id}`);
    return parsed.ok ? parsed.ref : undefined;
  }
  if (source === "biorxiv" || source === "medrxiv") {
    const read = byDoi(id, source);
    return read?.ok ? read.ref : undefined;
  }
  const parsed = parsePaperRef(`${source === "pmc" ? "pmcid" : source}:${id}`);
  // A DOI may turn out to be an arXiv number; anything else must be what its address says.
  return parsed.ok && (parsed.ref.source === source || source === "doi") ? parsed.ref : undefined;
}

/** Says in a few words what was recognised, before anything is fetched. */
export function describePaperRef({ source, id, version }: PaperRef): string {
  const which = version ? `, version ${version}` : "";
  switch (source) {
    case "arxiv": return `arXiv paper ${id}${which}`;
    case "doi": return `the paper with the DOI ${id}${which}`;
    case "pmc": return `PubMed Central article ${id}`;
    case "pubmed": return `PubMed record ${id}`;
    case "biorxiv": return `bioRxiv preprint ${id}${which}`;
    case "medrxiv": return `medRxiv preprint ${id}${which}`;
    case "openreview": return `OpenReview paper ${id}`;
    case "acl": return `ACL Anthology paper ${id}`;
    case "web": return `a PDF at ${id.split("/")[0]}`;
    case "file": return "a file from this device";
    case "keating": return "Keating's own paper";
  }
}

/** The paper's page at its source, for a reader who wants to go there. */
export function sourcePage({ source, id, version }: PaperRef): string | undefined {
  const which = version ? `v${version}` : "";
  const path = encodeURI(`${id}${which}`).replace(/[?#]/g, encodeURIComponent);
  switch (source) {
    case "arxiv": return `https://arxiv.org/abs/${path}`;
    case "doi": return `https://doi.org/${encodeURI(id).replace(/[?#]/g, encodeURIComponent)}`;
    case "pmc": return `https://pmc.ncbi.nlm.nih.gov/articles/${id}/`;
    case "pubmed": return `https://pubmed.ncbi.nlm.nih.gov/${id}/`;
    case "biorxiv": case "medrxiv": return `https://www.${source}.org/content/${path}`;
    case "openreview": return `https://openreview.net/forum?id=${id}`;
    case "acl": return `https://aclanthology.org/${id}/`;
    case "web": return `https://${id}`;
    case "file": case "keating": return undefined;
  }
}

/**
 * The page that opens a cited paper in Keating, or undefined when it is not a
 * paper Keating can open. Takes an id such as `arxiv:1706.03762` or
 * `doi:10.1145/3368089`, or a web address.
 */
export function paperPage(idOrAddress: string): string | undefined {
  const parsed = parsePaperRef(idOrAddress);
  return parsed.ok ? paperPath(parsed.ref) : undefined;
}
