# The story of a codebase

Code shows what a program does. It does not show who makes it, what went wrong along the way, what was decided about that, and where the work is going. Keating puts this together from what a project publishes, and tells it in the words of the people who were there.

There is good reason to teach it. LaToza and Myers asked professional developers which questions about code they had found hard to answer. 179 of them named 371 questions, and the largest groups were about intent and reasons: what is this meant to do, and why was it done this way? ([Hard-to-answer questions about code](https://doi.org/10.1145/1937117.1937125), 2010.) Steinmacher, Conte, Gerosa and Redmiles collected what stands in the way of people who want to make their first contribution to an open project. Of 58 barriers, 13 were social ones. ([Social barriers faced by newcomers](https://doi.org/10.1145/2675133.2675215), 2015.) Both numbers are from the papers' own abstracts.

This guide is about the whole repository. Why one file, one function or one change is the way it is, is told in [Why the code is this way](codebase-history.md). Both use the same rules for finding a reason.

## Where it appears

| Where | What a learner sees |
| --- | --- |
| The Overview of a repository | The whole story: a stream through time with its turning points, the people, what is happening now and what comes next |
| Practice | Questions about reasons, answered by what people wrote |
| The course | Once the history has been read: a unit near the beginning (why this exists, who makes it, how to join in) and one near the end (how it got here, where it is going). Beside other lessons, how the code they are about came to be this way |
| The tutor | It looks things up in the story and quotes them, when somebody asks who decided something or what the project is working on |
| On the command line | `keating codebase story`, as an account in the terminal and as a page |

## What it is made of

| Part | What it says | What it is read from |
| --- | --- | --- |
| Why it exists | At most four sentences of its makers | The README, the first commits, the first release |
| Chapters | Stretches of time in which the work had one character, with a title that says what it was about | How much changed where, new and removed parts, versions |
| Turning points | At most forty changes that explain the code as it is today: the problem, the reason, what was turned down, and what it changed | Commits, pull requests, issues, releases, decision records |
| Who makes it | What each person does here and which parts they know | What they did in this repository |
| What is happening now | Runs of recent changes with one purpose, and which parts are new, busy, being mended, settling or settled | The latest commits and open pull requests |
| What comes next | What its makers plan, and what people ask for most | A roadmap, the unreleased part of a changelog, open issues |
| What it rests on | Papers, standards and articles, with the lines that refer to them | Code and documents |
| Joining in | The guide for newcomers, how decisions are made, who looks after what, and issues that are good to begin with | `CONTRIBUTING`, `GOVERNANCE`, `CODEOWNERS`, `MAINTAINERS`, labels |
| What is missing | What could not be read, one sentence each | The reader itself |

A part is left out when there is nothing to put in it. A project whose messages all say "fix" gets a short story, and that is right.

How much a change matters is judged by how much of today's code comes from it, how much it was talked about, and whether somebody wrote down why. Version bumps, merges and formatting are left out.

The same commits always give the same story. No model reads or writes any of it.

### One folder of a repository

A repository can hold many packages, and Keating also opens one folder of it. Its story is then about that folder alone. Only what changed the folder counts, in every figure, chapter and trend, and nobody is met who never touched it. A folder next to it can neither arrive nor go away. The story begins with the commit that made the folder, and goes on to the latest commit of the repository, so that a folder which was left alone is told as such.

A file that was moved in brings its past with it, under whatever name it had. A version counts when its tag names the folder, such as `queue-v1.2`, or when the folder's own changelog lists it. Of the issues and pull requests, those are told that a commit to the folder names, because nobody says which folder the others are about.

| Read from | How Keating knows what changed the folder |
| --- | --- |
| A folder on this computer | From the files that each commit changed, with renames followed across the border of the folder |
| GitHub | GitHub lists the commits by path. What the files went through before they were moved there is missing, and so is which files each commit changed |
| Tangled | From the files, where Tangled hands them over for every commit back to the first. Otherwise it lists the commits by path |
| Radicle | It cannot be known. A seed does not say which files a commit changed, and the story says that instead of guessing |

What the repository says of itself as a whole is not read then. When the folder has no word on what it is for or how to join in, "What is missing" says so.

## How a reason is known

Every reason says which of three kinds it is:

- **Stated.** Whoever made the change wrote it down.
- **Linked.** The change points at a problem that somebody wrote down, such as the issue it closes.
- **Inferred.** Nobody said. Keating says what the change itself suggests, such as "This looks like a fix: it adds three lines and removes one in two files", and marks it as its guess.

A decision record says by itself what there was to solve and what was decided, so a project that keeps such records can be asked about even when its commits say nothing more than their titles.

Keating looks for the words in this order: what was asked for in a recorded session, the pull request, the commit message, the issue it settles, a decision record, the changelog. It prefers the sentence that carries the reason ("because", "so that", "to avoid", "previously") over the one that says what was changed.

Words are quoted as they were written, cut only at the ends, with "…" where the sentence goes on, and each quote names its writer, its date and the place it is from. A sentence of Keating's own, such as "Something new in `src/flask`: 34 lines in two files", can be checked against the change.

The rules miss some reasons and take a few sentences for reasons that are none. To know how often, an AI model read 101 changes in flask, ripgrep, python-tuf, express and Keating, and noted for each which words say why, or that none do. The rules agree with it on 88.

## People

A story says what somebody does here: started it, looks after it, reviews changes, writes code or documentation, reports problems. It names the parts they changed in the last year, at most four. They are listed in the order they came.

It holds nothing else about them:

- No numbers. Nobody can see from a story how many commits somebody made, or who made more. The count of how much changed is for the whole project and its parts.
- No e-mail addresses, not even as hashes. Git gives them, and they are dropped while its output is being read.
- Nothing from a profile, no photograph, nothing from outside this repository, and no guess about who somebody is.

A name and an account become one person only on clear evidence, such as an address that GitHub gives out for that account, or a name that the account spells in one word. Otherwise they stay two. Where accounts look after a repository and no commit names them, as often on Radicle and Tangled, the page and the tutor say that each may belong to somebody who is listed under another name. Automated accounts and AI coding agents are recognised and named apart from people. Where somebody worked with an agent, the person is named first.

## Questions and units

`buildStoryQuestions` asks about reasons that are stated or linked, never about a guess: which problem led to a change, what somebody would lose without it, what was chosen and what was turned down, in which order things came, which part is moving and which has settled. The wrong answers are real problems and reasons from the same repository. Nobody is asked for names or dates.

A word that the answer shares with the title of its change would give it away, so it is replaced by `[…]`, in the wrong answers too. To see whether that is enough, three simple ways to guess were tried on 384 questions. Choosing the answer that shares most words with the question is right 14 times in 100, the shortest answer 19 times and the longest 21 times. Chance is 25.

`buildStoryUnits` makes the two units of the course. A repository with little on record gets one of them, or none. `keating codebase course` has them for a folder. For a repository on a forge it has them once its story was told, because asking for one takes many questions.

## On the command line

```text
$ keating codebase story npryce/adr-tools

The story of adr-tools
Read from 159 commits, 44 pull requests and 46 issues, February 2016 to March
2020, back to the first.

Why it exists
  “A command-line tool for working with a log of Architecture Decision Records
  (ADRs).”

How it got here
  February 2016 to April 2016: The beginnings, up to version 1.2
    71 commits in three months: four in ten of the changes touched `tests`, one
    in ten `doc`.
    - February 2016: Record architecture decisions
      The problem: “We need to record the architectural decisions made on this
      project.”
…
```

It writes two files to `.keating/outputs/codebases/<repository>/`:

- `story.md` has all of it: every turning point with the words it rests on and a link to where they stand, and questions with the answers at the end.
- `story.json` is the same as data, a `CodebaseStory`.

| Option | What it does |
| --- | --- |
| `--ref=NAME` | Tells the story up to this branch, tag or commit |
| `--out=DIR` | Writes there instead |
| `--seed=TEXT` | Another word gives other questions |
| `--with-issues` | For a folder: asks the forge that its remote names what people said about it |
| `--json` | Prints the data and writes nothing |

**A folder on this computer** is read with `git` alone, and nobody is asked for anything. That is the most complete record there is of the commits: every one of them, and every file they changed. It has no issues and pull requests, because git does not keep them.

With `--with-issues` they are asked for as well, and both make one story: the commits and their files from the folder, also those that were never pushed, and the issues, pull requests, replies and release notes from the forge. The forge learns which repository you ask about and nothing that is in your folder. On GitHub this takes up to five questions and two to find the repository, once an hour at most. `keating codebase course` uses the story afterwards without asking again.

Requests that Entire recorded are used when their records are on this computer, so look at `story.md` before you share one about a repository of your own.

**A repository on a forge** is asked for once an hour at most. On GitHub that takes up to ten of the sixty questions that it answers a visitor in an hour. If fewer are left, Keating says until when to wait.

## How much is read

| From | Commits | What people said |
| --- | --- | --- |
| A folder | All of them. Of more than 50,000, the latest 50,000 and the first 100 | Only what is in the commits. With `--with-issues`, what its forge has as well |
| GitHub | All of up to 300. Otherwise the latest 100 and the first, at most 100. What lies between is told from releases, pull requests and the changelog | The most discussed, the most wanted and the latest issues and pull requests, and the replies to two of them |
| Tangled, Radicle | See [Codebases on GitHub, Tangled and Radicle](codebase-forges.md#the-past-of-a-repository) | |

A clone that was made with `--depth` has only its latest commits, and one that was made with `--filter` lacks the older versions of its files. Keating tells what is there and does not fetch the rest. What was left out is always said under "What is missing".

## What does not work

- **Small projects have few turning points.** One with a few dozen commits gets at most eight, or up to sixteen when that many of its changes say why they were made. Where nobody wrote a reason down, there are too few for questions or a unit, and Keating does not make any up.
- **One person can appear as two,** when a file gives their name in another way than their commits do. Keating knows that Pühringer is also Puehringer, but python-tuf's "Kairo de Araujo" and "Kairo Araujo" stay two. On Radicle, "liw" stands beside "Lars Wirzenius" when no patch ties the two together.
- **Reasons in other words, and in other languages.** Keating knows the usual ways of giving a reason in English. That is why it says that it found no reason, and not that there is none.
- **Long messages that an AI agent wrote** often list many details, and a detail can be taken for the reason.
- **Comments in the code** that say why something is there are read for what the code rests on, and not for the reasons of a change.
- **Milestones** on GitHub are not read.
- **Files that Kubernetes calls `OWNERS`** are not read. `CODEOWNERS` and `MAINTAINERS` are.

## For developers

| File | What it does |
| --- | --- |
| [`story-types.ts`](../shared/codebase/story-types.ts) | The two documents: `RepositoryHistory`, what was read, and `CodebaseStory`, what it means |
| [`story/reader.ts`](../shared/codebase/story/reader.ts) | `createHistoryReader`: which reader can tell the past of a repository |
| [`story/github.ts`](../shared/codebase/story/github.ts), [`tangled.ts`](../shared/codebase/story/tangled.ts), [`radicle.ts`](../shared/codebase/story/radicle.ts) | One reader for each forge |
| [`story/git-log.ts`](../shared/codebase/story/git-log.ts) | Reads the output of `git log` while it arrives |
| [`story/build.ts`](../shared/codebase/story/build.ts) | `buildStory`: from an index, the files and a history to the story |
| [`story/folder.ts`](../shared/codebase/story/folder.ts) | `pastOfFolder`: what a history says about the one folder that an index covers |
| [`story/changes.ts`](../shared/codebase/story/changes.ts) | From commits to pieces of work, and how much of each is still in the code |
| [`story/reasons.ts`](../shared/codebase/story/reasons.ts), [`cues.ts`](../shared/codebase/story/cues.ts) | Which words are a problem, a reason or something that was turned down |
| [`story/moments.ts`](../shared/codebase/story/moments.ts), [`eras.ts`](../shared/codebase/story/eras.ts), [`threads.ts`](../shared/codebase/story/threads.ts), [`direction.ts`](../shared/codebase/story/direction.ts) | Turning points, chapters, what is worked on now, and where it is going |
| [`story/people.ts`](../shared/codebase/story/people.ts), [`accounts.ts`](../shared/codebase/story/accounts.ts), [`roles.ts`](../shared/codebase/story/roles.ts) | Who is who, which accounts are programs, and what somebody does here |
| [`story/foundations.ts`](../shared/codebase/story/foundations.ts), [`taking-part.ts`](../shared/codebase/story/taking-part.ts) | What it rests on, and how to join in |
| [`story/questions.ts`](../shared/codebase/story/questions.ts), [`units.ts`](../shared/codebase/story/units.ts) | The questions and the units of the course |
| [`story/validate.ts`](../shared/codebase/story/validate.ts) | `validateCodebaseStory` for what comes back from storage, and `isStoryOf`, whether a story belongs to an index |
| [`src/core/codebase-story.ts`](../src/core/codebase-story.ts) | Runs git, and tells the story in the terminal and on a page |

```ts
import { buildStory, buildStoryQuestions, createHistoryReader } from "../shared/codebase/index.js";

// `built` is what buildCodebaseIndex gives back.
const reader = createHistoryReader(built.index.repo)!;  // null for a folder: readFolderHistory reads that
const allowance = await reader.allowance();             // free, and null where nobody counts
if (!allowance || allowance.left >= reader.cost) {
  const story = buildStory(built.index, built.files, await reader.read());
  console.log(story.purpose[0]?.text, story.coverage.gaps);
  console.log(buildStoryQuestions(story, built.index).length);
}
```

Everything in a history was written by strangers. Control characters, e-mail addresses and anything that looks like a key are taken out while it is read, and HTML comments before anything is quoted. Every length has a limit, and a link has to be `https`. A page shows what is left as text, and a model gets it as quoted material.

### Add a reader

Write a `HistoryReader` ([`history.ts`](../shared/codebase/story/history.ts)) and return it from `createHistoryReader`. The story, the pages and the command need no change. What it promises:

1. **Commits** come newest first, with none left out between the first and the last of them. `complete` is true only when the last one is the very first commit.
2. **Files** of a commit are given only when they are known for every commit from the latest one back. One commit whose files are known would otherwise speak for all. They also decide which commits belong to a folder. A source that can list the commits to a folder itself does so and names the folder in `folder`.
3. **What it could not read** goes into `gaps`, one plain sentence each, in words that a learner can use. What fails after the first answer is left out and said. It does not lose what was read.
4. **What it costs** is in `cost`, and `allowance()` says for nothing how many questions are left. It never asks again in a loop.
5. **Addresses of people** never leave it. `plainLine`, `cleanWords` and `withoutAddresses` help with that.

### Tests

```sh
bun test test/codebase-story*.test.ts
```

They never use the network. Most use made-up people and repositories. Those of the readers answer from short recordings of public ones, without addresses and with few words of others. Property tests build stories from random histories. The same input has to give the same story, every quote has to be an exact part of what was read, every id has to lead somewhere, and no address or key may be left anywhere.
