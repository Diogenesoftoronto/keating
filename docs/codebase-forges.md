# Codebases on GitHub, Tangled and Radicle

Keating opens a public repository from any of three forges: GitHub, [Tangled](https://tangled.org) and [Radicle](https://radicle.network). A learner gets the same course, map, code, questions and change reviews from each of them. What those are is in [Learn a codebase](codebase-learning.md). There is no account to make and no token to paste, and nothing goes through Keating's own server: the browser asks the forge.

The code is in [`shared/codebase`](../shared/codebase), which runs in a browser and in Node. [`forge.ts`](../shared/codebase/forge.ts) is the one place that knows how the forges differ, so that no screen or command has to ask which one it is dealing with.

## What you can paste

| | GitHub | Tangled | Radicle |
| --- | --- | --- | --- |
| A repository | `github.com/owner/name`, `owner/name`, `owner/name@ref` | `tangled.org/handle/name`, `handle/name`, the repository's own `did:plc:…` | `rad:z…`, or its page on `radicle.network`, `app.radicle.xyz` or a seed |
| A folder or a file | `/tree/…`, `/blob/…` | `/tree/…`, `/blob/…` | `/tree/…` for both |
| Lines in a file | `#L10-L20` | `#L10-20` | `#L10` |
| A commit | `/commit/…` | `/commit/…` | `/commits/…` |
| A proposed change | `/pull/12` | `/pulls/12` | `/patches/…` |
| To clone it | https, ssh, `git clone …` | https, ssh, a knot's address, `at://…` | `rad clone …`, a seed's https address |

An address in Keating is the forge's own address with `/code/` in front of it:

- `/code/owner/name/…` for GitHub, as it always was;
- `/code/tangled.org/handle/name/…`;
- `/code/rad:z…/…`, or `/code/nodes/<seed>/rad:z…/…` to ask that seed first.

`parseRepoRef` reads all of these, and `repoAddress` writes the shortest one back. Both are in [`ref.ts`](../shared/codebase/ref.ts).

A link that names an IP address, `localhost` or a private zone is refused, and a record on Tangled that names one is not followed. Otherwise a stranger's link could point the learner's browser at their own network.

## What works where

| | GitHub | Tangled | Radicle |
| --- | --- | --- | --- |
| Course, map, files, questions | Yes | Yes | Yes |
| Recent commits | Also of one folder | Also of one folder | Always of the whole repository |
| Review a commit | Yes | Yes | Yes, by its whole id |
| Review a proposed change | Pull requests | Pull requests, in their latest version | Patches, by their whole id |
| Who made it, why, and where it is going | Yes, for about 10 of the 60 questions that GitHub answers in an hour | Yes | Yes, but not where in the code the work went |
| Why a file is there and why it changed, beside it | Yes, for two or three of those questions | Yes | Yes, ten changes at a time |
| Look for newer commits | Yes | Yes | Yes |
| Private repositories | With a token, outside the browser | No | No |

A patch can have several revisions. A merged one is shown as it was merged. Any other is shown in its latest revision. When there is more than one, the page says which it is showing.

Progress and saved copies are kept under the repository's permanent id on Tangled and Radicle, and under its name on GitHub. A repository that is renamed or handed over on Tangled keeps its learner's progress.

## Who is asked

**GitHub.** Three questions to its API, then one request for each file from its raw file host, which the hourly limit of sixty does not count.

**Tangled.** A handle names an account on the AT Protocol. The account's record of a repository gives its permanent DID and the server that holds it, called a knot. Tangled's public API at `api.tangled.org` answers for both and has a copy of what is on every knot, so it is asked first. The knot can be somebody's own small machine. It is asked only when the API cannot answer.

**Radicle.** There is no central server. A repository is known by its id, and any number of seeds hold copies of it, each perhaps a little behind the others. The seed named in the link is asked first, then the ones in `RADICLE_SEEDS`: `oak.radicle.garden` and `seed.radicle.xyz`, which two different groups run.

Tangled and Radicle hand over a whole commit as one archive, and allow a page from anywhere to read it. Opening a repository takes four requests on Tangled and three on Radicle. Reviewing a pull request takes twelve, and a patch seven. The list of recent commits takes one on every forge.

These servers belong to other people, many of them volunteers:

- Never more than four files are asked for at once, and more than six missing files are fetched as one archive instead.
- A server that says it is busy is not pressed. The learner hears when to try again.
- A server that has not begun to answer after 15 seconds is passed over, and from then on asked last.
- While one job lasts, no question that was answered is asked again (`askOnce` in [`http.ts`](../shared/codebase/http.ts)).

What arrives is written by strangers and treated that way. Paths are checked, links are never followed, archives are read under fixed limits, and text is only ever shown as text.

## The past of a repository

The Overview tells who makes a repository, why, and where it is going. It is put together from commits, issues, proposed changes and releases, which `createHistoryReader` ([`reader.ts`](../shared/codebase/story/reader.ts)) brings back in one shape from every forge. What could not be read is said on the page, in the words that the reader put into `gaps`.

**Radicle** ([`story/radicle.ts`](../shared/codebase/story/radicle.ts)). Four questions for most repositories and at most twelve: the repository itself with its tags, its commits a thousand at a time, its issues and its patches. A seed sends an issue or a patch with everything that was said about it, so reading the replies costs nothing more. Of a repository with more than 5,000 commits, the latest 5,000 and the first 100 are read, and of more than 1,000 issues or patches, the latest 1,000.

- **People** go by the alias they chose. Someone without one is called by the start of their id, "id z6MkgEMYod7H", and a second person with the same alias has the id behind it.
- **Who wrote a commit.** A commit carries a name and a patch an account, and Radicle does not say which belong together. When the title of a patch is the first line of a commit in it, whoever sent the patch most likely wrote that commit. Keating joins a name with an account only when each is met with the other at least twice as often as with anyone else. Otherwise they stay two people.
- **Who looks after it** is on record: the delegates. Nobody else is called a keeper, however much they have done.
- **A patch and its commit.** A patch often goes in as several commits, and the seed names only the last. The story ties the patch to the one that carries its title.

**Tangled** ([`story/tangled.ts`](../shared/codebase/story/tangled.ts)). About a dozen questions for a small repository, and at most 44 for a very large one: its commits a hundred at a time, its issues and pull requests five hundred at a time, its tags, who may change it, what its commits changed, and the replies to the four discussions that say most. Of a repository with more than 1,000 commits, the latest 1,000 and the first 100 are read, and of more than 500 issues or pull requests, the latest 500.

- **People** go by their handle, which on the AT Protocol is a web address of their own. Someone without one is called by the start of their id, "id nlzmjyfv6loq". An account that calls itself a bot, as every handle under `did.bot` does, is told apart from people.
- **Who wrote a commit.** One that was made on Tangled's own pages carries the account of whoever made it. For any other, there are two signs. Someone who writes from the domain that is an account's handle is that account, unless several people write from it. And the titles of pull requests join names with accounts, as those of patches do on Radicle.
- **Who looks after it** is on record: the account that owns it, or everyone who works for the organisation that does, and the collaborators they let in. Whoever may only look is left out.
- **A pull request and its commit.** Tangled puts the commits of a request on the main branch as they are, without its number, and does not say when that was. So a request is known by its title: the first line of one commit and of no other. That commit also says when the request was merged. A request whose title no commit carries keeps its own words and has no such date.
- **Where in the code the work went.** Tangled sends the patches of many commits as one text. Keating asks for up to nine such texts of 60 commits each, from the latest back, and counts the lines in them. When one cannot be had, the older ones are left out too. So the record of what changed never has a hole in the middle.

## The note beside a file

Beside a file, Keating says why it is there and why it changed, in the words of the people who made it ([why the code is this way](codebase-history.md)). `createWhyReader` ([`reader.ts`](../shared/codebase/why/reader.ts)) finds those words. It asks nobody before the learner does.

**Tangled** ([`why/tangled.ts`](../shared/codebase/why/tangled.ts)). Two questions for most files: which commits changed it, and whether it was there before the oldest of them. A third shows whether that commit only gave it a new name. Tangled looks for the commits of a file for a second and sends what it has found by then. In its own repository, with 7,800 commits, that was all of them. When it did not get to the end, Keating goes on from the last commit that was found.

- **The pull request of a commit.** Tangled does not say which one a commit came in with, so Keating searches for the title: a merged pull request that is called what the first line of the commit says, and that was opened within 60 days of it. When Tangled made one commit of a whole request, that commit names the number. A commit that came in with others and does not have the title is not found.
- **The issue.** It is the one that the pull request says it closes. A number in a commit message counts only when that issue was open before the commit and is closed by now. A repository that came from another forge still names the numbers it had there, and they belong to other issues here.

**Radicle** ([`why/radicle.ts`](../shared/codebase/why/radicle.ts)). A seed does not list the commits that changed a file. But together with a file it names the last of them, up to any commit. So Keating walks from each change to the one before it. That takes one question for each change, and ten are told at a time. The change that the file came with is found by halves, with about a dozen questions among a thousand commits. A seed says the same of a file that is not there and of a commit that has not reached it yet, so Keating checks which of the two it is before it calls a file new.

- **The patch of a commit.** It is the one that the commit lies in, between where the patch began and where it was merged. For that Keating lists the merged patches, a hundred at a time, and the commits, a thousand at a time. For most repositories that is one question each.
- **The issue.** It counts when the patch or the commit names its whole id and says that it settles it. A number such as `#12` is one that it had on another forge.

## What does not work

- **Old changes on Radicle.** Keating looks through the latest 500 merged patches and through 5,000 commits, and says so when a change is older than that.
- **Where in the code the work went, on Radicle.** A seed tells which files a commit changed for one commit at a time, and sends the whole text of those files with it. Asking that of a volunteer's machine for every commit would be too much, so the story of a Radicle repository tells who, when and why, and says that it cannot tell where.
- **Very large repositories.** From Tangled and Radicle, Keating reads archives of up to 100 MiB that unpack to at most 1 GiB. Choosing a folder does not help, because the archive is always of the whole repository. On GitHub it does, and Keating offers the folders of a repository that GitHub will not list whole.
- **Files marked `export-ignore`** in `.gitattributes` are missing from the archives of Tangled and Radicle, and so from everything Keating makes of them.
- **Submodules** are never followed. Tangled leaves them out of its archives, so there they are not even mentioned.
- **Shortened ids on Radicle.** Its seeds answer only to the whole id of a commit or a patch.
- **Tangled while its API is down.** Only the API says which repository a name stands for and which knot holds it. When it can say that but cannot give the code, the knot does. Changes always need the API, because a knot does not say which commit came before another.
- **More than 300 files in one change.** The first 300 are shown, and the page says that some are missing.
- **Radicle's own page marks one line,** so a link from Keating to a range of lines there points at the first of them.

## When something fails

Every source rejects with a `RepoSourceError`, whose `detail.code` says what happened. `explainFailure` in [`library.ts`](../web/src/keating/codebase/library.ts) turns that into words for a learner. When every seed or knot that was asked failed, the learner sees the failure that says most about the repository: "it has no such branch" before "that server did not answer".

## Use it in code

```ts
import { createRepoSource, parseRepoRef } from "../shared/codebase/index.js";

const parsed = parseRepoRef("https://tangled.org/bomb.sh/args");
if (!parsed.ok) throw new Error(parsed.message);
const source = createRepoSource(parsed.ref);
const { name, sha } = await source.describe();
const files = await source.listFiles();
const text = await source.readText("src/index.ts");
```

`createRepoSource(target, { fetch, token })` is the only function that chooses between forges. A `token` raises GitHub's limit and is sent to GitHub's API only. `targetOf(repo)` gives the target for a repository that was stored earlier, and `forgeLink(repo, place)` its address on its own forge. Everything the source reads afterwards is at the commit that `describe` found.

## The gallery

`GALLERY_PICKS` in [`gallery.ts`](../shared/codebase/gallery.ts) lists the repositories that open at once, three from each forge. Every licence there was read in the repository's own licence file.

`bun scripts/build-codebase-gallery.ts` makes their files in `web/public/codebases/`. The folders are `owner/name`, `tangled.org/handle/name` and `radicle.network/z…`. It refuses a repository whose licence file says something else than the list. [Learn a codebase](codebase-learning.md#the-gallery) tells what it writes, how to run it, and how to add a repository.

## Add another forge

A new kind in `FORGE_KINDS` ([`types.ts`](../shared/codebase/types.ts)) is the first step. After it, the compiler points at the tables that lack a row, marked with a star here.

1. **Links.** In `ref.ts`: its hosts, what its links mean, the words in its addresses\*, and what a valid name or id looks like (`isNamedByForge`).
2. **A source.** A file of its own that returns a `RepoSource` ([`source.ts`](../shared/codebase/source.ts)). For a forge that offers archives, `createArchiveSource` in [`servers.ts`](../shared/codebase/servers.ts) needs only five functions: find the commit, fetch the archive, fetch one file, list commits, read a change. `ask` and `readBytes` bring the patience and the limits, and `inTurn` goes through servers that hold the same thing.
3. **Its row in `FORGES`**\*, with its name and what people there call a change, a case in `createRepoSource`\*, and one in `forgeLink`.
4. **Words.** What to say when a repository is not there\* (`MISSING` in `library.ts`), and what to say about its servers if it has many (`SERVERS`).
5. **A mark**\* in [`ForgeMark.tsx`](../web/src/components/codebase/ForgeMark.tsx).
6. **The gallery,** if it should have picks: the `kind` a pick may name and its `galleryFolder`.
7. **Its past,** if a visitor can read it in a few requests: a `HistoryReader` ([`history.ts`](../shared/codebase/story/history.ts)), which brings back commits and discussions and says in `gaps` what it could not read. `createHistoryReader` in [`reader.ts`](../shared/codebase/story/reader.ts) chooses it. For the note beside a file, a `WhyReader` ([`reader.ts`](../shared/codebase/why/reader.ts)), which `createWhyReader` chooses.
8. **Tests.** Record a few real answers once, in `test/fixtures/codebase/<name>.json`, and answer from them with `replay`. Tests never use the network. `codebase-tangled.test.ts` and `codebase-radicle.test.ts` show what to cover: what is missing, what is slow, what is broken, and how many requests each thing takes.

Check in a real browser that its servers let a page from another origin read them. Keating has no server route for repositories, because no forge has needed one so far.
