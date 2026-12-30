# Open papers

Keating opens any paper by its link and helps someone read it. It also keeps an open index: papers worth learning from, each with an open licence, grouped by a question they help to answer. Both are at `/papers/`.

"Open" means three things here. Every paper in the index may be copied, shared and adapted by anyone. The index itself is data that anyone may take, under CC BY 4.0. And this page says how it is made, so that anyone can add to it.

## Who wrote it

An AI model, Claude, wrote the first twenty-nine cards in December 2026 from the text of each paper, as the script prints it. The script then checked their form and found every quote again on its page. That catches a passage that does not exist. It does not catch an explanation that goes further than its passage, or a wrong option that could be defended. The same model then went over all their questions a second time beside the quoted passages, and reworded nine of them on eight cards. No person has gone through the cards with the papers beside them yet.

Every card says this about itself. `writer` names who wrote it, whether that was a person or a model, and the day. `readers` lists the people who have compared it with the paper; a program that looks up quotes is no reader, and neither is a second model. The page of a paper, every question and the list of papers show what these two fields say, so nothing else has to be changed when a person has read a card. The script refuses a card without them.

## Compare a card with its paper

This is the most useful thing someone who knows a paper can do here, and it takes about as long as reading the paper once.

1. Open the paper in Keating, read it, and answer its questions as you go.
2. For each question ask: is it worth asking, is exactly one answer right, and does the explanation say no more than the passage does? Is the summary fair, and does it keep the result to itself?
3. Mend what fails in `data/open-papers/<slug>.json`, or take the question out. A question that changes its meaning gets a new `id`.
4. Add yourself to `readers`, with a name you want to be public and the day: `{ "name": "Ada Example", "on": "2027-01-15" }`.
5. Run `bun scripts/build-paper-index.ts`, then its tests, and open a pull request.

Whoever rewrites a card later empties `readers`, because nobody has compared the new text.

## Add a paper

You need [Bun](https://bun.sh) and the repository, with its packages installed (`bun install` in the root and in `web/`).

1. **Pick a paper** under CC BY, CC BY-SA, CC0 or in the public domain. A paper under arXiv's own licence, or one that forbids changes or commercial use, cannot be listed. Anyone can still open it by its link.
2. **Make its card.** Create `data/open-papers/<name>-<year>.json`, named after the first author, with the paper's key and nothing else yet:

   ```json
   { "key": "doi:10.1371/journal.pone.0120644" }
   ```

   A key is `doi:…`, `arxiv:…`, `pmc:PMC…`, `biorxiv:…`, `medrxiv:…` or `acl:…`.
3. **Ask its source.** This looks up the title, authors, year and licence, fetches the PDF into `.keating/open-papers/` (which git ignores) and writes what it learned, with today's date, to `data/open-papers/sources.json`:

   ```
   bun scripts/build-paper-index.ts sources murre-2015
   ```

   It refuses a paper whose licence does not allow it here. When no register holds the licence, name the page that states it on the card: `"licence": { "url": "https://creativecommons.org/licenses/by/4.0/", "readAt": "https://…" }`. The script opens that page and looks for the licence there. The PDF's own address will do too, when the paper states its licence.
4. **Read the paper**, all of it. This prints it as Keating's reader lays it out, with its pages and sections:

   ```
   bun scripts/build-paper-index.ts show murre-2015
   ```
5. **Write the rest of the card.** The next section says how. [`murre-2015.json`](../data/open-papers/murre-2015.json) is a good one to compare with.
6. **Check it.** This finds every quote in the paper again and lists all that is wrong at once:

   ```
   bun scripts/build-paper-index.ts try murre-2015
   ```
7. **Put it in a group** in `data/open-papers/index.json`, at the place where you would suggest reading it. A paper stands in one group.
8. **Build the index** and run its tests, then open a pull request with your card, `sources.json`, `index.json` and the files the script wrote:

   ```
   bun scripts/build-paper-index.ts
   bun test test/papers-index.test.ts
   ```

Never add the PDF. Readers fetch each paper from its own source.

## Write a card

A card is read before the paper. It should make someone want to know, and it must not tell them what was found: they are asked to guess first.

| Field | What to write |
| --- | --- |
| `writer` | Who writes the card: `{ "name": "…", "is": "person", "on": "2026-12-29" }`, with `"model"` instead of `"person"` when a program wrote the text and you put it in. |
| `readers` | `[]`. Other people add themselves once they have compared the card with the paper. |
| `field` | The field in a word or two, such as "Ecology". Use one the index has already when it fits. |
| `level` | 1 for a good first paper. 2 when some background helps. 3 when it is written for people of the field. |
| `summary` | Two to four sentences: what it asks, why that is hard to know, and what the authors did. Not the result. |
| `before` | One to three things to know first, each concrete enough to look up. |
| `after` | Three or four things a careful reader can explain afterwards. Each one completes "You can explain …". Do not give the result away. |
| `about.who` | Who the authors are, as far as the paper says. |
| `about.why` | What made them ask, in their own time and field. |
| `sections` | What each part does, under its exact title. Leave out the abstract and the references. |
| `terms` | Four to eight words the paper uses and a newcomer would stop at, each explained in plain words, as the paper means them. |
| `figures` | What to look for in a figure or table, under its label. Not what it shows. |
| `code` | Public repositories with the paper's code or data, if it names any. |
| `questions` | Eight to ten questions, described below. |

Write plain, concrete English in short sentences. No long dashes, arrows, exclamation marks or emoji; the script looks for them. Explain or avoid jargon. Check every number and name against the paper, not against memory.

### Questions

Every question is settled by words of the paper. You quote them; the script finds them again, notes the page and refuses a quote that is not there. A quote is one unbroken stretch from one paragraph, usually a sentence. When the same words stand on two pages, write `{ "page": 4, "quote": "…" }`.

| Kind | How many | What it asks |
| --- | --- | --- |
| `predict` | 1 | Before reading: what did they find? Someone who knows the question but not the answer should find at least three options believable. |
| `passage` | 4 to 6 | At the end of the section that holds the passage: something that can be answered by whoever understood it. |
| `argument` | 1 | The steps of the paper's reasoning, to be put in order. Four or five. Each has to follow from the one before, so that there is one order. |
| `claims` | 1 | Claims to match with the evidence the paper gives for each. Three to five pairs. |
| `limits` | 1 | Statements to sort, such as what the study shows and what it would take another study to know. Two or three groups. |

A question needs `id`, `kind`, `ask`, `why` and `quotes`, and then:

- `predict` and `passage`: `options`, three or four, **the right one first**. The script mixes them.
- `argument`: `steps`, in the right order.
- `claims`: `pairs`, each a claim and its evidence.
- `limits`: `groups`, statements under the name of their group.

What makes a question worth asking:

- It asks for a reason, a consequence or a use, not for a number or a name. A new case that the passage decides is best.
- Whoever only read the abstract should not be sure of the answer. Whoever read the passage with understanding should be.
- The wrong options are mistakes people really make. Each is wrong for a reason you could say.
- Options are alike in length and tone. The script refuses a card whose right options are mostly the longest.
- `why` says how the passage settles it, and where the wrong ideas go wrong. It cannot call an option by a letter, since they are mixed.
- An `id` is kept for good. Answers are stored under it, so a question that changes its meaning gets a new one.

Be fair to the paper. Say what it shows, how sure it is, and what it leaves open, in the words its authors would accept.

## What the index holds

`web/public/papers/index.json` lists the groups and, for each paper: title, authors, year, venue, field, summary, licence with the place and day it was read, the address of the source, the address, size and SHA-256 of the PDF, pages, words, level, what to know first, what to be able to explain after, its code, the number of questions, who wrote the card and who has compared it with the paper. `web/public/papers/<slug>/outline.json` holds who made it and why, its sections with their pages, its words, and its figures and tables. `web/public/papers/<slug>/questions.json` holds the questions, each with the passages that settle it.

The page offers all of it as one file. [`open-index.ts`](../shared/papers/open-index.ts) describes the form of each file and checks it.

The script gives the same files for the same cards. `bun scripts/build-paper-index.ts --check` compares them with those on disk, for which it needs the PDFs. The test `test/papers-index.test.ts` needs no network: it finds every quote again in `test/fixtures/papers/open-papers.json.br`, the text of the listed papers without their references.

## How Keating opens a paper

[`ref.ts`](../shared/papers/ref.ts) recognises links and ids of arXiv, DOI, PubMed Central, PubMed, bioRxiv, medRxiv, OpenReview and the ACL Anthology, and the address of any PDF. `/papers/arxiv/2201.11903` and `/papers/doi/10.1371/journal.pone.0120644` open a paper; so does `/papers/` followed by its link. `paperPage(id)` gives that address for an id such as `arxiv:1706.03762`, or nothing when Keating cannot open it.

The learner's browser asks a public register and the paper's own source. Keating's server takes part only where a source answers no other site:

| Source | What it is asked | How the PDF comes |
| --- | --- | --- |
| arXiv | DataCite, for title, authors, abstract and licence | from arXiv |
| DOI, PubMed | Europe PMC and Crossref; DataCite for a copy on arXiv | from Europe PMC or arXiv, when it is free to read there |
| PubMed Central | Europe PMC | from Europe PMC |
| bioRxiv, medRxiv | their own API | through Keating's server, because they answer no other site |
| ACL Anthology | Crossref | through Keating's server, for the same reason |
| OpenReview | nothing | the learner chooses the file, because OpenReview gives papers only to a person at a browser |
| any other address | nothing | from that address, once the learner agrees |

The server route `/api/papers/pdf` fetches from a fixed list of hosts and nothing else; [public-endpoint-security.md](public-endpoint-security.md) describes its limits. Requests carry no name, address or contact of a learner. When a paper cannot be fetched, the page says why and takes the file instead. A file never leaves the device.

[`layout.ts`](../shared/papers/layout.ts) turns the PDF into headings, paragraphs, figures and references in reading order. Sections come from the file's own table of contents, or from its headings, or else each page is one. The last twelve papers stay on the device, with what the learner read, wrote and answered in each.

For a paper nobody has prepared, [`structure.ts`](../shared/papers/structure.ts) makes questions from how it is built: which section holds a sentence, in which order sections open, which figure shows what. They tell whether someone read with attention, not whether they understood, and the page says so. The tutor can write better ones, and each of those also has to quote the paper.

An answer goes into the learner's record like any other quiz answer, marked as helped when the paper or Keating was in view. Reading a page is never recorded as understanding it.
