# Operations

This page is for two kinds of reader.

- **You serve the web app from your own computer.** Read [Serving the web agent](#serving-the-web-agent). You need an installed Keating and nothing else.
- **You maintain the Keating repository.** Start at [Maintaining the repository](#maintaining-the-repository): worktrees, checks, releases, staging and production.

## Serving the web agent

`keating web` serves the web app from your computer, together with the files of one project:

```bash
cd my-project
keating web
```

Then open <http://localhost:3000>. `keating web 8080` uses another port, and `--root=PATH` another folder.

The command needs the built web app. Keating from npm, pnpm or Bun brings it. The curl install and a fresh checkout do not, and there the command stops with "Could not find Nitro server". In a checkout, build it once:

```bash
bun install
bun install --cwd web
bun run build
node ./bin/keating.js web
```

### Who can reach it

**Only the computer it runs on.** `keating web` has no password, and no option to add one. `--listen=0.0.0.0` opens it on every network interface, and `NITRO_HOST` does the same. Then anybody who can reach the computer over the network can:

- open the app and use it. Their chats and their keys stay in their own browser, not in yours.
- read the files in your project folder, up to 2 MiB each. `/api/project-files/` leaves out `.git`, `node_modules` and what the `.gitignore` and `.ignore` at the top of that folder name. With `--no-ignore`, the ignored files can be read too. Files that hold secrets by custom, such as `.env`, `.npmrc`, private keys and the folders `.ssh` and `.aws`, are never handed out. A secret in any other file is.
- in [remote mode](#remote-mode), give work to your runtime. The server adds your token for whoever asks.
- use the other parts of the server, such as sharing a chat, which it then stores.

They cannot run commands on your computer or change its files. The server takes such requests only from the computer it runs on.

### Modes

The mode decides where code runs that the tutor wants to run. Choose one.

| Mode | Where it runs | What it needs |
| --- | --- | --- |
| `--browser-only-agent`, the default | In the browser, on the device of whoever is learning | Nothing |
| `--host` | On the computer that serves the app, with your permissions | `--allow-local-exec`, and a browser on that same computer |
| `--remote` | In a runtime service that you run | `--remote-endpoint=URL` |
| `--cloud` | Not available yet. It does what the default does | |

In every mode the tutor can read the files of the project folder.

In the default mode there are no native programs, no Docker, no access to the rest of the disk, no work that goes on after the page is closed, and no incoming connections. The tutor is told so, and says so when you ask for one of these.

### Host mode

```bash
keating web --host --allow-local-exec --root=/srv/my-project
```

The tutor can then run commands, and list, read, write and edit files in the project folder. `--host` alone is not enough: without `--allow-local-exec`, the app shows "Host execution unavailable". `--allow-local-exec` in another mode still lets the tutor run commands and write files on this computer.

- Requests from another computer are refused, and so are requests from another website in your browser. The page has to be open at `localhost`.
- Files, and the folder a command starts in, must be inside the project folder. A link that leads out of it is refused.
- A command is stopped after 30 seconds, or after as long as the tutor asks for, at most 120. Of each output stream, 512 KiB are kept.

**This is not a sandbox.** The command runs with your permissions and can reach whatever you can. Use it with a project and a model you trust. Do not put a reverse proxy or a tunnel on the same computer in front of it: to the server, every visitor would then be a local one.

### Remote mode

```bash
export KEATING_WEB_REMOTE_AUTH_TOKEN=...   # stays on the server
keating web --remote \
  --remote-provider=microsandbox \
  --remote-endpoint=http://127.0.0.1:8787
```

The browser does what it can and sends the rest to the server, which passes it on to your runtime. The runtime has to answer `POST <endpoint>/api/agent-runtime/execute` with a JSON body like this:

```json
{ "operation": "shell.exec", "payload": { "command": "ls", "args": ["-l"] } }
```

It can offer `runtime.ping`, `shell.exec`, `fs.list`, `fs.read`, `fs.write`, `fs.edit` and `source.diff`, or only some of them. The server removes the visitor's cookies and authorization. It adds `Authorization: Bearer <token>` with your token, `x-keating-agent-runtime-mode` and `x-keating-remote-provider`.

| Option | Variable | What it says |
| --- | --- | --- |
| `--remote-endpoint=URL` | `KEATING_WEB_REMOTE_ENDPOINT` | The address of the runtime. Without one, remote work is answered with 503. |
| `--remote-provider=NAME` | `KEATING_WEB_REMOTE_PROVIDER` | A name for it. `microsandbox` unless set. |
| `--remote-region`, `--remote-snapshot`, `--remote-cpu`, `--remote-memory`, `--remote-disk` | `KEATING_WEB_REMOTE_REGION` and so on | What the tutor is told about it. |
| | `KEATING_WEB_REMOTE_AUTH_TOKEN` | Your token. It never reaches the browser. |

`keating web --help` lists the options.

## Maintaining the repository

The commands below work in a checkout of Keating. [Devenv](https://devenv.sh) brings the tools at the versions the project uses: Bun, a compiler and Python for the native parts, the Railway CLI and the Android SDK. Enter it with `devenv shell`. You also need Git and an authenticated `gh`. Every operation has a direct form with `bun` and a task for Devenv, and both do the same.

Start with `bun scripts/ops.ts --help`. Every subcommand has `--help` and `--dry-run`. Worktree creation, releases, deployment and promotion print a plan unless passed `--yes`. Verification and mutation testing execute local checks by default. Status is read-only apart from a local observation cache.

Exit codes: **0** completed or valid plan; **1** failed; **2** invalid arguments or unmet precondition; **3** timeout or still pending. A release notes scaffold also returns 3 because preparation is incomplete. HTTP/version observations establish deployment identity, not authenticated, payment, provider or native-client functionality.

Public IDs, URLs, workflow filenames and the eight-hour promotion wait live in `scripts/ops/config.ts`. Credentials belong in the environment. `.keating/` is gitignored; verification logs live under `.keating/ops/verify-<timestamp>/` and the latest status observation is `.keating/ops/status.json`.

## Fresh worktree

```bash
bun scripts/ops.ts worktree /tmp/keating-release --branch release/next
bun scripts/ops.ts worktree /tmp/keating-release --branch release/next --yes
# Equivalent task (without yes=true, prints a plan):
devenv tasks run keating:worktree --input path=/tmp/keating-release --input branch=release/next --input yes=true
```

The path must not exist. The command fetches origin, creates a branch/worktree from `origin/main` (override with `--base`), sanitizes compiler include/library environment variables during the root install, validates the native node-pty artifact, installs web dependencies and generates Panda, installs Flue with its frozen lock, then builds root TypeScript and copies templates. It prints the prepared path and branch. It does not run tests.

Films, sounds and large images are not in Git. They are in a bucket, listed in `media.manifest.json`, and a fresh worktree does not have them. Web tests and pages that read one fail for that reason alone. Fetch them with `bun scripts/media.ts pull`, or only a part with `bun scripts/media.ts pull web/`. That needs the bucket credentials named at the top of the script.

If node-pty fails, the command retries install with `--ignore-scripts`, then rebuilds **in that worktree** with `env -u CPLUS_INCLUDE_PATH -u C_INCLUDE_PATH -u LIBRARY_PATH bun x node-gyp rebuild` from `node_modules/node-pty`. It requires `build/Release/pty.node` afterward and prints the exact worktree-specific remedy on failure. Enter Devenv for the compiler, Python and Node headers. Never copy a native binary from another checkout; existence checks alone do not establish ABI compatibility.

## Verification

```bash
bun scripts/ops.ts verify --dry-run
bun scripts/ops.ts verify
bun scripts/ops.ts verify --only root,contracts,typecheck
devenv tasks run keating:ops-verify --input only=root,contracts
```

Verification and the production web build check both committed NodePod mirror files against their inputs. Install the compiler with `bun install --cwd web --frozen-lockfile`. When a mirrored source changes, run `bun scripts/generate-nodepod-boot-files.ts` from the repository root and commit the generated changes alongside the source. Verification also generates web Panda, builds root TypeScript and copies the runtime templates that root tests import from `dist/`.

The `typecheck` group checks root, web, mobile and package tsconfigs. Root, package contracts, web, mobile, standalone Flue, and Flue persistence-contract tests run **sequentially** to avoid OOM. The final table records pass/fail counts and exact known failures. `.keating/ops/verify-*/` contains each phase's full output. Prerequisite build/codegen failures stop the run; after prerequisites, failed checks do not prevent later checks from running.

`scripts/ops/known-failures.json` records the baseline mobile native-core test and four Flue-host tests by suite, exact name, reason and date. Only exact known failures return 0, and they remain visibly listed. Missing summaries, unknown names, infrastructure errors and mismatched failure counts fail. Passing this baseline does not mean those five defects have been repaired. Update the file deliberately when a baseline failure is fixed or diagnosed.

Browser NodePod scenarios, provider E2E, desktop suites, research workloads, production builds and native platform builds are separate checks. `keating:verify` retains its teaching meaning; use **keating:ops-verify** for repository verification.

## Mutation testing

```bash
bun scripts/ops.ts mutate packages/learner-contracts/src/diagram.ts --dry-run
bun scripts/ops.ts mutate packages/learner-contracts/src/diagram.ts
bun scripts/ops.ts mutate src/core/example.ts --tests test/example.test.ts --threshold 70
devenv tasks run keating:mutate --input target=packages/learner-contracts/src/diagram.ts
# No target uses the repository stryker.config.json defaults:
devenv tasks run keating:mutate
```

Tests default to files directly importing the target, discovered with `rg`; supply `--tests` when coverage goes through an index/re-export or dynamic loading. Root targets whose tests import `dist/` need the root build first. Explicit targets enable every mutator type. Repository-wide runs retain the repository config's operator exclusions and print a warning that most mutator types are excluded; a high score under those exclusions is limited evidence. The command runner executes `bun test <files>` with quoted literal paths, uses an isolated sandbox under `/tmp`, and prints the score and survivors as `file:line mutator`. Reports and logs remain in the printed `/tmp/keating-stryker-*` directory. Zero valid mutants, infrastructure failure or a score below the threshold (default 60) returns 1.

TypeScript 7.0.2 is the native port and has no JavaScript `parseConfigFileTextToJson` API. Stryker's TSConfigPreprocessor otherwise crashes. Both configs deliberately set `tsconfigFile` to a **nonexistent** sentinel, `stryker-no-tsconfig.json`; Bun resolves source imports and normal typechecks run separately. Do not create that sentinel file. Ignore patterns begin with `/`: bare `src` would also exclude `packages/*/src`.

## Release

```bash
bun scripts/ops.ts release patch --title "Teaching fixes"
# Reviewed notes file contains the section body, without a version heading:
bun scripts/ops.ts release patch --title "Teaching fixes" --notes /tmp/release-notes.md --yes
bun scripts/ops.ts release --push --yes
bun scripts/ops.ts status --tag vX.Y.Z --wait
```

Preparation requires a clean tree, fetches origin and requires HEAD to descend from `origin/main`. It accepts patch/minor/major or an exact newer X.Y.Z. With `--notes`, it checks the current NodePod mirror with the installed web compiler, then inserts/replaces the `## X.Y.Z` changelog section, bumps via `bun pm version --no-git-tag-version`, synchronizes source/manifests and lock metadata, refreshes Bun's lock and the NodePod copy of the new version, checks graph changes, commits `Release X.Y.Z: <title>` through the existing hooks and creates annotated `vX.Y.Z`. The commit gate needs a usable GitNexus CLI and index. `.gitnexus/` is not in Git, so a fresh worktree has none and the release stops there. Make one first with `bunx gitnexus@latest analyze`. It does not push.

Without `--notes`, `--yes` writes a scaffold from commit subjects since the last tag and stops with exit 3 **before bumping, committing or tagging**. Review/edit the scaffold, save its reviewed body to a notes file, commit the reviewed changelog to restore a clean tree, then rerun with `--notes`. Notes containing TODO/scaffold markers are refused. Keep notes files outside the checkout or commit them; untracked files make the tree dirty.

What is written down between releases stands under `## Unreleased` at the top of the changelog. Move it into your notes file and delete that section before you commit, because the tool puts the new version above it and leaves it where it is.

Publishing is separate: `release --push --yes` fetches, rechecks cleanliness and fast-forward ancestry, requires the annotated current-version tag on HEAD, then pushes HEAD to main and the tag. Hooks remain enabled. If the second push fails, inspect the remote tag and retry only the missing publication. If preparation fails after writing versions, inspect its changes and complete normal checks/review before committing; never reset other sessions' work.

```bash
devenv tasks run keating:release --input version=patch --input title="Teaching fixes" --input notes=/tmp/release-notes.md --input yes=true
devenv tasks run keating:release --input push=true --input yes=true
```

`sync-version.ts --check` checks source manifests, each existing Bun workspace version against its own manifest, and package-lock's top-level/root-package version. Independently versioned packages keep their own versions. The old `.mjs` entry point delegates to the same implementation. Version checks never resolve dependencies or rewrite files.

## Status and monitoring

```bash
bun scripts/ops.ts status
bun scripts/ops.ts status --tag vX.Y.Z --wait --timeout 30m --interval 30s
devenv tasks run keating:release-status --input tag=vX.Y.Z --input wait=true
```

Run the wait command once in the background and retain its exit status. It queries GitHub Release and main CI runs, staging's HTML version and snapshot SHA, production's HTML `softwareVersion`, and the local candidate's age/eligibility. Wait mode prints changes only and finishes when the tag's Release workflow succeeds and clean staging serves the matching version **and commit**. Failed Release returns 1; pending/missing runs or mismatched staging return 3 at timeout. A tag's local commit is preferred for matching; when absent, the tag-filtered Release run supplies it. Missing observations stay unknown. Without `--tag`, `status` returns 1 when the latest Release or main CI run failed or an address did not answer, and 3 while one is still running. Green Release/staging does not establish production promotion, registry publication, Flatpak provenance or provider functionality.

## Staging deployment

```bash
bun scripts/ops.ts deploy-staging
bun scripts/ops.ts deploy-staging --yes
devenv tasks run keating:deploy-staging --input yes=true
```

The plan shows SHA, dirty state and Railway target IDs. The existing staging flow creates its bounded immutable snapshot, waits for its exact fingerprint and chat health, and publishes the promotion candidate/archive. Dirty previews remain ineligible. Uploads and deployment listing use explicit `--project`, `--environment`, `--service`; no per-directory `railway link` is required. If older CLI versions reject these flags, enter Devenv/use the pinned scheduler CLI rather than silently deploying to a linked target.

Before publishing a clean promotion candidate, staging sends an empty same-origin POST to the Jev relay. HTTP 401 means the request reached the API key check. You can run the same check against a hosted classroom. It uses no credentials or learner data.

```sh
bun scripts/openui-diagnostics/probe-decision-relay.ts https://chat.keating.help
```

Compatibility tasks `keating:staging-deploy`, `keating:staging-scheduler`, staging status tasks and `keating:promote-staging` retain their existing semantics.

**`devenv up` deploys to staging on purpose**, through `processes.staging`. It uploads the files on disk, uncommitted work included. To start the workspace without uploading anything, turn that process off:

```bash
devenv --option env.KEATING_STAGING_ENABLED:string false up
```

## Promotion and rollback

```bash
bun scripts/ops.ts promote
bun scripts/ops.ts promote --yes
bun scripts/ops.ts promote --now --yes
devenv tasks run keating:promote --input now=true --input yes=true
```

The plan shows the local candidate, its age versus eight hours, preliminary eligibility, and production's version from the latest status cache (with observation time; unknown before status runs). Applying invokes the existing local `promote-staging` flow, preserving archive checksums, clean committed-source identity, successful staging deployment, live fingerprint, health and persistent lease checks. `--now` bypasses age only. The local state directory and Railway worker state are separate: coordinate operators before local recovery; never run simultaneous local and hosted promoters or clear an unresolved lease blindly.

The hosted worker remains the normal hourly authority. To ask it for a gated check, use the existing `keating:promote-staging`; `--input now=true` requests immediate promotion. Submission/restart acceptance does **not** prove production has changed: inspect worker logs and production afterward.

Rollback must reference a full SHA previously promoted successfully by that same authoritative state store:

```bash
# Hosted worker request (a real outward action):
devenv tasks run keating:promote-staging --input now=true --input sha=<full-previously-promoted-sha>
```

For coordinated local recovery only, `bun scripts/promote-staging.ts promote --now --sha <full-sha>` uses local promotion history. Do not substitute a local history for the hosted worker's receipts. Inspect production and the in-flight operation before considering `release-lease --operation <exact-id>`. Never retry an uncertain upload without reconciling the retained lease/deployment first.

## Troubleshooting

- **node-pty:** use the printed sanitized rebuild command in the new worktree with Devenv's native toolchain. A missing `pty.node` is a hard failure.
- **Root tests cannot import dist:** run `bun x tsc -p tsconfig.json` then `bun scripts/copy-core-templates.ts`, or use ops verification.
- **Missing Panda/styled-system:** run `bun run --cwd web panda`; ops worktree/verify prepares it. Vite-only builds do not prove Nitro production builds.
- **Web test `Nitro's resolved development assets mount…` fails with `Cannot resolve module …/web/dist/index.html`:** the test needs a client build. `verify` builds it when `web/dist` is missing; otherwise run `bun x --cwd web vite build`.
- **Railway linkage:** ops staging targets explicit IDs. Inspect config and CLI version before any manual linking; never rely on another checkout's linkage.
- **Stryker TS7 API error:** keep the nonexistent sentinel and run typechecks separately; leading `/` on ignore patterns protects nested package source directories.
- **Unknown status or gh error:** authenticate `gh` for the configured repository and retry status. Keep workflow completion, staging identity and production identity as separate evidence.

Task inputs are decoded as JSON into argv inside TypeScript, never interpolated into shell commands. Optional `args`/`tests` arrays must be structured arrays, not strings containing shell text. Ordinary named inputs (`--input target=…`, `--input yes=true`) cover the common commands.
