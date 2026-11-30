# Runtime configuration

`packages/runtime-config` owns mutable **public** model and service defaults. It
exports TypeScript source with no build step, filesystem access, environment
reads, credentials, or application imports. Platform adapters read environment
variables and persisted settings and supply overrides at their existing boundaries.

| Value | Canonical module |
| --- | --- |
| Role defaults, ordered setup/live choices, speech/image/judgement choices, discovery preferences | `packages/runtime-config/src/models.ts` |
| Public service origins, provider endpoints, API versions | `packages/runtime-config/src/services.ts` |
| Not Organic model consent and explicit capability scopes | `packages/runtime-config/src/oauth.ts` |
| Public reservation ceilings in micro-USD | `packages/runtime-config/src/budgets.ts` |

The package index re-exports those modules. CLI/core code and learner contracts
use relative `.js` imports, as the TUI's learner-contracts bridge does. Root
TypeScript includes the sources, emitting them under `dist/packages/runtime-config`;
the npm `files` entry for `dist/` includes them without publishing a private
workspace dependency. Web uses `file:../packages/runtime-config`. Mobile uses
`workspace:*`; the existing Metro resolver handles source `.js` specifiers.
No new Metro configuration or separate package build is needed.

## Changing a default

Add an ID once to the private `packages/runtime-config/src/model-identities.ts` registry, then point the
appropriate `DEFAULT_MODELS` role at it. Consumers import role defaults and
`MODEL_CHOICES`, `LIVE_MODEL_CHOICES`, `MODEL_PREFERENCES`, `IMAGE_MODEL_IDS`, or
the Not Organic model lists. The value-named `MODEL_IDS` namespace is private;
its only public representation is the `RuntimeModelId` union type.

Keep intentional platform differences: CLI OpenAI currently selects GPT-5.5,
while mobile selects GPT-5.4. The setup and live lists put their role default
first, and mobile fallback IDs,
keys and display names follow `DEFAULT_MODELS.mobile`. Setup labels and default
live labels are resolved centrally from the selected role ID. Change curated
preferences and alternative choices in this same module; provider discovery
still owns current availability, pricing,
capabilities and other metadata. Updating an ID does not establish availability
for a particular provider account. The Google speech-provider descriptor retains
its shipped legacy-first display order; live recommendations and session defaults
use the separate live role, preserving that intentional surface distinction.

Precedence is explicit request selection, then persisted settings, then the
platform's supported deployment environment override, then the canonical default.
Only adapters that already expose a deployment override read one; adding an ID
does not introduce a new environment variable. Empty optional scope overrides
mean “derive the default.” Existing validation for issuer activation, HTTPS,
DPoP, PKCE and cost ceilings still applies. Server authorization and enforced
ceilings constrain requests regardless of client configuration.

The checked-in `keating.config.json` deliberately selects Not Organic `balanced`
and embedded runtime mode. Its copied speech model now inherits the same
canonical default. `chrysalis.config.json` deliberately pins GPT-5.4; it is an
explicit project override and is not silently upgraded to the CLI default.

## Adding a Not Organic model

Flint is a dormant preview registered as `notorganic/flint`. Its provisional
`contextWindow: 12288` and `maxTokens: 4096` describe the prepared serving profile;
they have not been GPU-verified. It uses Chat Completions, fixed greedy decoding,
and `max_completion_tokens`. The browser offers it for selection only after a
consented gateway lists `flint` in `/v1/models`. Existing sessions gain no scopes.

After the provider operator validates the worker, provisions the private route
from public `flint` to upstream `flint-multichannel`, establishes pricing and
explicitly enables the gateway alias, CLI users can request fresh consent with
`rtk bun src/cli/main.ts login notorganic --model=flint`, then run
`rtk bun src/cli/main.ts shell --provider notorganic --model flint`.
No Runpod URL or credential belongs in Keating's browser configuration.
Registration alone does not activate or verify inference.

1. Define the ID in the private model registry and add it to `NOTORGANIC_CHAT_MODEL_IDS` or
   `NOTORGANIC_IMAGE_MODEL_IDS`.
2. Add the corresponding metadata entry to the Not Organic adapter's picker.
   The web configuration test checks that chat picker IDs equal the consent list.
3. Verify the provider route, deployment allowlist, billing limits and privacy /
   processing requirements. Ordinary text aliases belong to the explicit
   `NOTORGANIC_ORDINARY_TEXT_MODELS` list and the provider's matching
   `ORDINARY_TEXT_MODEL_ALIASES`. They share `infer:text`; a release alone needs
   no new permission. A different or unreviewed privacy boundary keeps its
   separate `infer:<id>` scope. Unknown aliases fail closed for `infer:text`.

`buildNotOrganicScope({ models, capabilities })` produces sorted, deduplicated
inference scopes plus explicitly requested capabilities. Ordinary text models
map to `infer:text`; image, realtime, judgement, tabular, tutor and preview
permissions remain separate. The browser default no longer requests Flint.
The default capabilities include web search (`web:search`, `web:fetch`) and
Clairic learning extraction (`extraction:run`); both are on after sign-in and
can be turned off in Settings (see `docs/learning-extraction.md`).
Exact legacy model grants remain valid for their own models. Text model selection
no longer requires optional web search/fetch permissions; those tools continue to
require their own scopes. CLI and mobile retain their existing narrow login
flows; this browser migration does not broaden them.

`VITE_NOTORGANIC_SCOPE` is optional. Absent, blank or whitespace-only values use
the derived scope. A non-empty value is not unioned with defaults. Fresh
production Keating browser authorization normalizes ordinary model scopes from
legacy overrides to `infer:text` and retains existing granted capabilities.
Third-party configured clients are not normalized. A token omitting an explicitly
requested permission is still reported as an incomplete connection.

### Existing browser sessions and rollout

Deploy provider support for `infer:text` before releasing this browser change.
On selecting or sending with an ordinary model missing from a legacy grant,
Keating requests one DPoP-bound refresh without a `scope` parameter and adopts
only the provider response. It never adds permissions to local session storage
itself. Pending refreshes are deduplicated, and sign-out or a newer model/session
prevents a stale response from restoring a session or displaying an old prompt.
A transient refresh failure keeps the selected model without presenting consent
as a connection fix; sending retries and reports the renewal error.

The provider has a separate, **default-disabled** source policy,
`GatewayConfig.legacyKeatingTextScopeMigration = { enabled: true, createdBeforeMs }`.
An operator must explicitly review and activate it with a fixed historical cutoff.
It applies only to registered production Keating origins and eligible historical
personal device grants, not third-party, delegated, organization, or unknown
privacy grants. Existing non-text permissions are preserved exactly. Stored
legacy grants and explicitly narrowed refreshes remain unchanged. See provider
`docs/named-text-models.md` for eligibility and rollback details.

With that policy enabled, eligible already-signed-in browsers switch ordinary
models without another approval. Without it, or for an ineligible/expired grant,
one explicit authorization is still required; subsequent ordinary models share
`infer:text`. No source change here activates the policy, rewrites a live grant,
changes billing limits, or deploys either application.

The former code fallback included `infer:image`, but Devenv and `.env.example`
overrode it with a handwritten scope that omitted image consent. This migration
keeps the **code default**, including `infer:image`, and makes both environment
values empty. This deliberately repairs that environment discrepancy; all model
IDs, URLs, request headers and numeric defaults retain their previous values.

Browser, CLI and mobile account requests retain the 100000 micro-USD reservation
ceiling ($0.10); the server deployment ceiling remains 50000 ($0.05). These are
reservation ceilings, not prices. Pack/plan catalogs remain independently owned.

## Intentional pins and verification

Keep historical benchmarks/blog records, smoke/Storybook fixtures, frozen local
model revisions and hashes, experiment identities/caps, and protocol/schema
versions pinned. In particular, changing a public default must not change a
calibration identity, offline download revision, Julia manifest, or Needle contract.
Exact file/literal exceptions in `test/config-hygiene.test.ts` document such pins
and UI/provider protocol names; active defaults must not be disguised as fixtures.

Run the runtime-config package test, relevant consumer tests and package
TypeScript checks. `bun scripts/check-env-docs.ts` checks the environment variable
contract shared by Devenv, `web/.env.example` and the Not Organic operations guide.
The guardrail scans non-test source literals and template segments, ignores
comments/module paths, and proves detection with a synthetic new model ID.
It also recognizes private registry IDs from providers outside its model-name patterns.

Scripts and research remain outside this runtime migration. Historical benchmark,
calibration, smoke, and frozen offline identities must retain their original IDs;
script defaults such as `scripts/context-window/providers.ts` need a separately
reviewed migration rather than silently inheriting a changing application role.
Pack/plan catalogs, protocol versions, experiment ledgers and artifact hashes keep
their existing authorities. The guardrail scans application/package source and
rejects value-named model references there, while documenting exact frozen data
and non-model UI/protocol strings as exceptions. Linking this guide from
`docs/agent-reference.md` and regenerating the NodePod bootstrap remain OPS work.

### Mercury 2 for text chat

For account-backed web chat, sign in to Not Organic and select **Not Organic →
Mercury 2** (or **Mercury 3**). The picker offers each one when the gateway's
`/v1/models` lists it for your account.
The gateway owns authorization, credit metering, and the upstream credential.
For the account-backed CLI, use `keating login --model=mercury-2` followed by
`keating shell --provider notorganic --model mercury-2 --thinking low`.

For direct access, select **Inception** and **Mercury 2** and connect an
Inception API key with access to `mercury-2`. On the CLI, set
`INCEPTION_API_KEY` and choose Inception in `keating setup`. This sends chat
and tool calls to Inception using your key. Judgement models keep their own
configuration. The Not Organic defaults stay GPT-6 Luna on the web and
Inkling 2 Small on the CLI.

Mercury 2 accepts text input. Its `instant` and `low` reasoning efforts suit
short interactive turns. Inception says its direct API will stop serving
requests after **December 28, 2026**. [Reasoning effort](https://docs.inceptionlabs.ai/capabilities/reasoning-efforts)
and [service dates](https://docs.inceptionlabs.ai/support/wind-down).

### Hosted tutor consultation

Keating's web app defaults to `gpt-6-luna` (GPT-6 Luna) through Not Organic
Responses. Inkling 2 Small and Inkling Small (`balanced`) remain available
for saved sessions and explicit selection.

`consult_tutor` lets the main model ask Humans& Ampersand Tutor for text advice
through `POST /v1/tutor/consult` on Not Organic. Advice is returned to the main
model; it does not execute actions or update learner state. It sends only the
explicit question and optional context, with a 6,000 UTF-8 byte combined limit.
The provider retains the isolated consultation session; no deletion lifecycle
is currently implemented. It uses a separate, metered capability
`infer:ampersand-tutor-v0.1`; existing account grants are never expanded locally.
Browser users need fresh consent. CLI users opt in with `keating login --tutor`
(optionally combined with `--model=balanced` or `--judgement`).

The gateway must be deployed with server-only `AMPERSAND_API_KEY` and the tutor
alias enabled before the tool can succeed. Inkling 2 Small separately requires
the named route to be published and enabled upstream. Source defaults and
model discovery do not establish successful live inference.
