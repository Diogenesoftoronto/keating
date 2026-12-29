# Learning a codebase

A learner names a repository, and Keating shows how it is built: where it starts, how its parts hang together, what to read first, and questions that the code itself answers. All of that is made from one index of the repository at one commit. This guide is about that index and about what is made from it.

The code is in [`shared/codebase`](../shared/codebase). It is plain TypeScript for a browser, a worker or Node, and it reads nothing by itself: files come through a `RepoSource`. No part of it asks a model. The same repository at the same commit gives the same documents, byte for byte. So two learners can talk about the same stop of a tour, and what a model says about the code can be checked.

Two other guides belong to this one. [Codebases on GitHub, Tangled and Radicle](codebase-forges.md) tells where repositories are read from. [Why the code is this way](codebase-history.md) tells how the reasons are found that people wrote down.

## Try it

```text
keating codebase tour sindresorhus/ky
keating codebase quiz . --kind=trace
```

[On the command line](#on-the-command-line) has the rest. The same in code:

```ts
import { buildCodebaseIndex, buildQuestions, buildTour, createRepoSource, parseRepoRef } from "../shared/codebase/index.js";

const parsed = parseRepoRef("sindresorhus/ky");
if (!parsed.ok) throw new Error(parsed.message);
const { index, files } = await buildCodebaseIndex(createRepoSource(parsed.ref));
const tour = buildTour(index, files);
const { questions } = buildQuestions(index, files, { tour, seed: "monday" });
```

## What is made

| Document | Made by | What it holds |
| --- | --- | --- |
| `CodebaseIndex` | `buildCodebaseIndex(source, options)` | The files, what they declare, what depends on what, the modules, and where the project starts |
| `CodebaseTour` | `buildTour(index, files, { maxStops })` | Places to read in the code, in order, each with the reason to look at it |
| `QuestionBank` | `buildQuestions(index, files, { tour, seed, count, kinds })` | Questions with their answers and the lines that prove them |
| `CodebaseCourse` | `buildCourse(index, files, { tour, questions, story })` | Lessons, exercises and checkpoints |
| `Atlas` | `buildAtlas(index)` | The map of the repository, for drawing |
| `CodebaseStory` | `buildStory(index, files, history)` | Who makes it, why, and where it is going |
| `IndexDiff` | `diffIndexes(older, newer)` | What is different between two commits, as lists |
| `ChangeWalkthrough` | `buildChangeWalkthrough(older, newer, { tour, questions })` | What a change did and why it matters, step by step |
| `QuestionBank` about a change | `buildChangeQuestions(older, newer, walkthrough, { seed, count })` | What someone has to know who works with the change |
| `SearchResult[]` | `searchCodebase(index, query, { files, limit })` | Places that answer a few words, best first |

`buildCodebaseIndex` returns `{ index, files, blobs, repository }`. `files` holds the text of every file it read, and the other functions take it from there. A partial map will do: what has no text gets no stop and no question. `blobs` holds the git id of each file. Give the next call `known`, a map from such ids to the texts you have, and it reads only the files that are new. `repository` is what the forge says today, such as the default branch. It is not part of the index, because it can change without a new commit.

`onProgress` hears of five phases in this order: `resolving`, `listing`, `fetching`, `analysing` and `linking`. Each report has the files and bytes done and expected, and the counts never go down within a phase. `signal` stops the work. Everything that can fail while reading rejects with a `RepoSourceError`, whose `detail.code` says what happened.

An index never holds the code itself. It holds names, the heads of declarations and the first sentence of a comment. A tour adds at most 40 lines for each stop, and a question the few lines it asks about. For anything longer, the reader fetches the file from its forge at the same commit. That is why the gallery can be published.

## What an index holds

Every type is in [`types.ts`](../shared/codebase/types.ts), with a comment on each field. These tables say the same in one place. A document that comes from a file or from somewhere else goes through `validateCodebaseIndex`, `validateCodebaseTour`, `validateQuestionBank` or `validateChangeWalkthrough` before anyone sees it.

| Field | Meaning |
| --- | --- |
| `schemaVersion` | The shape of the document. A reader refuses a number it does not know. |
| `analyser` | The rules it was made by. See [When the rules change](#when-the-rules-change). |
| `repo` | Which repository and which commit |
| `limits` | The [limits](#limits) it was made under, so that a reader can say why something is missing |
| `stats` | Counts of everything: files and bytes listed and analysed, lines of code and tests, symbols, edges, circles, and the languages with most lines first |
| `readme` | Path, title and opening sentence of the README, or null |
| `license` | The licence file and the SPDX id of its text. `spdx` is null when Keating does not know the text. |
| `packages` | What the project's own manifests say: `path`, `kind` (npm, cargo, go, python, maven, gradle, composer, gem, swiftpm, dotnet), `name`, `description` |
| `files` | Every file that was analysed, by path. Everything else points at a file by its position in this list. |
| `skipped` | What was left out, one group for each reason, with the count, the bytes and up to 40 paths |
| `modules` | The folders that belong together |
| `entryPoints` | Where the project starts, best first; at most 40 |
| `hotPaths` | Chains of files that depend on each other, each from an entry point. The first one is the main path. |
| `cycles` | The largest groups of files that depend on each other in a circle; at most 20 |
| `dependencies` | Packages from outside and how many source files import each, most used first; at most 60. What comes with the language is left out. |

### The commit

| Field of `repo` | Meaning |
| --- | --- |
| `kind` | `github`, `tangled`, `radicle`, `local` or `memory` |
| `owner` | The account. Null on Radicle, where a repository belongs to nobody in particular, and for a folder that was not cloned from GitHub or Tangled. |
| `id` | The permanent id on Tangled (`did:plc:…`) and Radicle (`rad:z…`), and absent elsewhere |
| `name` | The name of the repository or of the folder |
| `sha` | The commit. For a folder with uncommitted work it is an id worked out from the contents, so two states never share one. |
| `subpath` | The folder that the index is limited to, or "" for all of it |
| `committedAt` | When the commit was made, or null |
| `dirty` | Set when a folder had uncommitted work |

### A file

| Field of `files[]` | Meaning |
| --- | --- |
| `path`, `size` | The path from the top of the repository, and the bytes |
| `category` | `source`, `test`, `config`, `docs` or `build` |
| `language` | Such as `typescript`, or null when the name and the first line do not tell |
| `lines`, `code`, `comments` | All lines, those with code and those with nothing but a comment. The rest are blank. |
| `complexity` | Conditions, loops, cases and joined conditions, plus one |
| `hash` | The first 16 hex digits of the SHA-256 of the text, with line endings as `\n` |
| `module` | Its module, as a position in `modules` |
| `rank` | How central it is, in parts per million: PageRank over which files use what others declare |
| `layer` | 0 for a file that needs no other one. Every other file sits above the files it needs, and files in one circle share a layer. |
| `summary` | The first sentence of the comment at its top |
| `symbols` | What it declares |
| `symbolsOmitted` | How many of them were left out to keep the index small. `analyseFile(path, text)` gives them all back. |
| `imports` | The files it depends on |
| `external`, `unresolved` | The packages it imports, and what looks like a file of the project and is none |
| `covers` | For a test: the files it tests, the closest one first |

### A symbol

| Field of `symbols[]` | Meaning |
| --- | --- |
| `name`, `kind` | `kind` is one of `function`, `method`, `class`, `interface`, `struct`, `enum`, `trait`, `type`, `constant`, `variable`, `module`, `macro` and `heading` |
| `line`, `endLine` | Where it starts and ends. Lines count from 1 everywhere, and the last one is included. |
| `exported` | Set when other files may use it, by the rule of its language: `export`, `pub`, a capital letter in Go, no leading underscore in Python |
| `parent` | The class, trait, namespace or heading around it |
| `signature` | Its head on one line, at most 160 characters |
| `doc` | The first sentence of its comment, at most 160 characters |
| `uses` | How many other files take it by name |

### An edge

A file lists what it depends on in `imports`, so an edge points from the user to the used.

| Field of `imports[]` | Meaning |
| --- | --- |
| `to` | The other file, as a position in `files` |
| `line` | The line that says so |
| `names` | What is taken from it, at most 8 names |
| `reference` | Set when no import names the file. Files of one Go package or one Java package use each other without saying so. `line` is then the first use. |
| `loose` | Set when the edge puts neither file above the other: only types are imported, a Rust `mod` line only declares the file, or the import waits inside a function because it would close a circle. Layers, circles and hot paths pass over it. |

### A module

A module is a folder of files that belong together. A folder with very little in it goes with the one around it, and a folder of tests, examples or documents is one module with everything inside.

| Field of `modules[]` | Meaning |
| --- | --- |
| `path`, `name` | The folder, or "." for the top. The path is the module's id. |
| `kind` | `source`, `test`, `docs`, `example` or `config` |
| `purpose`, `purposeSource` | One line on what it is for, and where that line is from: a `manifest`, a `readme`, a `doc-comment`, or `derived` from the names in it |
| `files`, `lines`, `languages` | How much there is, and in which languages, at most three |
| `dependsOn` | The modules it needs, and how many edges are behind each |
| `layer` | As for files |
| `keyFiles` | The files that matter most in it, at most five |

### Where it starts

| Field of `entryPoints[]` | Meaning |
| --- | --- |
| `file`, `line` | The file, and the line of the function when there is one |
| `kind` | `bin` for a command that a manifest declares, `main-function`, `script` for a file that a manifest runs, `convention` for a file that a framework calls, `exports` for what the users of a library import |
| `name` | The command, the package, the script or the convention |
| `reason` | The evidence in a sentence: "package.json declares the `keating` command" |

A manifest often names a file that only exists once the project is built. Keating goes from there to the source, by the `outDir` and `rootDir` of the compiler's settings. Where there are several programs, the one that the README shows comes first.

## Limits

| Limit | Default | What happens above it |
| --- | --- | --- |
| `maxFiles` | 1,500 | The files that matter least are not read |
| `maxFileBytes` | 300,000 | The file is not read. Hand-written files are smaller. |
| `maxTotalBytes` | 30,000,000 | As for `maxFiles` |
| `maxIndexBytes` | 1,500,000 | The least important symbols lose their details, and then go |

`buildCodebaseIndex(source, { limits })` takes others. They are written into the index.

Some files are never read: those that a tool wrote (`generated`), code of others (`vendored`), `lockfile`, `binary`, `asset`, and `link` for symbolic links and submodules. A file that a tool wrote is known by its place, by its name or by a line at its top that says so.

When there is more than fits, three quarters of the room is for source. Tests get at most 15% of it, documents and settings 12%, and examples 3%. What they leave over goes to source. Within a group the README and the manifests at the top come first, then files whose name says that something starts there, and files near the top before those far down. Files are read in rounds, and a file that many of those read so far import moves forward. `skipped` says what was left out, as `too-large`, `over-file-budget`, `over-byte-budget` or `unreadable`.

These are measured on a desktop computer. The time is for the work alone, without the network.

| Repository | Files read | Index | Time |
| --- | --- | --- | --- |
| kilo | 6 | 13 KB | under 0.1 s |
| ky | 113 | 125 KB | 0.3 s |
| hono | 544 | 546 KB | 1.2 s |
| Alamofire | 501 | 808 KB | 2.7 s |
| Keating | 1,497 of about 9,000 | 1,496 KB | 2.8 s |

A page in a browser took about nine seconds for the last one. That is why the web app does this in a worker.

## Evidence

Everything that is said about the code can be checked. A `Citation` names a file, a first and a last line, the commit, and `excerptHash`: the first 16 hex digits of the SHA-256 of those lines.

- `citeLines(index, path, text, startLine, endLine)` makes one.
- `checkCitation(index, citation, text)` checks one, also one that a model wrote. It returns `{ ok: true }`, or a `reason` and a sentence that can go straight back to the model. The reasons are `malformed`, `other_repository`, `other_commit`, `unknown_path`, `out_of_range`, `stale_text` and `excerpt_mismatch`.
- `verifyQuote(text, quote, { near })` finds quoted code in a file and says which lines it is on, or returns null. Only white space may differ.

Whatever lets a model talk about a repository has to put its answers through these before a learner sees them. They check what it cites, and not what it concludes.

The code, its comments and its README were written by strangers. All of it is data: it is shown as text, and never followed as an instruction. Of Markdown, the documents use only code spans.

## Tours

A tour has at most 10 stops for a tiny project and at most 20 for a large one. `maxStops` asks for another number, up to 64.

| Kind of stop | What it shows |
| --- | --- |
| `orientation` | The lines of the README that say what the project is for |
| `layout` | The manifest: what the project is called and how it is built |
| `entry` | Where a program starts. A repository with several large programs has one for each, up to three. |
| `spine` | The next function on the way that most of the work goes, along real calls |
| `module` | A place in another part of the project, and what the rest takes from there |
| `cross-cutting` | Code that parts all over the project depend on |
| `tests` | A test of something that the tour has shown |
| `change` | Where somebody would change or add something, and what has to follow |

| Field of `stops[]` | Meaning |
| --- | --- |
| `id` | Stays the same in the next index, as long as the kind, the file and the first symbol do. Progress can be kept by it. |
| `title`, `why` | What it is, and what to look at. `why` is made from facts in the index: who calls it, on which line, and where the work goes on. |
| `path`, `startLine`, `endLine` | The lines to mark. A function of up to 100 lines is marked as a whole. |
| `excerpt` | The lines to show at once, at most 40 |
| `symbols` | What is declared in those lines, the most important one first |
| `module` | The path of its module |
| `prerequisites` | The stops to see before this one |
| `next` | The stops that this one leads to, with the words for it ("calls `loadConfig`") and the line |
| `citation` | The evidence for those lines |

## Questions

Lines of code settle every question. The answer is worked out from the code, and so is every wrong choice: a function that is said not to call another one does not so much as mention its name.

| Kind | Asks | Share |
| --- | --- | --- |
| `trace` | What calls what, in which order, and what reaches a function in the end | 26% |
| `read` | What a condition, a call or a return does | 24% |
| `structure` | What depends on what, what a type is made of, what has to change along with it | 20% |
| `bug-hunt` | Which line of a function was changed so that it is wrong now | 16% |
| `locate` | Where something is | 14% |
| `why` | Why something was done. `buildQuestions` never asks that, because code cannot answer it. The words of the people who made it do, and the [other guide](codebase-history.md) tells how. | |

A bank has 40 to 160 questions, by the size of the repository. `count` asks for another number, and a shorter bank is the beginning of a longer one. `seed` is any text. The same seed gives the same questions, and another one asks about other things and in another order.

| Field of `questions[]` | Meaning |
| --- | --- |
| `id` | The same for the same seed and subject |
| `kind`, `difficulty` | `difficulty` is `easy`, `medium` or `hard` |
| `question` | In the shared question model, so that every client can show and grade it: `multiple_choice`, `multi_select`, `ordering` or `matching`, with the answer and an explanation |
| `citations` | The lines that prove the answer |
| `code` | The lines to show with it, and the number of the first one |
| `stopId`, `module` | The stop and the module it belongs to |
| `stepId` | In a bank about a change: the step it is about |
| `mutation` | In a bug hunt: the kind of mistake, its line, and how the line reads and how it was changed. It gives the answer away, so keep it until the learner has answered. |
| `quotes` | For `why`: the words that prove the answer |

In a bug hunt the learner picks a line. Each choice has the id `L` and the number of the line in the file, such as `L142`. The mistakes are a comparison turned round, a number that is one off, two arguments swapped, a condition negated and another constant.

The items of an `ordering` question never hold a comma, because its answer is sent as a list with commas.

## Changes

Two indexes of one repository say what a change did. Both sides are `{ index, files }`, and the older one is `undefined` for the first commit of all.

`diffIndexes` lists the files, symbols, edges, entry points and packages that came, went, moved or changed. When one of the two ran out of room, it lists only what is certain.

`buildChangeWalkthrough` makes at most 20 steps of that, the one with most consequences first. A step has a `kind` (`entry-point`, `signature`, `added`, `removed`, `moved`, `modified` or `dependency`), a `title`, what changed (`what`), why it matters (`why`), and the lines in both commits (`before`, `after`, `excerpts`). `affected` names the modules, and the stops and questions made before the change whose lines are not the same any more. They need another look.

`buildChangeQuestions` asks about the steps: what a caller has to change, what a function no longer does, where something went. The first citation is in the newer commit, except for something that is gone. A citation whose `sha` is not the bank's `repo.sha` has to be opened in the older one.

## Search

`searchCodebase` takes words, a name or a piece of code. `rateLimit`, `RATE_LIMIT` and "rate limits" are the same two words to it. It weighs each place by BM25 over its name, its comment, its head, its path and the lines that fit best. Without `files` it searches everything but the lines.

A result has a `path`, `startLine` and `endLine` that can be cited as they are, the full name of the `symbol` around them, such as `Notebook.open`, and a `preview` line that shows why it is there. `score` only puts one list in order, and means nothing between two of them.

Keating's local recall ([`needle-retrieval.ts`](../web/src/keating/needle-retrieval.ts)) compares texts with a small model. What it puts first can differ from one computer to another, so it is not used here.

## On the command line

```text
keating codebase index  <repository>
keating codebase tour   <repository>
keating codebase quiz   <repository> [--count=20] [--seed=TEXT] [--kind=KIND]
keating codebase course <repository>
keating codebase search <repository> <words> [--limit=10]
keating codebase diff   <repository> [<old> [<new>]]
keating codebase why    <file>[:<name>|:<lines>]
```

A repository is a folder on this computer or an address on GitHub, Tangled or Radicle. `--ref` reads another branch, tag or commit. `keating codebase --help` has every command and every option.

`diff` compares two branches, tags or commits. With one of them it shows what that commit did. It also takes a link to a pull request or a patch, or its number. In a folder, and with none of these, it shows what is not committed yet.

| Written to `.keating/outputs/codebases/<repository>/` | By |
| --- | --- |
| `index.json` | `index` |
| `tour.md` | `tour` |
| `quiz.md` with the answers at the end, and `quiz.json` | `quiz` |
| `course.md`, `course.json` | `course` |
| `changes.md` | `diff` |

`--out` writes somewhere else. `--json` prints the data and writes nothing.

What was read from a forge is kept in `.keating/cache/codebases/` for an hour, and for good when `--ref` is a whole commit id. The eight newest are kept. `index` and `diff` always look for something newer. GitHub answers sixty questions an hour from one network. `GITHUB_TOKEN` raises that; it is sent to GitHub's API only, and is not stored.

A folder is read as git sees it: tracked files and new ones, without those that are ignored. That works without git too, by the same rules; only another commit of it needs git. Symbolic links are never followed. Nothing of the folder leaves the computer.

## The gallery

The web app opens nine public repositories without asking a forge anything. `GALLERY_PICKS` in [`gallery.ts`](../shared/codebase/gallery.ts) lists them, with a reason to read each and what it teaches. Their documents are in [`web/public/codebases`](../web/public/codebases).

```text
bun scripts/build-codebase-gallery.ts             all of them, each at the commit it has now
bun scripts/build-codebase-gallery.ts --newest    all of them, at their newest commits
bun scripts/build-codebase-gallery.ts --stories   the same commits, but who made them and why is read again
bun scripts/build-codebase-gallery.ts koan ky     only these
```

Run it after every change to what an index, a tour, a question or a course says. The script keeps what it read in `.keating/cache/gallery`, so that this asks nobody anything. Read the difference before you commit it: it shows what the change does to nine real projects.

A repository is published only if

- its own licence file says what the list says;
- every document is valid, and every line that a stop or a question cites is there;
- its five documents are at most 1 MB together when packed.

One that fails is named, and the others go on. When a forge has had enough questions, the script says when to run it again, and then goes on where it stopped. A history that could not be read is not asked for again at the same commit, unless `--stories` says so. Until then the story that is published stays.

To add a repository, add a row to `GALLERY_PICKS` and run the script with its name. Read its licence file first. `reason` is one sentence on why it is worth reading. `teaches` is two to four ideas that a learner would look for, and each has to be true of the code at that commit.

## Add a language

These have symbols, imports and calls today: TypeScript, JavaScript, Vue, Svelte, Astro, Python, Go, Rust, Java, Kotlin, C, C++, C#, Ruby, PHP, Swift and shell. Markdown and reStructuredText have their headings. Every other file has its lines counted.

1. **Its name.** In [`classify.ts`](../shared/codebase/classify.ts): its extensions, file names and `#!` lines, a place in `ANALYSED_LANGUAGES`, and how its test files are called (`TEST_FILE`).
2. **Comments and strings.** A row of `RULES` in [`lex.ts`](../shared/codebase/lex.ts). Everything after this works on text in which they are blank, so a bracket in a string cannot mislead it.
3. **What a file declares.** A function `(source: SourceText) => FileFacts` in [`analyse/`](../shared/codebase/analyse), and its row in `ANALYSERS` in the `index.ts` there. It finds the symbols, the imports, the package and the line where a program starts. [`source-text.ts`](../shared/codebase/analyse/source-text.ts) has the tools, and `go.ts` is a short example. `BRANCHES`, below `ANALYSERS`, says what counts as a branch, unless that is as in C.
4. **What an import means.** In [`resolve.ts`](../shared/codebase/resolve.ts): a case in `resolve`, which leads from the words of an import to files, and one in `isStandardLibrary`. If its files see each other without an import, also a rule in `linkByReference` ([`link.ts`](../shared/codebase/link.ts)).
5. **Its manifest,** if it has one of its own: a kind in `MANIFEST_KINDS`, a case in [`manifest.ts`](../shared/codebase/manifest.ts), and its name in `MANIFEST` in [`select.ts`](../shared/codebase/select.ts), so that it is read before anything else.
6. **Calls.** [`project.ts`](../shared/codebase/project.ts) finds them for tours, questions and changes. Look at every place there that names a language: how a method is called on the object itself, how a full name is written, where the names of parameters stand.
7. **Smaller things.** Its name in `LANGUAGE_NAMES` in [`tour.ts`](../shared/codebase/tour.ts), if a capital letter is not enough. What its frameworks call, in `CALLED_BY_FRAMEWORK` in [`entry-points.ts`](../shared/codebase/entry-points.ts). Its conditions in [`mutations.ts`](../shared/codebase/mutations.ts), if they are not written with brackets.
8. **Tests.** Put awkward code in `test/fixtures/codebase/languages/<language>.<extension>.txt`: brackets in strings, comments in odd places, heads over many lines. Then run `UPDATE_OUTLINES=1 bun test test/codebase-analyse.test.ts` and read the outline it writes, line by line. Add a small repository to `test/codebase-link.test.ts`.

Then try it on two or three real projects. Something will be wrong that no fixture has. `keating codebase quiz` finds it soonest, because a wrong call becomes a wrong question.

## When the rules change

The same input has to give the same index, everywhere. So what a document says never depends on a clock, on a language setting or on an order that a machine could choose: texts are compared by their characters (`compareText`), and what looks like chance comes from a seed.

When a change makes another index of an unchanged repository, raise `CODEBASE_ANALYSER_VERSION` in `types.ts` and build the gallery again. Stored copies made by older rules are then known for what they are. It is still 1 because nothing has been released yet. `CODEBASE_SCHEMA_VERSION` is for a change of the shape itself.

## What does not work

- **There is no compiler behind it.** A call is shown only when it is certain whose function it is, so some are missing. [Which calls are followed](#which-calls-are-followed) depends on the language and on how a project is written. Where many are missing, the tour has shorter paths and there are fewer questions about calls.
- **One commit needs two indexes.** The older commit is read as well, and on GitHub that is another set of requests. Undoing the patch would do.
- **Code that a tool wrote and does not say so** is taken for the work of people.
- **Old encodings.** Text is read as UTF-8, so a file in another encoding has wrong letters in it.
- **Notebooks** (`.ipynb`) are not read.
- **Large functions of a small project** are not always in the tour. It follows the main path, and what lies beside that has to be important to get a stop.
- **A line longer than 140 characters** that was changed is mentioned in a change, but not quoted.

### Which calls are followed

| A method that is called on | Is followed in | And not in |
| --- | --- | --- |
| the object itself, or a class or module by its name | every language that has them | |
| a variable made from a class, or a parameter with a type | all of them but Ruby | Ruby |
| a field, written `this.store` or `self.store` | TypeScript, Python, Go, Rust, Java, Kotlin, C#, Swift, C++ | PHP, Ruby |
| a field, written without `this` | | Java, Kotlin, C#, Swift, C++ |
| a parameter whose type is an interface or a trait | Java, Kotlin, C#, PHP, Swift, and `<T: Trait>` in Rust. A tour goes on from there to a class that keeps the promise. | TypeScript, Go, and `dyn` and `impl` in Rust |

The rules are in `readType` in [`project.ts`](../shared/codebase/project.ts).

## Tests

The tests are `test/codebase-*.test.ts`. None of them uses the network. Most work on a small made repository ([`notes-repository.ts`](../test/fixtures/codebase/notes-repository.ts)) or on random ones ([`random-repository.ts`](../test/fixtures/codebase/random-repository.ts)).

Two helpers read the code a second time, in another way than the package does. [`question-oracle.ts`](../test/fixtures/codebase/question-oracle.ts) looks for reasons why the answer to a question could be wrong or a second choice right, and [`change-oracle.ts`](../test/fixtures/codebase/change-oracle.ts) does so for changes. When you add a way to ask, add what would prove it wrong there first.
