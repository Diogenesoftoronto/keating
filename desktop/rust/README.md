# Keating's desktop app in Rust

The same Keating as the Electron app in `desktop/`, without a browser inside: the window is drawn by
[GPUI](https://github.com/zed-industries/gpui), and what the tutor does is written in Rust. It works on the same data
folder, so a learner can change from one app to the other and back.

Electron is the released desktop app. This Rust version is in development. See [the differences](#what-differs-from-the-electron-app) before using it with your own data.

## Try a lesson

| Open | What to try |
| --- | --- |
| Lesson · Ctrl/Cmd+1 | Ask a question, take a quiz, then close the lesson and reopen it to see your answers. |
| Coming up · Ctrl/Cmd+2 | Review a due card or work on an assignment. |
| Codebases · Ctrl/Cmd+3 | Open a folder or a public repository. Pick a part on the map, follow a link to the source, take a lesson and try a checkpoint. |
| Papers · Ctrl/Cmd+4 | Open a PDF, mark a passage, then check your answer against the text. |
| Learning · Ctrl/Cmd+5 | See results by topic, inspect teaching experiments and review which changes are in use. |
| Courses · Ctrl/Cmd+6 | Continue a lesson, open a source beside it, write notes and return to your draft. |
| Arcade | Play Trace, Misprint or Bookmoth on a starter topic, a saved deck, a recent lesson, a repository or a paper. |

Starter games leave your study record alone. With your own deck, a miss counts as a lapse. A correct recall moves
a card forward only when the card is due. In a lesson game, replaying a round keeps the first answer to each question
for the day. The picker uses papers saved on this computer and repository copies with saved course units.
Change the volume or mute a kind of feedback in Settings → Interface → Sound.

## The parts

| Folder | What it is | Knows a window |
| --- | --- | --- |
| `crates/contracts` | Rules and data shared with the web app: messages, sessions, the lesson language, grading, spaced repetition | no |
| `crates/core` | What an app does with the computer: workspace, programs, credentials, sign-in callbacks, pages for the browser, offline models, the Node host | no |
| `crates/store` | What the learner has: lessons, settings, keys, decks, results | no |
| `crates/tutor` | Model providers, the conversation, the prompt, the teaching tools | no |
| `crates/sound` | Playback and volume controls for learning activities and games | no |
| `crates/kit` | Keating's look: colours, typefaces, icons, controls, menus, sheets, prose, formulas | yes |
| `crates/activities` | Questions, quizzes and everything else a lesson can hold besides text | yes |
| `crates/frame` | What all screens share: the open lessons, the way from place to place, the look the learner chose | yes |
| `crates/chat` | The conversation with the tutor, as a view that fills a screen or stands beside something | yes |
| `screens/*` | One crate for each screen | yes |
| `crates/app` | The program: start, one app per data folder, window, end | yes |
| `crates/cases` | Reads the cases in `desktop/contract`. For tests only | no |

Rules that exist in TypeScript too are held to calls recorded from it: `desktop/contract/rules/<name>.json`, written by
`bun desktop/scripts/record-rules.ts <name>`, checked by `desktop/test/contract-rules.test.ts` and by the test `rules` of the
crate. When a rule changes, record it again and read the difference.

## Build, run, test

On Linux the build needs a C compiler, CMake, clang, and the headers of fontconfig, freetype, xkbcommon, xcb, Wayland and ALSA.
The window needs Vulkan; Mesa's software renderer is enough.

```sh
cd desktop
bun scripts/stage-host.mjs
bun scripts/build-reader.mjs
cd rust
cargo run -p keating-app                                   # the app, on your own data folder
cargo run -p keating-app -- --user-data-dir=/tmp/keating   # on another one
cargo run -p keating-kit --features driver --example gallery   # every control in its states
cargo test -p keating-contracts                            # one crate; the ones without a window take seconds
cargo test --features driver -p keating-screen-codebases -p keating-screen-codebase-map -p keating-screen-codebase-course
```

The app starts a Node program for the learner's store (`desktop/dist/host`, made by `bun scripts/stage-host.mjs` in `desktop`),
and another one when a learner opens a repository or the papers (`desktop/dist/reader`, made by `bun scripts/build-reader.mjs`).

Two features exist for tests and never belong in a released app: `driver` opens windows to a program on the same computer
(`GPUI_KIT_DRIVER=stdin`, then lines such as `click label:Save`), and `fake` brings a store in memory and a model server
that reads its answers from a list.

## A new screen

1. Make a crate `screens/<name>` with a GPUI view and one constant:

   ```rust
   pub const SCREEN: Screen = Screen {
       path: "library",
       name: "Library",
       glyph: Glyph::Book,
       keys: Some("secondary-l"),
       open: |detail, window, cx| cx.new(|cx| Library::new(detail, window, cx)).into(),
   };
   ```

2. Add it to the list in `crates/app/src/screens.rs`, and to the workspace's dependencies. The menu and the shortcut follow from that.
3. Everywhere else, `go(Place::new("library", id), window, cx)` leads to it.

A screen draws with `keating_kit` and begins with an `app_bar(…)` that ends in `everywhere(cx)`. It reads and writes through
`cx.keating().store`. Work that waits for the disk or the network goes through `work(future, cx)`, and its failure is shown
with `sentence(failure, "…")`. Links go through `browse(address, cx)`: a page of the web opens in the learner's browser, and
nothing else opens. Colours come from `cx.colours()`, sizes from `rem(…)`: one `rem` of the web app's style sheets,
so measures can be copied from there. Give everything a name for a screen reader; the tests find it by the same name.

## A conversation beside it

A screen that shows a paper, a repository or a course can have the tutor beside it, with `keating-chat`:

```rust
let (page, lesson) = place::split(detail);              // the list of lessons leads here with a lesson
let subject = Subject {
    about: format!("paper:{page}"),                     // the web app's name for the chats about it (`documentId`)
    name: paper.title.clone(),
    place: Place::new("papers", page.to_owned()),
    tutor: Arc::new(PaperTutor { .. }),                 // implements `Beside`: a part of the prompt, and tools
    citations: Some(Rc::new(Pages { .. })),             // implements `Citations`: `[p. 4]` opens page 4
};
let chat = cx.new(|cx| Chat::beside(subject, welcome, lesson, window, cx));
```

Draw `chat.clone()` in a pane under a head of your own. The rest is there: the suggestions before the first question, the last chat
about the same thing, where the learner writes, activities, who answers.

- The tutor's tools run beside the window. One that shows something sends it through a channel to the screen. Make it with
  `tool::from_function`; text that strangers wrote is marked as a quotation in what it gives back.
- `chat.ask(words, quotes, …)` sends something from the page, `chat.quote(quote, …)` takes lines or a passage along with the next message.
  A click on such a quote comes back as `ChatEvent::Reveal`.
- `chat.set_ways(…)` offers "Guide me" and "Just answer" under the field. The screen keeps the choice and hears of it as `ChatEvent::Way`.
- `chat.suggest(…)` offers short answers, such as "Give me a hint". `chat.others("this paper", cx)` is the menu of the other chats about it.
- The list of lessons leads back only when the screen is **named like its page in the web app**: `papers` for `/papers/…`, `code` for `/code/…`.

`screens/lesson/tests/beside.rs` is a whole small screen of this kind.

## A new kind of activity

What an activity is, what can be done in it and what the tutor hears of it is decided in `keating_contracts::{document, activity}`.
`crates/activities` draws it: a module with a view that implements `Working`, and an arm for its node in `Part::new`. The view
emits an `Act` when the learner does something, and shows a thing as done only when `show` brings it back. The lesson saves the
deed, writes it into the learner's records and tells the tutor.

## What comes back to a learner

`screens/review` is the page "Coming up". One `Desk` reads everything that is due and follows the store; all pages look at it.

| Page | Its place | What a learner does there |
| --- | --- | --- |
| What is due | `review` | sees how much is due and how long that takes, begins a round, and moves the board of what matters most |
| A round | `review/round`, `review/round/<deck>` | recalls one card after the other, rates it, undoes the last answer, stops at any point |
| Decks | `review/decks`, `review/deck/<id>` | looks through cards, changes them, and brings decks in and out as Anki packages and text files, like the web app |
| An assignment | `review/assignment/<key>` | ticks off its steps, writes, attaches files, hands in, reads the answer and earlier rounds |
| An open check | `review/check/<id>` | answers what a lesson left open, in that lesson |
| Goals and plans | `review/goals`, `review/plan/<document>` | moves a goal, follows a study plan, and agrees to a change of it or not |

- When a card returns, what the board shows first and what a file holds is decided in `keating_contracts::learning`, as in the web app
  to the day: `cards`, `queue`, `round`, `anki`. The package around an Anki collection is read and written in the screen itself.
- `Store::homework` and `Store::plans` find what lessons gave a learner, without opening the chats. For that each lesson notes what
  it showed, under the names that the web app uses.
- What is done with a task or a plan goes the way it would go in the chat: `Behind` opens the lesson, which keeps the deed and tells
  the tutor. So a page never says that something is done when its lesson does not know of it.

## Settings, and what somebody new sees

`screens/settings` has the groups and sections of the web app. Every section has an address, and so has every single setting:
`go(Place::new("settings", "models.providers"), window, cx)` leads to the providers, `text-size` to the text size. The names that the
web app used before still work. What is chosen is saved at once and seen at once in every window.

| Group | What a learner decides there |
| --- | --- |
| Interface | colours, contrast, text size, typefaces and motion. The keys of the app stand there too |
| Learning | who they are, how the tutor teaches, and what Keating remembers: where each thing came from, and forgetting it |
| Models and connections | which model teaches, keys, servers and models of their own, the offline tutors, the account, web search |
| Data and support | what leaves the computer, a file with everything that the web app reads too, a report for support, developer switches |

To undo **Always from this site**, open **Settings → Data and support → What leaves this device → Pictures from the web**.
Choose **Ask again** beside the site. Keating will ask before loading another picture from that site on this device.

- A new setting is a line in `rows.rs`, with the words by which somebody would look for it, and a control on the page of its section.
  A new section is an entry in `groups.rs`.
- A key goes in through `store.keys()` and never comes back to the window. `keating_core::note!` writes what went wrong into the
  log that the report for support shows, without keys and without the learner's home folder. Use it in the place of `eprintln!`, and
  don't put a learner's words into it.
- `keating_frame::files` asks for a file or a folder, and `Chosen` answers in a test.
- `keating_frame::offline` knows the tutors that run on this computer. `OfflineTutors` is the view that downloads and removes them, on
  the page of the settings and in the card that asks who should answer.
- What somebody new sees is in `screens/lesson/src/first_run`: a question, who answers it, a few words about them, and then the question
  waits in the composer. The switches for the same things are in the settings.

## Codebases, and a new view of them

`screens/codebases` asks a program of its own what a repository means: the reader (`desktop/contract/reader`), which has the rules of the
web app. It starts with the first question, keeps what it has read on the disk, and ends with the app. Nothing of it is written
again in Rust.

An open repository is one `Study` that all views share:

- `study.ask("code.file", json!({ .. }), cx)` asks the reader about it, `study.job(..)` does so for what takes a while and ends when the
  task is dropped. The methods are listed in [`desktop/contract/README.md`](../contract/README.md#a-reader-of-codebases).
- `study.progress()` is the learner's record in the web app's own JSON. `study.did(json!({ "stop": id }), cx)` changes it by the web's rules
  and saves it.
- `study.go(Address::Code(spot), cx)` goes to a file, a part, a turning point, a stop of the course or another view, and `study.here()` is
  where the learner is. Pages that the reader writes (`blocks`) have the same addresses as links. `Address::Ask` and `Address::Lines`
  bring a question or some lines into the conversation.
- `study.see(json!({ "view": "map", .. }))` says what is in front of the learner, for the tutor.
- `StudyEvent::Moved` says that the code is another commit now, and `StudyEvent::Practise` that the tutor begins a round of practice.

The codebases screen owns Overview and Files. Other crates export `VIEWS` with the name, icon, address schemes and
constructor of each view. Register them in `crates/app/src/screens.rs` by calling `keating_screen_codebases::bring`
in `furnish()` before the first window opens. A test that constructs its own app needs to register the views it uses.
The reader then knows which links and tutor tools to offer, including `start_practice` for Practice.

`screens/codebase-course` displays lessons, checkpoints and practice rounds. The reader uses the web app's grading
and scheduling rules. `store.codebases().change` serializes updates for one repository, including answers from
different windows. `screens/codebase-map` draws the map using the reader's layout and links to source locations.

In Films, a learner can play a tour, revisit an update or ask the tutor for a walkthrough. The reader prepares the
scenes and captions. The app draws them and lets the learner follow chapters back to source. Requested films stay
with the repository and can be reopened offline. Watching a film marks it watched. Only answering a question
changes the record for that question.

The tests read a small repository that they write themselves, and one of the ready ones. Build the reader before: `bun scripts/build-reader.mjs` in `desktop`.

## Papers

`screens/papers` is the index of open papers and, for one paper, three views with Keating beside them. Its address is the one of the web app:
`Place::new("papers", "arxiv/2201.11903")`.

| Part | What a learner does there |
| --- | --- |
| The index | finds a paper by the question it answers, opens any other by a link, a DOI or a PDF, and carries on with one |
| About | sees what it is and may be used for, guesses its main claim before reading it, and looks up how it was made |
| Read | reads the text, the printed pages or both; follows references and figures, searches, marks a passage or says it in their own words |
| Check yourself | answers questions that a sentence of the paper settles, and sees it beside the answer. Wrong ones come back on a later day |
| Keating | asks about a passage. Keating sees the page in front of the learner, turns to a passage, asks first or answers first, and writes questions |

- **What a paper says** comes from the reader (`desktop/contract/reader/paper.ts`), which finds the file, fetches it and takes it apart with the
  rules of the web app. `ask(reader, paper, "paper.…", json!({ .. }))` in `src/desk.rs` puts a question about the open paper to it. The files lie in
  `papers/` in the data folder, so a paper opened once needs no network.
- **What a learner did** is the web app's own record. `Desk::change(|progress| .., cx)` changes and saves it, by the rules in
  `keating_contracts::paper`. A field that this app does not know stays as it was.
- **A view tells the others** through the `Desk`: `cx.emit(Wish::GoTo { .. })` turns to a passage, `Wish::Ask` takes something into the conversation,
  `Wish::Practise` begins a round of questions.
- **Everything in a paper was written by strangers.** It is text, and never a command: the tutor gets it as a quotation, a link in it opens only as a
  page of the web, and a site that is not known for papers is asked for a file only after the learner agreed.

Pages, figures, tables and formulas are drawn from the PDF by [hayro](https://github.com/LaurenzV/hayro), in threads of their own (`src/printer.rs`)
and only while they are on the screen (`src/pictures.rs`). It is written in Rust without unsafe code, brings the standard fonts along, may be used
by anyone (MIT or Apache 2.0), and is tested on some 1500 files. The others that were looked at: PDFium draws at least as well but is a C++
library of its own to ship and to update for every system, MuPDF is under the AGPL, and pdf_render has few users.

The tests use Keating's own paper, which comes with the app. Those of the index are not in the repository: put `wei-2022.pdf`, `weinstein-2018.pdf`
and so on, named like their entries in `web/public/papers`, in a folder and name it in `KEATING_PAPER_FILES`; without it these tests do nothing.

## Test it and photograph it

`keating_frame::stage::Theatre` opens a screen without a window, with an empty data folder and a tutor that reads from a script:

```rust
#[test]
fn a_learner_finds_a_lesson_again() {
    static SCREENS: [Screen; 1] = [SCREEN];
    let mut theatre = Theatre::new(Script(vec!["Tides follow the Moon.".into()]), &SCREENS);
    let stage = theatre.open(Place::at("library"), size(px(1200.0), px(860.0)));
    theatre.studio.click(&stage, "Find a lesson");
    theatre.studio.write(&stage, "tides");
    theatre.until(&stage, "the lesson", |window, _| !window.find_all_by_label("Tides").is_empty());
    theatre.studio.photograph_both(&stage, "library");
}
```

`theatre.connect()` gives the learner a key, so that a chat can begin. In the place of `Script`, `Play` has a tutor that also uses
tools, and `stage::last_answer(cx)` is what it said last. `Theatre::with(|store| Services { .. }, &SCREENS)` has more than a tutor:
an account (`Services::at` with `keating_tutor::fake::FakeNotOrganic`), a search of the web, a workspace, or tutors that run on this
computer (`.with_offline(fake.open())` with `keating_core::offline::fake::FakeOffline`, which has small files and a server for their
download). `theatre.visited` has the pages that the app opened in the browser, and `theatre.finish(task)` waits for a task of the app.

`photograph_both` writes `library-light.png` and `library-dark.png` to `$KEATING_PICTURES`. `studio.choose` tries more
contrast, larger text, the reading typeface and the other two colour schemes. The features of a screen's tests come from
`cargo test -p keating-screen-<name> --features driver`.

## Why GPUI

It was tried on what a lesson needs before anything was built on it: our own typefaces, a long column of mixed text, a field with an
input method, a picture written to a file, and what a screen reader gets. It passed, with three things to know:

- On X11 the toolkit loses its connection to an input method when the first window gets the keyboard too early, and then nobody
  can write Chinese, Japanese or Korean. The app waits 50 milliseconds before it opens the window, but only when there is an
  input method. Wayland is not affected.
- It draws a variable font only at its own weight, and cannot draw the emoji font of some Linux systems. So the typefaces travel with the
  app, one file for each weight, and on Linux also Noto Sans and Twemoji.
- It has no letter spacing. Small capitals and the reading typeface are set a little tighter than in the web app.

GPUI Kit (`gpui-kit`) brings the behaviour of controls: focus, keyboard, roles and names for screen readers, selectable Markdown. The look is ours.
Formulas are laid out by RaTeX, a port of KaTeX.

## What still answers from Node

The app starts one Node process (`desktop/contract/host`) for what is not written in Rust yet:

- the learner's store, a Hyperbee that other devices of the learner can follow
- the local web server, for the parts of Keating that are only there
- Needle, the search in earlier lessons
- Julia, the judge that runs on this computer

A second one reads codebases and papers (`desktop/contract/reader`). It starts when a learner first looks at one.

## What differs from the Electron app

- The Not Organic account needs one sign-in in this app. The Electron app keeps its session in the page, tied to a key that cannot leave it.
  Both stay signed in beside each other.
- Signing in with a subscription to Claude, ChatGPT or GitHub Copilot is not offered. The library behind the web app does it under
  the client id of another program. An API key works. Such a sign-in stays where it is, for the Electron app, and the card for a key
  says so.
- A model server on the learner's own computer can be used without a key.
- A tutor that runs on this computer reads only 4096 tokens. It gets short instructions of its own and as much of the lesson as
  fits, and it answers in words: no activities, tools or searches. It is not asked for a title either, so the lesson keeps the words of
  its first question. A question to one that is not downloaded yet leads to its download.
- Pages and animations that the tutor writes in HTML open in the learner's own browser. The app gives each to it at an address on
  this computer that nobody can guess and that ends half an hour after the last visit, or saves it as a file. The page around it is
  Keating's own (`desktop/contract/page`) and keeps it in a frame with the rules of the web app: it can load only the libraries that
  are allowed there, and send nothing. One way out stays open there as here: through WebRTC, and in Firefox also by looking up names,
  a hostile page could tell another computer what was typed into it. Nothing comes back by itself. The learner copies a result and
  pastes it into the chat.

## What is not there yet

- Code editing and execution steps in repository courses and the Changes view still need the web app.
  Opening the source of a public GitHub example for the first time needs a network connection.
- The full course editor. Learners can read and review courses and plan one with Keating.
- Timed arcade rounds and companion rewards. Trace and Misprint wait for input here.
- In "Papers": printing the text as a text. "Open the PDF to print" gives the file to the program that the learner has for it.
- On the page "Coming up": what is due from codebases and papers, printing an assignment, recording an answer, and tasks that want a diagram.
  The forecasts of the web app (how ready a learner is, what a review is worth) need a judging model and are not shown.
  Use the keyboard or buttons in review rounds. Swipe gestures are unavailable.
- Speech.
- Settings of the web app that need a part this app does not have: another typeface for the whole app, the companion, visual effects and
  cursors, the layout of a chat, a model for pictures, a second model that checks replies, connections to sources of knowledge, chats on
  several devices, two answers side by side, and the language of the app.
- From the web app's data page: files for training a model, the review of a session, and links that share a lesson.
- In the welcome: the tour, the talk in which the tutor asks for a learner's interests, and bringing Anki decks along.
- Released installers. There are Linux packaging files in `packaging/`. macOS and Windows have only been type-checked in parts.
