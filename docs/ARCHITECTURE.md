# Architecture

Keating is a tutor whose teaching you can inspect, test and change. This page says which parts it has, which of them ask a model, and what may cross from one part to the next.

Single parts have their own documents:

- What Keating remembers, how that reaches the tutor, and how a teaching change has to earn its place: [memory and evolution](memory-and-evolution.md)
- Repositories: [learn a codebase](codebase-learning.md), [its index](codebase-index.md), [the three forges](codebase-forges.md), [the reasons behind the code](codebase-history.md), [films about code](code-explainers.md)
- Papers: [open papers](open-papers.md)
- What Keating draws: [visual architecture](VISUAL-ARCHITECTURE.md)
- The browser's databases: [web storage](web-storage-architecture.md)
- One lesson on every screen: [OpenUI and the terminal](openui-opentui-architecture.md)
- Accounts and remote runners: [Flue, mobile and accounts](architecture/flue-mobile-account.md)

The [developer handbook](https://dev.keating.help) covers the same ground page by page, with the files and the tests for each part.

## The parts

```mermaid
flowchart TD
  subgraph common["Rules every client needs"]
    shared["shared/"]
    packages["packages/learner-contracts<br/>packages/runtime-config"]
  end
  subgraph terminal["Terminal"]
    core["src/core, src/cli"]
    pi["src/runtime, src/pi<br/>Keating inside Pi"]
    tui["src/tui"]
  end
  subgraph browser["Browser"]
    web["web/src"]
    flue["spikes/flue-host"]
    server["web/server"]
  end
  mobile["mobile/"]
  desktop["desktop/"]
  common --> core
  common --> web
  common --> mobile
  core --> pi
  pi <-->|RPC| tui
  web --> flue
  web <-->|HTTP| server
```

| Part | What it does | Does it ask a model? |
| --- | --- | --- |
| `shared/` | Teaching rules, reading repositories and papers, films about code, teaching experiments, conversation sync | No. An experiment is handed its tutor and its judge |
| `packages/learner-contracts` | What a question, a card, a diagram and a grade are | No. A judge is handed in |
| `packages/runtime-config` | Models, service addresses and spending limits of every client | No |
| `src/core`, `src/cli` | Plans, maps, quizzes, saved files, the learner's record, the `keating` command | Some commands do, see below |
| `src/runtime`, `src/pi` | Start Pi and give it Keating's commands, tools and prompts | Yes, the tutor |
| `src/tui` | Keating's own terminal interface. Pi runs in the background | Through Pi |
| `web/src` | The web app: pages, chat, tools, records | Yes |
| `spikes/flue-host` | Runs every typed chat of the web app inside the page. It is shipped code, in spite of its folder | Yes |
| `web/server` | Server routes: courses, rooms, sign-in, and proxies for services that refuse a web page | It passes requests on |
| `mobile/` | The phone app, in React Native, with a database of its own | Yes |
| `desktop/` | The Electron app, with a local workspace, an encrypted vault for keys and an offline edition. Two new apps are being built in `desktop/rust` and `desktop/blood` | Yes |

`shared/` and `src/` never import from `web/`. A rule that more than one client needs belongs in `shared/` or `packages/`, so that there is no second copy to keep in step. The phone app imports one file of the web app, the portable core in `web/src/keating/core.ts`.

What a tool means is part of the shared contracts. Each client decides which tools it may run: `src/runtime/tool-policy.ts` for the two terminal hosts, `web/src/keating/browser-tools.ts` for the browser.

## With and without a model

Keating does what it can with plain code, so that the same input gives the same result and a test can check it.

Worked out without a model:

- lesson plans and maps
- everything read from a repository: its index, map, tour, questions, course and history
- everything read from a paper: its layout, sections, references, and the questions about how it is built
- the grade of a question that has a key, the time of the next review, and which topics are due
- what `bench` reports, what `evolve` proposes, and whether a teaching experiment passed its gates

Written by a model:

- the tutor's replies, in every client
- the scene that `animate` saves, and the questions, answers and verdicts that `verify` saves
- what `prompt-eval` and `prompt-evolve` say about a prompt. Without a model they count keywords, and the report says so
- the runs of `teaching-bench` and `auto-improve`, and the skills that `auto-improve` proposes
- the reviews, grades and memory decisions of the judge, a second model with a setting of its own
- the plan and the texts of a course toward a goal of the learner's own, and the words of a film they ask the tutor for
- the cards of the open index of papers, written in advance

`verify` lists the claims of a topic and what the model itself says about them. It reads no outside source, so its result is a list for a person to check. A scene from `animate` loads its animation library from the network. When no model answers, a fixed scene is saved instead.

## Repositories

`shared/codebase` turns a repository into a lesson: an index, a map, a tour, questions, a course and the story of the project. The files come through a `RepoSource`. There is one for each forge (GitHub, Tangled, Radicle) and one for a folder on disk. The past comes through a `HistoryReader` and a `WhyReader`.

- The same commit gives the same result. A question without lines of code to prove its key is dropped.
- What people wrote is quoted with its source. A reason that Keating works out by itself is shown as a guess.
- A model writes the tutor's replies, the words of a film that was asked for, and the review of an answer in the learner's own words. The code in all of them comes from the repository.

The web app reads forges from the learner's browser and keeps the last twelve repositories on the device (`web/src/keating/codebase`). `scripts/build-codebase-gallery.ts` prepares a few public repositories with the same code, in `web/public/codebases`, so that they open at once. The command line offers the same through `keating codebase` (`src/core/codebase.ts`). See [Learn a codebase](codebase-learning.md) and [how a repository becomes a lesson](https://dev.keating.help/how-a-repository-becomes-a-lesson/).

## Papers

`shared/papers` turns a paper into a lesson: its sections, figures and references, questions, and a record of what the learner did with it. It gets the text of a PDF and where each letter stands, and works out the rest. It fetches nothing itself.

- The same file gives the same result. For a paper nobody prepared, the questions come from how it is built, and the page says what they can and cannot show.
- A paper of the open index has a card with questions that quote it. An AI model wrote the first cards, and at the end of 2026 no person had gone through them. A script finds each quote again in the paper before it accepts a card.
- While somebody reads, a model writes the tutor's replies and the questions it makes on the way. Such a question is refused unless it quotes a passage that is really on the page it names.

The web app asks each paper's own source from the learner's browser and keeps the last twelve files on the device (`web/src/keating/papers`). Three archives answer no web page, and their files come through one server route with a fixed list of hosts. `scripts/build-paper-index.ts` builds the open index with the same code, in `web/public/papers`. See [how a paper becomes a lesson](https://dev.keating.help/how-a-paper-becomes-a-lesson/).

In both, seeing something is not knowing it. Reading is recorded as reading. An answer given with the code, the paper or the tutor in view is recorded as helped. For courses, `shared/evidence.ts` keeps five things apart: read, answered with help, answered alone, recalled later, and applied to a new case.

## Where the web app runs commands

A chat can ask for a command to be run or a file to be changed. `/api/agent-runtime/config` tells the page where that may happen, and `web/src/keating/agent-runtime.ts` applies it. The teaching tools never name a provider.

| Start the server with | Commands run |
| --- | --- |
| `keating web` or `--browser-only-agent` | in NodePod, a small Node environment inside the tab. It starts with a chat, but not with a chat about a repository or a paper, where the tutor only reads |
| `--host --allow-local-exec` | on the serving machine, inside the folder given with `--root` and only for a browser on that machine. This is not a sandbox |
| `--remote` | at an execution service that you configure |
| `--cloud` | nowhere yet. The flag is reserved for a hosted sandbox, and today it behaves like `--browser-only-agent` |

Work that the chosen mode cannot do is refused with an error.

`packages/browser-agent-runtime` is an experiment that only `spikes/flue-keating` uses. The web app does not import it.

## Commands in a session

Keating adds these to a Pi session. The files in `pi/prompts` add the teaching workflows `/learn`, `/diagnose`, `/quiz` and `/bridge`.

| Command | What it does |
| --- | --- |
| `/plan <topic>` | writes a lesson plan |
| `/map <topic>` | writes a concept map as Mermaid source |
| `/animate <topic>` | asks the model for an animated scene |
| `/verify <topic>` | lists the claims of a topic to check |
| `/feedback <up\|down\|confused> [topic]` | records how a reply was, with `--comment=…` if you like |
| `/learner-state`, `/timeline`, `/due` | show the learner's record, what was covered, and what is due |
| `/outputs`, `/trace [text]` | show saved work. `/trace` lists all of it, newest first, or what has the text in its name |
| `/bench [topic]` | describes the saved answers, ratings and remarks, and names what was not measured |
| `/evolve [topic]` | writes untested proposals for the teaching policy |
| `/prompt-eval`, `/prompt-evolve [prompt]` | rate a prompt, or write revisions beside it |
| `/improve` | writes a task for a coding agent about a weak spot that was measured. `/improve history`, `accept <id>` and `reject <id>` follow it up |
| `/auto-improve` | runs a [teaching experiment](teaching-evolution.md) |
| `/policy` | shows the active teaching policy |
| `/setup`, `/packages`, `/speech`, `/version` | configure the session, or say what it runs |

Of all of these only `/auto-improve` can change how Keating teaches, and only from the next session on, after two independent gates.

## Where synthetic learners are used

How good a lesson is depends on people. Synthetic learners do two smaller jobs:

- Teaching experiments run the tutor on fixed synthetic conversations and compare two versions of its instructions, with a model as judge.
- A simulated learner made of formulas gives tests and research code fast scores that repeat. No command uses it to accept a policy.

Neither says that people learn more.

## Where the ideas come from

- **Feynman**: work that leaves files behind, a shell with slash commands, and prompts, skills and extensions in one package.
- **Pi Mono**: a small core that is extended instead of forked.
- **Chrysalis Forge**: changes that pass an evaluation before they count, and an archive of the ones that did not.
- **HyperAgent**: planning, doing and checking as separate steps.
- **Meta-Harness**: improve everything around the model, not only the system prompt.
- **Prompt learning and PROSPER**: revise a prompt from feedback in words, score it on several aims, and prefer the version that is balanced across them.
