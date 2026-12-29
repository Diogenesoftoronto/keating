# Development

How to work in the Keating repository: the environment, the tasks, and what each of them does.

New here? [Build your first Keating workspace](https://dev.keating.help/getting-started/) goes through the first steps in order.

## Environment

**devenv** (`devenv.nix`) supplies the tools: Bun, Typst, uv, the Railway client and others. It works on Linux with an x86-64 processor and on Macs with Apple Silicon. Anywhere else it stops, because one of the tools (`similarity-ts`) is not built for it. There you can install Bun yourself and use the commands of the tasks directly.

```bash
devenv shell
devenv tasks run keating:install
```

The first command opens the environment and installs the [git hooks](#git-hooks). It does not install the packages. The second one does. Run it again whenever a lockfile has changed.

### Start one thing, not everything

Most work needs one task, such as `keating:web`. `devenv up` starts all of these at once: the web app on port 3000, the desktop app, the phone app in a browser on 8081, a shell and the terminal client, Storybook on 6006, Textbook on 6007, the blog, and the two documentation sites on 4190 and 4191.

**It also uploads your checkout to the public staging site**, with changes you have not committed, when your Railway login can reach the project. A checkout without such changes is then moved to production by itself after eight hours. To keep everything on your computer:

```bash
devenv --option env.KEATING_STAGING_ENABLED:string false up
```

[Operations](operations.md) describes staging and releases.

## Tasks

Every build, test, and release workflow is a **devenv task**, namespaced with `keating:` so task names never collide with devenv's built-ins or other projects.

```bash
devenv tasks list          # List all available tasks
devenv tasks run keating:test
devenv tasks run keating:web
```

A task takes named inputs, never plain arguments:

```bash
devenv tasks run keating:plan --input topic="linear algebra"
```

For everything else, call the command line itself: `bun src/cli/main.ts bench linear-algebra`. The [devenv documentation](https://devenv.sh/tasks/) explains tasks and their inputs.

### Install / bootstrap

| Task | Description |
|------|-------------|
| `keating:install` | `bun install` for the root (with `packages/*`, `desktop` and `mobile`), for `web/` and for `spikes/flue-host/`, which the web chat is built from |
| `keating:worktree` | Plan a fresh worktree, or prepare one with everything a build needs (`--input yes=true`) |

### Version sync

| Task | Description |
|------|-------------|
| `keating:version` | Show the current package version and Bun version commands. |
| `keating:bump-version` | Run `bun pm version` and sync manifests, e.g. `devenv tasks run keating:bump-version --input version=minor`. Commits and tags follow release checks. |
| `keating:sync-version` | Sync version numbers across all manifests and source files |
| `keating:check-version` | Verify all version strings are in sync (CI-friendly) |
| `keating:check-env` | Verify that `devenv.nix`, `web/.env.example` and `web/src/notorganic-provider/OPERATIONS.md` name the same Not Organic settings |

### Build

| Task | Description |
|------|-------------|
| `keating:build` | Build root TypeScript project (requires versions in sync) |
| `keating:build-app` | Build the command line, the terminal client and the chat app, as npm and the desktop app need them |
| `keating:generate-nodepod-boot` | Copy the core into the NodePod boot files. Run it after a change to `src/core`, `shared`, `pi/prompts` or `web/src/keating`, and commit what it writes |
| `keating:build-all` | Sync versions, build the root, check that the NodePod boot files are up to date, build the web app |
| `keating:study-analysis` | Regenerate the versioned paper analysis JSON and Markdown |
| `keating:paper` | Regenerate analysis and compile the published paper PDF |
| `keating:paper-check` | Compile the paper to `/tmp` without replacing the published PDF |

### Test

| Task | Description |
|------|-------------|
| `keating:test` | Run the root test suite (`bun test ./test/*.test.ts`) |
| `keating:test-web` | Run the web test suite |
| `keating:test-flue-host` | Build and test the host that runs web chats, with a stand-in for the model |
| `keating:test-flue-nodepod` | The same host inside a real NodePod |
| `keating:check-atlas` | Check that the catalogue of interactive replies still works |
| `keating:ops-verify` | Prepare generated files, then run the main suites one after another. `--input only=root,web` picks some |
| `keating:test-e2e` | A real session through Pi. It calls MiniMax, so it needs `MINIMAX_API_KEY` or the Skate entry `minimax@secrets`, and costs money |
| `keating:mutate` | Mutation tests with Stryker. `--input target=src/core/map.ts` tests one file thoroughly. Without a target it runs a smaller set over `src/core/` |
| `keating:test-python` | Run the Python suites in `scripts/training` and `scripts/report-site`. Tests that need `tinker_cookbook`, the Tinker SDK or Transformers are skipped |
| `keating:test-native-learning` | Native Pi/controller tests, source and training-export contracts, plus the separately pinned CPU observer/probe suites |
| `keating:research-preflight` | Read-only Tinker and Runpod capability checks using the named Skate entries |

Three files of the root suite call a real provider when they find a key for one in your environment. Unset such keys first if you do not want to pay for a test run. The [testing guide](TESTING.md) says which suites there are and what they prove.

### Notebooks

Marimo notebooks in `analysis/` explain the Python pipeline interactively — move a
slider, watch the chart move.

| Task | Description |
|------|-------------|
| `keating:notebooks` | Open `analysis/` in marimo's sandbox editor |
| `keating:python` | Python shell with pandas, matplotlib, NumPy, marimo, typer and httpx |
| `keating:tutormoments` | Fetch and checksum the untouched 520-moment vanilla release |

Each notebook is self-contained: a PEP-723 header names its own dependencies, and
uv builds a throwaway environment per notebook on first open. There is no shared
virtualenv to maintain and no `pip install` step. Every notebook explicitly includes
pandas, matplotlib and NumPy for experimentation. First use may download packages
and a uv-managed Python interpreter; subsequent runs reuse the cache.

See [benchmark datasets](benchmark-datasets.md) for the vanilla TutorMoments arm,
the separate synthetic Keating episodes, and complementary datasets. Open
`analysis/tutormoments_comparison.py` to inspect original versus adapted events.
Open `analysis/benchmark_sources.py` to browse all six pinned source resources.
Open `analysis/native_scenarios.py` to compare admitted starting states with the
original records, their private review material, and rejection counts. Open
`analysis/native_learning.py` for actual runtime event timelines, or
`analysis/observer_features.py` for the observer/probe workbench.
`analysis/native_pilot.py` compares paired conditions while retaining unattempted,
failed and unassessed episodes in its denominators.
`analysis/observer_capture.py` inspects actual frozen-observer measurements;
`analysis/native_update.py` compares the original and updated checkpoints using
preserved responses, independent reviews and completion-only probability graphs.
`analysis/user_model_evaluation.py` explores finite profiles, separate answer
holdouts and paired panel estimates using explicitly authored data. It contains
zero real respondents; see the [measurement contract](user-model-evaluation.md).
`analysis/profile_information.py` connects profile evidence to posterior updates,
predictive uncertainty and the value/cost of a next question using authored data.
`analysis/feature_hindsight_math.py` calls the real CPU loss kernel to compare
feature feedback, hindsight, ratio clipping and a logged-target reference term.
Its editable scores are authored; it also shows masked context tokens and the
effect of averaging each action's completion before averaging the batch.
`analysis/combined_reward_results.py` shows the [actual three-arm updates](native-combined-results.md)
on two native teaching actions, using a shipped numerical summary. Its offline
sliders expose feature, hindsight and anchor derivatives without dispatching work.
`analysis/checkpoint_behavior.py` shows the [fresh blinded comparison](checkpoint-behavior-results.md)
of all four saved samplers: 64 actual responses, category filters and paired
verdicts. The shipped report shows no observed improvement from these small updates.
`analysis/controlled_generation.py` compares saved SAE interventions with their baseline,
including exact text, token divergence, cutoff reasons and both blinded reviews.
It reads `docs/research-story/generation-examples.json`; until that reviewed export
exists, it displays the missing-input message without substituting synthetic results.
`analysis/source_supervision.py` reads the local TutorMoments aggregate manifests
and shows known labels, usable temporal targets, and group coverage by partition.
It checks the split digest and preserves empty calibration/test coverage. See the
[SAR importer](tutormoments-supervision.md) to build its input bundle.
Run `rtk python scripts/training/benchmark_sources.py fetch` inside the development
shell to populate its original-data cache, or use `verify` to check existing files.
The catalog distinguishes imported original data, authored adaptations, and
StudentSim's software documentation; it does not combine their evaluation scores.
Six more notebooks explain single steps of the training work: `benchmark_suites`,
`ppo_alignment`, `premature_answer_reward`, `sdpo_advantages`, `study_analysis`
and `training_pipeline`.

**Notebooks never spend.** Planning notebooks import the real lightweight planning
and validation functions. The feature/hindsight math notebook uses CPU Torch for
local derivatives, without model weights or hosted inference. No notebook
dispatches training or reads credentials. Dataset fetching is a separate explicit task.
`analysis/pilot_costs.py` prices a synthetic in-memory ledger; it never opens the
budget file and never calls `PilotBudget.reserve()`. Model execution is an explicit
CLI operation, with the cost boundaries described below.

### Native research workflow

The [durable pilot executor](native-pilot-executor.md) records selected slots
before dispatch and preserves interrupted attempts without silently rerunning
them. Its deterministic tests run under `keating:test-native-learning`, alongside
the [source SAR importer](tutormoments-supervision.md) and panel measurements.
The [MathDial importer](mathdial-supervision.md) preserves exact teacher-move
labels and grouped source splits. The [candidate-move comparison](native-action-search.md)
executes each alternative in its own Pi session while preserving the learner's
starting evidence. [Hindsight preparation](native-hindsight.md),
[feature-return construction](native-feature-rewards.md), and
[observer layer/intervention experiments](observer-experiment.md) have separate
interfaces so a successful mechanics check does not become a quality claim.
The [combined-loss contract](native-combined-loss.md) keeps action-feature and
hindsight terms separate and documents exactly what its reference term measures.
The [custom update consumer](native-custom-update.md) binds those objectives to
the pinned Tinker callback while rebuilding admission from original captures.
Its CPU sandbox tests exercise the real SDK's derivative transport with local
doubles; hosted updates remain a separate execution step.
The [bounded observer job](observer-experiment-job.md) runs exact layer/pooling
matrices and preserves partial results when a job ends early.
The [continual-learning contract](native-continual-learning.md) records actual
checkpoint ancestry, bounded replay selections and missing retention evidence.
The science tests use managed Python 3.13 for the pinned NumPy/scikit-learn
environments; `rtk uv python install 3.13` installs it if local uv policy requires
an explicit interpreter download.

The [stage-zero implementation map](plans/native-learning-stage-zero.md) records
what has run and what still needs model or human evidence. The
[first research cycle](native-research-run.md) connects the actual episode,
observer measurements, optimizer result and unchanged paired rubric scores. The
[scenario adapter guide](native-scenario-adapters.md) documents all five sources,
family exclusions, vanilla/reference comparisons and ignored raw-data artifacts.

```bash
# Inspect/admit source evidence; no models are called.
rtk proxy env -u PYTHONHOME -u PYTHONPATH python3 scripts/training/native_scenarios.py inspect
rtk proxy env -u PYTHONHOME -u PYTHONPATH python3 scripts/training/native_scenarios.py build --output .keating/native-learning/scenarios/my-development-run

# Verify named Skate credentials and account capabilities; no billable work.
rtk proxy env -u PYTHONHOME -u PYTHONPATH UV_MANAGED_PYTHON=1 uv run --script scripts/training/research_access.py

# Run production Pi plumbing with authored policies, then inspect/export receipts.
rtk proxy bun scripts/training/native_plumbing.ts ADMITTED_SCENARIOS.json NEW_OUTPUT_DIRECTORY 20
rtk proxy env -u PYTHONHOME -u PYTHONPATH python3 scripts/training/native_observer.py EPISODE.json --output NEW_OBSERVER_INPUT.json
rtk proxy env -u PYTHONHOME -u PYTHONPATH UV_MANAGED_PYTHON=1 uv run --script scripts/training/native_report.py EPISODE.json NEW_REPORT_DIRECTORY
```

The credential preflight loads `thinking_machines_api_key@default` and
`runpod_api_key@secrets` directly into memory. It emits names and sanitized account
metadata, never values. Use `skate list --keys-only` to inspect names; plain
`skate list` also prints values.

The [observer guide](observer-pipeline.md) supplies pinned model/dictionary
revisions and separate CPU-test/GPU-run commands. The
[Runpod job guide](observer-runpod.md) describes bounded extraction jobs,
local supervision, output collection and resource cleanup. The
[training export guide](native-training-exports.md) defines the original-token
capture and independent-review requirements. The
[Tinker update guide](native-tinker-update.md) documents dry planning and a single
reserved SFT, PPO or SDPO update. The [checkpoint comparison report](native-update-report.md)
explains the local plots and their evaluation limits. The [paired pilot guide](native-pilot.md) specifies
30 situations × two formats × three learner replicates and independent review.
No notebook dispatches these runs.
The approved research budget is one shared $100 cap across Tinker and Runpod,
with separately reserved suballocations for each bounded operation. The existing Inkling
pilot ledger is not reset or transferred to another experiment. The generic native
episode CLI enforces call/turn bounds but is not itself a provider-dollar ledger.

### Mobile (Expo / React Native)

| Task | Description |
|------|-------------|
| `keating:mobile` | Build, install, and launch the native Expo dev client on Android |
| `keating:mobile-start` | Start Metro for the installed native dev client |
| `keating:mobile-prebuild` | Generate the Android native project from Expo configuration |
| `keating:mobile-prebuild-clean` | Regenerate the Android native project (clean) |
| `keating:mobile-apk` | Build a locally installable Android debug APK |
| `keating:mobile-web` | Start the phone app in a browser on port 8081 |
| `keating:mobile-check` | Typecheck + test the React Native app |
| `keating:mobile-export` | Produce a production Android JS bundle locally |

### Desktop (Electron)

| Task | Description |
|------|-------------|
| `keating:desktop` | Build and start the desktop app against the development server of the web app |
| `keating:desktop-check` | Typecheck and test it |
| `keating:desktop-build` | Build its main process and prepare the web app for it |
| `keating:desktop-package` | Build the packages people install |
| `keating:desktop-package-smoke` | Put together an unpacked app to try on your computer |

### Web

| Task | Description |
|------|-------------|
| `keating:web` | Start the web app for development: the pages on port 3000 and the server routes on 4318, or the next free port |
| `keating:web-build` | Build the Keating web UI for production (vite + nitro) |
| `keating:web-preview` | Build and preview the Keating web UI production build |
| `keating:storybook` | Launch the Storybook component explorer |

`KEATING_WEB_DEV_PORT` and `KEATING_WEB_DEV_API_PORT` change the two ports. `bun run dev:client` in `web/` starts the pages alone, so everything that needs a server route fails there.

### Terminal component workshop

Textbook is the terminal counterpart to Storybook. Its browser workshop runs at
<http://127.0.0.1:6007>.

| Task | Description |
|------|-------------|
| `keating:textbook` | Start only the Textbook browser workshop |
| `keating:textbook-tui` | Browse the same stories in a native terminal |
| `keating:check-textbook` | Typecheck, discover, and render every story at 60×20 and 120×36 |

The [Textbook guide](../textbook/README.md) covers fixtures, adding stories, and
documentation visual coverage. Stories live in `textbook/`, use the production
OpenTUI components, and need no model provider or account credentials.

Run `devenv tasks run keating:docs-screenshots` to recapture all current
documentation images, update image dimensions and capture dates in the guides,
and rebuild the documentation site. It reuses the web app on port 3000 or starts
one temporarily. See the [capture guide](../scripts/docs-site/README.md#screenshot-contract)
for requirements and fixture boundaries.

### Product analytics

The event contracts, activation funnel, AI observability fields, survey plan,
privacy boundary, dashboards, and production validation checklist live in the
[PostHog operating plan](analytics/posthog-operating-plan.md). Update that plan
with any analytics behavior change so events keep a clear consumer and stable
meaning.

### Optional Arize AX observability

Arize is a separate, optional OpenTelemetry/OpenInference destination for
evaluation metadata and explicitly shared web-turn content. Its contract,
privacy boundary, relay schema, and verification scenarios live in the
[Arize integration plan](analytics/arize-integration-plan.md). It does not
replace PostHog, local `.keating/` artifacts, or browser session persistence.

Leave all `ARIZE_*` variables unset for ordinary local development: the root
observer and Nitro relay are inert, and `/api/observability/v1/arize/config`
reports that Arize is disabled. A configured deployment needs
`ARIZE_ENABLED=true`, `ARIZE_API_KEY`, and `ARIZE_SPACE_ID`; it may also set
`ARIZE_PROJECT_NAME`, `ARIZE_OTLP_ENDPOINT`, and the separately default-off
`ARIZE_EVALUATION_CONTENT_ENABLED=true`. `ARIZE_MAX_CONTENT_CHARS` and
`ARIZE_RATE_LIMIT_PER_MINUTE` set its limits. Set `ARIZE_TRUST_PROXY_IP=true` only
behind a deployment-controlled proxy that replaces caller forwarding headers.
Never use a `VITE_` prefix for these values or expose collector headers to the
browser.

Use the focused Arize tests for a safe local smoke check. They use a recording
export seam and validate disabled mode, strict relay parsing, span hierarchy,
and in-memory retry behavior without network credentials. A live AX trace and
evaluator mapping still require a non-sensitive synthetic turn plus operator
credentials after the production Nitro build is running.

### Teaching commands

These run the command line from the source. `bun src/cli/main.ts <command>` does the same and takes arguments. A topic is required where the table shows one.

| Task | Description |
|------|-------------|
| `keating:shell`, `keating:tui` | Start a teaching session, in Pi's interface or in Keating's own |
| `keating:doctor` | Check the installation |
| `keating:plan`, `keating:map` | Write a lesson plan or a concept map: `--input topic="fractions"` |
| `keating:verify`, `keating:animate` | Ask the model about the claims of a topic, or for an animated scene: `--input topic="fractions"` |
| `keating:trace` | List saved work, newest first |
| `keating:bench` | Describe the saved answers, ratings and remarks, and say what was not measured |
| `keating:evolve` | Write untested proposals for the teaching policy. The policy stays as it is |
| `keating:prompt-evolve` | Write revisions of the `learn` prompt beside it |
| `keating:teaching-bench` | Run the training cases of a case pack. It starts a model |
| `keating:auto-improve` | Test one proposed skill behind two gates. It starts a model |
| `keating:learning-check:start`, `:show`, `:list`, `:submit` | Measure what a person learned, with four checks over time |

### Sites and releases

| Task | Description |
|------|-------------|
| `keating:dev-site-build`, `keating:docs-site-build` | Build the developer handbook and the user documentation |
| `keating:blog-site-install`, `keating:blog-site-build` | Install and build the blog |
| `keating:blog-preview`, `keating:blog-publish` | Prepare a post, or publish it |
| `keating:release`, `keating:release-status` | Plan and publish a release, and watch it |
| `keating:staging-deploy`, `keating:staging-status`, `keating:promote-staging` | Staging and its way to production |

The last two rows change what other people see. Read [operations](operations.md) before you use them.

### Video

| Task | Description |
|------|-------------|
| `keating:video-intro` | Render the narrated Keating intro video |
| `keating:video-web-stitch` | Stitch captured web UI frames into `docs/assets/web-*.mp4` |

## Git hooks

`devenv shell` installs two git hooks for this repository. They run tasks:

- before a commit: `keating:check-version`, `keating:check-env` and `keating:check-atlas`
- before a push: `keating:test` and `keating:test-web`

The root suite can call a real provider when a key for one is in your environment; see [Test](#test).
