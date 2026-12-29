import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { describePaperRef, keysOf, PAPER_SOURCES, paperKey, paperPage, paperPath, parsePaperRef, refFromPath, sourcePage, type PaperRef } from "../shared/papers/ref.js";

const opened = (input: string) => {
  const parsed = parsePaperRef(input);
  return parsed.ok ? `${parsed.ref.source} ${parsed.ref.id}${parsed.ref.version ? ` v${parsed.ref.version}` : ""}` : `no: ${parsed.reason}`;
};

describe("what a learner can paste", () => {
  test.each([
    ["1602.03837", "arxiv 1602.03837"],
    ["arXiv:1602.03837v1", "arxiv 1602.03837 v1"],
    ["https://arxiv.org/abs/1602.03837", "arxiv 1602.03837"],
    ["arxiv.org/pdf/1602.03837v2.pdf", "arxiv 1602.03837 v2"],
    ["https://export.arxiv.org/abs/hep-th/9711200v3", "arxiv hep-th/9711200 v3"],
    ["math.GT/0309136", "arxiv math/0309136"],
    ["https://ar5iv.labs.arxiv.org/html/1706.03762", "arxiv 1706.03762"],
    ["https://www.alphaxiv.org/abs/1706.03762", "arxiv 1706.03762"],
    ["https://huggingface.co/papers/1706.03762", "arxiv 1706.03762"],
    ["https://doi.org/10.48550/arXiv.1706.03762", "arxiv 1706.03762"],
  ])("arXiv: %s", (input, expected) => { expect(opened(input)).toBe(expected); });

  test.each([
    ["10.1371/journal.pone.0120644", "doi 10.1371/journal.pone.0120644"],
    ["doi:10.7554/eLife.00471", "doi 10.7554/elife.00471"],
    ["https://doi.org/10.1016/S0140-6736(24)00850-X", "doi 10.1016/s0140-6736(24)00850-x"],
    ["(https://doi.org/10.1038/s41586-021-03819-2).", "doi 10.1038/s41586-021-03819-2"],
    ["https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0120644", "doi 10.1371/journal.pone.0120644"],
    ["https://journals.plos.org/plosone/article/file?id=10.1371/journal.pone.0120644&type=printable", "doi 10.1371/journal.pone.0120644"],
    ["https://www.frontiersin.org/articles/10.3389/fpsyg.2016.00350/full", "doi 10.3389/fpsyg.2016.00350"],
    ["https://www.frontiersin.org/journals/psychology/articles/10.3389/fpsyg.2016.00350/pdf", "doi 10.3389/fpsyg.2016.00350"],
    ["https://link.springer.com/content/pdf/10.1186/s41235-017-0087-y.pdf", "doi 10.1186/s41235-017-0087-y"],
    ["https://dl.acm.org/doi/pdf/10.1145/3368089.3409741", "doi 10.1145/3368089.3409741"],
    ["https://iopscience.iop.org/article/10.1088/1367-2630/aa5bab/meta", "doi 10.1088/1367-2630/aa5bab"],
    ["https://www.nature.com/articles/s41586-021-03819-2.pdf", "doi 10.1038/s41586-021-03819-2"],
    ["https://elifesciences.org/articles/00471", "doi 10.7554/elife.00471"],
    ["https://onlinelibrary.wiley.com/doi/10.1002/%28SICI%291097-0258%2819980815%2917:15%3C1661::AID-SIM968%3E3.0.CO;2-2", "doi 10.1002/(sici)1097-0258(19980815)17:15<1661::aid-sim968>3.0.co;2-2"],
  ])("a DOI: %s", (input, expected) => { expect(opened(input)).toBe(expected); });

  test.each([
    ["PMC4492928", "pmc PMC4492928"],
    ["https://pmc.ncbi.nlm.nih.gov/articles/PMC4492928/", "pmc PMC4492928"],
    ["https://www.ncbi.nlm.nih.gov/pmc/articles/PMC4492928/pdf/pone.0120644.pdf", "pmc PMC4492928"],
    ["https://europepmc.org/article/PMC/PMC4492928", "pmc PMC4492928"],
    ["https://pubmed.ncbi.nlm.nih.gov/26148023/", "pubmed 26148023"],
    ["https://europepmc.org/article/MED/26148023", "pubmed 26148023"],
    ["PMID: 26148023", "pubmed 26148023"],
    ["https://www.biorxiv.org/content/10.1101/2020.12.30.424801v2.full.pdf", "biorxiv 10.1101/2020.12.30.424801 v2"],
    ["https://www.biorxiv.org/content/10.1101/2020.12.30.424801v1.full", "biorxiv 10.1101/2020.12.30.424801 v1"],
    ["https://www.biorxiv.org/content/early/2018/02/15/265272.full.pdf", "biorxiv 10.1101/265272"],
    ["https://www.medrxiv.org/content/10.1101/2021.01.05.21249237v1", "medrxiv 10.1101/2021.01.05.21249237 v1"],
    ["10.1101/2020.12.30.424801", "doi 10.1101/2020.12.30.424801"],
    ["https://openreview.net/forum?id=YicbFdNTTy", "openreview YicbFdNTTy"],
    ["https://openreview.net/pdf?id=YicbFdNTTy", "openreview YicbFdNTTy"],
    ["https://aclanthology.org/P16-1174.pdf", "acl P16-1174"],
    ["https://aclanthology.org/2020.acl-main.463/", "acl 2020.acl-main.463"],
    ["https://doi.org/10.18653/v1/P16-1174", "acl P16-1174"],
    ["https://example.org/papers/one%20two.pdf?download=1", "web example.org/papers/one%20two.pdf?download=1"],
    ["http://people.example.edu/~someone/paper.PDF#page=3", "web people.example.edu/~someone/paper.PDF"],
    ["https://keating.help/paper", "keating metaharness"],
  ])("another source: %s", (input, expected) => { expect(opened(input)).toBe(expected); });

  test.each([
    ["", "empty"],
    ["   ", "empty"],
    ["x".repeat(2001), "too_long"],
    ["https://arxiv.org/list/cs.LG/recent", "list"],
    ["https://scholar.google.com/scholar?q=forgetting", "list"],
    ["https://www.semanticscholar.org/paper/abc", "list"],
    ["https://github.com/rsennrich/subword-nmt", "list"],
    ["https://openreview.net/group?id=ICLR.cc/2024", "list"],
    ["Ten simple rules for reading a scientific paper", "title"],
    ["26148023", "number"],
    ["https://192.168.1.4/paper.pdf", "private"],
    ["http://localhost:8080/paper.pdf", "private"],
    ["file:///home/me/paper.pdf", "private"],
    ["https://example.org/a-page-about-memory", "page"],
    ["https://user:secret@example.org/paper.pdf", "unknown"],
    ["javascript:alert(1)", "unknown"],
    ["2413.12345", "unknown"],
  ])("says why it cannot open %p", (input, reason) => {
    const parsed = parsePaperRef(input);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason as string).toBe(reason);
    expect(parsed.message).toMatch(/^[A-Z].*\.$/);
    expect(parsed.message).not.toContain("!");
  });
});

describe("addresses in Keating", () => {
  const arxivId = fc.tuple(fc.integer({ min: 7, max: 39 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 0, max: 99_999 }))
    .map(([year, month, serial]) => `${String(year).padStart(2, "0")}${String(month).padStart(2, "0")}.${String(serial).padStart(5, "0")}`);
  const doi = fc.tuple(fc.integer({ min: 1000, max: 999_999 }), fc.stringMatching(/^[a-z0-9()_;:.-]{0,30}[a-z0-9]$/)).map(([prefix, rest]) => `10.${prefix}/${rest}`);
  const ref: fc.Arbitrary<PaperRef> = fc.oneof(
    fc.record({ source: fc.constant("arxiv" as const), id: arxivId, version: fc.integer({ min: 1, max: 20 }) }),
    fc.record({ source: fc.constant("arxiv" as const), id: arxivId }),
    fc.record({ source: fc.constant("pmc" as const), id: fc.integer({ min: 1, max: 99_999_999 }).map((number) => `PMC${number}`) }),
    fc.record({ source: fc.constant("web" as const), id: fc.tuple(fc.webPath(), fc.webQueryParameters()).map(([path, query]) => `example.org${path.replace(/[()'"]|\/\//g, "")}/paper.pdf${query ? `?${query}` : ""}`) })
      .map((value) => { const parsed = parsePaperRef(`https://${value.id}`); return parsed.ok ? parsed.ref : { source: "pmc" as const, id: "PMC1" }; }),
    fc.record({ source: fc.constant("file" as const), id: fc.stringMatching(/^[0-9a-f]{32}$/) }),
  );

  test("every address leads back to the paper it was made for", () => {
    fc.assert(fc.property(ref, (value) => {
      const path = paperPath(value);
      expect(path).not.toMatch(/[?#\s]/);
      expect(refFromPath(decodeURIComponent(path.slice("/papers/".length)))).toEqual(value);
    }), { examples: [[{ source: "web", id: "example.org/paper.pdf?/" }]] });
  });

  test("a DOI is found again however it was pasted", () => {
    fc.assert(fc.property(doi, (value) => {
      const bare = parsePaperRef(value);
      if (!bare.ok || bare.ref.source !== "doi") return;
      const same = [`doi:${value}`, `https://doi.org/${value}`, `https://example.org/doi/full/${value}`, value.toUpperCase()].map((input) => parsePaperRef(input));
      for (const parsed of same) expect(parsed).toEqual(bare);
      expect(refFromPath(decodeURIComponent(paperPath(bare.ref).slice("/papers/".length)))).toEqual(bare.ref);
    }));
  });

  test("nothing pasted makes it throw, and what it accepts has one key", () => {
    fc.assert(fc.property(fc.oneof(fc.string(), fc.webUrl({ withQueryParameters: true, withFragments: true }), fc.string({ unit: "grapheme" })), (input) => {
      const parsed = parsePaperRef(input);
      if (!parsed.ok) { expect(parsed.message.length).toBeGreaterThan(20); return; }
      expect(PAPER_SOURCES).toContain(parsed.ref.source);
      expect(keysOf(parsed.ref)[0]).toBe(paperKey(parsed.ref));
      expect(describePaperRef(parsed.ref)).not.toBe("");
    }));
  });

  test.each(["", "arxiv", "arxiv/", "arxiv/not-a-paper", "doi/hello", "pmc/12", "file/../../etc", "file/ABC", "web/localhost/a.pdf", "web/example.org/page", "web/10.0.0.1/a.pdf", "keating/other", "constructor/x", "openreview/a"])("refuses the address %p", (path) => {
    expect(refFromPath(path)).toBeUndefined();
  });

  test("a preprint is one paper under its own number and its DOI", () => {
    expect(keysOf({ source: "arxiv", id: "1602.03837" })).toEqual(["arxiv:1602.03837", "doi:10.48550/arxiv.1602.03837"]);
    expect(keysOf({ source: "biorxiv", id: "10.1101/265272" })).toContain("doi:10.1101/265272");
    expect(refFromPath("doi/10.48550/arxiv.1602.03837")).toEqual({ source: "arxiv", id: "1602.03837" });
  });
});

describe("paperPage", () => {
  test.each([
    ["arxiv:1706.03762", "/papers/arxiv/1706.03762"],
    ["doi:10.1145/3368089", "/papers/doi/10.1145/3368089"],
    ["https://aclanthology.org/P16-1174/", "/papers/acl/P16-1174"],
    ["https://keating.help/keating-metaharness.pdf", "/paper/read"],
    ["https://example.org/report.pdf", "/papers/web/example.org/report.pdf"],
  ])("%s opens at %s", (input, page) => { expect(paperPage(input)).toBe(page); });

  test.each(["rfc:9110", "pep:484", "isbn:9780262046305", "https://www.rfc-editor.org/rfc/rfc9110.html", "https://peps.python.org/pep-0484/", "not a paper", ""])("%p opens nothing", (input) => {
    expect(paperPage(input)).toBeUndefined();
  });

  test("leads to a page at the source, except for a file of one's own", () => {
    expect(sourcePage({ source: "doi", id: "10.1016/s0140-6736(24)00850-x" })).toBe("https://doi.org/10.1016/s0140-6736(24)00850-x");
    expect(sourcePage({ source: "biorxiv", id: "10.1101/265272", version: 2 })).toBe("https://www.biorxiv.org/content/10.1101/265272v2");
    expect(sourcePage({ source: "file", id: "0".repeat(32) })).toBeUndefined();
  });
});
