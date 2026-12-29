import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { arxivCopy, authorLine, fromBiorxiv, fromCrossref, fromDataCite, fromEuropePmc, plainText } from "../shared/papers/metadata.js";

/** Replies recorded on 29 December 2026, with fields nothing here reads left out. */
const recorded = (name: string): Promise<unknown> => Bun.file(new URL(`./fixtures/papers/${name}.json`, import.meta.url)).json();

describe("what the services say about a paper", () => {
  test("DataCite, for arXiv", async () => {
    const paper = fromDataCite(await recorded("datacite-1602.03837"))!;
    expect(paper).toMatchObject({
      title: "Observation of Gravitational Waves from a Binary Black Hole Merger", authors: ["The LIGO Scientific Collaboration", "The Virgo Collaboration"],
      year: 2016, venue: "arXiv", licence: { id: "cc-by-4.0" }, keys: ["arxiv:1602.03837", "doi:10.1103/physrevlett.116.061102"],
    });
    expect(paper.abstract).toStartWith("On September 14, 2015");
  });

  test("Crossref, for publishers", async () => {
    expect(fromCrossref(await recorded("crossref-pone.0120644"))).toEqual({
      title: "Replication and Analysis of Ebbinghaus’ Forgetting Curve", authors: ["Jaap M. J. Murre", "Joeri Dros"], year: 2015, venue: "PLOS ONE",
      licence: { id: "cc-by-4.0", name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" }, keys: ["doi:10.1371/journal.pone.0120644"],
    });
  });

  test("Europe PMC, with the copy it holds", async () => {
    const found = fromEuropePmc(await recorded("europepmc-pone.0120644"))!;
    expect(found.pdf).toBe("PMC4492928");
    expect(found.meta).toMatchObject({ title: "Replication and Analysis of Ebbinghaus' Forgetting Curve", authors: ["Jaap M J Murre", "Joeri Dros"], year: 2015, licence: { id: "cc-by" } });
    expect(found.meta.keys).toEqual(["doi:10.1371/journal.pone.0120644", "pmc:PMC4492928", "pubmed:26148023"]);
  });

  test("bioRxiv, in the version asked for", async () => {
    const reply = await recorded("biorxiv-2020.03.22.002386");
    expect(fromBiorxiv(reply, 1)).toMatchObject({ server: "biorxiv", doi: "10.1101/2020.03.22.002386", version: 1 });
    const newest = fromBiorxiv(reply)!;
    expect(newest.version).toBeGreaterThan(1);
    expect(newest.meta).toMatchObject({ year: 2020, venue: "bioRxiv", licence: { id: "cc-by" } });
    expect(newest.meta.authors[0]).toBe("D. E. Gordon");
    expect(newest.meta.keys).toEqual(["biorxiv:10.1101/2020.03.22.002386", "doi:10.1101/2020.03.22.002386", "doi:10.1038/s41586-020-2286-9"]);
  });

  test("the authors' own copy of a published paper", async () => {
    expect(arxivCopy(await recorded("datacite-copy"))).toBe("1602.03837");
    expect(arxivCopy({ data: [{ attributes: { doi: "10.5281/zenodo.1" } }] })).toBeUndefined();
  });

  test("whatever arrives, nothing throws and nothing is made up", () => {
    fc.assert(fc.property(fc.jsonValue({ maxDepth: 6 }), (value) => {
      for (const read of [fromDataCite, fromCrossref, fromEuropePmc, fromBiorxiv]) expect(() => read(value)).not.toThrow();
      expect(fromCrossref({ message: value })?.title ?? "").not.toContain("undefined");
    }));
    expect(fromCrossref({ message: { title: [] } })).toBeUndefined();
    expect(fromEuropePmc({ resultList: { result: [] } })).toBeUndefined();
    // A licence for text mining is not a licence for the paper.
    expect(fromCrossref({ message: { title: ["A"], license: [{ URL: "https://creativecommons.org/licenses/by/4.0/", "content-version": "tdm" }] } })?.licence).toBeUndefined();
  });
});

describe("plainText", () => {
  test.each([
    ["<jats:p>Two <jats:italic>words</jats:italic></jats:p>", "Two words"],
    ["a\n\tb  c", "a b c"],
    ["5 &lt; 6 &amp; 7 &#8211; 8 &#x2019;", "5 < 6 & 7 – 8 ’"],
    ["H<sub>2</sub>O", "H2O"],
    ["p < 0.05 and q > 0.1", "p < 0.05 and q > 0.1"],
    ["&#0;&#xD800;x", "x"],
    [12, ""],
  ])("%p becomes %p", (value, text) => { expect(plainText(value)).toBe(text); });

  test("is cut at a word", () => { expect(plainText("one two three four", 12)).toBe("one two …"); });
});

test("authors are named as people write them", () => {
  expect(authorLine([])).toBe("");
  expect(authorLine(["Ada"])).toBe("Ada");
  expect(authorLine(["Ada", "Ben", "Cem"])).toBe("Ada, Ben and Cem");
  expect(authorLine(["Ada", "Ben", "Cem", "Dee", "Eve"])).toBe("Ada and 4 others");
});
