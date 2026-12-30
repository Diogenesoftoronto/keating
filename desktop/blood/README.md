# Keating's desktop app in Blood

An experiment: Keating's desktop app, drawn natively, in [Blood](https://github.com/anomalyco/blood), the systems language by Anomaly. It is experimental because its language is: Blood is pre-alpha, changes every week, and its authors say so. The app that Keating releases is the Electron one in `desktop/`. Nothing here replaces it, and both use the same data folder, so a learner can go back and forth.

It runs on Linux. macOS and Windows are not part of it yet; only `native/` would have to be written again for them, and nothing in its headers belongs to one system.

## What a learner can do

- Paste a key. Keating finds out whose it is, tries it, asks which models there are, and picks one. Another can be found by a part of its name. The 33 providers and their models come from the catalogue that all Keating apps share (`desktop/contract/models.json`).
- Say how long the tutor thinks before it answers. Only the levels that the model has are offered, and each lesson keeps its own.
- Add servers of their own: Ollama, LM Studio, llama.cpp, vLLM, gateways, and whatever else speaks like OpenAI or like Anthropic. Keating asks them which models they have. The web and Electron apps find the same servers.
- Ask, read the answer while it arrives, stop it, and ask again.
- Read Markdown with tables, highlighted code, links, and sums that are typeset.
- Work on the cards a tutor writes: questions, quizzes and exams with every kind of answer, one question at a time, and against a clock where the tutor has set one. What has one right answer is checked at once, or after an exam. The tutor judges the rest. Plans, maps and notes can be read.
- Turn flashcards over, say how easily the answer came, and get them back when they are due. "Coming up" shows what is due, how long it takes, open checks and topics that need another look, and lets the learner say what matters most. A review goes from deck to deck, brings back what was missed, and takes back a rating that was a slip.
- Open pages and animations that a tutor of the web app wrote in HTML. They open in the learner's own browser, locked in by the page that Keating's native apps share (`desktop/contract/page`). What a learner hands in there is ready to be copied into the next message.
- Open a folder with code and read it: what is in it, a map of how its parts hang together, a tour from stop to stop, every file, and a search. Mark lines and ask about them. The lesson leads back to them.
- Close the app and find the lesson again, with every answer and mark, here or in the Electron app.
- Use everything with the keyboard alone, in light or dark. Every part has a role and a name for screen readers.

## What is not there yet

In a lesson:

- **Cards of other kinds**, such as simulations, practice of a language, films and games. They are kept in the lesson, and a card names them. So are pictures and films that tools of the web app have made, with the words that describe them.
- **Files and pictures cannot be sent**, and no picture is shown. Only lines of a program go along with a question.
- **Steps of a plan cannot be ticked, and notes cannot be written.**
- **Sums inside of a sentence are plain text**, as in "x² ≈ (a + b)/2". Only those on a line of their own are typeset.
- **Answers given here look unanswered on the card in the web app**, although the lesson shows the learner's message with them. The web app keeps its own journal of answered cards in the browser, not in the shared store.
- **Closing the app ends an exam.** Answers that were not handed in are gone. The web app keeps those of an exam.
- **The tutor has one tool**, the one that gives marks. It cannot make a page or an animation, search the web or look into the open folder by itself.
- **No speech** and no sounds.

Around it:

- **Papers.** The window layer would need pictures from files, raised and lowered letters, a way to choose a file, and to hear which words are marked. The reader for papers that Keating's native apps are to share leaves drawing the pages to each app, and Blood's own package `pdf` draws nothing either, so figures and formulas would need another program. That is too much for the first version.
- **Workspace.** `workspace_*.blood` lists, writes, runs and stops, and is held to the shared cases. No screen and no tool uses it yet.
- **Signing in** with a Keating account or a subscription. A key is needed, or a server that wants none.
- **Seven providers.** ChatGPT's and GitHub Copilot's want a sign-in. Amazon Bedrock, Azure, Vertex AI and Cloudflare's two need an account in their address or a way of asking of their own.
- **Repositories on the web**, and the story and the course of one. A folder with code has to be on this computer.
- **More of the review.** Decks cannot be written by hand, imported or exported, cards cannot be bookmarked, and homework and goals are not listed. There are no estimates of how ready a learner is.
- **Most settings.** There are those of the tutor and the colours: no voices, pictures, films, web search, budget or devices.
- **Courses, rooms and games.**
- **Closing takes about five seconds without a network**, because the shared store (`packages/p2p-core`) looks for other devices before it puts itself away. The window is gone at once.

What the apps do not see of each other:

- Decks that were made in the web app or the Electron app stay in the browser's own database. The Rust app and this one keep them in the shared store.
- A key kept here is not seen by the Electron app, which keeps its own. This app does find the keys of the Electron app, except under KDE, where Electron uses a keyring of its own.
- The key of a server that was added here goes to the keyring. The web and Electron apps keep it in the shared store, beside the server. A key that they have left there is used, and stays there.

## What is different on purpose

- When Keating cannot read a part of a reply, the web app asks for it again by itself, up to three times. Here the learner decides, with a button.
- Only one clock runs at a time, and none while a reply is on its way or the learner looks at something else, so nobody loses time to a second quiz. An exam goes on whatever happens.
- In a review, entries move to another lane with a choice of three, not by dragging. No timer shows the answer by itself, there are no points, and a card that is rated again counts once.

## What nobody has tried yet

- **A real provider.** What the app asks and what it makes of the answers is held to recorded exchanges, and in the tests a small server on the same computer plays the provider. No test may reach a real one.
- **Wayland, an input method, a screen reader and a screen with very fine dots.** The tests run under X11 and read what a screen reader would be given.
- **Another browser than Chromium** for the pages of a tutor.
- **Another system than Fedora 44.** Which versions the app needs, below, is read from its files.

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
asking.blood      what a provider is asked, and tutor.blood what its reply is made of while it arrives, what it cost,
                  and how it is kept. The three ways of asking and answering have a file each: anthropic.blood,
                  responses.blood and completions.blood, with habits.blood for the servers of the last
web.blood         native/net.h: libcurl
models.blood      providers and their models, from the shared catalogue; servers.blood has the learner's own servers
settings.blood    who teaches, keys and servers; settings_screens.blood draws them
lesson.blood      a lesson as every Keating app keeps it
documents.blood   cards inside of a reply, read by source.blood and held against contract.blood; tags.blood finds what
                  older versions and tools of the web app have left there
cards.blood       what a learner does on a card; card_screens.blood draws it
rounds.blood      the way through a quiz or an exam, and its clocks
study.blood       flashcards, answers and the learner's own record, in the stores of the web app. The rules are in
                  deeds.blood, decks.blood, srs.blood, learner.blood, queue.blood and topics.blood
review.blood      what is due and a review of it, with recall.blood for the round; review_screens.blood draws it
grading.blood     marks, with exact.blood for sums
sending.blood     what the tutor hears of a card, in the words of the web app
pages.blood       pages that a tutor wrote in HTML; page_server.blood gives them to the learner's browser
desk.blood        reading code; desk_screens.blood draws it, codebase.blood asks reader/reader.ts in a Node process
markdown.blood    Markdown, with drawings.blood for maps and sums
credentials.blood the learner's keys: native/keyring.h, the Electron app's file, older places
host.blood        a Node process with the store that all Keating apps share
workspace_*.blood files and programs in the learner's workspace. No screen uses them yet
```

One thread draws. Everything that waits runs in tasks of its own and tells the main loop with `News`. The screens never see a pointer, and the C layer never decides anything.

Blood's own packages `md`, `syntax`, `mermaid` and `math.tex` read Markdown and programs and lay out maps and sums. They are pure Blood, pinned to one commit and one hash each in `package.lock`.

The TLS to the providers is libcurl's. Blood's own cryptography is unaudited by its authors' statement, so it protects nothing here. A key goes to the system's keyring. When that is locked or missing, a key stays in memory until the app ends, and the settings say so.

Some browsers may not read the files of other programs, so the app hands them a tutor's page over HTTP. It answers on this computer only and under names that cannot be guessed, and it does not listen before a learner opens the first page.

## Build it

It needs Linux on x86-64 with clang 19 or newer, `llvm-ar`, `pkg-config`, libatomic, and the development files of GTK 4 (4.16 or newer), fontconfig, libsecret and libcurl. On Fedora:

```
sudo dnf install clang llvm pkgconf-pkg-config libatomic gtk4-devel fontconfig-devel libsecret-devel libcurl-devel google-noto-sans-math-fonts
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

The unit tests hold the app to `desktop/contract`: the cases that every desktop app shares, the rules recorded from the web app for what this app does, and all recorded questions and answers of Anthropic's protocol and of both of OpenAI's. Those of Mistral are compared as far as the two ways of asking are the same. The app tests start the real program under Xvfb with a home folder and a keyring of its own and without a network. They find its parts by role and name through the accessibility tree, and a small local server plays the provider. `keyboard.test.mjs` goes around every page with the Tab key and expects to meet everything that can be used. `quizzes.test.mjs` and `review.test.mjs` hold what the app sends against `packages/learner-contracts` and need Bun for it. `PHOTOS=<folder>` keeps photographs.

## Package it

```
scripts/package.sh ../dist/host <folder of Node 24 from nodejs.org>/bin/node
```

This makes `out/keating-blood-<version>-linux-x86_64.tar.xz`, one folder that runs from wherever it is unpacked. The system has to bring GTK 4.16, libsecret, libcurl, fontconfig and glibc 2.38 or newer: Fedora 41, Ubuntu 24.10, Debian 13 and later. The shared store also needs libatomic, which many desktops come without, so the package brings it. The app tests hide the one of the system.

## Beside the other apps

| | This app | Electron app | Rust app, a build for developing |
| --- | --- | --- | --- |
| A window can be seen after | 0.5 s (0.4 to 0.9) | 1.1 s (0.9 to 1.5) | 0.5 s (0.5 to 0.8) |
| Its first page stands after | 1.1 s (0.9 to 1.4) | 3.5 s (3.4 to 4.0) | 1.7 s (1.4 to 1.8) |
| Memory, with all it starts | 163 MB, 2 processes | 533 MB, 8 processes | 277 MB, 2 processes |
| Unpacked | 203 MB | 554 MB | |
| Packed with `xz -6` | 52 MB | 163 MB | |

Taken on 30 December 2026 with `scripts/alone.sh scripts/screen.sh node scripts/measure.mjs`: the middle of five starts, the three apps in turns, each time with an empty home folder. All ran in one container with Fedora 44, X11, no network and no graphics card, on a computer that was busy with other work, so the times are good for comparing and for nothing else. The Electron app was put together from its source of that day, Electron 44.5.1 and a web build of the day before. The Rust app had no build for release yet, and it needs Vulkan, which was done by the processor and takes memory for that.

Of this app's 203 MB, 127 are Node and 74 the shared store with what it brings along. The app itself has 5. With a network the shared store looks for other devices, and this app takes some 20 MB of memory more. The other two were not measured that way.
