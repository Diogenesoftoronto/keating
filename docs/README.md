# Documentation

Guides for learners are at [docs.keating.help](https://docs.keating.help). The developer handbook is at [dev.keating.help](https://dev.keating.help). The documents here go further into single things.

| You want to | Begin with |
| --- | --- |
| learn with Keating in a terminal | [Tutorial](TUTORIAL.md) |
| study a repository or a paper | [Learn a codebase](codebase-learning.md), [Open papers](open-papers.md) |
| know how Keating works | [Architecture](ARCHITECTURE.md) |
| change something in it | [Development](DEVELOPMENT.md), [Testing](TESTING.md) |
| run it on a server of your own | [Operations](operations.md#serving-the-web-agent) |
| look up a command, a setting or a file | [Agent reference](agent-reference.md), [Configuration](configuration.md) |
| see what was tested, and what that showed | [Research and records](#research-and-records) |

## Guides

- [Tutorial](TUTORIAL.md): your first hour with Keating in a terminal.
- [Learn a codebase](codebase-learning.md): what you can do with a repository, on the web and in the terminal, and how it works.
- [Open papers](open-papers.md): the list of papers that Keating has prepared, and how to add one.
- [Code explainers](code-explainers.md): make a narrated film about code.
- [Study rooms](study-rooms.md): learn with others, with a teacher if you like.
- [Learner profiles](learner-profiles.md): several learners on one computer, in the terminal.
- [Judgement models](judgement-models.md): the model that checks the tutor's replies.
- [Publish a blog post to Keating](publishing-blog-to-keating.md): from your own AT Protocol repository.

## Run it, and work on it

- [Development](DEVELOPMENT.md): the environment, the tasks, and what each of them does.
- [Testing](TESTING.md): the rules that must always hold, and which tests to run.
- [Operations](operations.md): serve the web app yourself; and worktrees, checks, releases, staging and production.
- [Configuration](configuration.md): the settings, keys and environment variables, and the model defaults.
- [Agent reference](agent-reference.md): every command, file and rule, for coding agents and for people.
- [Public endpoints](public-endpoint-security.md): what the server limits, and how.
- [Web asset delivery](web-asset-delivery.md): pictures and other files of the web app.
- [Similarity report](SIMILARITY_REPORT.md): duplicate code that was looked at, and what was decided.
- [RunPod](runpod-benchmarks.md): run Keating's analysis on a rented computer.

## How it works

### The whole

- [Architecture](ARCHITECTURE.md): the parts, which of them ask a model, and what may cross from one to another.
- [Visual architecture](VISUAL-ARCHITECTURE.md): what Keating draws, where each picture comes from, and what checks it.
- [Memory and evolution](memory-and-evolution.md): what is remembered about a learner, how it reaches the tutor, and how the tutor's own instructions change.
- [Browser agent](self-modifying-agent-architecture.md): where the web app runs code, and the thinking behind it.

### Repositories, papers and films

- [Learn a codebase](codebase-learning.md): from an index to a course, a map, films and a story.
- [The index of a codebase](codebase-index.md): every field of it, what is made from it, and how to add a language.
- [Codebases on GitHub, Tangled and Radicle](codebase-forges.md): what each forge can do, and how to add another.
- [Why the code is this way](codebase-history.md): where the reasons behind a file, some lines or a change come from.
- [The story of a codebase](codebase-story.md): who made it, what went wrong, what they decided, and how sure each of that is.
- [Open papers](open-papers.md): how a paper is opened, and how the index of papers is made.
- [Code explainers](code-explainers.md): how a film about code is written, timed and drawn.

### Teaching, and what a learner showed

- [Teaching evolution](teaching-evolution.md): experiments with the tutor's instructions, and the two gates a change has to pass.
- [Learning extraction and forecasts](learning-extraction.md): exact passages picked out after a turn, and what they are used for.
- [Local recall](needle-local-retrieval.md): how earlier words of a learner are found again.
- [Recorded learning activities](recorded-learning-activities.md): speaking or filming something, then looking back at it.
- [Mastery, retention and urgency](decision-policy-fitting.md): how these three estimates are fitted.
- [Quiz estimates](quiz-performance-fitting.md): a learner's guess about a quiz, compared with the answers.
- [Online tabular learning](online-tabular-learning.md): an optional hosted model for what is due.
- [Measured boosting model](boosting-model.md): fitted offline from labelled rows, in place of constants typed by hand.
- [Judgement calibration](judgement-calibration.md): make a judge's numbers mean what they say.
- [Interactive diagrams](diagram.md) and [system design exercises](system-design.md).

### Models, voice and offline use

- [Browser models](browser-models.md): what runs in the browser, and what was ruled out.
- [Offline tutor](offline-tutor.md): how the apps bring a tutor that works without a connection.
- [Bonsai 2 27B offline](bonsai-offline.md) and [Julia local decisions](julia-offline.md): two more models for a device.
- [GPT Live](gpt-live.md): speaking with the tutor.

### Accounts, data and devices

- [Web storage](web-storage-architecture.md): what the browser keeps, and where.
- [Account chat sync](chat-sync.md): how chats follow an account, encrypted.
- [Desktop sign-in](desktop-sign-in.md) and [desktop workspace](desktop-workspace.md): what the desktop app does on your computer.
- [Training dataset sharing](training-dataset-sharing.md): what is accepted, and with whose consent.
- [Pricing](pricing-retail-v2.md), [credit waitlist](credit-waitlist.md) and [free judgement allowance](notorganic-judgement-allowance-handoff.md).
- [The blog on AT Protocol](STANDARD_SITE_BLOG.md): how blog.keating.help reads its posts.

### Interface

- [Streamable learning interfaces](openui-opentui-architecture.md): one lesson, shown on the web and in a terminal.
- [Interactive replies](design/interactive-replies.md): what a reply can hold besides text.
- [OpenUI diagnostics](openui-diagnostics.md): how the use of such replies is measured, without their content.
- [Sacred terminal surface](sacred-tui.md): the look of the terminal app.
- [Sound identity](design/sound-identity.md): what Keating sounds like, and how a sound is made.
- [Languages](general-translation.md): how the app is translated.
- [Browser chat with Flue](architecture/flue-browser-chat.md), [Flue on mobile](architecture/flue-mobile-account.md) and [its integration into 3.13](architecture/flue-integration-3.13.md).

## Research and records

These say what was planned, tried or measured at a certain time, mostly on saved or synthetic lessons. They are kept as they were written, so some describe code that has changed since. None of them shows that people learn more with Keating. Where a command in them begins with `rtk` or `rtk proxy`, leave that out: it is a wrapper from the computer they were written on.

### Reports

- The study: [`study.typ`](study.typ), with [its analysis](generated/study-analysis.md) and [peer review notes](peer-review-notes.md).
- [Learning while building Keating](case-study/README.md): a case study, with its [literature review](case-study/literature-review.md), [subject coding](case-study/subject-coding.md) and [verification record](case-study/verification.md).
- [Learning from the next turn](research-story/README.md): the [manuscript](research-story/manuscript.md), [contextual teaching](research-story/contextual-teaching.md), [benchmark frontier](research-story/benchmark-frontier.md), [evidence notes](research-story/evidence-notes.md), [evidence audit](research-story/evidence-audit.md), [funding brief](research-story/funding-brief.md) and [publication receipt](research-story/PUBLICATION.md).

### Benchmarks

- Judgement models: [comparison](benchmarks/keating-judgement-model-comparison.md), [episodes](benchmarks/keating-judgement-episodes.md), [scores](benchmarks/keating-judgement-scores.md), [six languages](benchmarks/keating-multilingual-judgements.md), [Julia-1](benchmarks/julia-1-keating-comparison.md), [thresholds](benchmarks/clm-threshold-analysis.md), [fifty questions](benchmarks/judgement-questions-50.md).
- Jev, November 2026: [context boundary](benchmarks/jev-context-boundary-2026-11-20), [feedback scope](benchmarks/jev-feedback-scope-2026-11-18), [paired feedback](benchmarks/jev-paired-feedback-2026-11-18), [paired prediction](benchmarks/jev-paired-prediction-2026-11-18), [parallel pairs](benchmarks/jev-parallel-pairs-2026-11-18), [MiniMax M3.1 predictions](benchmarks/minimax-m31-predictions-2026-11-18).
- Interactive replies: [the OpenUI audit of November 2026](benchmarks/openui-audit-2026-11-18).
- Teaching: [adherence to the teaching policy](teaching-policy-adherence.md), [v4 results](teaching-v4-results.md), [dialogue audit](teaching-v4-dialogue-audit.md), [response grading](teaching-v4-response-grading.md), [diagnostics](benchmark-diagnostics.md), [checkpoint behavior](checkpoint-behavior-results.md).
- Data: [datasets](benchmark-datasets.md), [a corpus across domains](multidomain-corpus.md), [MathDial](mathdial-supervision.md), [TutorMoments](tutormoments-supervision.md).
- Policies and learner models: [TabPFN against the earlier policy](tabular-policy-benchmark.md), [user models](user-model-evaluation.md), [profile information](profile-information.md).

### Training a teaching model

- First runs: [the first cycle](native-research-run.md), [pilot planning](native-pilot.md), [pilot executor](native-pilot-executor.md), [interactive canaries](native-interactive-canaries.md), [combined results](native-combined-results.md), [update report](native-update-report.md).
- Situations and episodes: [scenario adapters](native-scenario-adapters.md), [source activities](native-source-activities.md), [data expansion](native-data-expansion.md), [episode review](native-episode-review.md), [action search](native-action-search.md), [capture binding](native-capture-binding.md), [training exports](native-training-exports.md).
- Rewards and losses: [feature rewards](native-feature-rewards.md) and [version 2](native-feature-rewards-v2.md), [contextual rewards](native-contextual-rewards.md), [hindsight](native-hindsight.md), [combined loss](native-combined-loss.md), [custom update](native-custom-update.md).
- Models and schedules: [instruction actor](native-instruction-actor.md), [its backend](native-instruction-backend.md), [learner](native-tinker-learner.md), [sampler](native-tinker-sampler.md), [update](native-tinker-update.md), [curriculum](native-curriculum.md), [continual learning](native-continual-learning.md).
- Observers and probes: [pipeline](observer-pipeline.md), [models](observer-models.md), [experiment](observer-experiment.md) and [its job](observer-experiment-job.md), [generation](observer-generation.md) and [its job](observer-generation-job.md), [RunPod job](observer-runpod.md), [probe spans](probe-spans.md), [premature answers](premature-answer-reward.md), [controlled generation](controlled-generation-results.md).

### Plans

What was intended at the time. The code decides what is true today.

- Product: [road to 4.0](plans/road-to-4.0.md), [chat improvements](chat-ux-improvement-plan.md), [quiz enhancements](plans/quiz-enhancements.md), [storage, AT Protocol and educator tools](plans/storage-atproto-educator-tools.md), [peer-to-peer desktop](p2p-electron-plan.md), [multimodal execution graph](EXECUTION_GRAPH.md).
- The same lessons everywhere: [specification](plans/cross-platform-parity-build.md), [baseline](plans/cross-platform-parity-baseline.md), [execution](plans/cross-platform-parity-execution.md), [gaps in the terminal](plans/openui-opentui-portability-gaps.md).
- Judgement: [the Jev cascade](plans/jev-model-cascade.md), [its progress](plans/jev-model-cascade-progress.md), [interaction policy](plans/interaction-policy-and-active-work.md).
- Research: [KeatingBench paper](plans/keatingbench-paper-plan.md), [teaching benchmark v3](plans/teaching-benchmark-v3-harness.md), [Tinker pilot](plans/keating-tinker-pilot.md), [stage zero](plans/native-learning-stage-zero.md), [completion audit](plans/native-research-completion-audit.md).
- Measuring the product: [PostHog](analytics/posthog-operating-plan.md), [Arize integration](analytics/arize-integration-plan.md), [Arize build](analytics/arize-build-execution.md).
- Staging: [chat subdomain promotion](plans/staging-chat-subdomain-promotion.md).

### Releases and design records

- Keating 4.0.0: [readiness](releases/4.0.0-readiness.md) and [research checks](releases/4.0.0-research-checks.md).
- Design: [Recess in chat](design/2026-11-20-recess-in-chat/bosses.md), [Recess review](design/2026-11-20-recess-astra-review/review.md), [review mockups](design/2026-11-19-review-chat-mockups), [paper reader](design/2026-12-20-paper-reader), [link previews](design/social-embeds/README.md).
- Recorded walkthroughs: [plan](walkthroughs/PLAN.md) and [findings](walkthroughs/findings/README.md).

## Marketing

- Blog posts: [Keating 4.0](blog/keating-4-0-0.md), [when a perfect score stops being useful](blog/context-window-judgement.md), [can a local model choose the subject?](blog/needle-subject-routing.md)
- [Five advertisements](marketing/keating-ads/README.md), each with its storyboard and prompts: [information overload](marketing/keating-ads/01-information-overload/prompt.md), [direct your learning](marketing/keating-ads/02-direct-your-learning/prompt.md), [keep the thread](marketing/keating-ads/03-keep-the-thread/prompt.md), [share what you learned](marketing/keating-ads/04-share-what-you-learned/prompt.md), [learn together](marketing/keating-ads/05-learn-together/prompt.md).
- [Problem-first landing sections](marketing/landing-sections-verification.md): what was built, and how it was checked.
