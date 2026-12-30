# Agent reference

Commands, files and rules in more detail than [AGENTS.md](../AGENTS.md) has room for. It is written for coding agents and for people who work on Keating. If you only use Keating, you need [Commands](#commands) and [What each trace contains](#what-each-trace-contains), and the [tutorial](TUTORIAL.md) before both. Settings, environment variables and credentials are in [configuration](configuration.md).

When this page and the code disagree, the code is right. Correct the page.

## Overview

Keating is a tutor with several faces: a command line and a terminal app, a web app, a mobile app and desktop apps. The command line runs on Node or Bun. The tutor's conversation runs in Pi, with Keating's prompts, tools and commands loaded into it. Around that stands a local engine that makes lesson plans, maps, quizzes and reports, keeps the learner's records, and works without a model wherever it can.

## Commands

`keating` alone opens the shell. `keating help` lists every command.

`--help` works after `sync`, `login`, `logout`, `web`, `profile`, `explain`, `codebase`, `openui-diagnostics`, `teaching-bench`, `auto-improve` and `learning-check`. Do not try it on the others. They take it as their input: `keating plan --help` writes a lesson plan about "--help".

`--profile=<name>` works with every command and selects a learner with a history of its own. See [learner profiles](learner-profiles.md).

### Talk to the tutor

```bash
keating shell [question]      # the shell, in the terminal you are in
keating tui [question]        # the terminal app: a full screen, with sessions, review and courses
```

`keating tui` needs Bun. The curl install brings its own. The page and its keys are described in [the terminal surface](sacred-tui.md). Whatever begins with a dash goes to Pi, for example `keating --list-models` or `keating shell --continue`.

### Make something to learn with

```bash
keating plan <topic>          # a lesson plan
keating map <topic>           # a map of the ideas, as Mermaid
keating animate <topic>       # an animation that plays in a browser
keating quiz <topic>          # questions, and the answers in a file of their own
keating verify <topic>        # a list of the facts to check before teaching
keating explain <film.json>   # a narrated film about code: [--out=DIR] [--voice[=NAME]] [--no-render]
```

`animate` and `verify` ask the configured model. An animation is written to `.keating/outputs/animations/<topic>/` as `player.html`, `scene.html`, `storyboard.md` and `manifest.json`. The manifest says why this kind of scene was chosen. For `explain`, see [code explainers](code-explainers.md).

### Learn a repository

```bash
keating codebase index <repository>                    # what is in it, and where it starts
keating codebase tour <repository>                     # a tour of how it is built, stop by stop
keating codebase quiz <repository>                     # questions that lines of its code settle
keating codebase course <repository>                   # a whole course: lessons, exercises, checkpoints
keating codebase story <repository>                    # who makes it, why it is so, and where it is going
keating codebase story . --with-issues                 # the same of a folder, with what people said about it on its forge
keating codebase search <repository> <words>           # find a file, a function or a text
keating codebase diff <repository> [<old> [<new>]]     # what a change did, and questions about it
keating codebase why <file>[:<name>|:<line>[-<line>]]  # why code of this project is there: [--all] [--json]
```

A repository is a folder, or an address on GitHub, Tangled or Radicle: `.`, `sindresorhus/ky`, `https://tangled.org/bomb.sh/args`, `rad:z6cFWeWpnZNHh9rUW8phgA3b5yGt`. No model is needed. The [tutorial](TUTORIAL.md#learn-from-a-repository) shows how to learn with these commands. [Learn a codebase](codebase-learning.md) is the full guide, the web page included. How a forge is read is in [forges](codebase-forges.md), how `why` finds its reasons is in [why the code is this way](codebase-history.md), and what `story` tells is in [the story of a codebase](codebase-story.md).

| Option | For | What it does |
| --- | --- | --- |
| `--ref=NAME` | index, tour, quiz, course, story, search | Reads this branch, tag or commit instead of the newest. |
| `--out=DIR` | index, tour, quiz, course, story, diff | Writes there instead of in `.keating/outputs/codebases/<repository>/`. |
| `--json` | all | Prints the data instead of writing files. |
| `--count=N` | quiz, diff | How many questions. `quiz` asks 20 unless told otherwise, and 200 at most. |
| `--seed=TEXT` | quiz, course, story, diff | Another word gives other questions. |
| `--kind=KIND` | quiz | Only `locate`, `structure`, `trace`, `read` or `bug-hunt`. |
| `--limit=N` | search | How many places. 10 unless told otherwise, and 100 at most. |

They write `index.json`, `tour.md`, `quiz.md` and `quiz.json`, `course.md` and `course.json`, `story.md` and `story.json`, and `changes.md`. What was read is kept in `.keating/cache/codebases/`, code included, for the last eight repositories. A forge is not asked again for an hour, except by `index`. If `GITHUB_TOKEN` is set, it is sent to GitHub.

### Look back

```bash
keating due [--readiness]     # topics that are due for review
keating timeline              # every topic, and when you last met it
keating learner-state         # what is recorded about the learner
keating feedback up|down|confused [topic] [--comment=text]
keating learning-check start <fractions|loop-bounds> [--learner <id>]
keating learning-check submit <id> <precheck|immediate|delayed|transfer> --answers '<json>' --assistance <none|assisted|unknown>
keating learning-check show <id>
keating learning-check list
keating trace [text]          # files that Keating has made, or those whose path contains the text
keating policy                # the teaching policy in use
keating export --finetune     # training data, see below
keating import --finetune <path>
```

Whoever answers a learning check says for themselves whether they had help. A check compares answers over time. It does not show what caused a change.

### Export training data

`keating export --finetune` turns your conversations and what Keating made into data for fine-tuning a model:

```bash
keating export --finetune
keating export --finetune --source=artifacts --format=chatml
keating export --finetune --source=sessions --format=alpaca --out=./session-run
```

| Option | What it does |
| --- | --- |
| `--source=all\|artifacts\|sessions` | What to take. Both unless told otherwise. |
| `--format=chatml\|alpaca\|both` | Which form to write. Both unless told otherwise. |
| `--out=DIR` | Where to write, instead of `.keating/outputs/exports/<time>/`. |
| `--no-redact` | Leaves in what looks like a secret. Without it, such text is taken out. |
| `--min-assistant-chars=N` | Leaves out shorter answers. 80 unless told otherwise. |

It writes `manifest.json`, `train.chatml.jsonl`, `train.alpaca.jsonl`, `corpus.md`, and `rewarded-turns.jsonl` with the turns you rated. Beside them it puts a script to train with, `unsloth_train.py`, its `requirements.txt`, and a `runpod/` folder that runs the script on a rented GPU. Read the data before you give it to anybody: it is made of your own words, and redaction finds only what looks like a key.

`keating import --finetune <path>` turns such data back into conversations. In the web app the same is under Usage, "Prepare a training dataset". See [sharing training datasets](training-dataset-sharing.md).

### Improve the tutor

```bash
keating bench [topic]             # what the learner's own answers and ratings say, and what was not measured
keating evolve [topic]            # twelve untested policy proposals; needs at least five answers, ratings or remarks
keating prompt-eval "<prompt>"    # scores the text of a prompt
keating prompt-evolve [name]      # proposes a better prompt; "learn" unless told otherwise
keating teaching-bench [--cases <json>]        # runs the tutor on training conversations
keating auto-improve [--cases <json>] [--force] # tries one new teaching skill, and keeps it only if two tests pass
keating improve                   # proposes a change to Keating's code for a weak spot that was measured
keating improve history
keating improve accept <id>
keating improve reject <id>       # also puts the files back that it was about
keating edit <file> [--backup-dir=DIR] # a search and replace in a source file, from stdin or from questions
keating openui-diagnostics <export.json|->|schema # how often interactive answers were used, without their content
```

`--force` skips the 30 minutes between two runs of `auto-improve`. It does not reopen a test that was used, and it does not skip one. `prompt-evolve` and `improve` work in a checkout of Keating, because they read its files. [Memory and evolution](memory-and-evolution.md) explains the loops, and [teaching evolution](teaching-evolution.md) the two tests.

### Set up, sign in and serve

```bash
keating setup [--yes]         # provider, model, thinking level, runtime; --yes writes the defaults without asking
keating doctor                # the settings and the runtime in use
keating login [--model=<id>] [--manual] [--tutor] [--judgement]
keating auth status
keating logout
keating profile [--name=…]
keating package list|add <source>|remove <source>|recommended
keating sync [login|logout|status|list|open <id>|add <file>] # encrypted conversations across devices
keating web [port]            # the web app, port 3000 unless told otherwise
keating webmcp [port] [--host=127.0.0.1] # Keating's tools for other agents over MCP, port 3928 unless told otherwise
keating version
```

[Configuration](configuration.md) covers setup, sign-in, profile and packages. [Serving the web agent](operations.md#serving-the-web-agent) covers `keating web`, and [account chat sync](chat-sync.md) covers `keating sync`.

### Slash commands

In the shell and in the terminal app, these ask the tutor to do something with you:

```text
/learn <topic>       a lesson that starts with what you know
/diagnose <topic>    what you need first, and where the gaps are
/quiz <topic>        questions to answer from memory
/bridge <topic>      the idea in another field
```

These run a command and show the result: `/plan`, `/map`, `/animate`, `/verify`, `/bench`, `/evolve`, `/prompt-eval`, `/prompt-evolve`, `/improve`, `/auto-improve`, `/feedback`, `/due`, `/timeline`, `/learner-state`, `/policy`, `/trace`, `/outputs`, `/speech`, `/setup`, `/packages` and `/version`. They take what their namesakes above take, with two exceptions: `/due` and `/auto-improve` ignore options. `/login` comes from Pi and connects a provider.

The terminal app has more of its own, such as `/review`, `/models`, `/settings`, `/new` and `/quit`. `Ctrl+P` lists them all.

## What each trace contains

Keating keeps what it measured, so that you can check it. Traces are JSON files in `.keating/outputs/traces/`. The reports beside them are for reading. `debug.persistTraces: false` in [keating.config.json](configuration.md#keatingconfigjson) turns the traces off, not the reports.

| Written by | Files | What is in them |
| --- | --- | --- |
| `keating bench` | `traces/<topic>-benchmark.json`, `benchmarks/<topic>.md` | The measurements for each topic, with "unknown" for whatever was not measured, and how many answers, ratings and remarks each score rests on. Without a topic the name is `core-suite`. |
| `keating evolve` | `traces/<topic>-evolution.json`, `evolution/<topic>.md`, `evolution/<topic>.proposals.json` | The measurements it started from, and twelve untested policy proposals. The policy in use stays as it was. Without a topic the name is `latest`. |
| `keating prompt-evolve` | `prompt-evolution/<name>.md`, `prompt-evolution/<name>.evolved.md` | The file it started from, the feedback on it, the scores of every revision for each objective, their score against each other, and whether one was accepted. |
| `keating teaching-bench`, `keating auto-improve` | `benchmarks/teaching-experiments/` | The verdict, its reasons, and what each of the two tests decided. |

All paths are under `.keating/outputs/`. To look at them:

```bash
keating doctor
keating bench derivative
keating evolve derivative
keating trace derivative
```

A trace describes what was recorded. It does not show that a change made anybody learn more.

## Prompt evolution

`keating prompt-evolve <name>` proposes a better version of a prompt in `pi/prompts/`. It never changes the prompt itself. Run it in a checkout of Keating, because that is where it looks for the prompt.

It starts from its last evolved copy, or from the source prompt when there is none. It compares up to four revisions on six objectives: `voice_divergence`, `diagnosis`, `verification`, `retrieval`, `transfer` and `structure`. A balanced revision beats one that is strong in a single objective, and a revision is accepted only when it scores higher than the prompt the run started from. It writes two files:

- `.keating/outputs/prompt-evolution/learn.md`, the report
- `.keating/outputs/prompt-evolution/learn.evolved.md`, the evolved copy

Before:

```md
Teach the learner the following topic: $@

Workflow:
1. Start with a short diagnostic question.
2. Explain the concept.
3. End with a summary.
```

After `keating prompt-evolve learn`:

```md
Teach the learner the following topic: $@

Workflow:
1. Start with a short diagnostic question.
2. Explain the concept.
3. End with a summary.

- Mark any factual claim that still needs verification instead of presenting it as settled.
- Bridge the idea into a new domain, personal example, or practical consequence before ending.
- If the learner echoes your phrasing, stop and ask them to explain the idea again in their own words.
- Add one short retrieval checkpoint that the learner must answer without relying on your wording.
- Keep one visible loop: diagnose, build intuition, state the formal core, repair a misconception, work an example, ask for retrieval, and end with reflection.
- Separate missing prerequisite, misconception, and partial intuition before choosing the next teaching move.
```

The configured model writes the revisions. Without one, Keating adds the instructions that the prompt lacks, as in this example. One scorer rates the whole run. It counts keywords, and the report says so, unless you turn on a judgement model with `KEATING_PROMPT_JUDGE=notorganic`. The next run goes on from the evolved copy, so later edits to the source prompt are ignored until you remove that copy. The report names the file it started from.

A higher score means that the prompt asks for more of the six things. Whether people learn more from it is an open question. The rules are shared with the web app, in `shared/pedagogy/prompt-proposals.ts`.

## Speech module

Off unless `speech.enabled` is `true`. The shell then has a `keating_voice` tool that returns text with voice tags, not sound. See [speech](configuration.md#speech) for the format. The web app has speech of its own, with its own settings. It speaks with the device's voice unless another provider is chosen.

`registerSpeechTool()` in `src/pi/hyper-teacher/tools/speech.ts` keeps a `WeakSet` so that the tool is registered once on each Pi instance, however many sessions start.

## Project structure

| Folder | What is in it |
| --- | --- |
| `src/core/` | The local engine: artifacts, learner records, benchmarks, evolution, repositories. |
| `src/cli/` | `main.ts` reads the command line. `setup.ts`, `profile.ts`, `web.ts`, `web-help.ts` and `openui-diagnostics.ts` belong to single commands. |
| `src/runtime/` | Finds Pi, chooses the credential and starts the shell. |
| `src/pi/` | What Keating adds to Pi. `hyper-teacher/index.ts` registers the slash commands, `hyper-teacher/tools/` the tools. |
| `src/tui/` | The terminal app, in OpenTUI. |
| `src/judgement/` | Judgement models on the command line. |
| `src/mcp/`, `src/retrieval/`, `src/observability/` | The MCP server, local retrieval of memories, and optional tracing to Arize. |
| `pi/prompts/`, `pi/skills/` | The tutor's prompts (`bridge`, `diagnose`, `improve`, `learn`, `quiz`) and its skill. |
| `shared/` | Rules that more than one app needs: `pedagogy`, `evolution`, `account-sync`, `codebase`, `code-explainer`, `code-highlight`, `papers`, `julia`. No Node and no browser in most of it. |
| `packages/` | `runtime-config` (models, services, budgets), `learner-contracts`, `design-contract`, `agent-runtime`, `browser-agent-runtime`, `p2p-core`. |
| `web/` | The web app (React, TanStack Router, Vite, Nitro), with a `package.json` and a build of its own. |
| `mobile/`, `desktop/`, `textbook/` | The Expo app, the desktop apps, and the component workshop for terminal and mobile. |
| `test/`, `web/src/**/*.test.*`, `e2e/` | Root tests, tests of the web app beside its code, and end-to-end tests. |
| `scripts/`, `docs/`, `video/`, `analysis/`, `quint/`, `spikes/` | Tools and operations, documents, films, the study's analysis, formal models, and trials such as the Flue host. |
| `bin/keating.js` | The executable. It checks for Node 22.19 or later. |

## Build and test commands

The project uses Bun. The environment and the tasks are managed by Devenv (`devenv.nix`): `devenv shell` enters it, and `devenv tasks list` lists the tasks. Every task has a plain form with `bun`, which is what scripts and hooks may use.

| What | Command |
| --- | --- |
| Install | `devenv tasks run keating:install` (root, web, and the Flue host in `spikes/flue-host`) |
| Build the root | `devenv tasks run keating:build`, which compiles to `dist/` |
| Build everything | `devenv tasks run keating:build-all`, root and web |
| Test the root | `devenv tasks run keating:test`, or `bun test ./test/<file>.test.ts` for one file |
| Test the web app | `devenv tasks run keating:test-web` |
| Mutation testing | `devenv tasks run keating:mutate`, see [operations](operations.md#mutation-testing) |
| Run a command | `bun src/cli/main.ts <command>`, or `node ./bin/keating.js <command>` after a build |
| Web app for development | `devenv tasks run keating:web`, on port 3000 |
| Build the web app | `devenv tasks run keating:web-build`, into `web/dist/` and `web/.output/` |
| Check or repair versions | `devenv tasks run keating:check-version`, `devenv tasks run keating:sync-version` |

`plan`, `map`, `verify` and `animate` have tasks that take a topic: `devenv tasks run keating:plan --input topic=linear-algebra`. `keating:verify` is that teaching command. The checks of the repository are `keating:ops-verify`.

For worktrees, checks in sequence, releases, staging and production, follow [operations](operations.md). Devenv sets up the Git hooks: version, environment documentation and artifact atlas before a commit, root and web tests before a push. Keep them on.

## Code organization and architecture

### Two layers

1. **The conversation**: `pi/prompts/`, `pi/skills/` and `src/pi/hyper-teacher/`. The tutor talks, and its commands and tools call the second layer through `src/core/project.ts`.
2. **The engine**: `src/core/`. Topics, lesson plans, maps, quizzes, policies, review times and the marking of fixed answers are computed locally and give the same result every time. What it makes is written under `.keating/outputs/`, where you can read it.

### Where a model is asked

These modules of `src/core/` call the configured model:

- `animation.ts` asks for a complete HTML document. If the call fails, it uses a plain scene of its own.
- `verification.ts` asks for the questions, the answers and the verdicts.
- `prompt-evolution.ts` asks for feedback and revisions, and falls back to fixed instructions.
- `learner-state.ts` asks for an updated learner profile.
- `teaching-evolution.ts` and `teaching-episode-runner.ts` run the tutor on fixed conversations, with other calls to propose and to judge.
- `benchmark.ts` can let a model play the learner in simulations, with `KEATING_LLM_BENCHMARK=1`. No command uses those simulations.

`pi-agent.ts` is the thin wrapper that they call. Tests pass in doubles for all of them. Never make the test suite need a hosted model.

`keating bench` describes what was recorded. It does not run anything, so what nobody measured, such as retention or transfer, stays unknown.

### Data flows

- A command: `src/cli/main.ts`, then a function in `src/core/project.ts`, then files in `.keating/outputs/`.
- A slash command: `src/pi/hyper-teacher/index.ts`, then the same functions, with the result shown in Pi.
- The web app: `web/src/hooks/useKeatingAgent.tsx`, then `FlueConversation` in `web/src/keating/flue/conversation.ts`, then the browser tools.

### The browser's copy

`web/src/keating/core.ts` began as a copy of `src/core/` for the browser. The rules both sides need now live in `shared/` and are only passed on there: topic names, review times, the teaching policy, benchmark evidence and prompt revisions. See [one rule per concept](memory-and-evolution.md#one-rule-per-concept). Topics, lesson plans, maps and quizzes are still separate copies, so change both. The mobile app imports `core.ts`: keep web storage and DOM code out of it. The web app's tools are in `web/src/keating/browser-tools/`, with `browser-tools.ts` as their entry.

### Files under .keating

Everything Keating writes for a project is in `.keating/` in the folder you work in. This repository ignores it in Git. Any other project has to do so itself.

```text
.keating/
  outputs/plans/<topic>.md
  outputs/maps/<topic>.mmd
  outputs/animations/<topic>/      player.html, scene.html, storyboard.md, manifest.json
  outputs/quizzes/, flashcards/, workbooks/, projects/, mastery/, timelines/
  outputs/verifications/
  outputs/explainers/<title>/
  outputs/codebases/<repository>/  index.json, tour.md, quiz.*, course.*, story.*, changes.md
  outputs/benchmarks/, evolution/, prompt-evolution/, improvements/, traces/
  outputs/exports/
  sessions/*.jsonl                 conversations
  state/learner.json, goals.json, learner-memory.json
  state/current-policy.json, policy-archive.json, engagement-policy.json
  state/prompt-evolution-archive.json, verification-cache.json
  state/teaching-evolution/, state/snapshots/
  profiles/<name>.json, profiles/<name>/   one learner chosen with --profile
  pi-config/                       settings and saved credentials of Pi
  cache/codebases/                 repositories that were read
```

[Memory and evolution](memory-and-evolution.md#what-is-remembered) lists every store on every client.

`keating.config.json` is not ignored. The one in the root of this repository is checked in, and every command you run there uses it. `keating login` and `keating setup` change it, so do not commit such a change by accident.

## TypeScript conventions

- **Modules**: `NodeNext` in the root, `Bundler` in the web app. Imports in the root end in `.js`, also for `.ts` files: `import { foo } from "./bar.js"`. The web app does not need that.
- **Strict**: on. No implicit `any`.
- **Root build**: `src/`, `shared/` and three packages (`learner-contracts`, `design-contract`, `runtime-config`) are compiled into `dist/`, with their folders kept.
- **Web**: React 19 and Panda CSS (`web/panda.config.ts`). Builds, tests and typechecks generate `web/styled-system/` first. Do not edit it.

## Patterns and gotchas

### Topics that nobody wrote

`resolveTopic()` in `src/core/topics.ts` looks up a fixed list. For any other topic, `buildFallbackTopic()` makes one from keywords that suggest a field, and from templates for that field. So every topic gives a valid lesson plan, but how good it is depends on the guess.

### Lesson plans depend on the field

`buildLessonPlan()` in `src/core/lesson-plan.ts` adds to the plan according to `topic.domain`: a "Live Code" phase for `code`, citations for `law`, levels of evidence for `medicine`, timelines and sources for `history`, replication status for `psychology`, competing frameworks for `politics`, and particular works for `arts`.

### Policies stay within bounds

`clampPolicy()` in `src/core/policy.ts` keeps every number of a `TeacherPolicy` between 0 and 1 and `exerciseCount` a whole number from 1 to 5. Weights add up to 1. Tests check this.

### Calls to model providers from the browser

`chatProxyPlugin()` in `web/vite.config.ts` forwards `/api/chat-proxy/**` to the address in the `x-target-url` header, because providers do not answer browsers directly. In production, `web/server/api/chat-proxy/[...slug].ts` does this, for a fixed list of providers.

### Offline web app

The web app is a PWA (`vite-plugin-pwa`). It keeps WASM and ONNX files and model downloads from Hugging Face for a long time. WebGPU models load through `@huggingface/transformers`, which is left out of `optimizeDeps`. The Vite server sets the COOP and COEP headers that `SharedArrayBuffer` needs.

### Files that Nitro serves

`web/nitro.config.ts` names every folder and file of `web/public/` that is served as it is. A handler answers 404 when a file in one of those folders is missing. Every other address returns the page itself, except under `/api/`. When you add a folder to `web/public/`, add it to `publicAssetDirectories`. Otherwise its files are not cached, and a missing one returns the page.

A new API route has to be added to the list of handlers there too, or the address returns the page.

### The bootstrap of the browser sandbox

Copies of some source files, `src/core/commands.ts` among them, are kept in `web/src/keating/nodepod-boot-core.json` and `nodepod-boot-files.ts`. When you change such a file, run `bun scripts/generate-nodepod-boot-files.ts` in the root and commit the result with it. `--check` says whether they agree.

### Large files

Films, sounds and large images are in a bucket, not in Git, and `media.manifest.json` lists them. `bun scripts/media.ts pull` fetches them and `push <path>` publishes one. Only posters and captions are in Git.

### Release bundle

The release workflow packs `node_modules` and a Bun into the archive, so that the curl install needs nothing but Node. `scripts/install/install.sh` moves to the root of the bundle.

## Testing strategy

Tests check laws of the system rather than exact output. They use `bun:test`.

Tests at the root, in `web/` and in `mobile/` cannot spend a provider key or a sign-in: each `bunfig.toml` there loads `test/no-provider.ts` first, which takes both away, for processes a test starts as well, and refuses requests to other machines. Where the code under test starts Pi, answer for it with `standInPi` from `test/stand-in-pi.ts`.

- **Property tests** (`fast-check`): whatever the policy and the topic, a lesson plan is complete, scores stay within bounds, and policies stay valid.
- **Fuzz tests**: random topics, random policies and repeated maps do not crash.
- **Acceptance tests**: in a temporary folder, the whole chain writes plans, maps, reports, traces and the policy.
- **Doubles**: `test/helpers.ts` has `stubBenchmarkResult()` and `createDeterministicBenchmark()`, so benchmarks and evolution are tested without a model.
- **Invariants**: `policyIsBounded()`, `weightsAreNormalized()` and `benchmarkScoresAreBounded()`, used throughout.

[Testing](TESTING.md) says how to run them.

## Films and recordings

Product films belong on product and marketing pages. The learner guides have recorded walkthroughs, which `scripts/walkthroughs/` makes, and screenshots. They have no product films: do not add one because it exists. [`scripts/docs-site/README.md`](../scripts/docs-site/README.md) holds the editorial rules.

| Film | Where | How |
| --- | --- | --- |
| Narrated introduction | `video/keating-intro/` (Remotion) | `devenv tasks run keating:video-intro`. `scenes.json` pairs each line with a Storybook capture. |
| 4.0 launch, 70 seconds | `video/keating-launch/` (HyperFrames) | `./produce.sh`, see its [README](../video/keating-launch/README.md) |
| Tour of the surfaces, 32 seconds, silent | `video/keating-surface-tour/` (HyperFrames) | `npm run capture`, then `npm run render` |
| 4.0 spotlights | `video/spotlights/{judgements,recall,live,onboarding}/` | `./produce.sh`. The rules are in [BRIEF.md](../video/spotlights/BRIEF.md). |
| Manifesto, lesson, changelog | `video/spotlights/{manifesto,lesson,changelog}/` | `./produce.sh`. The brief is [FILMS.md](../video/spotlights/FILMS.md). |

- **Voices and generated media** come from fal, with a key in `FAL_KEY` or in the `skate` entry `fal_api_key@secrets`. The launch film also uses OpenAI, for the times of the words. Calls cost money and are cached. `video/spotlights/motion/ledger.json` logs them, and a call that would pass `FAL_BUDGET` ($20 unless set) is refused. A build never generates media again.
- **For the web**, films are encoded with libx264 at CRF 25 and `+faststart` into `web/public/tapes/`, with posters in `posters/` and captions from `node video/shared/captions.mjs`. `bash video/spotlights/publish.sh [id…]` does this for the spotlights. `bash video/shared/social-cuts.sh` cuts them for 9:16, 1:1 and 4:5.
- **On the landing page**, `web/src/components/LandingIntro.tsx` shows the launch film and `LandingWalkthroughs.tsx` the recordings.
- **Clips of the web app**: `node scripts/capture-web-clips.mjs [--only=web-landing,...]` plays the steps in `scripts/web-clips.json` in a headless Chrome with a profile of its own. A local stand-in answers for the model, so no key is used.
- **Terminal recordings** are the `docs/*.tape` files, for [VHS](https://github.com/charmbracelet/vhs) 0.11.0. Version 0.12.0 renders nothing ([vhs#787](https://github.com/charmbracelet/vhs/issues/787)). Check them with `vhs validate docs/*.tape`. VHS can only sleep, not wait, so give the shell time to start. If the prompt shows a literal `\[\]>`, put a folder with a plain `bash` link first on `PATH`. The picture should show short `keating …` commands only: define a `keating()` function between `Hide` and `Show`, then `clear`, and clean up between `Hide` and `Show` too.

## Web app and Not Organic

The web app uses Not Organic for hosted models, account wallets and credit. In production the browser is a public PKCE client. Its sign-in lasts five minutes and is bound to a key that the browser cannot export. Product assertions, Creem, Portkey and the wallets stay with Not Organic. Never put any of their credentials into Keating, and nothing secret into a `VITE_*` variable.

[The operations guide](../web/src/notorganic-provider/OPERATIONS.md) lists the variables of the build and of the server, and `bun scripts/check-env-docs.ts` checks that the list is complete. Leave `VITE_NOTORGANIC_SCOPE` empty: the [scope is derived](configuration.md#adding-a-not-organic-model).

The older transport through Keating's own server still exists. It needs a deployment to supply `event.context.notOrganicSessionAdapter`, which finds the session, exchanges the assertion, and keeps the token and its key on the server. No such adapter is in this repository.

## Important files

| File | What it is |
| --- | --- |
| `keating.config.json` | Settings of the project you are in. See [configuration](configuration.md#keatingconfigjson). |
| `chrysalis.config.json` | Settings of the Chrysalis and Pi tools for this repository. |
| `SYSTEM.md` | The tutor's system prompt. |
| `src/core/commands.ts` | The list that `keating help` and the shell's help print. |
| `src/core/topics.ts` | The topics that are written out, and the guesses for others. |
| `src/core/policy.ts` | The default policy, its bounds and its signature. |
| `src/core/project.ts` | What every command and slash command calls. |
| `src/core/teaching-evolution.ts` | Teaching experiments and the active teaching revision. |
| `src/core/learning-checks.ts` | Checks before, after, a day later and a week later. |
| `src/core/codebase.ts` | `keating codebase`. The index, tours, questions and courses are in `shared/codebase/`. |
| `web/src/hooks/useKeatingAgent.tsx` | The state of the web app: agent, sessions, speech, storage. |
| `test/helpers.ts` | Doubles, generators and invariants for tests. |

## What not to do

- Do not add a topic without checking what [its field](#lesson-plans-depend-on-the-field) adds to a plan.
- Do not make a test depend on a model.
- Do not activate a teaching revision without both tests. A higher score is not enough, and neither are five ratings. A test conversation is used once and then needs replacing. In those tests the tutor has only `plan`, `map`, `verify`, `quiz`, `grade_quiz`, and `read` inside the workspace.
- Do not mix up what a model judged with what a learner answered. Neither shows that people learned because of Keating.
- Do not change what a `pi.registerCommand()` handler takes without changing `src/core/commands.ts`.
- Do not take `vite build` for the build of the web app. It is Panda, then Vite, then Nitro.
- Do not commit what is generated: `.keating/`, `dist/`, `web/dist/`, `web/.output/`.
