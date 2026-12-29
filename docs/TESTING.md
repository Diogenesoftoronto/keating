# Testing strategy

Keating tests a small number of rules that must always hold, rather than many snapshots of what something looks like today. A good test here says what would be wrong for a learner if it failed.

## The suites

| Where | What it covers | Run it with |
| --- | --- | --- |
| `test/` | The core, the command line, the terminal client, and everything in `shared/`: repositories, papers, films, teaching experiments | `devenv tasks run keating:test` |
| `web/src/`, `web/test/` | The web app: page logic, server routes, and tests in a real browser | `devenv tasks run keating:test-web` |
| `packages/<name>/test/` | The shared contracts and settings | `cd packages/<name> && bun test ./test` |
| `mobile/test/` | The phone app | `devenv tasks run keating:mobile-check` |
| `desktop/test/` | The desktop app | `devenv tasks run keating:desktop-check` |
| `spikes/flue-host/test/` | The host that runs web chats | `devenv tasks run keating:test-flue-host` |
| `textbook/` | Every terminal component, at two sizes | `devenv tasks run keating:check-textbook` |
| `scripts/training/`, `scripts/report-site/` | The Python code | `devenv tasks run keating:test-python` |

While you work, run single files, for example `bun test test/codebase-course.test.ts`. Before you hand a change over, `devenv tasks run keating:ops-verify` prepares the generated files and runs the root, package, web, mobile and Flue suites and the typechecks one after another. It knows the failures listed in `scripts/ops/known-failures.json` and reports them apart. The plain commands show those as red.

Do not rely on somebody else running the rest. On a pull request, GitHub runs the root suite and builds the web app. A release also runs the web suite. The hook before a push runs root and web. Nothing runs the phone, desktop, package, Flue and Textbook suites for you.

### Before the first run

- **Packages:** `devenv tasks run keating:install`. The browser tests take Playwright from `spikes/flue-host`, so that folder has to be installed too.
- **Styles of the web app:** run `cd web && bun run panda` once. It writes `web/styled-system`, which git ignores.
- **A browser:** the files named `*.browser.test.ts` and a few others start Chromium, and fail without it. `PLAYWRIGHT_CHROMIUM_EXECUTABLE` names the one to use. `hardware-lab-input.browser.test.ts`, `systems-lessons.test.ts` and `unkernel-browser.test.ts` take only the one that Playwright installs.
- **Provider keys:** `test/pipeline.test.ts`, `test/animation.test.ts` and `test/hyperteacher-extension.test.ts` ask a real model when they find a key in your environment. Unset it if you do not want to pay for a test run.

## The laws

1. **A lesson plan keeps the order of teaching.** Orientation comes before the formal core, practice before the last reflection, and no phase is empty.
2. **The teaching policy stays inside its bounds.** Every scalar is between 0 and 1. `exerciseCount` is a whole number from 1 to 5.
3. **Scores are bounded, and unknown is not zero.** A topic's score is between 0 and 100 and confusion between 0 and 1. Whatever was not measured is unknown.
4. **Only the two gates change teaching.**
   - A candidate becomes active only when validation and holdout both pass. Both are verified again before it teaches.
   - A holdout counts as used before it runs.
   - `--force` skips the waiting time and nothing else.
   - `bench`, `evolve`, `prompt-evolve` and `improve` leave the active policy and the source prompts as they are.
5. **Saved work survives.** Plan, map, animation, benchmark, evolution, prompt revision and export all leave files that can be read. A state file that cannot be read is kept, and two writers never lose each other's change.
6. **A prompt revision wins only with a higher score.** All revisions are scored by the same scorer. The winner has to beat the others and the prompt it started from.
7. **Only the learner's own words describe the learner.** Attached files, quoted passages, quiz reports and imported context are never remembered or read as a reaction.
8. **A question about code can be proved.** Lines of the repository settle its key, and the tests work the key out a second time from the text. The same files give the same index, whatever order they arrive in.
9. **A quote from a paper is in the paper.** A card with a quote that is not on its page is refused. The same file gives the same blocks and the same questions.
10. **Seeing is not knowing.** A unit of a course is shown by its checkpoint and by nothing else. Help in view makes an answer assisted. Recall is asked only after twelve hours.
11. **Every client reads the same lesson.** The fixtures in `packages/learner-contracts/src/rendering.ts` make the web app, the phone app and the terminal prove that they do.
12. **Tests stay off outside services.** Answers of a forge or a register of papers are recorded once and replayed. Models and judges are replaced by stand-ins. The three files above are the exceptions that still need fixing, and `keating:test-e2e` is meant to call a real model.

## The kinds of tests

- **Property tests** try a rule on many random inputs with `fast-check`. About a hundred test files use it. A name that starts with `ALWAYS:` states a law. `SOMETIMES:` proves that an interesting case was reached at all.
- **Fuzz tests** give random policies to the benchmark on fourteen known topics. Its scores must stay bounded.
- **Acceptance tests** run the whole chain from a plan to an export in a temporary folder, and a whole teaching experiment with stand-ins for the models (`test/pipeline.test.ts`).
- **Recorded answers** in `test/fixtures/` stand for GitHub, Tangled, Radicle and the registers of papers. They also cover what is missing, slow or broken.
- **Browser tests** open built pages in Chromium for what only a browser can show: the keyboard, sound, storage and layout.
- **Mutation tests** change the code and see whether a test notices: `devenv tasks run keating:mutate --input target=src/core/map.ts`. Use them when you want to know whether a test proves anything.
- **A formal model** of the teaching rules is in `quint/keating.qnt`. No task runs it, and it can be behind the code.

## What is still missing

- No test plans or maps a topic typed freely by a learner. All of them draw from fourteen known ones.
- A long run that changes topics and policies in turn, with benchmarks, proposals and restored policies in between, and then checks that no file is damaged and no value out of bounds. It would also have to prove that it reached the interesting states, so that a green run cannot mean that nothing happened.
