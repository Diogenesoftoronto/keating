/** What a paper's licence is called, where it is written, and what it lets a reader do. */

export interface PaperLicence {
  /** `cc-by-4.0`, `cc-by-nc-nd-4.0`, `cc0-1.0`, `public-domain`, `arxiv`, or `cc-by` when the source does not say which version. */
  id: string;
  /** As people write it: "CC BY 4.0". */
  name: string;
  /** Where the licence itself can be read. */
  url: string;
}

const PUBLIC_DOMAIN: PaperLicence = { id: "public-domain", name: "Public domain", url: "https://creativecommons.org/publicdomain/mark/1.0/" };
const ZERO: PaperLicence = { id: "cc0-1.0", name: "CC0 1.0", url: "https://creativecommons.org/publicdomain/zero/1.0/" };
const ARXIV: PaperLicence = { id: "arxiv", name: "arXiv's own licence", url: "https://arxiv.org/licenses/nonexclusive-distrib/1.0/" };

/**
 * Reads a licence however a source writes it: a Creative Commons address, "cc by",
 * "CC-BY-NC-ND 4.0" or bioRxiv's `cc_by_nc`. Undefined for a publisher's own terms,
 * which say nothing general about what a reader may do.
 */
export function readLicence(text: string): PaperLicence | undefined {
  const words = text.trim().toLowerCase();
  if (words.length > 300) return undefined;
  if (/arxiv\.org\/licenses\/nonexclusive-distrib|^arxiv.*non-?exclusive/.test(words)) return ARXIV;
  if (/publicdomain\/zero|^cc[\s_-]?(?:0|zero)\b/.test(words)) return ZERO;
  if (/publicdomain\/mark|^public domain|^cc[\s_-]?pdm/.test(words)) return PUBLIC_DOMAIN;
  const address = /creativecommons\.org\/licen[cs]es\/(by(?:-(?:nc|sa|nd))*)(?:\/(\d\.\d))?(?:\/(igo|[a-z]{2})(?=\/|$))?/.exec(words);
  // The long names come first, so that "Attribution Non Commercial" is never read as plain attribution.
  const short = words.replace(/creative commons/, "cc").replace(/attribution/, "by").replace(/non[\s_-]*commercial/, "nc").replace(/share[\s_-]*alike/, "sa").replace(/no[\s_-]*deriv\w*/, "nd");
  const match = address ?? /^cc[\s_-]+(by(?:[\s_-]+(?:nc|sa|nd))*)(?:[\s_-]+(?:licen[cs]e[\s_-]*)?v?(\d\.\d))?/.exec(short);
  if (!match) return undefined;
  const parts = match[1]!.split(/[\s_-]+/);
  const kind = ["by", "nc", "sa", "nd"].filter((part) => parts.includes(part)).join("-");
  const version = match[2];
  // National versions of a licence are kept apart, since each is a text of its own.
  const place = address?.[3] && version ? `/${address[3]}` : "";
  const name = `CC ${kind.toUpperCase()}${version ? ` ${version}` : ""}${place ? ` ${place.slice(1).toUpperCase()}` : ""}`;
  return { id: `cc-${kind}${version ? `-${version}` : ""}${place.replace("/", "-")}`, name, url: `https://creativecommons.org/licenses/${kind}/${version ?? "4.0"}${place}/` };
}

/** Whether anyone may share the paper and build on it, which is what a place in the open index asks for. */
export function isOpenLicence({ id }: PaperLicence): boolean {
  return id === "public-domain" || id === "cc0-1.0" || (/^cc-by(?:-sa)?(?:-|$)/.test(id) && !/-(?:nc|nd)(?:-|$)/.test(id));
}

/** In one sentence, what the licence lets a reader do. */
export function licenceMeaning(licence: PaperLicence | undefined): string {
  if (!licence) return "Keating found no licence for this paper, so take it that its rights belong to the authors or the publisher.";
  if (licence.id === "public-domain" || licence.id === "cc0-1.0") return "Nobody holds rights to this paper, so anyone may copy, change and share it.";
  if (licence.id === "arxiv") return "The authors let arXiv share this paper and kept their other rights.";
  const conditions = ["name its authors", ...(/-nc/.test(licence.id) ? ["do not earn money with it"] : []), ...(/-sa/.test(licence.id) ? ["share your version under the same licence"] : [])];
  const last = conditions.pop()!;
  const list = conditions.length ? `${conditions.join(", ")} and ${last}` : last;
  return `Anyone may copy${/-nd/.test(licence.id) ? " and share this paper unchanged" : ", change and share this paper"}, as long as you ${list}.`;
}
