import { expect, it } from "bun:test";
import { invitationModes, openings } from "../components/landing-first-lessons";
import { readerPath } from "../lib/address-reader";
import { whatOpens } from "../lib/landing-address";

it("tells the address of a repository or a paper from a topic that only looks like one", () => {
  for (const address of [
    "https://github.com/pallets/flask", " github.com/pallets/flask/pull/5898 ", "git@github.com:pallets/flask.git",
    "https://tangled.org/tangled.org/core", "rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5",
  ]) expect(whatOpens(address)).toBe("repository");
  for (const address of [
    "https://arxiv.org/abs/1602.03837", "arxiv.org/pdf/1602.03837v1", " arXiv:1602.03837 ", "https://doi.org/10.1371/journal.pone.0088329",
    "10.1371/journal.pone.0120644", "doi: 10.1371/journal.pone.0120644", "https://www.biorxiv.org/content/10.1101/036103v1",
    "https://pubmed.ncbi.nlm.nih.gov/24516637/", "https://www.ncbi.nlm.nih.gov/pmc/articles/PMC3917592/", "https://openreview.net/forum?id=abcdef123",
  ]) expect(whatOpens(address)).toBe("paper");
  for (const topic of [
    "TCP/IP", "either/or", "pallets/flask", "how does github.com make money", "github.com", "https://en.wikipedia.org/wiki/Moon", "the rad: prefix",
    "arxiv.org", "what is a DOI", "1602.03837", "10.5 / 3", "arXiv: how it works",
  ]) expect(whatOpens(topic)).toBeUndefined();
});

it("opens every repository it recognizes, down to the file, the lines or the change", () => {
  expect(readerPath("repository", "https://github.com/pallets/flask")).toEqual({ path: "/code/pallets/flask" });
  expect(readerPath("repository", "https://github.com/pallets/flask/pull/5898")).toEqual({ path: "/code/pallets/flask/pull/5898" });
  expect(readerPath("repository", "https://github.com/pallets/flask/blob/main/src/flask/globals.py#L10-L20")).toEqual({ path: "/code/pallets/flask/blob/main/src/flask/globals.py#L10-L20" });
});

it("opens every paper it recognizes, at the version the link names", () => {
  expect(readerPath("paper", "https://arxiv.org/abs/1602.03837")).toEqual({ path: "/papers/arxiv/1602.03837" });
  expect(readerPath("paper", "arxiv.org/pdf/1602.03837v1")).toEqual({ path: "/papers/arxiv/1602.03837v1" });
  expect(readerPath("paper", "https://doi.org/10.1371/journal.pone.0088329")).toEqual({ path: "/papers/doi/10.1371/journal.pone.0088329" });
  expect(readerPath("paper", "https://pubmed.ncbi.nlm.nih.gov/24516637/")).toEqual({ path: "/papers/pubmed/24516637" });
});

it("says what is wrong with an address instead of opening nothing", () => {
  for (const [kind, address] of [["repository", ""], ["repository", "https://gitlab.com/a/b"], ["repository", "flask"], ["paper", ""], ["paper", "https://arxiv.org/list/cs/new"], ["paper", "a title of three words"]] as const) {
    const found = readerPath(kind, address);
    expect("problem" in found && found.problem.length > 20).toBe(true);
  }
});

it("offers a codebase and a paper beside the other first lessons, each at an address of its own", () => {
  expect(invitationModes).toEqual(["topic", "codebase", "paper", "sentence", "hunch", "sketch"]);
  expect(new Set(invitationModes.map(mode => openings[mode].id)).size).toBe(invitationModes.length);
});
