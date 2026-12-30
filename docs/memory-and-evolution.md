# Memory and evolution

How Keating remembers a learner, how that memory reaches the tutor, and how the same records feed the improvement loops. It covers the CLI (commands, terminal interface and Pi sessions), the web app and the mobile app.

Single parts have their own documents: [teaching experiments](teaching-evolution.md), [named CLI learners](learner-profiles.md), [local recall and judged memory](needle-local-retrieval.md), [extraction and forecasts](learning-extraction.md), [web databases](web-storage-architecture.md), [online tabular learning](online-tabular-learning.md).

Four rules hold everywhere:

1. **Records first, estimates second.** Answers, reviews and ratings are saved as they happened. Mastery, retention and benchmark scores are estimates derived from them, and are labelled as estimates.
2. **Unknown stays unknown.** Without a measurement there is no score: `null` or "unknown", never 0 and never 100%.
3. **Only the learner speaks for the learner.** Attached files, quoted passages, quiz reports, imported context and the tutor's words never count as something the learner said.
4. **Reports do not change teaching.** An improvement loop can change how Keating teaches only by passing two independent gates, and only from the next session on.

## From the learner to the next reply

```mermaid
flowchart LR
  learner((Learner)) --> chats[Chats]
  learner --> answers[Quizzes, checks, card reviews]
  learner --> ratings[Ratings of replies]
  learner --> stated[Stated profile, goals, priorities]
  chats --> words[Learner's own words]
  words --> reactions[Reactions, such as confusion]
  words --> memories[(Saved memories)]
  words --> recall[Local recall]
  answers --> estimates[Topic profile and review timing]
  ratings --> estimates
  reactions --> estimates
  stated --> prompt[Tutor prompt]
  estimates --> prompt
  memories --> prompt
  recall --> prompt
  prompt --> reply[Reply]
  reply --> learner
```

## What is remembered

CLI files are in `.keating/state/` unless the table gives another folder. With `--profile=<name>` they are in `.keating/profiles/<name>/state/`, and the learner file is `.keating/profiles/<name>.json`. Web names are object stores of the `keating-db` database unless noted. Mobile names are record kinds in `keating-learner.sqlite`.

| What | CLI | Web | Mobile |
| --- | --- | --- | --- |
| Chats | `.keating/sessions/*.jsonl` | database `keating` | `session` |
| Quiz results | `learner.json`: `quizResults` | `quiz-results` | `quiz_result` |
| Questions answered in a chat | not kept in the learner record | `question-checks` | `question_check` |
| Flashcards and their schedule | `.keating/outputs/flashcards/`, `tui-review.json` (also the text of cards that only stood in a lesson) | `decks`, `card-reviews` | `deck`, `card_review` |
| Ratings of replies | `learner.json`: `feedback`; `learner-events/` | `feedback` | `feedback_event` |
| Topics | `learner.json`: `coveredTopics` | `learner-state`: `topicProfiles` | derived when shown |
| What the learner stated | `learner.json`: `profile.background`; explicit facts in `learner-memory.json` | declared profile in `localStorage`; `learner-state`: `profileBeliefs` | learner context in device storage |
| Memories taken from chats | observed facts in `learner-memory.json` | database `keating-memory-bank-v1` | private bank in device storage |
| Goals | `goals.json` | `goals` | `goal` |
| Study priorities | none | `learner-state`: `studyPriorities` | table `study_priorities` |
| Recall index | `needle-index.json` | in memory | in memory |
| Teaching revisions | `teaching-evolution/` | database `keating-teaching-evolution` | the connected account's active revision |
| Improvement reports | `.keating/outputs/{benchmarks,evolution,prompt-evolution,improvements}/` | `benchmarks`, `prompt-evolutions` | none |

`learner-events/` holds one immutable file per message, rating and quiz, bound to the reply it belongs to. Only the fine-tuning export reads it.

### Who writes the CLI learner file

A Pi session adds a session row when it starts. The `quiz` and `grade_quiz` tools and quizzes finished in the terminal interface add quiz results. A quiz the learner closes adds none. `/feedback`, `keating feedback` and the tutor's `feedback` tool add ratings. A quiz also updates its topic: the first result sets the mastery estimate, each later one moves it (60% old value, 40% new score).

When a session closes, its row gets the time and the topics its plans, maps, quizzes and ratings were about. A session that stops without closing keeps no end. The tutor's `grade_quiz` can save the misconception a wrong or partly right answer showed, together with that answer; `note_misconception` saves one from ordinary conversation, and only with an exact quote of what the learner wrote, in a message or in an activity of the terminal. The full text of a wrong option they took there counts too. It is marked as put right with a later quote of their own words, and is open again when the learner shows it again.

Pi holds back every tool that its `--tools` list does not name, those of extensions too. `src/runtime/tool-policy.ts` therefore names the tools that teach and keep these records beside Pi's own.

### Saving without losing anything

- The CLI saves the learner file, goals, saved facts, learning checks, the review schedule, the policy, evolution records and archives through `src/core/state-file.ts`: one writer at a time, and a complete file or the previous one. A file that cannot be read is renamed to `<name>.unreadable-<timestamp>`, never overwritten. A named learner file may be written by hand, so an unreadable one is an error to repair instead.
- The web learner record is one row that every tab changes. A change is applied to the saved row inside one transaction, never to a copy read earlier. A save counts as done once the browser has committed it.
- `learner-memory.json` stays untouched when it cannot be read. The tutor gets the rest of the context, with `savedFactsUnavailable: true`.
- Deleting a chat on the web or on mobile also deletes what the memory bank kept from it, on every account of the device. On the web it also takes the passages and citations extracted from it, checks of its claims, its second replies, its runtime checkpoint, and the lessons shown in it with their state. The same happens when the chat was deleted on another device. Answers, reviews, goals, study plans, assignments and other records of the learner stay.
- What web versions up to 4.2.28 left of deleted chats is cleared once, when Keating opens. Only an entry that names its chat is touched, and only when that chat is not on the device. A cleanup that failed is tried again the same way.
- A web export holds the chats with their lessons, the learner's record, and progress in papers, codebases and self-paced courses with the films the learner asked for, and the bot with what it earned, owns and wears. It leaves out the papers and repositories themselves, settings, the memory bank, sign-ins and model keys. An import brings in everything or nothing. Where both devices worked on the same paper or repository, what was done on either stays. Two bots are joined without adding up: each study day, piece and quest counts once, and the larger amount of a resource stays.

## How memory reaches the tutor

| | CLI (Pi session) | Web | Mobile |
| --- | --- | --- | --- |
| Learner record | before every reply, at most 14,000 characters of JSON: background, saved facts, goals, misconceptions with the learner's words, the last 12 ratings, 20 topics, 8 quiz results and 4 sessions | the declared profile with every reply; before the first reply of a chat also the complete record: goals, answers, reviews, decks, and a list of what is missing | the learner's own description, at most 4,000 characters |
| Saved memories | at most 32 facts in 4,000 characters, stated facts first; at most 16 when local recall ranks them | at most 4,000 characters, reviewer-confirmed ones first; off by default | as on the web |
| Local recall | at most 4 excerpts in 4,000 characters, when a local model is configured | at most 4 excerpts in 4,000 characters; off by default | as on the web |
| Where recall looks | the last 64 messages of this session (24 passages) and 128 saved facts | the 16 newest chats on the device, 64 messages each, 128 passages | the 32 newest chats, 64 messages each, 128 passages |
| Teaching revision | the one that was active when the session started | with the standard persona, the connected account's active one; otherwise the one accepted in this browser for the same persona | with the standard persona, the connected account's active one |

A saved teaching revision that cannot be verified never teaches. The session then starts with the standard teaching and says so (CLI) or logs it (web).

A memory taken from a chat is an exact quote from the learner's own words, stored with the chat and message it came from. A judged memory review may only pick whole sentences, so a quote cannot lose the "not" of its sentence. The web and mobile apps offer a memory to the tutor only while its message still exists unchanged. On the CLI, a fact the learner removed or corrected is not saved again by a later review.

## One rule per concept

The CLI, web and mobile apps read the same records, so a rule that exists twice will disagree sooner or later. Change these files, not copies of them.

| Concept | Where it is decided |
| --- | --- |
| Credit for a structured answer, and the value of a teacher's verdict | `packages/learner-contracts/src/objective-quiz.ts`; `quiz-card.ts` reads a quiz card's answers for it |
| Which name and key a topic has | `shared/pedagogy/topic-slug.ts` |
| Which part of a message the learner wrote, and whether a note quotes it | `shared/learner-words.ts` |
| Which remark counts as a reaction | `shared/pedagogy/learner-turn-signal.ts` |
| Which sentences may be remembered | `packages/learner-contracts/src/judgement/memory-admission.ts`, `needle-index.ts` |
| Which memories a full bank keeps, and what leaves it with a deleted chat | `packages/learner-contracts/src/judgement/memory-bank.ts` |
| When a topic is due for review | `shared/pedagogy/engagement.ts` |
| What one card review says about recall | `packages/learner-contracts/src/srs.ts` |
| Defaults and limits of the teaching policy | `shared/pedagogy/policy.ts` |
| What a benchmark can say from saved records | `shared/pedagogy/benchmark-real.ts` |
| Prompt revisions, their scores and the winner | `shared/pedagogy/prompt-proposals.ts` |
| Experiments, gates and activation | `shared/evolution/` |
| Web quiz results as evidence | `web/src/keating/quiz-evidence.ts` |
| What a topic's record is said to show | `topicRecordText` in `web/src/keating/learner-profile.ts`; `src/core/learner-report.ts`; `shared/pedagogy/engagement.ts` |

`src/` must not import from `web/`. A rule both need belongs in `shared/` or `packages/learner-contracts/`.

## From records to estimates

**Topic profile (web).** It is rebuilt from the records on every read. Mastery is a weighted mean of quiz results (weight 1.2) and graded questions (0.8). Card reviews carry it only when a topic has neither, and they alone give retention. Ratings (0.25) and remarks (0.1) shade a score that exists and never create one. A topic nobody answered or reviewed has no mastery.

These estimates only choose what comes next. What a person or a tutor is told is the topic's `record`: the share right over graded answers alone, how many there were, how many with help, the learner's own card ratings, and the date of the last one. The same holds for `timeline`, `due` and `learner-state`, which name the quizzes behind an average, call the fading estimate a guess, and say what is not on record.

**Topic progress (mobile).** Quiz results and graded questions give mastery, card reviews give retention, and nothing else counts.

**Card reviews (web and mobile).** Again, Hard, Good and Easy count as 0.05, 0.45, 0.75 and 0.9. A review weighs 0.3 to 1.0, more the longer the card had been left alone before it, so forgetting a card after a month weighs as much as remembering it.

**Review timing.** Retention is estimated: it starts at the topic's mastery and halves every 7 days, or every 3.5 to 14 days depending on that mastery. A topic is due when the estimate reaches 0.5, and never sooner than one day after it was last seen. A topic without a mastery estimate comes back only when the learner last said it confused them. The CLI reads changed values from `engagement-policy.json`; missing ones keep their default.

**Rewards for training exports.** Each tutor reply can get up to three signals: a rating (weight 0.6), the learner's next remark (0.15) and a quiz (0.25). A rating or quiz bound to a reply counts for that reply however late it came, and the last rating of a reply stands. A record without that binding is matched by time to the last reply before it, on the CLI and mobile within ten minutes. A quiz still waiting for grades gives no signal. These rewards are proxies, not observations of learning.

**Benchmark.** `bench` describes saved answers, ratings and remarks, topic by topic. Its score does not change with the policy, because nothing is replayed. Without any record its score is unknown.

## The improvement loops

```mermaid
flowchart TD
  records[Saved answers, ratings, remarks] --> bench[bench]
  bench --> report[Report: a score, or unknown]
  bench --> evolve[evolve]
  evolve --> proposals[Untested policy proposals]
  bench --> improve[improve]
  improve --> decision{User accepts?}
  source[Prompt file] --> pe[prompt-evolve]
  pe --> copy[Report and an evolved copy]
  cases[Case pack: training, validation, holdout] --> auto[auto-improve]
  auto --> gates{Both gates passed?}
  gates -- yes --> active[Active revision for the next session]
  gates -- no --> kept[Report and wiki only]
```

| Loop | Reads | Writes | Can it change teaching? |
| --- | --- | --- | --- |
| `bench` | saved records | report, trace | no |
| `teaching-bench` | training cases, active revision | report | no |
| `evolve` (CLI, MCP) | at least 5 learner signals | report and 12 untested policy proposals | no; `current-policy.json` stays as it is |
| `prompt-evolve` (CLI), `prompt_evolve` (web) | a prompt; on the CLI its last evolved copy | report and evolved copy; a saved proposal on the web | no; the source prompt is never replaced |
| `improve` (CLI, source checkout) | a benchmark with a measured weak spot | a proposal and copies of its two target files | no; it is a task for a coding agent, accepted or rejected once by the user |
| `auto-improve` (CLI), `request_teaching_improvement` (web) | case pack, active revision, wiki, earlier candidates | experiment record, wiki, candidates | yes, through both gates |

`prompt-evolve` compares up to four revisions with one scorer and accepts only a higher score. Without a configured judge the scorer looks for keywords, and the report says so. `improve` proposes only against scores that were measured, never against missing ones. Rejecting a proposal restores the files it targeted and nothing else.

On the web the tutor sees two tools: `evaluate_teaching` and `request_teaching_improvement`. They call the hidden `bench`, `prompt_eval`, `evolve`, `auto_improve` and `prompt_evolve`. The web `evolve` and `auto_improve` both run a teaching experiment.

### The two gates

```mermaid
flowchart TD
  start[Start] --> cooldown{30 minutes since the last run, or --force?}
  cooldown -- no --> stop[Stop]
  cooldown -- yes --> unused{Holdout families never used?}
  unused -- no --> stop
  unused -- yes --> check{Active revision and its evidence verified?}
  check -- no --> stop
  check -- yes --> train[Run the active revision on training cases]
  train --> propose[Update the wiki, propose up to 3 skills, choose one]
  propose --> trial[Run the candidate on training cases]
  trial --> validation[Validation cases: active revision against candidate]
  validation --> gate1{Gate 1 passed?}
  gate1 -- no --> rejected[Rejected]
  gate1 -- yes --> consume[Record the holdout as used]
  consume --> holdout[Holdout cases: active revision against candidate]
  holdout --> gate2{Gate 2 passed?}
  gate2 -- no --> rejected
  gate2 -- yes --> save[Save the experiment, then activate for the next session]
```

Each gate needs at least six independent case families, no family that got worse, no failed critical criterion, a mean gain of at least 0.05 and a one-sided paired sign test with p at most 0.05. `--force` skips the cooldown and nothing else. A holdout is recorded as used before it is run, so a crash or a rejection uses it up too. [Teaching evolution](teaching-evolution.md) has the limits, the case format and the storage details.

## What is measured, and what stays unknown

| Measured | Not measured |
| --- | --- |
| Answers to quizzes and graded questions | Learning gain, unless a [learning check](teaching-evolution.md#actual-learner-checks) covers it |
| Success and lapses in card reviews | Transfer, and retention outside reviewed cards and delayed checks |
| Ratings and remarks, as proxies | Whether a reply caused a later answer |
| Tutor behaviour on synthetic cases, judged by a model | Whether an activated revision helps people learn |

A passed gate allows experimental use of a revision. It is no evidence of better human learning.

## Reading older data

Nothing here needs a manual migration.

- Web lessons saved up to 4.2.28 hold the whole lesson before and after every answer. They are rewritten in a shorter form the next time Keating opens, and read back the same.
- Messages with files from older web chats have the role `user-with-attachments`. In the terminal's copy of a synced chat they are ordinary messages with each file marked as a file. Copies synced earlier are repaired at the next sync, and the account keeps the original form.

- An older CLI learner file gains `coveredTopics` from its saved quizzes when it is read, and stores them with the next save. New quiz rows can carry an `id`, which keeps one quiz from being counted twice.
- `learner-memory.json` may hold `forgotten`: where up to 256 removed or corrected facts came from (chat, message, hash of the quote), not what they said.
- Topic keys of names in Latin script are unchanged, except for names such as C++ and C#. Names in other scripts now have their own key. Where an older record holds only the shared key they used to have, it stays under that key.
- A web benchmark can have `score: null`. Older rows keep the 0 they were saved with.
- Web remarks saved before they carried a chat and a time are still recognised. A rating that was changed later stays stored and is ignored.
- Older improvement archives and evolved prompt copies stay readable.

## Known differences and gaps

- **Records without a writer.** The CLI never records profile traits. The web stores `evolutions`, `policies` and `improvements` only show older rows: experiments are kept in `keating-teaching-evolution`. Usage lists every experiment and prompt proposal with what came of it and how much it rests on, and opens its report (`web/src/keating/teaching-runs.ts`).
- **Only chats sync between devices.** `web/src/keating/sync/browser-sync.ts` can store and restore an encrypted copy of the learner's records, but nothing in the app starts it. Until then a record moves to another device by export and import.
- **Tutor notes about the learner.** `remember_learner_profile` saves a note only when its evidence is an exact quote of what the learner typed in the running chat, on the CLI and on the web. Web notes made before this was checked have no `quotedFrom`; the tutor is told to treat them as guesses. What a learner says aloud is not typed, so it cannot be quoted while a voice session is running.
- **Reaction window.** The CLI and mobile read the next remark as a reaction only within ten minutes. The web has no limit.
- **Accounts.** A connected account's revision replaces the one accepted in the browser. Experiments start from the browser's own persona, not from the account's revision. Local recall on the web uses all chats on the device, whichever account is signed in.
- **Experiments stop on a damaged revision.** Teaching falls back to the standard; an experiment refuses to run until the saved revision can be verified.
