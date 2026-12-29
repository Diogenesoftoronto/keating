# Keating agent reference

On-demand archive of the previous detailed AGENTS.md. Consult relevant sections only.
Implementation details may drift; verify them against current source. Current working
instructions and entry points are in [AGENTS.md](../AGENTS.md).
For central model, service, and budget configuration, see [configuration](configuration.md).

# AGENTS.md — Keating

> What future agents need to know to work effectively in this repo.

## Overview

Keating is a Pi-powered "hyperteacher" — a CLI tool + web app that generates pedagogical artifacts (lesson plans, maps, animations, benchmarks, policy evolution) deterministically from a local Node.js core, while the actual interactive teaching experience lives in Pi prompt/skill/extension templates. The design deliberately separates: (1) the interactive Pi shell runtime layer and (2) the deterministic pedagogy engine.

## Project Structure

- **`src/core/`** — Local pedagogy artifacts plus explicit model boundaries for animation, prompt evaluation, and fresh teaching experiments. Keep deterministic tests independent of provider calls.
- **`src/cli/`** — Terminal CLI entrypoint (`main.ts`) and interactive setup (`setup.ts`).
- **`src/runtime/`** — Pi/Feynman runtime detection and shell launcher.
- **`src/pi/`** — Pi extension entrypoint (`hyperteacher-extension.ts`). Registers `/plan`, `/map`, `/animate`, `/bench`, `/evolve`, `/prompt-evolve`, `/feedback`, `/policy`, `/outputs`, `/trace`, etc.
- **`pi/prompts/`** — Teaching prompt templates (`bridge.md`, `diagnose.md`, `improve.md`, `learn.md`, `quiz.md`).
- **`pi/skills/`** — Pi skills directory for the runtime.
- **`web/`** — Browser UI (React + TanStack Router + Vite + Nitro). Separate `package.json`, separate build.
- **`test/`** — Root-level test suite. **Not** in `web/test/`, which is for web-specific tests.
- **`shared/evolution/`** — Fresh teaching-episode benchmarks, immutable skill revisions, independent promotion gates, and fixed learner assessments. See `docs/teaching-evolution.md`.
- **`scripts/`** — Build/utility scripts, plus `install/install.sh` used in release bundles.
- **`docs/`** — Architecture docs, Typst study paper, VHS tape scripts for recordings.
- **`video/`** — Product films: `keating-intro/` (Remotion, narrated), `keating-surface-tour/` (HyperFrames, silent), `keating-launch/` (HyperFrames, 4.0 launch), and `shared/` (Storybook capture, caption generator, fonts). Published encodes live in `web/public/tapes/`. Learner documentation uses task instructions and screenshots rather than product films.
- **`bin/keating.js`** — Executable entrypoint for the CLI.

## Build & Test Commands

This project uses **Bun** as its runtime. Do not assume npm/pnpm.
The reproducible development environment and task graph are managed by **devenv** (`devenv.nix`). Run `devenv shell` (or use direnv with the existing `.envrc`) to enter the dev environment.
Run `devenv tasks list` to see the available tasks, and invoke them by their full `keating:` namespace.

| Task | Command |
|------|---------|
| Install deps | `devenv tasks run keating:install` (root + web) |
| Build root | `devenv tasks run keating:build` — compiles to `dist/` via `tsc` with NodeNext resolution |
| Build everything | `devenv tasks run keating:build-all` — root + web (vite + nitro) |
| Test root | `devenv tasks run keating:test` — uses `bun:test` runtime with `fast-check` for property-based testing |
| Test web | `devenv tasks run keating:test-web` |
| Mutation testing | `devenv tasks run keating:mutate` — Stryker command runner against `src/core/` |
| Run CLI | `bun src/cli/main.ts <command>` or `node ./bin/keating.js <command>` |
| Dev server (web) | `devenv tasks run keating:web` (Vite dev on port 3000) |
| Web build | `devenv tasks run keating:web-build` — `vite build && nitro build`, outputs to `web/dist/` and `web/.output/` |
| Web preview | `devenv tasks run keating:web-preview` |
| Render intro video | `devenv tasks run keating:video-intro` |
| Check versions | `devenv tasks run keating:check-version` — CI-friendly read-only version sync check |
| Sync versions | `devenv tasks run keating:sync-version` — auto-fix all tracked version strings |

**Namespaced devenv tasks** are the canonical dev workflow: `devenv tasks run keating:build`, `devenv tasks run keating:test`, `devenv tasks run keating:shell`, `devenv tasks run keating:doctor`, `devenv tasks run keating:bench`, and `devenv tasks run keating:prompt-evolve`. The `plan`, `map`, `verify`, and `animate` tasks accept a topic through devenv input, for example `devenv tasks run keating:plan --input topic=linear-algebra`. Use the CLI directly for other parameterized commands, such as `bun src/cli/main.ts trace <substring>`; direct CLI forms also remain valid in scripts and VHS tapes.

## Code Organization & Architecture

### Three-Layer Split

1. **Pi Runtime Layer** — `pi/prompts/`, `pi/skills/`, `src/pi/hyperteacher-extension.ts`. Flexible, interactive teaching shell. The extension registers slash commands (`/plan`, `/map`, etc.) that delegate to `src/core/project.ts`.
2. **Deterministic Pedagogy Layer** — `src/core/lesson-plan.ts`, `src/core/map.ts`, `src/core/animation.ts`, `src/core/verification.ts`, `src/core/benchmark.ts`, `src/core/evolution.ts`, `src/core/prompt-evolution.ts`, `src/core/map-elites.ts`, etc. All pure/local logic. Produces inspectable artifacts under `.keating/outputs/`.

### Deterministic vs Non-Deterministic Boundary

The legacy artifact engine is deterministic **except** its explicit model boundaries:
- `animation.ts` — calls `piComplete()` (LLM) to generate Hyperframes HTML. Falls back to a basic stub if the LLM call fails.
- `pi-agent.ts` — thin wrapper over the Pi AI runtime for completions.
- `teaching-evolution.ts` / `teaching-episode-runner.ts` — fresh Pi tutor executions plus independent judge/proposer calls.

Topic definitions, lesson plans, algebraic simulations, policy mutations, and fixed learner-assessment grading are deterministic. Model-backed evaluation paths use injected doubles in tests. `prompt-evolution.ts` also asks the configured Pi model for revisions and falls back to fixed instructions, so its tests inject both the evaluator and the generator.

The new teaching experiment path is a separate nondeterministic boundary: `src/core/teaching-evolution.ts` executes Pi teaching episodes and independent model judge/proposer calls. Its shared gate and fixed learner-assessment grader are deterministic. Tests inject episode runners/judges/proposers; never make the test suite require hosted inference. Historical `bench` records are descriptive, not counterfactual candidate execution, and missing retention/transfer must remain unknown.

### Key Data Flows

- **CLI commands** (`src/cli/main.ts`) → `src/core/project.ts` artifact functions → write to `.keating/outputs/`
- **Pi extension** (`src/pi/hyperteacher-extension.ts`) → same `project.ts` functions but wired to `ctx.ui.setEditorText()`, `ctx.ui.notify()`
- **Web** (`web/src/hooks/useKeatingAgent.tsx`) → `FlueConversation` (`web/src/keating/flue/conversation.ts`) → browser tools and conversation execution
- **Synthetic learner simulation** (`helpers.ts` stub) → deterministic score based on policy/weights → no real LLM in tests

### Browser Port

`web/src/keating/core.ts` started as a hand-port of `src/core/` for the browser (no Node.js fs imports). The rules both sides need now live in `shared/` and are only re-exported there: topic names, review timing, the teaching policy, benchmark evidence and prompt revisions. See [one rule per concept](memory-and-evolution.md#one-rule-per-concept). Topics, lesson plans, maps and quizzes are still separate copies, so change both. The mobile app imports `core.ts`: keep it free of web storage and DOM code. `web/src/keating/browser-tools.ts` re-implements CLI tools for the web agent.

### Artifact Directory Layout

Artifacts are written under `.keating/` in the current working directory (gitignored). Structure:
```
.keating/
  outputs/plans/<topic>.md
  outputs/maps/<topic>.mmd
  outputs/animations/<topic>/player.html, scene.html, storyboard.md, manifest.json
  outputs/benchmarks/<topic>.md
  outputs/evolution/
  outputs/prompt-evolution/
  outputs/improvements/
  outputs/traces/
  outputs/verifications/
  sessions/*.jsonl
  state/learner.json, goals.json, learner-memory.json, current-policy.json
  state/teaching-evolution/
```

[Memory and evolution](memory-and-evolution.md#what-is-remembered) lists every store on every client.

**Important**: `keating.config.json` and `.keating/` are per-project, gitignored. They are NOT checked into this repo. The checked-in `keating.config.json` in the repo root is only an example.

## TypeScript Conventions

- **Module resolution**: `NodeNext` at root, `Bundler` in web. All root imports use `.js` extensions (e.g., `import { foo } from "./bar.js"`).
- **Strict mode**: enabled. No implicit any.
- **Root tsconfig**: `src/**/*.ts`, `outDir: "dist"`, `rootDir: "."`. Compiles `src/` into `dist/src/`.
- **Web tsconfig**: separate in `web/`, uses `@/` alias → `web/src/`.
- **React**: version 19. Web uses Tailwind CSS v4 with `@tailwindcss/vite`.

## Key Patterns & Gotchas

### Import Extensions
Root `src/` files **must** use `.js` extensions in imports, even for `.ts` files. The web package does not.

### Topic Resolution & Fallbacks
`resolveTopic()` in `src/core/topics.ts` looks up a hardcoded `TOPICS` record. If a topic is not found, `buildFallbackTopic()` auto-generates one using domain keyword heuristics and domain-specific example/exercise templates. This means giving an unknown topic string still produces a valid lesson plan — but quality depends on the domain guess.

### Domain-Specific Phase Injections
`buildLessonPlan()` in `src/core/lesson-plan.ts` injects extra phases based on `topic.domain`:
- `code` → inserts "Live Code" phase after examples
- `law` → appends citation instructions to examples
- `medicine` → appends evidence-level references to formal core
- `history` → appends timeline/source instructions to examples
- `psychology` → appends replication status flags to misconceptions
- `politics` → appends competing frameworks to transfer
- `arts` → appends specific work analysis to examples

### Policy Clamping
All `TeacherPolicy` scalars must stay in `[0, 1]`. `clampPolicy()` in `src/core/policy.ts` enforces this. `exerciseCount` is clamped to integer `[1, 5]`. Weights are normalized to sum to 1. Tests assert these invariants.

### Animation Scene Generation
`animationSceneSource()` calls `piComplete()` with a detailed prompt asking for raw JS (no markdown blocks). The response is stripped of ` ```js ` fences. If the call throws, it falls back to a minimal stub. The scene kind is selected by domain (math → function-graph, science → distribution-bars, code → code-trace, etc.).

### WeakSet for Speech Tool Deduplication
`registerSpeechTool()` in `src/pi/hyperteacher-extension.ts` uses a `WeakSet<object>` to prevent double-registering the `keating_voice` tool on the same Pi instance across multiple session starts.

### Web Proxy Plugin
`web/vite.config.ts` contains a `chatProxyPlugin()` that proxies `/api/chat-proxy/**` to the target API specified in the `x-target-url` header. This is for browser CORS workaround when calling external LLM APIs. In production (Nitro), this is handled by `server/api/chat-proxy/[...slug].ts`.

### Web PWA
The web app is a PWA via `vite-plugin-pwa`. It caches WASM/ONNX files and HuggingFace model downloads with long expiration. WebGPU models are loaded via `@huggingface/transformers` — excluded from `optimizeDeps`. COOP/COEP headers are set in Vite dev server for SharedArrayBuffer support.

### Nitro Routing Gotchas
`web/nitro.config.ts` sets `fallthrough: false` for all static asset extensions so missing files return 404 instead of falling back to `index.html` (SPA route). The catch-all `/**: { static: true }` serves the SPA for unmatched routes.

### Release Bundle
The release workflow bundles `node_modules` into the tarball for a truly standalone install. The install script (`scripts/install/install.sh`) is moved to the bundle root, and the `install/` directory is deleted during packaging.

### Narrated Intro Video Pipeline

The narrated intro is composed at build time from two kinds of source footage:

1. **TUI clips** — `docs/*.tape` files (VHS syntax) recorded by [`vhs`](https://github.com/charmbracelet/vhs) at framework boot time. Each tape types into the Keating CLI (or Pi shell) and renders to `docs/assets/<name>.mp4`. The two interactive-shell tapes (`intro.tape`, `session-flow.tape`) use generous fixed `Sleep`s after launching `devenv tasks run keating:shell` because the Pi extension boot time is variable — there is no `Wait`/`Expect` directive in VHS, only `Sleep`, so timing must be conservative. Non-interactive tapes (`learning-flow.tape`, `improve-flow.tape`, `tests.tape`, etc.) run CLI commands directly and are reliable. Validate every tape with `vhs validate docs/*.tape` before committing changes.

2. **Web UI clips** — captured via the [playwriter MCP](https://playwriter.dev) against the local web dev server (`devenv tasks run keating:web` → http://localhost:3000). The capture flow is:
   - Drive a headed Chrome tab, hide dev overlays (Playwriter toolbar, React Grab) via an injected `<style id="keating-record-overlay-hide">`.
   - Use `getCDPSession()` → `Page.startScreencast` (not `chrome.tabCapture`) so the recording works without clicking the Playwriter extension icon — `chrome.tabCapture` works but requires an explicit user gesture per tab; CDP `Page.startScreencast` is fully scripted and survives navigation.
   - Stream JPEG frames into `.keating/outputs/video/frames/<clip-name>/frame_*.jpg`.
   - Stitch with ffmpeg at 60fps: `ffmpeg -framerate 60 -pattern_type glob -i 'frame_*.jpg' -c:v libx264 -pix_fmt yuv420p -crf 18 docs/assets/<clip>.mp4`.
   - `devenv tasks run keating:video-web-stitch` runs `scripts/stitch-web-frames.mjs` to redo this stitching pass; the frame-pumping itself flows through the MCP capture driver.

The current intro no longer uses these clips. `video/keating-intro/scenes.json` lists ten scenes, and each pairs a narration line with a Storybook capture (`shots.json` → `video/shared/capture.mjs`). `scripts/render-keating-intro.mjs` voices the lines with Gemini TTS (voice `Kore`, key `GEMINI_API_KEY`), snaps each cut to a narration pause, and renders `video/keating-intro/src/{root.tsx,video.tsx}` to about 76 s. `devenv tasks run keating:video-intro` produces `.keating/outputs/video/keating-intro/keating-intro.mp4`. Learner documentation has no video embeds; `keating:docs-screenshots` refreshes its still images and rebuilds the guides.

### Other films and publishing

- **Surface tour**: `video/keating-surface-tour/` is a silent 32 s HyperFrames cut of eight Storybook captures. Run `npm run capture`, then `npm run render`. `BRIEF.md` and `STORYBOARD.md` hold the beat plan.
- **4.0 launch**: `video/keating-launch/` is a 70 s HyperFrames film. `./produce.sh` voices it with OpenAI TTS and renders `renders/keating-4-launch.mp4`; its `README.md` covers the pipeline.
- **Web encodes**: the films in `web/public/tapes/` are re-encoded for the web (libx264 CRF 25, `+faststart`), with 1280-wide JPG posters in `posters/`. `node video/shared/captions.mjs` writes the WebVTT files in `captions/`.
- **4.0 spotlights**: `video/spotlights/{judgements,recall,live,onboarding}/` are HyperFrames films on the launch engine, each in its own format (explainer, short story, conversation, kinetic poster). `video/spotlights/BRIEF.md` holds the readability rules. Each film's `narration.json` holds the lines and corner label, and `./produce.sh` stages the assets, voices the lines and renders `renders/keating-spotlight-<id>.mp4`; `--no-render` stops after the snapshots. The shared scripts are in `video/spotlights/shared/scripts/`. The product shots still come from `video/spotlight-<id>/shots.json`. `bash video/spotlights/publish.sh [id…]` writes the web encode, poster and captions.
- **Other films**: `video/spotlights/{manifesto,lesson,changelog}/` run on the same scripts in different formats. `manifesto` is a 16:9 brand film made of illustrations and type. `lesson` is a 9:16 two-voice Socratic micro-lesson. `changelog` is 1:1 kinetic type cut to the music's beat, with no voice. In `narration.json`, `output` names the render and `size` sets the frame. `video/spotlights/FILMS.md` is their brief.
- **Generated media for the spotlights**:
  - The illustrations in `video/spotlights/storyboard/` come from `gen-image.mjs` (OpenAI images).
  - The motion clips in `motion/` come from `gen-video.mjs` (fal: MiniMax H3 Max, Seedance 2.5 or Flux 3 image-to-video). `--aspect=9:16` makes portrait clips.
  - The music beds in `music/` come from `gen-music.mjs` (fal: Lyria 3.5).
  - The fal calls are paid and cached. `motion/ledger.json` logs every call, and a call that would pass `FAL_BUDGET` (default $20) is refused. The key is read at runtime from `FAL_KEY` or `skate get fal_api_key@secrets`.
  - Builds never regenerate media. Clips in `motion/rejected/` had garbled text or drifted off the palette, and are not used. H3 tends to turn the green sunburst yellow, so Seedance was used for the scenes where the sunburst dominates.
- **Social cuts**: `bash video/shared/social-cuts.sh` reframes the published web encodes for 9:16, 1:1 and 4:5 feeds with burned-in captions (`video/shared/social.mjs`). The cut windows are seconds into the encodes, so re-check them after a re-render.
- **Web walkthrough clips**: `node scripts/capture-web-clips.mjs [--only=web-landing,...]` records the steps in `scripts/web-clips.json` with headless Chrome against a disposable profile. Model replies come from the loopback `scripts/tui-demo-provider.mjs`, so no real key is used.
- **Terminal tapes**: use VHS v0.11.0. v0.12.0 renders nothing ([vhs#787](https://github.com/charmbracelet/vhs/issues/787)). If the prompt shows a literal `\[\]>`, put a directory with a plain `bash` symlink first on `PATH`. The camera should only see short `keating …` commands. The tape defines a `keating()` shell function inside `Hide`/`Show`, followed by `clear`, and runs its cleanup inside `Hide` too.
- **Where they appear**: product films belong on product and marketing surfaces such as `web/src/components/LandingFilms.tsx`. The learner docs have a short first lesson, an interface reference, setup guides, learning tasks, privacy, and troubleshooting. Do not add a film to a learner guide just because a matching asset exists. Retained tape assets are not current documentation placements; see `scripts/docs-site/README.md` for the editorial contract.

### Node Version
`package.json` specifies `engines: { "node": ">=22.19.0" }`. Bun is the primary runtime used in CI.

## Testing Strategy

Follows an **Antithesis-style** mindset: semantic system laws over brittle snapshots.

- **Property tests** (`fast-check`): randomized policies and topics should always produce coherent lesson plans, bounded scores, valid policy fields.
- **Fuzz tests**: random topic strings, random policies, repeated map generation should not crash.
- **Acceptance tests**: full artifact pipeline in a temp directory — verify plans, maps, benchmark reports, evolution reports, prompt-evolution artifacts, traces, and policy state are all created.
- **Deterministic stubs**: `test/helpers.ts` provides `stubBenchmarkResult()` and `createDeterministicBenchmark()` so the benchmark/evolution code is testable without an LLM.
- **Invariant helpers**: `policyIsBounded()`, `weightsAreNormalized()`, `benchmarkScoresAreBounded()` are used in tests to assert system laws continuously.

Tests use `bun:test` (not vitest/jest). Run with `bun test ./test/*.test.ts`.

## Prompt Evolution

`prompt-evolve` compares up to four revisions of a prompt template on 6 objectives: `voice_divergence`, `diagnosis`, `verification`, `retrieval`, `transfer`, `structure`. It never overwrites the source prompt. It writes:
- `.keating/outputs/prompt-evolution/<name>.md` (report)
- `.keating/outputs/prompt-evolution/<name>.evolved.md` (evolved snapshot)

Successive runs resume from the prior `*.evolved.md` artifact when available, so later edits to the source prompt are ignored until that file is removed. The report names the file it started from.

One scorer compares the whole run: a configured judgement model, or a keyword count when there is none. The selector is PROSPER-style: balanced multi-objective candidates beat narrow overfit edits. The winner is accepted only when it also scores higher than the prompt it started from. The CLI and the web share these rules in `shared/pedagogy/prompt-proposals.ts`.

## Devenv Environment

All system-level dev dependencies are managed by devenv (`devenv.nix`):
- **bun** — JS runtime, bundler, package manager
- **devenv tasks** — namespaced task runner (`keating:*`)
- **bun pm version** — canonical package-version bumps

Run `rtk devenv shell` (or direnv) to enter the environment. Devenv configures
pre-commit version, environment-documentation and artifact-atlas checks, and
pre-push root/web tests. The Radicle mirror hook is currently disabled.

For worktrees, sequential verification, mutation, releases, staging deployment,
promotion and monitoring, follow [operations.md](operations.md) and
`rtk bun scripts/ops.ts --help`. Use `keating:ops-verify` for repository checks;
`keating:verify` remains teaching verification. Preserve the existing hooks.

## Speech Module

Disabled by default. When `speech.enabled: true` in `keating.config.json`, a `keating_voice` tool is registered. In the Pi shell, it emits structured voice-tagged utterances (not audio), keeping the speech loop optional. In the web app, the same tool routes through Gemini Flash Live with actual audio output. The web app speech toggle is independent of CLI config.

## Commands Summary

```bash
# Core CLI commands
keating shell              # Launch Pi shell
keating setup [--yes]      # Interactive config setup
keating doctor             # Runtime diagnostic report
keating version            # Show current version
keating web [port]         # Start local web server

# Artifact generation
keating plan <topic>
keating map <topic>
keating animate <topic>
keating verify <topic>
keating explain <film.json> [--voice] [--no-render] # Narrated film about code; see code-explainers.md
keating codebase course <folder|address> [--seed TEXT] [--ref NAME] [--out DIR] [--json] # A whole course about a repository, as course.md and course.json; see codebase-courses.md
keating codebase why <file>[:<name>|:<line>[-<line>]] [--all] [--json] # Why code is there, from git; see codebase-history.md

# Evaluation & improvement
keating bench [topic]           # Summarize retrospective learner evidence and missing measurements
keating teaching-bench [--cases <json>] # Execute training episodes; never access holdout or activate
keating evolve [topic]          # Save unvalidated parameter proposals; active policy unchanged
keating prompt-evolve [prompt]  # Prompt evolution (default: "learn")
keating auto-improve [--cases <json>] # One skill proposal, fresh paired validation, sealed holdout, gated activation
keating auto-improve --force    # Override cooldown only; never reopen consumed holdout or bypass gates
keating learning-check start <fractions|loop-bounds> [--learner <id>]
keating learning-check show <id>
keating learning-check list
keating learning-check submit <id> <precheck|immediate|delayed|transfer> --answers '<json>' --assistance <none|assisted|unknown>
keating improve                 # Self-improvement proposal for a weak spot the benchmark measured
keating improve accept <id>     # Accept a pending improvement proposal
keating improve reject <id>     # Reject a pending proposal and restore the files it targeted
keating edit <file>             # Apply search/replace edit (stdin JSON or interactive mode)

# State inspection
keating policy             # Show active policy
keating trace [substring]  # Browse artifact traces
keating learner-state      # Learner profile
keating timeline           # Engagement timeline (spaced repetition)
keating due                # Topics due for review
keating feedback up|down|confused [topic] [--comment=...]
```

## Environment Variables

- `GEMINI_API_KEY`
- `OPENAI_API_KEY`
- `ANTHROPIC_API_KEY`

Keating tries the configured provider first, then falls back to OpenAI/Anthropic if the default key is missing.

### Web / Not Organic provider

The web app uses Not Organic for hosted inference, account-scoped wallets, and
credit checkout. The production web flow is a public PKCE client: its five-minute
capability is DPoP-bound to a non-extractable browser key, while product assertion,
Creem, Portkey, and wallet authority stay in the Not Organic deployment.

- `VITE_NOTORGANIC_ENABLED` — Public build flag controlling whether the hosted model and account surfaces are visible.
- `VITE_NOTORGANIC_PUBLIC_ISSUER` — Provider gateway origin.
- `VITE_NOTORGANIC_AUTHORIZATION_URL` — Provider portal `/authorize` endpoint.
- `VITE_NOTORGANIC_CLIENT_ID` — Exact Keating HTTPS or HTTP loopback origin; blank uses the current browser origin.
- `VITE_NOTORGANIC_REDIRECT_URI` — Exact same-origin callback URL; blank uses `/notorganic/callback` on the current browser origin.
- `VITE_NOTORGANIC_SCOPE` — Narrow public scopes, including `infer:balanced` for hosted chat.
- `VITE_NOTORGANIC_MAX_COST_MICROUSD` — Per-request browser inference ceiling.
- `NOTORGANIC_ENABLED` — Server switch for the Not Organic integration.
- `NOTORGANIC_ISSUER` — Server-only provider gateway origin, normally `https://api.notorganic.info`, without `/v1`.
- `NOTORGANIC_MAX_COST_MICROUSD` — Positive per-request reservation ceiling sent to the provider.
- `NOTORGANIC_ASSERTION_PRIVATE_KEY` — Adapter-owned Ed25519 product assertion key. Never expose it through a `VITE_*` variable.
- `NOTORGANIC_ASSERTION_KEY_ID` — Optional product assertion key id used by the deployment adapter.

The legacy same-origin Nitro transport still requires an authenticated middleware/plugin to provide
`event.context.notOrganicSessionAdapter`. It resolves the durable product
session, signs and exchanges the short-lived Keating assertion, and retains the
five-minute access token plus DPoP key server-side. Creem, Portkey, wallet
ledger, and webhook credentials belong to the Not Organic deployment, not
Keating.

## Important Files & Their Roles

| File | Purpose |
|------|---------|
| `keating.config.json` | Per-project runtime/model config. Gitignored in projects. |
| `chrysalis.config.json` | Repo-local config for Chrysalis/Pi tooling. |
| `SYSTEM.md` | System prompt sent to LLMs when Keating acts as a tutor. |
| `src/core/topics.ts` | Hardcoded topic definitions + domain keyword heuristics for fallback generation. |
| `src/core/policy.ts` | Default policy, clamping, signature hashing. |
| `src/core/project.ts` | Central artifact coordinator. All CLI and Pi commands funnel through here. |
| `src/core/animation.ts` | Hyperframes animation bundle generation with a model-generated scene and deterministic fallback. |
| `src/core/benchmark.ts` | Descriptive historical learner evidence; separate synthetic simulation mode for internal callers. |
| `src/core/teaching-evolution.ts` | Fresh episode artifacts and content-addressed active teaching revisions. |
| `src/core/learning-checks.ts` | Durable pre/post, delayed recall, and transfer assessment records. |
| `src/core/prompt-evolution.ts` | Prompt scoring + PROSPER selection. |
| `web/src/hooks/useKeatingAgent.tsx` | Web app state machine (Agent, sessions, speech, storage). |
| `web/src/keating/browser-tools.ts` | Web-ported tool definitions matching CLI capabilities. |
| `test/helpers.ts` | Deterministic benchmark stubs + property arbitraries + invariant helpers. |

## What NOT to Do

- Do not add a new topic without checking if domain-specific phase injections are appropriate (see `lesson-plan.ts`).
- Do not make benchmark or evolution code depend on LLM calls in tests — the test suite expects deterministic stubs.
- Teaching revision activation requires both independent behavior gates; a positive score delta or five feedback records is insufficient. Holdout families are consumed before use and need independent renewal. Pi episode tools are restricted to `plan`, `map`, `verify`, `quiz`, `grade_quiz`, and workspace-contained `read`.
- Keep synthetic/model-judged teaching behavior separate from actual learner assessments. Learning-check assistance is self-reported and revision exposure operator-recorded; neither establishes causal human effectiveness.
- Do not change `pi.registerCommand()` handler signatures without updating `src/core/commands.ts` which generates command help text.
- Do not assume the web build is just `vite build` — it is `vite build && npx nitro build`.
- Do not commit generated artifacts — `.keating/`, `dist/`, `web/dist/`, `web/.output/` are all gitignored.
