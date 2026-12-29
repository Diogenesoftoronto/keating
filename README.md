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

Watch the [narrated introduction](https://keating.help/tapes/keating-intro.mp4) or the [32-second surface tour](https://keating.help/tapes/keating-surface-tour.mp4), or see every film on [keating.help](https://keating.help/#watch-keating).

It is designed around five influences:

- `feynman` for the shell ergonomics, slash workflows, and artifact-oriented research UX.
- `pi-mono` for the runtime model: prompts, skills, and extensions instead of a forked monolith.
- `chrysalis-forge` for self-evolution, archival evaluation, and safety-gated improvement.
- `HyperAgent` for role separation between planning, execution, and verification.
- `Meta-Harness` for harness-level improvement rather than prompt-only tweaking.

## Table of Contents

- [What Exists](#what-exists)
- [Quick Start](#quick-start)
  - [From the Web](#from-the-web)
  - [From the Command Line](#from-the-command-line)
  - [On Android](#on-android)
  - [Serving the Web Agent](#serving-the-web-agent)
  - [Development](#development)
- [Prompt Evolution](#prompt-evolution)
- [Benchmarking Cognitive Friction](#benchmarking-cognitive-friction)
- [Project Layout](#project-layout)
- [Design Notes](#design-notes)
- [Testing](#testing)
- [Visual Teaching Layer](#visual-teaching-layer)
- [Debugging Self-Evolution](#debugging-self-evolution)
- [Documentation](#documentation)

## What Exists

- A Pi launcher that prefers a fresh standalone `pi` install by default and only uses the bundled Feynman runtime when you explicitly allow it.
- A Pi extension with operational commands: `/plan`, `/map`, `/animate`, `/verify`, `/bench`, `/evolve`, `/prompt-evolve`, `/feedback`, `/policy`, `/outputs`, `/trace`.
- Teaching workflows as prompt templates: `/learn`, `/diagnose`, `/quiz`, `/bridge`.
- An optional speech module that exposes a `keating_voice` tool for short voice-tagged learner-facing utterances while the normal model keeps doing reasoning, questioning, verification, and tool-backed correction.
- A prompt-evolution loop that scores prompt templates with natural-language feedback and picks revisions with a PROSPER-style multi-objective selector.
- 12 domains: math, science, philosophy, code, law, politics, psychology, medicine, arts, history, and general.
- Deterministic artifacts under `.keating/`:
  - lesson plans with domain-specific guidance (code gets live-code phases, law gets case citations, etc.)
  - Mermaid meaning maps stored as editable source
  - self-contained Hyperframes animation bundles: function-graphs, distribution-bars, belief-updates, code-traces, timelines, case-diagrams, mind-maps, and concept-cards
  - fact-checking verification checklists that must be completed before teaching
  - benchmark reports
  - evolution reports
  - prompt-evolution reports and evolved prompt snapshots
  - the current policy and policy archive
  - persistent learner state and feedback signals
- Persisted traces that explain why benchmark runs and evolution candidates succeeded or failed.
- A test suite with property checks, fuzz-style inputs, and an end-to-end acceptance pipeline.
- A browser-first agent serving model with four explicit modes:
  - `keating web --browser-only-agent` for the free/local default where supported agent work stays on the learner's device.
  - `keating web --host` for explicit trusted-machine execution inside the selected project root (not a sandbox).
  - `keating web --remote` for a self-hosted server that can proxy remote-only work to a configured microVM or sandbox endpoint.
  - `keating web --cloud` for the canonical Keating Cloud backend at `https://keating.help`.
- A shared browser agent runtime package under `packages/browser-agent-runtime/` with local memory sandboxes, capability routing, transactional snapshots, Daytona-shaped compatibility, a NodePod adapter seam, and an RPC relay protocol.
- [Web study rooms](docs/study-rooms.md) for multiple learners, teacher oversight, role-based invitations and QR codes, and course-linked conversations. Learners can continue privately from a room message or lesson passage; Keating can offer a private continuation for a learner to accept, with optional teacher approval.
- A native Android app under `mobile/`, built with React Native and Expo. It keeps provider keys in Android Keystore, persists lessons on-device, and reuses Keating's portable pedagogy engine for offline plans, maps, and quizzes. Mobile storage is local-only in this release; it does not join the desktop Electron P2P mesh yet.

## Quick Start

### From the Web

Visit **[chat.keating.help](https://chat.keating.help/)** to use Keating directly in your browser with:
- Your own API keys (stored locally)
- Local model inference via WebGPU (Gemma 4 E4B)
- Optional Gemini 3.1 Flash Live speech from the speaker button in the chat header
- Browser-only agent execution by default for the free surface
- Clear fallback errors when a task needs native binaries, server-side secrets, durable compute, public inbound networking, or microVM isolation

The application opens directly at `https://chat.keating.help/`. Learning usage,
benchmarks, courses, review, and live sessions stay on that origin. The public
landing page, downloads, and pricing remain at `https://keating.help/`; learner
guides, the developer handbook, and the blog use their own documentation sites.

### From the Command Line

Install via curl:

```bash
curl -fsSL https://raw.githubusercontent.com/Diogenesoftoronto/keating/main/scripts/install/install.sh | bash
```

Or with npm/pnpm/bun:

```bash
npm install -g keating
pnpm add -g keating
bun add -g keating
```

Then launch the shell:

```bash
keating shell
```

To use hosted inference from an installed Keating download, connect a Not
Organic account and start the shell while the capability is active:

```bash
keating login
keating shell
```

`keating login` defaults to the `notorganic/balanced` model. It opens the Not
Organic approval page and stores a project-scoped, DPoP-bound capability in
`.keating/pi-config/auth.json` with owner-only permissions. The capability is
valid for 300 seconds and has no refresh token, so rerun `keating login` after
it expires. Keating does not store your Not Organic password or a provider
client secret.

On SSH, CI, or another headless terminal, use the manual callback flow:

```bash
keating login --manual
# Paste the complete callback URL, or its code#state value.
```

Check or remove the project-scoped connection without printing credentials:

```bash
keating auth status
keating logout
```

The repository test suite verifies the PKCE exchange, DPoP proof, storage, and
provider-stream contracts without external calls. A live production
portal-to-gateway acceptance run is separate deployment evidence and is not
claimed by those local tests.

For a guided local setup:

```bash
keating setup
keating doctor
keating shell
```

The setup screen uses an Ink-powered terminal UI with arrow-key choices for provider, model, thinking effort, and runtime preference. It includes Not Organic Hosted + Balanced alongside OpenAI, Anthropic, Google, OpenRouter, Zyphra, and custom provider/model values. Choosing Not Organic in setup still requires `keating login` before inference.

Non-interactive environments can write the default config with `keating setup --yes`.

The first OpenTUI tour continues into a keyboard-driven Profile & setup chooser for your display name and terminal portrait. Choose Keating's built-in learner portrait, initials, or a local PNG, JPEG, GIF, BMP, or TIFF image up to 5 MiB. Images are read locally and are not uploaded by setup. Replay the chooser with `/setup`, or configure the same identity directly from the CLI:

```bash
keating profile --name="Ada Lovelace" --image=./portrait.png
keating profile --name="Ada Lovelace" --initials=AL
keating profile --learner
keating profile                 # inspect the current choice and usage
```

Keating checks credentials before launching the shell. It tries the configured provider first, then an active Not Organic capability, followed by configured Google, OpenAI, Anthropic, OpenRouter, Zyphra, or MiniMax credentials. An expired Not Organic capability is not reported as configured. Supported long-lived environment variables are:

```bash
export GEMINI_API_KEY=...
export OPENAI_API_KEY=...
export ANTHROPIC_API_KEY=...
```

Export Keating artifacts and sessions for fine-tuning with:

```bash
keating export --finetune --source=all --format=both
```

The web app exposes the same dataset export from the Usage page.

### On Android

The native app is a React Native client, not a web view. From a checkout with a connected Android device and USB debugging enabled:

```bash
devenv shell
devenv tasks run keating:install
devenv tasks run keating:mobile
```

Use `devenv tasks run keating:mobile-check` for its tests and typecheck, `devenv tasks run keating:mobile-export` to verify the production Metro bundle, or `devenv tasks run keating:mobile-apk` to build a locally installable debug APK. See [mobile/README.md](mobile/README.md) for the Android toolchain, EAS profiles, local-model networking details, and the current local-only storage boundary.

From a local checkout, build first and run the repo binary directly:

```bash
bun run build
node ./bin/keating.js shell
```

The executable form works too:

```bash
./bin/keating.js shell
```

### Serving the Web Agent

`keating web` serves the production Nitro build and now makes the agent runtime mode explicit.

```bash
# Free/local mode: browser-compatible work runs on the learner's device.
keating web --browser-only-agent 3000

# Self-hosted remote mode: local-first browser agent with remote-only work
# proxied to your configured sandbox service.
keating web --remote 3000 \
  --remote-provider=microsandbox \
  --remote-endpoint=http://127.0.0.1:8787 \
  --remote-region=local \
  --remote-snapshot=keating-base

# Direct host execution, without NodePod or a microVM. This is intentionally
# localhost-only, opt-in, and confined to the selected project root.
keating web --host 3000 \
  --allow-local-exec \
  --root=/srv/keating-project

# Cloud mode: local-first browser agent with remote-only work routed
# through the canonical Keating backend.
keating web --cloud 3000
keating web --cloud 3000 --cloud-endpoint=https://keating.help
```

The browser reads `/api/agent-runtime/config` on startup. In browser-only mode, remote-only work returns a clear fallback. Host mode posts to the local, root-confined `/api/agent-runtime/host` endpoint; remote and cloud modes use the server-side `/api/agent-runtime/remote` proxy.

An external HTTP runtime must accept `POST /api/agent-runtime/execute` with `{ operation, payload }`. Set `KEATING_WEB_REMOTE_AUTH_TOKEN` to inject a server-side bearer token without exposing it to the browser. Explicit `--host` mode needs no second service: it maps `shell.exec`, `fs.list`, `fs.read`, `fs.write`, `fs.edit`, and `source.diff` onto the serving machine using the same loopback, same-origin, timeout, and project-root checks as `--allow-local-exec`. It is convenient trusted-host execution, not a security sandbox.

Browser-only mode is intentionally the free-tier default. It is lower-risk than running arbitrary code on a shared server because code runs on the user's own device, but it still cannot provide native binaries, Docker or microVM isolation, unrestricted host filesystem access, durable background jobs, public inbound networking, or server-brokered secrets. Those belong behind `--remote` or `--cloud`.

### Development

All development dependencies (bun, node, typst, similarity, etc.) are managed by **devenv** (`devenv.nix`). Run `devenv shell` to enter the dev environment.

Every build, test, and release workflow is a **devenv task**, namespaced with `keating:`:

```bash
devenv tasks list          # List all available tasks
devenv tasks run keating:test
devenv tasks run keating:web
```

The full task reference lives in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md); the [devenv tasks documentation](https://devenv.sh/tasks/) covers how tasks work, arguments, and dependencies.

Browse web components in Storybook on port 6006 and native terminal components
in [Textbook](textbook/README.md) on port 6007. Both run with `devenv up`.
To start only the terminal workshop, run `devenv tasks run keating:textbook`.
Refresh all current documentation screenshots and rebuild the guides with
`rtk devenv tasks run keating:docs-screenshots` ([capture details](scripts/docs-site/README.md#screenshot-contract)).

```bash
devenv tasks run keating:build
devenv tasks run keating:doctor
devenv tasks run keating:bench
devenv tasks run keating:evolve
devenv tasks run keating:prompt-evolve # defaults to learn
devenv tasks run keating:map --input topic=derivative
devenv tasks run keating:animate --input topic=derivative
devenv tasks run keating:trace
devenv tasks run keating:shell
```

For fresh worktrees, sequential verification, mutation testing, releases,
staging deployment and monitoring, see [operations](docs/operations.md) or run
`rtk bun scripts/ops.ts --help`. Devenv equivalents include `keating:ops-verify`,
`keating:release`, `keating:release-status`, `keating:deploy-staging` and
`keating:promote`; outward ops actions require `--yes` / `--input yes=true`.

Keating reads runtime/model defaults from `keating.config.json`.

```json
{
  "pi": {
    "runtimePreference": "standalone-only",
    "defaultProvider": "openai",
    "defaultModel": "gpt-5.5",
    "defaultThinking": "medium",
    "packages": []
  },
  "speech": {
    "enabled": false,
    "defaultVoice": "conversational",
    "fastModel": "gemini-3.1-flash-tts-preview",
    "steeringModel": "default"
  },
  "debug": {
    "persistTraces": true,
    "traceTopLearners": 3,
    "consoleSummary": false
  }
}
```

`runtimePreference` supports:

- `standalone-only`
- `prefer-standalone`
- `embedded-only`

`keating --list-models` is passed through to the underlying Pi shell runtime. The legacy typo `keating --list-model` is accepted as an alias for the same runtime flag.

`pi.packages` is optional. When present, Keating syncs those Pi package sources into its isolated Pi settings directory before launching the shell. This lets Keating use extra Pi packages without hardcoding a stale model/package list in Keating itself. Package sources use Pi's normal syntax:

```bash
keating package recommended
keating package add npm:pi-subagents
keating package add npm:pi-web-access
keating shell
```

Inside the shell, use the equivalent TUI command:

```text
/packages recommended
/packages add npm:pi-subagents
/packages list
```

Pi packages execute extension/skill code with local system access, so review third-party packages before adding them.

The speech module is disabled by default. When `speech.enabled` is `true`, Keating registers a Pi tool named `keating_voice`. The tool returns transcript-safe voice tags such as:

```text
[voice voice=conversational tags=question,verify pace=normal affect=curious] What would you expect to happen next?
```

In the Pi shell, this first layer is provider-neutral: `fastModel` names the intended fast conversational voice path, and `steeringModel` names the supervising model path, but the tool emits structured voice-tagged utterances rather than audio. That keeps the speech loop optional while preserving the normal tool-using teacher as the source of questions, verification, and corrections.

In the web app, the speech toggle registers the same `keating_voice` tool and routes it through Gemini 3.1 Flash Live (`gemini-3.1-flash-live-preview`) with audio output. Speech stays off by default, uses the Google API key from Settings, and should be used for short conversational delivery while the primary model continues to plan, verify, and steer the lesson.

Inside the Pi shell:

```text
/plan derivative
/map derivative
/animate derivative
/verify derivative
/learn derivative
/quiz derivative
/bench derivative
/evolve derivative
/prompt-evolve learn
/feedback up derivative
/setup
/packages recommended
/speech
/trace derivative
/outputs
```

## Prompt Evolution

`prompt-evolve` never rewrites the checked-in prompt template. It starts from its last evolved copy, or from a source prompt such as `pi/prompts/learn.md`, and compares up to four revisions on learner voice, diagnosis, verification, retrieval, transfer, and structure. It accepts a revision only when that scores higher than the prompt it started from, and writes:

- `.keating/outputs/prompt-evolution/learn.md`
- `.keating/outputs/prompt-evolution/learn.evolved.md`

Example:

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

The configured Pi model writes the revisions. Without one, Keating adds the instructions the prompt lacks, as in this example. A configured judgement model scores them. Without one the score counts keywords, and the report says so.

The point is not cosmetic prompt churn or benchmark gaming. The loop searches for prompts aligned with sharper diagnosis, reconstruction from memory, transfer, and clearer learner articulation. Whether those changes improve human learning remains an empirical question.

## Benchmarking Cognitive Friction

Keating should serve as a bridge to independent understanding rather than a shortcut to agreement. Two things measure that today: `keating bench` summarizes the learner's saved answers, ratings and remarks, and `keating auto-improve` runs the tutor on fixed synthetic conversations with a model as judge. See [memory and evolution](docs/memory-and-evolution.md).

Archived model-to-model traces using small learner models (1–2B parameters) show that the harness can identify and redirect some instances of "Surface Agreement." These are descriptive system observations, not human-learning efficacy results. Key findings include:
- **Redirection Effectiveness:** Identifying meta-responses ("That's a great question!") and insisting on personal application before advancing.
- **Intuition-First Signal:** Observed self-correction in technical traces (e.g., correcting conflations between function values and derivatives).
- **Voice Persistence:** Penalizing rote echoing of the teacher and rewarding novel analogies or domain transfers.

Detailed results are available in our latest study: `docs/study.typ`.

The paper's traces, curated snapshot, evaluated policy, and generated analysis are versioned. Reproduce the quantitative analysis and published PDF with:

```bash
devenv tasks run keating:study-analysis
devenv tasks run keating:paper
```

## Project Layout

- `src/core/`: lesson planning, benchmarks, policy mutation, artifact helpers.
- `src/core/animation.ts`: Hyperframes bundle generation for visual teaching artifacts.
- `src/runtime/`: Pi/Feynman runtime detection and shell launcher.
- `src/pi/`: the compiled Pi extension entrypoint.
- `pi/prompts/`: teaching prompt templates.
- `pi/skills/`: teaching skills for the runtime.
- `packages/browser-agent-runtime/`: shared browser/remote sandbox abstractions for local-first agents.
- `docs/`: architecture, testing strategy, and diagrams.

Key docs:

- `docs/ARCHITECTURE.md`
- `docs/memory-and-evolution.md`
- `docs/VISUAL-ARCHITECTURE.md`
- `docs/self-modifying-agent-architecture.md`
- `docs/plans/storage-atproto-educator-tools.md`

## Design Notes

The system deliberately separates:

- live teaching behavior, which stays in Pi prompts and skills,
- deterministic pedagogy artifacts, which are generated by local code and kept inspectable,
- self-improvement, which tests a proposed teaching skill on fresh episodes and activates it only after two independent gates.

That split keeps the interactive shell flexible while making the improvement loop testable without an LLM in the loop.

## Testing

```bash
devenv tasks run keating:test
```

The test suite covers:
- property checks for lesson plans and maps
- fuzzed teaching policies and topics
- visual grammar invariants for animations
- end-to-end artifact generation and trace persistence

## Visual Teaching Layer

Keating now treats diagrams and animations as first-class teaching artifacts instead of optional garnish.

- `keating map <topic>` writes a Mermaid meaning map with teaching loop, concept structure, misconceptions, practice, and transfer hooks.
- `keating animate <topic>` writes a browser-runnable Hyperframes bundle under `.keating/outputs/animations/<topic>/`.
- Each animation bundle includes:
  - `player.html`
  - `scene.html`
  - `storyboard.md`
  - `manifest.json`
- The animation manifest explains why a particular scene grammar was selected, so the visual layer is inspectable alongside benchmark and evolution traces.
- `keating explain <film.json>` makes a narrated film about code from a list of places in it: a page that plays from disk, captions, and an MP4. See [Code explainers](docs/code-explainers.md).
- `keating codebase why <file>[:<name>|:<line>[-<line>]]` tells why code is there, in the words of whoever asked for it or wrote it, from the history of the repository you are in. See [Why the code is this way](docs/codebase-history.md).

## Debugging Self-Evolution

Keating persists detailed trace artifacts under `.keating/outputs/traces/`.

- Benchmark traces show:
  - per-topic metrics, with "unknown" for whatever was not measured
  - how many answers, ratings and remarks each score rests on
- `evolve` traces show:
  - the benchmark they started from
  - twelve untested policy proposals; the active policy stays unchanged
- Prompt-evolution reports show:
  - the file they started from and the feedback on it
  - the objective scores and the PROSPER-style preference score of every revision
  - whether a revision was accepted
- Teaching experiments, under `.keating/outputs/benchmarks/teaching-experiments/`, show:
  - the verdict, its reasons and the decision of each gate

Useful commands:

```bash
keating doctor
keating bench derivative
keating evolve derivative
keating prompt-evolve learn
keating trace derivative
```

## Documentation

- [Repository documentation index](docs/README.md)
- User guides and setup: [docs.keating.help](https://docs.keating.help)
- Developer handbook: [dev.keating.help](https://dev.keating.help)
- Standard.site blog: [blog.keating.help](https://blog.keating.help)
- Architecture overview: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Learner memory and the improvement loops: [docs/memory-and-evolution.md](docs/memory-and-evolution.md)
- Study rooms, teacher oversight, and private continuations: [docs/study-rooms.md](docs/study-rooms.md)
- Development environment and task reference: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)
- Visual system architecture: [docs/VISUAL-ARCHITECTURE.md](docs/VISUAL-ARCHITECTURE.md)
- Browser/remote self-modifying agent plan: [docs/self-modifying-agent-architecture.md](docs/self-modifying-agent-architecture.md)
- Storage, AT Protocol, and educator-tools roadmap: [docs/plans/storage-atproto-educator-tools.md](docs/plans/storage-atproto-educator-tools.md)
