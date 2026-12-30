# Keating's desktop app in Blood

An experiment: Keating's desktop app, drawn natively, in [Blood](https://github.com/anomalyco/blood), the systems language by Anomaly. It is experimental because its language is: Blood is pre-alpha, changes every week, and its authors say so. The app that Keating releases is the Electron one in `desktop/`. Nothing here replaces it, and both use the same data folder, so a learner can go back and forth.

It runs on Linux. macOS and Windows are not part of it yet; only `native/` would have to be written again for them, and nothing in its headers belongs to one system.

## What a learner can do

- Paste a key. Keating finds out whose it is (Anthropic, OpenAI, OpenRouter, Google, Groq or xAI), asks which models there are, and picks one. Another can be chosen in the settings.
- Ask, read the answer while it arrives, stop it, and ask again.
- Read Markdown with tables, highlighted code, links, and sums that are typeset.
- Work on the cards a tutor writes: questions, quizzes with every kind of answer, plans, maps and flashcards. What has one right answer is marked at once. The tutor judges the rest.
- Close the app and find the lesson again, with every answer and mark, here or in the Electron app.
- Use everything with the keyboard alone, or with a screen reader, in light or dark.

## What does not work

- **Cards that only the web app draws.** Simulations, practice of a language, films, games and the like are named and kept in the lesson. Pages that a tutor writes in HTML need a browser engine, and this app has none.
- **Answers given here look unanswered on the card in the web app**, although the lesson shows the learner's message with them. The web app keeps its own journal of answered cards in the browser, not in the shared store.
- **No clock in quizzes.** The time a learner took is told to the tutor, and nothing runs out.
- **Sums inside of a sentence are plain text**, as in "x² ≈ (a + b)/2". Only those on a line of their own are typeset.
- **No signing in** with a Keating account or a subscription. A key is needed.
- **No models on this computer**, no speech, no web search, no courses, rooms or games.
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
tutor.blood       the two ways of asking (Anthropic's and OpenAI's) and what a reply is made of
web.blood         native/net.h: libcurl
lesson.blood      a lesson as every Keating app keeps it
documents.blood   cards inside of a reply, read by source.blood
grading.blood     marks
markdown.blood    Markdown, with drawings.blood for maps and sums
credentials.blood the learner's keys: native/keyring.h, the Electron app's file, older places
host.blood        a Node process with the store that all Keating apps share
workspace_*.blood files and programs in the learner's workspace, for a tutor's tools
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

Then here:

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

The unit tests hold the app to `desktop/contract`: the cases that every desktop app shares, the rules recorded from the web app, and recorded answers of providers. The app tests start the real program under Xvfb with a home folder and a keyring of its own and without a network. They find its parts by role and name through the accessibility tree, and a small local server plays the provider. `PHOTOS=<folder>` keeps photographs.

## Package it

```
scripts/package.sh ../dist/host <folder of Node 24 from nodejs.org>/bin/node
```

This makes `out/keating-blood-<version>-linux-x86_64.tar.xz`, one folder that runs from wherever it is unpacked. The system has to bring GTK 4.16, libsecret, libcurl, fontconfig and glibc 2.38 or newer: Fedora 41, Ubuntu 24.10, Debian 13 and later.
