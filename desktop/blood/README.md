# Keating's desktop app in Blood

An experiment: Keating's desktop app, drawn natively, in [Blood](https://github.com/anomalyco/blood), the systems language by Anomaly. It is experimental because its language is: Blood is pre-alpha, changes every week, and its authors say so. The app that Keating releases is the Electron one in `desktop/`. Nothing here replaces it, and both use the same data folder, so a learner can go back and forth.

It runs on Linux. macOS and Windows are not part of it yet; only `native/` would have to be written again for them, and nothing in its headers belongs to one system.

## What a learner can do

- Paste a key. Keating finds out whose it is, tries it, asks which models there are, and picks one. Another can be found by a part of its name. The 33 providers and their models come from the catalogue that all Keating apps share (`desktop/contract/models.json`).
- Say how long the tutor thinks before it answers. Only the levels that the model has are offered, and each lesson keeps its own.
- Add servers of their own: Ollama, LM Studio, llama.cpp, vLLM, gateways, and whatever else speaks like OpenAI's chat completions or like Anthropic. Keating asks them which models they have. The web and Electron apps find the same servers.
- Ask, read the answer while it arrives, stop it, and ask again.
- Read Markdown with tables, highlighted code, links, and sums that are typeset.
- Work on the cards a tutor writes: questions, quizzes and exams with every kind of answer, one question at a time, and against a clock where the tutor has set one. What has one right answer is checked at once, or after an exam. The tutor judges the rest. Plans, maps and notes can be read.
- Turn flashcards over, say how easily the answer came, and get them back when they are due. "Coming up" shows what is due, how long it takes, open checks and topics that need another look, and lets the learner say what matters most. A review goes from deck to deck, brings back what was missed, and takes back a rating that was a slip.
- Open a folder with code and read it: what is in it, a map of how its parts hang together, a tour from stop to stop, every file, and a search. Mark lines and ask about them. The lesson leads back to them.
- Close the app and find the lesson again, with every answer and mark, here or in the Electron app.
- Use everything with the keyboard alone, or with a screen reader, in light or dark.

## What does not work

- **Cards that only the web app draws.** Simulations, practice of a language, films, games and the like are named and kept in the lesson. Pages that a tutor writes in HTML need a browser engine, and this app has none.
- **Answers given here look unanswered on the card in the web app**, although the lesson shows the learner's message with them. The web app keeps its own journal of answered cards in the browser, not in the shared store.
- **Closing the app ends an exam.** Answers that were not handed in are gone. The web app keeps those of an exam.
- **Only one clock runs at a time**, and none while a reply is on its way or the learner looks at something else, so nobody loses time to a second quiz. An exam goes on whatever happens.
- **Steps of a plan cannot be ticked, and notes cannot be written.**
- **Reviews are only those of the shared store.** Decks that were made in the web app or the Electron app stay in the browser's own database and are not seen here. Decks cannot be written by hand, imported or exported, cards cannot be bookmarked, and homework is not listed.
- **A folder with code has to be on this computer.** Repositories on the web, their stories and courses are for the web app.
- **Sums inside of a sentence are plain text**, as in "x² ≈ (a + b)/2". Only those on a line of their own are typeset.
- **No signing in** with a Keating account or a subscription. A key is needed, or a server that wants none.
- **Seven providers are missing.** ChatGPT's and GitHub Copilot's want a sign-in. Amazon Bedrock, Azure, Vertex AI and Cloudflare's two need an account in their address or a way of asking of their own. Models that only OpenAI's newer interface has, such as its `-pro` ones, are missing too, and so are servers that were kept as "OpenAI Responses".
- **The key of a server** that was added here is not seen by the web and Electron apps. They keep it in the shared store, beside the server; here it goes to the keyring. A key that they have left there is used.
- **The settings are only those of the tutor**: no voices, pictures, films, web search, budget or devices.
- **No speech**, no web search, no courses, rooms or games.
- **Closing takes about five seconds without a network**, because the shared store (`packages/p2p-core`) looks for other devices before it puts itself away. The window is gone at once.
- A key kept here is not seen by the Electron app, which keeps its own. This app does find the keys of the Electron app, except under KDE, where Electron uses a keyring of its own.

`KNOWN_GAPS.md` lists what the language could not do, with the smallest program for each.

## How it fits together

```
main.blood        starts everything, waits for events, carries out steps
app.blood         what the app knows, and what follows from an event or from news: no function here touches the system
screens.blood     what the window shows, written down whole whenever something has changed
parts.blood       a painter that compares two screens and gives the few changes
window.blood      native/window.h: GTK 4 behind functions without GTK names
replies.blood     one task for each reply: asks, listens, uses tools
history.blood     a lesson as a provider takes it, and the room it leaves for the answer
habits.blood      how each server wants to be asked in OpenAI's older way, and how a model is told to think
asking.blood      the questions themselves, in Anthropic's way and in OpenAI's older one
tutor.blood       what a reply is made of while it arrives, what it cost, and how it is kept
web.blood         native/net.h: libcurl
models.blood      providers and their models, from the shared catalogue; servers.blood has the learner's own servers
settings.blood    who teaches, keys and servers; settings_screens.blood draws them
lesson.blood      a lesson as every Keating app keeps it
documents.blood   cards inside of a reply, read by source.blood and held against contract.blood
cards.blood       what a learner does on a card; card_screens.blood draws it
rounds.blood      the way through a quiz or an exam, and its clocks
study.blood       flashcards, answers and the learner's own record, in the stores of the web app. The rules are in
                  deeds.blood, decks.blood, srs.blood, learner.blood, queue.blood and topics.blood
review.blood      what is due and a review of it, with recall.blood for the round; review_screens.blood draws it
grading.blood     marks, with exact.blood for sums
sending.blood     what the tutor hears of a card, in the words of the web app
desk.blood        reading code; desk_screens.blood draws it, codebase.blood asks reader/reader.ts in a Node process
markdown.blood    Markdown, with drawings.blood for maps and sums
credentials.blood the learner's keys: native/keyring.h, the Electron app's file, older places
host.blood        a Node process with the store that all Keating apps share
workspace_*.blood files and programs in the learner's workspace. No screen uses them yet
```

One thread draws. Everything that waits runs in tasks of its own and tells the main loop with `News`. The screens never see a pointer, and the C layer never decides anything.

Blood's own packages `md`, `syntax`, `mermaid` and `math.tex` read Markdown and programs and lay out maps and sums. They are pure Blood, pinned to one commit and one hash each in `package.lock`.

The TLS to the providers is libcurl's. Blood's own cryptography is unaudited by its authors' statement, so it protects nothing here. A key goes to the system's keyring. When that is locked or missing, a key stays in memory until the app ends, and the settings say so.

## Build it

It needs Linux on x86-64 with clang 19 or newer, `llvm-ar`, `pkg-config`, and the development files of GTK 4 (4.16 or newer), fontconfig, libsecret and libcurl. On Fedora:

```
sudo dnf install clang llvm pkgconf-pkg-config gtk4-devel fontconfig-devel libsecret-devel libcurl-devel google-noto-sans-math-fonts
```

Then Blood itself, the version that `package.blood` names. Its archive is on the [releases page](https://github.com/anomalyco/blood/releases/tag/v0.0.26); unpack it anywhere and put its `bin` folder on the `PATH`.

The shared store comes from the rest of this repository. At its root, with Bun:

```
bun install --ignore-scripts
bun run --cwd packages/p2p-core build
bun desktop/scripts/stage-host.mjs desktop/dist/host
```

Then here, with Bun on the `PATH`, which puts the reader of code into one file:

```
scripts/build.sh                                  # out/keating; --dev is faster to build
scripts/stage.sh out/app ../dist/host "$(which node)"   # the app with everything it needs; Node 24
out/app/keating
```

## Test it

```
blood check && blood lint && blood test           # after scripts/build.sh, which makes the C library
scripts/test-app.sh ../dist/host "$(which node)"  # the finished app on a screen that nobody sees
```

The unit tests hold the app to `desktop/contract`: the cases that every desktop app shares, the rules recorded from the web app, and all recorded questions and answers of Anthropic's and OpenAI's older protocol. Those of Mistral are compared as far as the two ways of asking are the same. The app tests start the real program under Xvfb with a home folder and a keyring of its own and without a network. They find its parts by role and name through the accessibility tree, and a small local server plays the provider. One of them holds what the app sends against `packages/learner-contracts` and needs Bun for it. `PHOTOS=<folder>` keeps photographs.

## Package it

```
scripts/package.sh ../dist/host <folder of Node 24 from nodejs.org>/bin/node
```

This makes `out/keating-blood-<version>-linux-x86_64.tar.xz`, one folder that runs from wherever it is unpacked. The system has to bring GTK 4.16, libsecret, libcurl, fontconfig and glibc 2.38 or newer: Fedora 41, Ubuntu 24.10, Debian 13 and later.
