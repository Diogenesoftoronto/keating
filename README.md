# Keating

> "O me! O life! of the questions of these recurring,
> Of the endless trains of the faithless, of cities fill’d with the foolish,
> Of myself for ever reproaching myself, (for who more foolish than I, and who more faithless?)
> Of eyes that vainly crave the light, of the objects mean, of the struggle ever renew’d,
> Of the poor results of all, of the plodding and sordid crowds I see around me,
> Of the empty and useless years of the rest, with the rest me intertwined,
> The question, O me! so sad, recurring—What good amid these, O me, O life?
>
> Answer.
> That you are here—that life exists and identity,
> That the powerful play goes on, and you may contribute a verse."
> -- Walt Whitman, *Leaves of Grass*

Keating exists because as AI grows more capable, the risk is not just that it replaces our tasks, but that it replaces our *voice*. We must not let technology become a surrogate for thought.

**The goal of Keating is cognitive empowerment.** It is a Pi-powered hyperteacher scaffold designed to ensure that humans remain the authors of their own understanding. It uses the most advanced models not to provide answers, but to force the rigorous reconstruction of ideas within the learner's own identity.

We use technology to ensure the "powerful play" goes on, and that every learner is equipped to contribute their own verse.

[![Watch the Keating 4.0 launch film (70 seconds)](https://keating.help/tapes/posters/keating-4-launch.jpg)](https://keating.help/tapes/keating-4-launch.mp4)

Four short films show it at work: [keating.help](https://keating.help/#watch-it-work).

**On this page:** [What it is](#what-it-is) · [What you can do with it](#what-you-can-do-with-it) · [Start](#start) · [Where your work is kept](#where-your-work-is-kept) · [How it is built](#how-it-is-built) · [Work on Keating](#work-on-keating) · [Documentation](#documentation)

## What it is

Keating is a tutor that asks before it tells. You bring a question, a codebase or a paper. It finds out what you know already, has you say things in your own words, and asks again on another day.

It runs in a browser, in a terminal, and as an app for computers and phones. You choose the model that teaches: a hosted one, one from a company you have a key for, or one on your own device.

It keeps apart what you have seen, what you answered with help, and what you still knew later. A score says how one answer went. No result in this repository shows that people learn more with Keating. That has not been measured.

## What you can do with it

### Ask about something

Open [chat.keating.help](https://chat.keating.help/) and write what you want to understand. Keating starts from what you know, takes one step at a time, and lets you do the thinking. On the way it can make a plan, a map, a quiz, flashcards or an animation. What you practiced comes back when it is due.

### Learn a codebase

Open [chat.keating.help/code](https://chat.keating.help/code) and paste the address of a public repository on GitHub, Tangled or Radicle. You get a map of its parts, a course whose questions the code itself settles, short films, and a walk through any pull request. Beside a file you can read why it is there, in the words of the people who wrote it. You need no account and no model for that.

Nine repositories are ready to open. A good first one is [micrograd](https://chat.keating.help/code/karpathy/micrograd), a small neural network in about two hundred lines of Python. In the terminal it also works for a folder of yours:

```bash
keating codebase tour karpathy/micrograd    # or a folder: keating codebase tour .
keating codebase quiz karpathy/micrograd
```

[Learn a codebase](docs/codebase-learning.md) has the rest.

### Read a paper

Open [chat.keating.help/papers](https://chat.keating.help/papers/) and paste a link, a DOI or an arXiv number, or choose a PDF. Keating sets the text with its sections, sources and figures at hand. You guess what the authors found, read, and answer questions that the paper's own words settle. You need no account and no model for that.

Twenty-nine papers that anyone may share are ready, grouped by the question they help to answer. A good first one is [a new test of the forgetting curve](https://chat.keating.help/papers/doi/10.1371/journal.pone.0120644). Any other paper opens at an address like this:

```text
https://chat.keating.help/papers/arxiv/2201.11903
```

[Open papers](docs/open-papers.md) says how the list is made, and how to add to it.

### And around those

- **Courses.** Ask for a course toward a goal of your own, from your own sources if you like, at [chat.keating.help/learn](https://chat.keating.help/learn). Or teach one, with lessons, assignments and [study rooms](docs/study-rooms.md).
- **Practice.** Quizzes and flashcards, and four games made from your own lesson: Trace, Misprint, Bookmoth and Recess.
- **Review.** Go back over a session, mark what helped, and test yourself on any line of it.
- **Films about code.** `keating explain` turns a list of places in some code into a narrated page or a video. See [code explainers](docs/code-explainers.md).

The guides are at [docs.keating.help](https://docs.keating.help).

## Start

### In the browser

Open [chat.keating.help](https://chat.keating.help/). There is nothing to install. To talk with the tutor you need a model: one that Keating hosts, with a Not Organic account; one from a company you have a key for; or one that runs in the browser itself, after a large download. A key stays in your browser. [Start your first lesson](https://docs.keating.help/start-here/) goes through it.

### In the terminal

You need Node.js 22.19 or newer. On macOS and Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/Diogenesoftoronto/keating/main/scripts/install/install.sh | bash
```

Or install the package. `keating tui` then also needs [Bun](https://bun.sh).

```bash
bun add -g keating      # or: npm install -g keating, pnpm add -g keating
```

Make a folder for your lessons and start Keating there. It keeps your sessions, settings and keys in that folder.

```bash
mkdir -p ~/study && cd ~/study
keating tui       # the full-screen app
keating shell     # the tutor in a plain shell
keating help      # every command
```

Without a model connected, the app offers to connect one first. `keating login` signs you in to the hosted models. For a key of your own, type `/login` in the app. The [tutorial](docs/TUTORIAL.md) is a first hour with it. [Configuration](docs/configuration.md) has the settings, keys and environment variables.

### As an app

[keating.help/download](https://keating.help/download) lists what has been published for your computer or phone. You can also build the [phone app](mobile/README.md) from this repository.

### On a server of your own

```bash
cd my-project
NITRO_HOST=127.0.0.1 keating web      # then open http://localhost:3000
```

This serves the web app together with the files of the project you are in. **It has no password.** With `NITRO_HOST=127.0.0.1` only this computer can reach it. Without that, everybody on your network can open it and read the files of the project.

`keating web` needs Keating from npm, pnpm or Bun, or a checkout that you have built. [Operations](docs/operations.md#serving-the-web-agent) says who can reach what, and how to let the tutor run code on the server or in a sandbox.

## Where your work is kept

- **In the browser:** in that browser. If you sign in to Not Organic, your chats are also copied to that account, encrypted. [Keep control of your learning data](https://docs.keating.help/privacy-and-data/) says what else can leave it, and how to take a copy.
- **In the terminal:** in the folder `.keating/` where you started. It holds your conversations and your sign-in, so do not commit it.
- **What a model sees:** whatever you send to a hosted model goes to the company that runs it.

## How it is built

A model leads the conversation. Whatever can be worked out without one is worked out by plain code: the schedule of your reviews, the marking of questions with a fixed answer, and what Keating says about a repository before you ask the tutor. So those parts can be tested, and give the same result twice.

| Folder | What is in it |
| --- | --- |
| `web/` | The web app |
| `src/` | The command line, the terminal app and what Keating adds to [Pi](https://github.com/earendil-works/pi) |
| `mobile/`, `desktop/` | The apps for phones and computers |
| `shared/` | What several of them need: teaching rules, evidence, repositories, papers |
| `packages/` | Contracts and runtimes that they share |
| `pi/` | The tutor's prompts and its skill |
| `scripts/`, `docs/` | Tools, sites and documents |

Keating can also propose changes to its own teaching. A proposal is tried on new lessons and has to pass two separate tests before it is used, and then only in the next session. See [memory and evolution](docs/memory-and-evolution.md).

[Architecture](docs/ARCHITECTURE.md) goes through the parts, and names the projects whose ideas are in here.

## Work on Keating

The tools come from [devenv](https://devenv.sh):

```bash
devenv shell
devenv tasks run keating:install
devenv tasks run keating:web          # the web app, on port 3000
devenv tasks run keating:test
```

With [Bun](https://bun.sh) alone:

```bash
bun install
bun install --cwd web
bun run build
node ./bin/keating.js shell
```

`devenv up` starts every surface at once, and also deploys your checkout to the public staging site. Read [Development](docs/DEVELOPMENT.md) before you use it. [Testing](docs/TESTING.md) says which tests to run and why, and the [developer handbook](https://dev.keating.help) shows how to add a forge, a language, a game or a sound. Rules for contributors, people and agents alike, are in [AGENTS.md](AGENTS.md).

## Documentation

| For | Where |
| --- | --- |
| Learners | [docs.keating.help](https://docs.keating.help) |
| Developers | [dev.keating.help](https://dev.keating.help), and the [index of docs/](docs/README.md) |
| Every command and file | [Agent reference](docs/agent-reference.md) |
| What changed | [Changelog](CHANGELOG.md), and [blog.keating.help](https://blog.keating.help) |

Keating is free software under the [Mozilla Public License 2.0](LICENSE).
