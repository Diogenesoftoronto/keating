# Learn a codebase

Keating turns a repository into something to study: a map, a course, questions, short films, a review of any change, and the story of the people who made it. All of that is worked out from the repository itself. A model takes part only when you ask for it.

The first half of this guide says what you can do. The second half is for whoever changes how it works. Six neighbors go further into one thing each:

- [The index of a codebase](codebase-index.md): every field of it, what is made from it, and how to add a language.
- [Codebases on GitHub, Tangled and Radicle](codebase-forges.md): what each forge can do, and how to add another.
- [Why the code is this way](codebase-history.md): where the reasons behind a file, some lines or a change come from.
- [The story of a codebase](codebase-story.md): who made it, what went wrong, what they decided, and how sure each of that is.
- [Code explainers](code-explainers.md): films about code, in the app and as a video file.
- [Open papers](open-papers.md): the same idea for research papers, at `/papers/`.

## On the web

Open <https://chat.keating.help/code> and paste the address of a public repository. A link to a folder, a file, a commit, a pull request or a patch works as well, and so does `owner/name` for GitHub. The address in Keating is the forge's own address with `/code/` in front of it, for example <https://chat.keating.help/code/karpathy/micrograd>.

Under the field are the repositories you opened before, and nine that Keating has read in advance. Those open at once.

| View | What you do there |
| --- | --- |
| Overview | Read what it is, how it got here, who makes it, what is happening now, what comes next, what it rests on, and how to join in. |
| Course | Work through lessons of about ten minutes. A checkpoint at the end of each unit asks about code that no lesson used. |
| Films | Watch how the code works, a few places at a time. Ask for a film about something of your own. |
| Map | Go from the whole to one part to one file. Every arrow opens the lines it stands for. |
| Files | Read the code, with what each file defines, who uses it, and why people say it is there. |
| Practice | Answer questions that the code settles, six at a time. Each comes back when it is due, sooner when you missed it. |
| Changes | Paste a pull request, a patch or a commit, or see what is new since you last looked. |

Find in this code, or the `/` key, looks for names and answers a question with the places that settle it. Ask opens a tutor that has to cite lines for what it says about the code. Arcade plays games made from the repository.

None of this needs an account. Three things use a model, the one you chose in Settings: the tutor, a film you ask for, and the review of an answer in your own words. Without a model you compare that answer yourself.

The learner guides explain each part step by step: [Learn a codebase](https://docs.keating.help/learn-a-codebase/), [Take its course](https://docs.keating.help/codebase-course/), [People and reasons](https://docs.keating.help/codebase-story/), [Review a change](https://docs.keating.help/review-a-change/) and [Films](https://docs.keating.help/code-films/).

## In the terminal interface

Open `keating tui` in a project and press `Ctrl+G`, or type `/codebase` with a folder, `owner/name` or a link. It has the overview with the parts drawn in cells, the story, the course with its checkpoints, practice, search, and the review of a change.

It keeps to the same rules as the web app, and keeps what you did in `.keating/state/codebases/`, a file for each repository. A course goes on where you left it, and questions come back when they are due. When the code has moved on since your last visit, the overview has a row for what is new, and the steps whose lines changed are asked again. A checkpoint you pass without help shows the unit, in the terminal as on the web; the two do not know of each other's progress. A round of practice, a lesson and a checkpoint also go into your learner record, but only the answers you gave without help.

Type a question on any of its pages, and the lines on screen go to the tutor along with it. They are marked as quoted material, because strangers wrote them. The tutor can look up more in the repositories you have opened, and in no others. Asking needs a model; everything else does not.

Three things are different from the web app:

- There are no films.
- **Try it** does not run code. You find the mistake in a function by reading it, and the page shows what was changed.
- **Say it back** is compared by you, point by point, and counts as practice.

## On the command line

`<repository>` is a folder on this computer or anything the web page takes. A folder can also be private, because nothing is sent anywhere.

```bash
keating codebase index .                             # the parts, where it starts, what was left out
keating codebase tour karpathy/micrograd             # a reading order, with the code
keating codebase course karpathy/micrograd           # the course as a page to read
keating codebase quiz karpathy/micrograd --count=10  # questions, with the answers at the end
keating codebase search . "retry"                    # the places that match, best first
keating codebase diff . HEAD~1                       # what a commit, a range or a pull request changes
keating codebase story karpathy/micrograd            # who made it, why, and where it is going
keating codebase why src/cli/main.ts                 # why a file is there, in people's own words
```

| Option | For | What it does |
| --- | --- | --- |
| `--ref=<name>` | index, tour, quiz, course, story, search | Reads another branch, tag or commit |
| `--out=<folder>` | index, tour, quiz, course, story, diff | Saves the pages somewhere else |
| `--json` | all of them | Prints data and saves nothing |
| `--count=<n>` | quiz, diff | How many questions |
| `--kind=<kind>` | quiz | Only `locate`, `structure`, `trace`, `read` or `bug-hunt` questions |
| `--seed=<text>` | quiz, course, story, diff | Another choice of questions |
| `--limit=<n>` | search | How many places to show |
| `--all` | why | Every change to the place, not only the latest |

All but `search` and `why` save what they made in `.keating/outputs/codebases/`, in a folder for each repository: `index.json`, `tour.md`, `quiz.md`, `course.md`, `story.md` and `changes.md`. The quiz, the course and the story are saved as data too. None of the commands starts a model.

The course of a folder also says why the code is the way it is, who makes it and where it is going, because the folder has its history with it. A forge is asked for nothing extra, so for a repository there, run `keating codebase story` first. The next course then uses what it saved.

For a local folder Keating reads tracked files and new files, respecting the project's ignore rules. It uses a private Git directory for each reading so the project's hooks, filters and file monitor stay off. It reads only objects already on this computer. In a partial clone, fetch any missing revisions or files yourself before asking about them. `why` works only for a project on this computer.

What was read from a forge is kept in `.keating/cache/codebases/` for an hour, but `index` and `diff` always look for something newer. `GITHUB_TOKEN` raises the number of questions that GitHub answers. It is sent to GitHub only.

The page that `quiz` or `course` saves does not mark your answers and does not ask again. The web app and [the terminal interface](#in-the-terminal-interface) do both.

## How it works

```text
forge or folder ──> RepoSource ──> index ──> tour ──> course
                                     │         └────> films
                                     ├──> map, search, changes
                                     └──> questions ──> course
history ──────────> HistoryReader ──> story ──> reasons in lessons, two units of the course
```

[`shared/codebase`](../shared/codebase) holds everything that reads and works out. It is plain TypeScript, runs in a browser and in Node, and calls no model. Files come in through a `RepoSource`, the past through a `HistoryReader`. The same commit, limits and seed give the same result, byte for byte.

[`web/src/keating/codebase`](../web/src/keating/codebase) adds opening, storage, progress, the tutor and the films. [`src/core/codebase.ts`](../src/core/codebase.ts) holds the commands, and [`codebase-study.ts`](../src/core/codebase-study.ts) beside it reads a repository for the terminal interface, in a worker. Its pages are in [`src/tui/codebase`](../src/tui/codebase) and [`src/tui/host/flows/codebase-session.ts`](../src/tui/host/flows/codebase-session.ts).

### What an index holds

One index describes one repository at one commit. It is JSON, and it holds no code: names, the heads of declarations, and the first sentence of a comment.

- **Of a file:** its category and language, how many lines are code and how many comment, how many branches it has, a hash of its text, its rank and its layer. The rank says how much of the repository leans on it. The layer is 0 when it leans on nothing.
- **Of a function, a class or a type:** its lines, its signature, and how many other files use it.
- **Between files:** every import with its line, the packages from outside, the imports that lead nowhere, and which files a test covers.
- **Of the whole:** its modules, where it starts and what shows that, the main paths from there, its import cycles, its license, and what was left out, with the reason.

A module's purpose is one line, and `purposeSource` says where it is from: the manifest, a README, a doc comment, or worked out from what the module defines.

Keating finds functions, types and imports in TypeScript, JavaScript, Vue, Svelte, Astro, Python, Go, Rust, C, C++, Java, Kotlin, C#, PHP, Swift, Ruby and shell. From Markdown and reStructuredText it takes the headings. A file in another language can be opened and read, but Keating finds nothing in it to ask about. [The index of a codebase](codebase-index.md) has every field, the calls that are followed in each language, and [how to add one](codebase-index.md#add-a-language).

### What is made from it

| | How | Where |
| --- | --- | --- |
| Tour | At most 10 to 20 stops, by the size of the repository. Each is a range of real lines, and every step from one to the next is a connection that the code makes. | [`tour.ts`](../shared/codebase/tour.ts) |
| Questions | 40 to 160, by the size of the repository, and fewer where there is little code. A wrong choice is offered only when the code rules it out. For a bug hunt, one thing in a real piece of code is changed. | [`questions.ts`](../shared/codebase/questions.ts), [`mutations.ts`](../shared/codebase/mutations.ts) |
| Course | Units for finding your way, one path from start to end, up to four main parts, the tests, and making a change. A project of a file or two begins with what it does instead: its README, its code, and what comes out for what goes in. Tour stops become the reading, questions the checks. Once the history has been read, there are up to two units about it: why the project exists, and where it is going. | [`course.ts`](../shared/codebase/course.ts), [`units.ts`](../shared/codebase/story/units.ts) |
| Map | Levels of at most twelve boxes. An arrow is drawn only when lines of code prove it. | [`atlas.ts`](../shared/codebase/atlas.ts), [`atlas-layout.ts`](../shared/codebase/atlas-layout.ts) |
| Films | The whole, one for each unit and one for each update, from the tour or the change. For a film you ask for, a model picks up to eight places and writes what is said. The code on screen is always the repository's. | [`films.ts`](../web/src/keating/codebase/films.ts) |
| Story | Commits, issues, proposed changes, releases and written decisions, put in order. People are quoted, never ranked. What could not be read is named. | [`story/build.ts`](../shared/codebase/story/build.ts) |
| Changes | A pull request, a patch, a commit or an update, in the order that explains it, with questions about it | [`changes.ts`](../shared/codebase/changes.ts), [`change-questions.ts`](../shared/codebase/change-questions.ts) |
| Search | Names, comments and file text, best match first | [`search.ts`](../shared/codebase/search.ts) |

Whatever claims something about the code points at it. A citation is a path, a range of lines, a commit and a hash of the text, and `checkCitation` in [`cite.ts`](../shared/codebase/cite.ts) says whether it still holds. The tutor's citations go through the same check, and a wrong one is marked in its answer. In a conversation that goes on after an update, the citations of earlier answers open the lines as they were then, on the forge.

### What counts as shown

Lessons are practice. A checkpoint asks three to five questions that no lesson used, and you need 75 percent of them. Opening or searching the code, or asking the tutor meanwhile, makes it practice too. At least twelve hours later each unit is asked about again, and only then does the course say that it stayed. The unit about making a change is the exception: it is itself where everything before is used. The rules are in [`course-progress.ts`](../shared/codebase/course-progress.ts) and [`evidence.ts`](../shared/evidence.ts). Progress hangs on ids that stay the same when a repository is read again.

### Opening a repository

The app takes the copy on the device first, then the gallery, and asks the forge only when neither has it. A worker does the reading, so the page stays usable. Check for newer commits, under Changes, downloads only the files that changed, tells what the update did, and keeps your progress. An answer about lines that have changed comes due again.

## The gallery

`GALLERY_PICKS` in [`gallery.ts`](../shared/codebase/gallery.ts) names the nine repositories that are ready, three from each forge, with the reason each is worth reading, what it teaches, and its license. One script makes their files:

```bash
bun scripts/build-codebase-gallery.ts             # all, each at the commit it has now
bun scripts/build-codebase-gallery.ts --newest    # all, at their newest commits
bun scripts/build-codebase-gallery.ts --stories   # the same commits, with their history read again
bun scripts/build-codebase-gallery.ts koan ky     # only these two
```

It writes `index.json`, `tour.json`, `questions.json`, `course.json` and `story.json` for each repository, and the list `web/public/codebases/index.json`. No model writes any of it.

What it read stays in `.keating/cache/gallery`. So you can make every file again without asking a forge, and a run that met a forge's limit goes on where it stopped. Do that after every change to what an index, a tour, a question or a course says, and read the difference before you commit it: it shows what the change does to nine real projects. The script works through one repository after another, because many of the servers belong to volunteers.

A repository is not published when its own license file says something else than the list, when a document or a citation is not valid, or when its five files are more than 1 MB together after packing. The script then says why and ends with exit code 1. The others are published all the same.

The last unit of each course asks which files a real change touched. The script takes the change from the history it read. Radicle's says nothing about files, so for those three the browser of the learner looks for one. A project with fewer than three files of code has no such question.

To add a repository, read its license file, add a row to `GALLERY_PICKS`, and run the script with its name. `reason` is one sentence on why it is worth reading. `teaches` is two to four ideas that a learner would look for, and each has to be true of the code at that commit. Open it in the app before you commit.

## Limits

- At most 1,500 files, 300 KB of one file and 30 MB of text. Of the longer files up to eight are read, each up to 1 MB, when they are the project's own code. In a larger repository Keating begins with the README, the manifests and the files at the front, and goes on with what those import. The page says what is missing. A link to one folder opens only that folder.
- An index stays under 1.5 MB. The least important symbols are dropped to keep it there.
- Generated, vendored and binary files, lock files, pictures, links and submodules are never read.
- Keating reads code and does not run it. A call that is decided while the program runs, through a registry or a name in a string, is missing from the map.
- GitHub answers 60 questions an hour from one network. Opening a repository takes a few, its whole history about ten, and the note beside a file two or three. The history of a repository is read by itself only while enough are left.
- A repository with very little code gets a tour and a short course. Where not even three fair questions can be asked, such as for one line of code, there is no course.
- What comes out for what goes in is asked from the tests of a project, because there somebody wrote the answer down. Only a test that shows everything it depends on is used, so many are passed over.

## Privacy

The browser asks the forge itself, so the forge sees the request and Keating's server does not. There is no account to make and no token to paste. A link that points at an IP address, at `localhost` or at a private network is refused.

The twelve repositories you opened last are kept in the browser, in the IndexedDB database `keating-codebases`, with their text. Your answers and the films you asked for stay longer, and come back with the repository. When the browser refuses to keep one of these, the page says so. Keating uploads none of this. Usage analytics are a separate matter: they record which pages you open, and you can turn them off in Settings, under What leaves this device.

When you ask the tutor, your question and the code it looks up go to the model you chose. Text from a repository reaches the model marked as quoted material, because strangers wrote it and it may contain instructions.

People appear in a story through their public work, under the name they use on the forge. Email addresses are never shown.

## Tests

```bash
bun test test/codebase-index.test.ts test/codebase-questions.test.ts test/codebase-course.test.ts
bun test test/codebase-gallery.test.ts test/codebase-gallery-build.test.ts
bun test test/tui-codebase-blocks.test.ts test/tui-host-flows-codebase.test.ts
cd web && bun test src/test/codebase-course-progress.test.ts
```

They need no network. Each forge answers from `test/fixtures/codebase`, where a few real answers were recorded once.
