import type { PaperPage, PaperQuestion } from "../../../shared/papers/index.js";

/**
 * What the landing page says about the paper it shows. `scripts/landing-paper.ts` cuts the data
 * and `web/src/test/landing-paper.test.ts` holds everything here to it and to the index.
 */
export interface LandingPaper {
  /** The section the page belongs to. */
  section: string;
  /** Questions of the index that the page settles, in the order they are asked. */
  questions: PaperQuestion[];
  /** The figures by the page they are on, with their size in points of that page. */
  pictures: Record<number, { file: string; width: number; height: number }>;
  /** One page whole, and of the others only what it points to. */
  pages: PaperPage[];
}

export const PAPER_FILE = "/landing/papers/ashton-2014.json";
export const PAPER = {
  slug: "ashton-2014", key: "doi:10.1371/journal.pone.0088329", address: "/papers/doi/10.1371/journal.pone.0088329",
  title: "Hominin footprints from early Pleistocene deposits at Happisburgh, UK",
  authors: "Nick Ashton and 11 others", venue: "PLoS ONE", year: 2014, source: "https://doi.org/10.1371/journal.pone.0088329",
  licence: { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
  /** The page that is open, and how many there are. */
  page: 7, pages: 13,
  asks: ["guess", "modern"],
} as const;

/** The paper opened in Keating at one of its pages. */
export const pageAddress = (page: number): string => `${PAPER.address}?page=${page}`;

/** Hard words of the paper, as the index explains them. */
export const paperWords = [
  { term: "hominin", meaning: "Humans and their extinct close relatives since the split from the line leading to chimpanzees.", page: 1 },
  { term: "estuarine", meaning: "Belonging to an estuary, the lower reach of a river where the tide comes in.", page: 2 },
];

/** A passage of the page, and how a reader might put it. */
export const saidBack = {
  passage: "firm mud does not retain footprint impressions and semi-liquid mud has insufficient strength to retain a clear, undeformed impression",
  words: "The mud was soft enough to take a foot, and stiff enough to keep its shape.",
};

/** A paper of the index whose code is public, and the line of that code which names the paper. */
export const paperWithCode = {
  title: "Neural Machine Translation of Rare Words with Subword Units", year: 2015, address: "/papers/arxiv/1508.07909",
  code: "rsennrich/subword-nmt", codeAddress: "/code/rsennrich/subword-nmt", commit: "92d6139d07d30e12735a0af9e7f7f925ebe62c54", named: { path: "README.md", line: 122 },
};
