# Configuration

Keating works without any of this: every setting has a default. Read the part you need.

- **You use Keating in a terminal.** Read [credentials](#credentials) to connect a model, [keating.config.json](#keatingconfigjson) to change a default for one project, and [environment variables](#environment-variables) for the rest.
- **You serve the web app yourself.** Read [Serving the web agent](operations.md#serving-the-web-agent). The variables of the hosted model, sign-in and checkout are in the [Not Organic operations guide](../web/src/notorganic-provider/OPERATIONS.md).
- **You change which models or services Keating offers.** Read [model and service defaults](#model-and-service-defaults). That part is for people who work on the code.

`keating doctor` prints the settings and the runtime that are in use.

## keating.config.json

Keating reads `keating.config.json` in the folder you start it from. If the file is missing, the first command that needs it writes one with the defaults. This is the whole file:

```json
{
  "pi": {
    "runtimePreference": "prefer-standalone",
    "defaultProvider": "openai",
    "defaultModel": "gpt-5.5",
    "defaultThinking": "medium"
  },
  "speech": {
    "enabled": false,
    "defaultVoice": "conversational",
    "fastModel": "gemini-3.1-flash-live-preview",
    "steeringModel": "default"
  },
  "debug": {
    "persistTraces": true,
    "traceTopLearners": 3,
    "consoleSummary": false
  },
  "apiRetry": {
    "maxAttempts": 4,
    "initialDelayMs": 750,
    "maxDelayMs": 30000,
    "rateLimitIntervalMs": 500,
    "jitterRatio": 0.2
  }
}
```

| Key | Default | What it does and accepts |
| --- | --- | --- |
| `pi.runtimePreference` | `prefer-standalone` | Which Pi runs the shell. `prefer-standalone` uses the `pi` on your `PATH`, or else the one that comes with Keating. `standalone-only` refuses to start without a `pi` of your own. `embedded-only` always uses Keating's. |
| `pi.defaultProvider` | `openai` | The provider to try first, for example `google`, `anthropic` or `notorganic`. See [credentials](#credentials). |
| `pi.defaultModel` | `gpt-5.5` | A model id of that provider. |
| `pi.defaultThinking` | `medium` | How much the model may reason: `off`, `minimal`, `low`, `medium`, `high` or `xhigh`. Not every model has every level. |
| `pi.packages` | not set | A list of [extra Pi packages](#extra-pi-packages). Leave it out to keep the packages you installed with Pi itself. |
| `speech.enabled` | `false` | Gives the tutor the [voice tool](#speech). |
| `speech.defaultVoice` | `conversational` | The voice named in its tags. |
| `speech.fastModel` | `gemini-3.1-flash-live-preview` | The model meant to speak. |
| `speech.steeringModel` | `default` | The model meant to supervise it. |
| `debug.persistTraces` | `true` | Saves a trace of every benchmark and evolution run. |
| `debug.traceTopLearners` | `3` | How many learners a benchmark trace lists. A number above 0. |
| `debug.consoleSummary` | `false` | Prints more when the shell starts. |
| `apiRetry.maxAttempts` | `4` | How often a request is tried in all. 1 to 8. |
| `apiRetry.initialDelayMs` | `750` | The first wait, which doubles with every try. 0 to 60000. |
| `apiRetry.maxDelayMs` | `30000` | The longest wait. 0 to 300000, and 0 means no limit. |
| `apiRetry.rateLimitIntervalMs` | `500` | The least time between the starts of two requests. 0 to 60000. |
| `apiRetry.jitterRatio` | `0.2` | How far a wait may differ at random, as a share of it. 0 to 1. |

- A value of the wrong type is replaced by the default. A retry number outside its range is moved to the nearest one allowed.
- If the server says how long to wait, that replaces the computed wait. `maxDelayMs` still limits it.
- If the file is not valid JSON, Keating says so, ignores all of it and uses the defaults.
- `keating login`, `keating setup` and `keating package` write to this file. `keating setup --yes` puts the provider, the model, the thinking level and the runtime back to their defaults without asking.
- `--provider`, `--model` and `--thinking` win over the file for one run. See [one run with another model](#one-run-with-another-model).

## Environment variables

Keating also reads a `.env` file in the folder you start it from. Set `KEATING_DEBUG=1` to see what it took from there. Keys of model providers are under [credentials](#api-keys).

| Variable | What it does |
| --- | --- |
| `KEATING_LEARNER_PROFILE` | The learner to use, like `--profile`. See [learner profiles](learner-profiles.md). |
| `KEATING_SHARE_ORIGIN` | Where the terminal app publishes a session you share. `https://keating.help` unless set. |
| `KEATING_COURSES_ORIGIN` | A Keating server whose public courses the terminal app lists beside your own. |
| `KEATING_OFFLINE=1` | `keating explain` may not call the voice service. See [code explainers](code-explainers.md). |
| `GITHUB_TOKEN` | `keating codebase` sends it to GitHub, which then answers more requests an hour. |

How the terminal app looks:

| Variable | What it does |
| --- | --- |
| `KEATING_THEME` | `light` or `dark`, when the guess is wrong. |
| `KEATING_EDITOR_MODE` | `vim` for Vim keys in the message field. Otherwise it has Emacs keys. |
| `KEATING_NO_MOTION=1` | No animation. `REDUCE_MOTION=1` does the same. |
| `KEATING_ASCII=1` | Plain characters only, for a font without the others. |
| `KEATING_LOGO_STYLE` | `braille`, `quadrant`, `half` or `ascii`: what the logo is drawn with. |
| `NO_COLOR` | No color. |

A judgement model gives a second opinion on the tutor's work. Every use of one is off until you turn it on, and each needs `keating login --judgement` first:

| Variable | What is judged |
| --- | --- |
| `KEATING_PROMPT_JUDGE=notorganic` | A prompt, in `keating prompt-eval` and `keating prompt-evolve`. Without it the score counts keywords. |
| `KEATING_GRADING_JUDGE=notorganic` | The marking of a quiz answer. |
| `KEATING_LESSON_PLAN_JUDGE=notorganic` | A lesson plan, in `keating plan`. |
| `KEATING_READINESS_JUDGE=notorganic` | What you are ready for, in `keating due --readiness`. |
| `KEATING_MEMORY_JUDGE=notorganic` | Whether an observation about you should be kept. |
| `KEATING_EVOLUTION_JUDGE=notorganic-exploratory` | The conversations of `keating auto-improve`. `keating auto-improve --help` has the details. |
| `KEATING_JUDGEMENT_MODEL` | Which judgement model answers. `keating auto-improve` needs an exact one, such as `jev-1.13.0`. |

[Judgement models](judgement-models.md) and [calibration](judgement-calibration.md) explain what such a judgement is worth.

## Credentials

You need one model provider. Either sign in with a Not Organic account, or set an API key.

### Sign in with Not Organic

```bash
keating login
keating shell
```

`keating login` opens an approval page in your browser. It then sets this project to `notorganic/inkling-2-small`. Choose another model with `--model=balanced`, `--model=mercury-2` or `--model=flint`. Flint is a preview, and the gateway has to offer it.

The sign-in lasts 300 seconds and cannot renew itself, so run `keating login` again when it has run out. It is stored in `.keating/pi-config/auth.json` in the project, readable by you alone, and bound to a key on this computer. Your password is never stored.

If the project is a Git repository, add `.keating/` to its `.gitignore`. Your credentials and your conversations are in that folder, and Keating does not add the line for you.

Over SSH, in CI, or wherever no browser can open, copy the address by hand:

```bash
keating login --manual
# Open the address it prints on any computer. Then paste the callback address,
# or its code#state part, back here.
```

Keating chooses this way by itself when there is no terminal or no display. `--headless` is another name for it.

| Command | What it does |
| --- | --- |
| `keating login --tutor` | Also asks for the [tutor consultation](#hosted-tutor-consultation). |
| `keating login --judgement` | Also asks for the judgement models above. |
| `keating auth status` | Says whether you are signed in and for how long. It never prints the credential. `keating login --status` does the same. |
| `keating logout` | Removes the sign-in from this project. |

`keating sync login` is a different sign-in. It keeps your terminal conversations, encrypted, in step with your account. See [account chat sync](chat-sync.md).

### API keys

Export the key, or put it in a `.env` file in the folder you start Keating from.

| Provider | Name in Keating | Variable |
| --- | --- | --- |
| Google | `google` | `GEMINI_API_KEY` or `GOOGLE_API_KEY` |
| OpenAI | `openai` | `OPENAI_API_KEY` |
| Anthropic | `anthropic` | `ANTHROPIC_API_KEY` or `ANTHROPIC_OAUTH_TOKEN` |
| OpenRouter, which has free models | `openrouter` | `OPENROUTER_API_KEY` |
| Zyphra | `zyphra` | `ZYPHRA_API_KEY` |
| MiniMax | `minimax` | `MINIMAX_API_KEY` |
| Inception | `inception` | `INCEPTION_API_KEY` |

You can also save a key without a variable. Type `/login` in the shell, or open the model picker or the settings in `keating tui`. Such a key goes into `.keating/pi-config/auth.json` too.

### Which one is used

Before the shell opens, Keating looks for a credential in this order and takes the first it finds:

1. the provider in `pi.defaultProvider`
2. Not Organic, while the sign-in is valid
3. Google, OpenAI, Anthropic, OpenRouter, Zyphra, MiniMax, Inception

If that is not the provider you configured, Keating says so and uses that provider's default model: `No credentials found for "openai". Using configured google credentials instead.` If you name a provider with `--provider`, Keating uses that one or stops.

## Setup

```bash
keating setup
keating doctor
```

`keating setup` asks for a provider, a model, a thinking level and a runtime, with the arrow keys and Enter. It offers Not Organic, OpenRouter, Zyphra, Inception, Google, OpenAI, Anthropic, MiniMax, or a provider you type in. It does not ask for a key: set one as above, or run `keating login`. In a script, `keating setup --yes` writes the defaults.

## Your name and portrait

The terminal app shows a name and a portrait beside your messages. Type `/setup` in `keating tui` to choose them, or use the command line:

```bash
keating profile --name="Ada Lovelace" --image=./portrait.png
keating profile --name="Ada Lovelace" --initials=AL
keating profile --learner      # Keating's own learner portrait
keating profile                # what is set now
```

An image is a local PNG, JPEG, GIF, BMP or TIFF of at most 5 MiB. It is read from your disk and not uploaded.

`--profile=ada` is something else. It selects a learner with a history of its own. See [learner profiles](learner-profiles.md).

## Extra Pi packages

The shell runs on Pi, and Pi packages add tools to it.

```bash
keating package recommended
keating package add npm:pi-subagents
keating package list
keating package remove npm:pi-subagents
```

In the shell the same command is `/packages`. The list is kept in `pi.packages` and takes effect the next time you start the shell.

A package is other people's code, and it runs with your permissions. Read it before you add it.

## Speech

Speech in the terminal is off. With `speech.enabled` set to `true`, the tutor gets a tool named `keating_voice`. It returns text with voice tags, not sound:

```text
[voice voice=conversational tags=question,verify pace=normal affect=curious] What would you expect to happen next?
```

`fastModel` and `steeringModel` name the models such a voice is meant for. Nothing in the shell calls them.

The web app has speech of its own, and these settings do not change it. By default it speaks with the voice of your device. You choose another one in its settings.

## One run with another model

Whatever begins with a dash goes to Pi, so its own options work too:

```bash
keating --list-models                                  # models you have a credential for
keating shell --provider google --model gemini-3.5-flash
keating shell --thinking high
keating shell --continue                               # go on with the last conversation
```

### Mercury 2 for text chat

For account-backed web chat, sign in to Not Organic and select **Not Organic → Mercury 2** (or **Mercury 3**). The picker offers each one when the gateway's `/v1/models` lists it for your account. The gateway owns authorization, credit metering, and the upstream credential. On the command line:

```bash
keating login --model=mercury-2
keating shell --provider notorganic --model mercury-2 --thinking low
```

Mercury 2 accepts text input only. Its `instant` and `low` [reasoning efforts](https://docs.inceptionlabs.ai/capabilities/reasoning-efforts) suit short interactive turns.

Inception announced that its own API would stop answering after December 28, 2026 ([service dates](https://docs.inceptionlabs.ai/support/wind-down)). Keating still offers it as a provider, with `INCEPTION_API_KEY`. If your key no longer works, use Mercury 2 through Not Organic.

### Hosted tutor consultation

`consult_tutor` lets the main model ask Humans& Ampersand Tutor for advice in text, through `POST /v1/tutor/consult` on Not Organic. The advice goes back to the main model. It does not run anything and does not change what Keating knows about you. Only the question and the optional context are sent, at most 6,000 bytes together. The provider keeps the consultation, and there is no way to delete it yet.

It needs its own permission, `infer:ampersand-tutor-v0.1`, and is paid for by use. On the command line, `keating login --tutor` asks for it. You can add `--model=balanced` or `--judgement`. The web app does not ask for this permission yet, so the tool does not appear there.

The gateway must also offer the tutor. That is decided on its side, with a server-only `AMPERSAND_API_KEY`.

## Model and service defaults

The rest of this page is for people who work on the code. `packages/runtime-config` owns mutable **public** model and service defaults. It exports TypeScript source with no build step, filesystem access, environment reads, credentials, or application imports. Platform adapters read environment variables and persisted settings and supply overrides at their existing boundaries.

| Value | Module in `packages/runtime-config/src/` |
| --- | --- |
| Role defaults, ordered setup and live choices, speech, image and judgement choices, discovery preferences | `models.ts` |
| Public service origins, provider endpoints, API versions | `services.ts` |
| Not Organic consent and explicit capability scopes | `oauth.ts` |
| Which Not Organic models count as ordinary text and share `infer:text` | `text-scope.ts` |
| How new releases of a model family are ranked | `model-families.ts` |
| Public reservation ceilings in micro-USD, and the token limits of the judgement models | `budgets.ts` |

The package index re-exports those modules. CLI and core code and the learner contracts use relative `.js` imports, as the TUI's learner-contracts bridge does. The root TypeScript build includes the sources and emits them under `dist/packages/runtime-config`. The npm `files` entry for `dist/` includes them without publishing a private workspace dependency. Web uses `file:../packages/runtime-config`. Mobile uses `workspace:*`, and its Metro resolver handles the `.js` specifiers in the sources.

### Changing a default

Add an ID once to the private registry `packages/runtime-config/src/model-identities.ts`, then point the appropriate `DEFAULT_MODELS` role at it. Consumers import role defaults and `MODEL_CHOICES`, `LIVE_MODEL_CHOICES`, `MODEL_PREFERENCES`, `IMAGE_MODEL_IDS`, or the Not Organic model lists. The value-named `MODEL_IDS` namespace is private. Its only public representation is the `RuntimeModelId` union type.

Keep intentional platform differences: the CLI selects GPT-5.5 for OpenAI, while mobile selects GPT-5.4. For Not Organic, the web app selects GPT-6 Luna, and the CLI and mobile select Inkling 2 Small. The setup and live lists put their role default first, and mobile fallback IDs, keys and display names follow `DEFAULT_MODELS.mobile`. Setup labels and default live labels are resolved centrally from the selected role ID. Change curated preferences and alternative choices in the same module. Provider discovery still owns availability, pricing, capabilities and other metadata, so updating an ID does not make it available to a particular account. The descriptor of the Google speech provider keeps its shipped order, older model first. Live recommendations and session defaults use the separate live role.

Precedence is explicit request selection, then persisted settings, then the platform's supported deployment environment override, then the canonical default. Only adapters that already expose a deployment override read one. Adding an ID does not introduce a new environment variable. Empty optional scope overrides mean "derive the default". Validation of issuer activation, HTTPS, DPoP, PKCE and cost ceilings still applies. Server authorization and enforced ceilings constrain requests whatever the client is configured to do.

The checked-in `keating.config.json` deliberately selects Not Organic `balanced` and the embedded runtime. `chrysalis.config.json` deliberately pins GPT-5.4. It is an explicit project override and is not silently upgraded to the CLI default.

### Adding a Not Organic model

1. Define the ID in the private model registry and add it to `NOTORGANIC_CHAT_MODEL_IDS` or `NOTORGANIC_IMAGE_MODEL_IDS`.
2. Add the corresponding metadata entry to the Not Organic adapter's picker. The web configuration test checks that the chat picker's IDs equal the consent list.
3. Verify the provider route, deployment allowlist, billing limits and privacy requirements. Ordinary text aliases belong to the explicit `NOTORGANIC_ORDINARY_TEXT_MODELS` list in `text-scope.ts` and to the provider's matching `ORDINARY_TEXT_MODEL_ALIASES`. They share `infer:text`, so a release alone needs no new permission. A different or unreviewed privacy boundary keeps its separate `infer:<id>` scope. Unknown aliases fail closed for `infer:text`.

`buildNotOrganicScope({ models, capabilities })` produces sorted, deduplicated inference scopes plus the capabilities you ask for. Ordinary text models map to `infer:text`. Image, realtime, judgement, tabular, tutor and preview permissions remain separate. The browser asks for these capabilities by default:

- `wallet:read`, `usage:read` and `billing:checkout`, for the account
- `web:search` and `web:fetch`, for web search
- `realtime:connect`, for live conversation
- `extraction:run`, for [learning extraction](learning-extraction.md)

Web search and learning extraction are on after sign-in and can be turned off in Settings. Exact legacy model grants remain valid for their own models. Selecting a text model does not require the web search permissions, and those tools keep requiring their own. The CLI and mobile keep their narrower sign-in.

`VITE_NOTORGANIC_SCOPE` is optional. If it is absent, blank or only spaces, the derived scope is used. A value replaces the derived scope and is not added to it. Either way, the browser also asks for `sync:key:read`, `sync:read` and `sync:write`, which keep conversations in step between devices. In production, Keating turns ordinary model scopes of an old override into `infer:text` and keeps the capabilities already granted. Clients configured by third parties are not changed. A token that leaves out an explicitly requested permission is still reported as an incomplete connection.

Flint is a dormant preview registered as `notorganic/flint`. Its provisional `contextWindow: 12288` and `maxTokens: 4096` describe the prepared serving profile and have not been verified on a GPU. It uses Chat Completions, fixed greedy decoding, and `max_completion_tokens`. The browser offers it only after a consented gateway lists `flint` in `/v1/models`. Existing sessions gain no scopes. Once the provider's operator has validated the worker, routed the public name `flint` to the upstream `flint-multichannel`, set a price and enabled the alias, CLI users ask for consent with `keating login --model=flint` and run `keating shell --provider notorganic --model flint`. No Runpod URL or credential belongs in Keating's browser configuration. Registration alone does not activate or verify inference.

### Existing browser sessions and rollout

This section describes the Not Organic gateway, whose code is in another repository. Check it there before you act on it.

Deploy provider support for `infer:text` before releasing a browser change that relies on it. When a signed-in user selects or sends with an ordinary model that an old grant does not cover, Keating requests one DPoP-bound refresh without a `scope` parameter and adopts only the provider's response. It never adds permissions to local session storage itself. Pending refreshes are deduplicated, and sign-out or a newer model or session prevents a stale response from restoring a session or displaying an old prompt. A transient refresh failure keeps the selected model without presenting consent as a connection fix. Sending retries and reports the renewal error.

The provider has a separate, **default-disabled** source policy, `GatewayConfig.legacyKeatingTextScopeMigration = { enabled: true, createdBeforeMs }`. An operator must review it and activate it with a fixed historical cutoff. It applies only to registered production Keating origins and eligible historical personal device grants, not to third-party, delegated, organization, or unknown privacy grants. Existing non-text permissions are preserved exactly. Stored legacy grants and explicitly narrowed refreshes remain unchanged. `docs/named-text-models.md` in the provider's repository covers eligibility and rollback.

With that policy enabled, eligible signed-in browsers switch ordinary models without another approval. Without it, or for an ineligible or expired grant, one explicit authorization is still required. After that, ordinary models share `infer:text`.

Browser, CLI and mobile account requests keep the reservation ceiling of 100000 micro-USD ($0.10). The server deployment ceiling remains 50000 ($0.05). These are reservation ceilings, not prices. Pack and plan catalogs are owned separately.

### Intentional pins and verification

Keep historical benchmarks and blog records, smoke and Storybook fixtures, frozen local model revisions and hashes, experiment identities and caps, and protocol and schema versions pinned. Changing a public default must not change a calibration identity, an offline download revision, the Julia manifest, or the Needle contract. Exact file and literal exceptions in `test/config-hygiene.test.ts` document such pins and UI or provider protocol names. Active defaults must not be disguised as fixtures.

Run the runtime-config package test, the relevant consumer tests and the package's TypeScript check. `bun scripts/check-env-docs.ts` checks the environment variables that Devenv, `web/.env.example` and the Not Organic operations guide share. The guardrail in `test/config-hygiene.test.ts` scans string literals and template segments in application and package source, ignores comments and module paths, and proves detection with a synthetic new model ID. It also recognizes private registry IDs from providers outside its model-name patterns, and rejects value-named model references.

Scripts and research remain outside this package. Historical benchmark, calibration, smoke, and frozen offline identities must retain their original IDs. Script defaults such as `scripts/context-window/providers.ts` need a separately reviewed migration rather than silently inheriting a changing application role. Pack and plan catalogs, protocol versions, experiment ledgers and artifact hashes keep their existing authorities.
