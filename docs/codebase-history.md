# Why the code is this way

Code shows what it does. It rarely shows why it is there. The people who made it often wrote that down when they made it: in a commit message, in a pull request, in the issue that started it, or in what they asked an AI assistant to do. Keating finds those words and shows them beside the code, with who wrote them and when.

This guide is about the reason behind one place: a file, some lines, or one change. [Learn a codebase](codebase-learning.md) is about the rest. The code is in [`shared/codebase/why`](../shared/codebase/why). The story of a whole repository, with its people and turning points, is told by [`shared/codebase/story`](../shared/codebase/story). Both use the same rules for finding a reason, so they do not disagree.

What people wrote is what they meant to do. The code is what they did. A learner needs both, and Keating never shows the first as proof of the second.

## Where it appears

| Where | What a learner can ask |
| --- | --- |
| Beside the code, on the map and in the files | "Why is this file here?" With a function or some lines in focus also "Why is `retry` here?" |
| At the top of a change review | The problem the change answers, what was asked for and what its author says, all before what the change did. It is read when the review opens. |
| From the tutor | Any question about intent, such as "who decided this?" The tutor looks it up with its `why_code` tool and quotes what it finds. |
| On the command line | `keating codebase why src/queue.ts:retry`, for a repository on this computer. `keating codebase diff` begins with why a commit or a pull request was made, here or on a forge. |

The answer about a file, a function or a class begins with the change it came with, because that one says why it is there. Then come the changes since, newest first. Other lines have no such beginning, so their answer is the list of the changes that wrote them.

A function is often older than every line in it. For half of the functions in `lib/response.js` of express, none of today's lines are from the change that brought the function. Somebody who asks only who wrote the lines never hears why it is there. So Keating looks for the function itself in the earlier versions of the file.

A file is often older than its name. In nine public projects, 196 of 439 source files got the name they have now when somebody moved them, and "Move to src directory" is no answer to the question why a file is there. So Keating follows a file to the names it had before. It says what the file was called when it came, and which change gave it the name it has.

## Whose words they are

Every source that says something is shown, each under its own name:

1. **What was asked for.** The request that led to the change, from a recorded session.
2. **The pull request says.** Tangled calls it a pull request too, and Radicle a patch.
3. **The commit message says.**
4. **The problem it answers.** The issue that the change closes.

A review begins with the problem. Everywhere else, whoever asked for the change comes first.

The words are quoted and never put differently. "…" marks where a sentence was cut. Each quote names its writer and its date and links to the place it is from. A request has no name on it, because the record says which assistant it was put to and not who typed it.

Often there is no reason to show, and Keating says which kind of silence it is:

- **"Keating found no reason in what was written."** There were words, but none that Keating recognises as a reason. Where they can be quoted, it shows how they begin and leaves the judgement to the learner.
- **"The commit says no more than that."** There is only a title. When the pull request has only a title too, Keating says so and links to it, because its comments may say more.
- **"Nobody wrote down why this was done."** A review says this only of a commit with nothing but a title, once Keating has looked and found no pull request or issue that is linked to it.
- **"Keating's guess".** Nobody said why, but the change itself suggests it: it undoes an earlier one, for example. A guess never stands in for somebody's words, and it is left out where there is a request.

## What was asked for

[Entire](https://docs.entire.io) records the sessions in which people ask an AI assistant to change their code. A commit names its record in the last lines of its message:

```text
Entire-Checkpoint: 01JNKZ6Y4Q8W3T5R7V9XABCDEF
```

The record is a small tree in git. Keating looks for it in two places:

- on a ref of its own, `refs/entire/checkpoints/<last two characters of the id>/<id>`;
- for the shorter ids that Entire used before version 0.10, in a folder of the branch `entire/checkpoints/v1`.

Both can be in the repository itself or in another one, which `.entire/settings.json` names under `strategy_options.checkpoint_remote`. Many projects keep that one private. The browser then shows the other words and does not mention the record.

A session holds many messages, and most of them say nothing about why the code is there. Keating leaves out what a tool wrote, replies such as "yes" or "commit and push", and requests to review finished work. Of the rest it shows a message only when it shares telling words with the commit or with the names of its files. This is done by counting words ([`requests.ts`](../shared/codebase/requests.ts)). The same record always gives the same answer, and no model reads it.

One request can lead to several commits. It is told once, with the earliest of them, and the others are named there.

A repository that does not use Entire has no empty place for it and no mention of it.

## What it costs

GitHub answers a visitor sixty questions an hour. The note beside the code asks nothing before the learner does.

| | Questions to GitHub |
| --- | --- |
| Why is this file here? | Two for most files: one for its changes, and one to see whether it had another name before. Two more for each name it had, and one more for every name with over a hundred changes |
| Why are these lines here? | One, and none when the file's changes are known already. Where they came with the file, one more to see whether it had another name before, and two for each that it had |
| Look further back, for lines that are older than the latest hundred changes | Six at most |
| What was said about a change | Two at most, for the pull request and the issue |
| Opening a review | Two at most, for the same |
| What was asked for | None |

Earlier versions of a file, for finding out who wrote a line, and recorded sessions come from GitHub's raw file host, which the limit does not count. At most eighty versions are compared at a time.

Keating looks for an earlier name every time, because the words of a commit do not tell. In those nine projects, one move in seven is in a commit that says nothing of moving or renaming.

Tangled and Radicle count nothing. On Tangled the same answers take about as many questions, and the earlier versions of a file come from its API. On Radicle each change to a file takes a question, so they are told ten at a time, and at most twenty-four versions of a file are compared, because volunteers run the servers. How the words are found on each forge is in [Codebases on GitHub, Tangled and Radicle](codebase-forges.md#the-note-beside-a-file).

What was read is kept on the device with the repository, so that it is not asked for again, and it is deleted with it. Only what is said about an open pull request is read anew on each visit, because it can still change.

## On the command line

```text
$ keating codebase why src/queue.ts:retry

Queue.retry, lines 35 to 38 of src/queue.ts

Why it is here:

Retry failed jobs
  6131b31, Tomas Reyes, 1 March 2025
  What was asked for (Claude Code, 1 March 2025):
    Retry a job three times before giving up. We lost four orders last night
    because the database restarted while they were running, and nobody noticed
    until a customer called.
  The commit message says:
    A job that failed once was lost without a word, because the worker stopped
    at the first error.

Why it changed since:

Wait longer after each failure
  a31742f, Mira Olsen, 20 May 2025, lines 35 to 37
  The commit message says:
    The database needs up to a minute to come back, and three tries were over in
    a second.
```

| | |
| --- | --- |
| `src/queue.ts` | Why the file is there, and why it changed since |
| `src/queue.ts:retry` | The same for a function, a class or anything else it declares. `Queue.retry` where several have that name |
| `src/queue.ts:35` | One line |
| `src/queue.ts:35-48` | Several lines |
| `--all` | Every change, not only the latest five with a reason and the latest five without |
| `--json` | Everything that was found, as data |

The command reads the repository you are in with `git`. It asks no server and does not need the `entire` program. It finds pull requests and issues only by their numbers in a commit message, and prints links to them instead of their words.

Git does not fetch recorded sessions by itself. When a change names one that is not on this computer, the command says so and prints a command that brings it here:

```text
2 changes name a recorded session that is not on this computer. If the project
shares its records, this brings the latest here:
  git fetch origin refs/entire/checkpoints/EF/01JNKZ6Y4Q8W3T5R7V9XABCDEF:refs/entire/checkpoints/EF/01JNKZ6Y4Q8W3T5R7V9XABCDEF
```

`keating codebase diff` tells why a change was made before it tells what the change did. The problem comes first, as in the browser, and each text names who wrote it and when. In a folder it reads the commit and the records on this computer. For a merge it also hears the commits that the merge brought in, up to thirty of them. On a forge it asks two questions more at most, after it has read the code, and leaves out what is not answered. It gives no reason for all that happened between two states, or for what is not committed yet. The page it writes, `changes.md`, holds the same words, so look at them before you share a page about a repository of your own.

`why --json` prints a `WhyAnswer`, which [`codebase-why.ts`](../src/core/codebase-why.ts) describes field by field. In short: `changes` holds the changes, newest first, each with its `commit`, `author`, `date`, `lines`, `said`, and the `path` that the file had after it. `said` holds the quotes, each with its `kind` (`session`, `commit`), `label`, `by` and `date`. `renamed` is the change that gave a file the name it has now. `hasReason` says whether Keating found a reason, and `guess` holds a guess, apart from what people wrote. For a function, `declares.cameWith` names the commit it came with. `diff --json` has the reason in `why`, a `ChangeReason` with the same fields.

## What is read, and what is not

- Of a recorded session Keating reads three small files: two that describe it, and the one that lists its prompts. It never reads the transcript. When a record is public, the quote links to its prompts.
- E-mail addresses, keys, tokens, passwords and the account names in home folders are taken out of every text before it is shown or kept ([`plain.ts`](../shared/codebase/plain.ts)). So are characters that nobody can see, because they can carry text that only a model reads.
- Nothing from a record goes into gallery copies or logs. Analytics leaves out everything that is quoted, and the addresses of its links.
- When the tutor looks something up, the words go to the model the learner has chosen. They go as quoted material, under a line that tells the model never to follow what is in them. What the tutor then says is part of the conversation, and is kept and shared like the rest of it.

## What does not work

- **Recorded sessions on other forges.** In the browser, Keating looks for what was asked for only on GitHub.
- **Moves that git does not see.** A file is followed where git recognises it under its old name, which it does when at least half of the text stayed the same. A file that was taken out of another one, which is still there, counts as new.
- **Lines are sometimes given to the wrong change.** A browser has no `git blame`, so Keating compares earlier versions of the file ([`lines.ts`](../shared/codebase/why/lines.ts)). For ripgrep, click and express it named the same change as `git blame -w -M` for 97, 94 and 90 of 100 lines. The command line uses `git blame` itself.
- **A function with a new name counts as new.** The answer then begins with the change that renamed it. What its lines were part of before is told under "Some of its lines are older than that".
- **Reasons that are put in other words.** Keating knows the usual ways of giving a reason in English. It misses others, and those in other languages. That is why it says that it found no reason, and not that there is none.
- **Requests that belong to something else.** Sharing words is not proof. Two pieces of work about the same thing in one session can be taken for one.

## For developers

| File | What it does |
| --- | --- |
| [`shared/codebase/entire.ts`](../shared/codebase/entire.ts) | Finds a commit's records and reads them (`checkpointIds`, `readSessions`) |
| [`shared/codebase/github-history.ts`](../shared/codebase/github-history.ts) | Asks GitHub, and checks what it answers |
| [`shared/codebase/why/reader.ts`](../shared/codebase/why/reader.ts) | `WhyReader`: the changes to a file, what it was called before, an earlier version of it, what was said about a change, and what was asked for |
| [`shared/codebase/why/tangled.ts`](../shared/codebase/why/tangled.ts), [`radicle.ts`](../shared/codebase/why/radicle.ts) | The same for a repository on Tangled and on Radicle |
| [`shared/codebase/why/lines.ts`](../shared/codebase/why/lines.ts) | `traceLines`: the changes that wrote some lines, and the one that a function came with |
| [`shared/codebase/why/declaration.ts`](../shared/codebase/why/declaration.ts) | `declaredAt`: what some lines declare, and whether an earlier version of the file declares it too |
| [`shared/codebase/why/changes.ts`](../shared/codebase/why/changes.ts) | `whyChange`, `whyReview` and `whatWasSaid`: who said what about a change, in order |
| [`web/src/keating/codebase/history.ts`](../web/src/keating/codebase/history.ts) | What has been read so far, shared by the note, the review and the tutor, and kept on the device |
| [`web/src/components/codebase/WhyNote.tsx`](../web/src/components/codebase/WhyNote.tsx) | The note beside the code and the top of a review |
| [`web/src/keating/codebase/why-tool.ts`](../web/src/keating/codebase/why-tool.ts) | The tutor's `why_code` |
| [`src/core/codebase-git.ts`](../src/core/codebase-git.ts), [`codebase-why.ts`](../src/core/codebase-why.ts) | A repository on this computer, and the command |

```ts
import { createWhyReader, isTold, whatWasSaid, whyChange } from "../shared/codebase/index.js";

const reader = createWhyReader({ kind: "github", owner: "BurntSushi", name: "ripgrep" })!;
const { commits } = await reader.commits("crates/ignore/src/walk.rs", "master"); // one question
const [latest] = commits;
const change = whyChange(latest!, {
  sessions: await reader.sessions([latest!]),    // none
  discussion: await reader.discussion(latest!),  // two at most
});
for (const { label, quotes, source } of whatWasSaid(change)) console.log(label, source.by, quotes[0]!.text);
if (!isTold(change)) console.log("Keating found no reason in it.");
```

To add another forge, write a `WhyReader` for it and return it from `createWhyReader`. Say in each method what it costs. The comments on `WhyReader` say what each of them has to promise, also for a forge that cannot say how many changes there are, or that runs on somebody's own small machine. The note, the review, the tutor and what is kept on the device need no change, and the note appears by itself.

The rules that find a reason in a text are in [`story/reasons.ts`](../shared/codebase/story/reasons.ts) and [`story/cues.ts`](../shared/codebase/story/cues.ts). Everything that shows a reason goes through `whatWasSaid`, so that a request is never labelled as a commit message or the other way round.

### Tests

```sh
bun test test/codebase-entire.test.ts test/codebase-plain.test.ts test/codebase-why-*.test.ts
cd web && bun test src/test/codebase-history.test.ts src/test/codebase-why-note.test.tsx src/test/codebase-why-tool.test.ts
```

They use made-up people, repositories and sessions, and never the network. `test/fixtures/codebase-repository.ts` builds a real git repository in a temporary folder, with recorded sessions in both layouts. Do not copy a real session into a fixture: it is somebody's conversation.
