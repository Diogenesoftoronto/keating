# Sacred terminal surface

Keating adapts the interaction grammar of the official [Sacred Computer component catalog](https://www.sacred.computer/) to native OpenTUI renderables. It does not load Sacred's React runtime in the terminal. The adaptation keeps Keating's own paper, ink, phosphor, and amber semantic colors while preserving the parts that make Sacred useful: layered windows, exact selection state, keys printed where they work, and tree lineage.

![The home screen: Keating's mark above sessions to continue, cards that are due, a course and questions to start from](assets/screenshots/tui-startup-logo.png)

The terminal is not a small browser. Where the web mirrors chat bubbles with portraits, the TUI writes a single column of text:

- **One glyph per turn, no names.** A learner turn is `>` on a faint band; Keating is `◆`; tools are `→`, artifacts `▣`, notices `·`, errors `✕` (ASCII: `>`, `K`, `->`, `#`, `.`, `X`). The glyph is the only identity, so a turn costs zero extra rows.
- **Weight follows importance.** Tool calls and short notices are one dim line (`→ read  notes.md (+40 lines)`); prose turns are Markdown under a hanging gutter; only artifacts get a bold heading.
- **Bottom-anchored.** The conversation sits on the composer, the way a terminal scrolls, instead of floating under an empty pane.
- **Generated components are Markdown.** Quizzes, goals, study plans, decks, and models render as numbered questions, task lists, tables, and fences, with one italic pointer when a richer surface (web, desktop) is needed. Lifecycle and revision bookkeeping stays out of the transcript.
- **Chrome is quiet.** The header is one line: the mark, what the session is about, and at the right the model that answers. The status line is a short `key action` list that drops its last hints when they do not fit. A dialog has its name in its top edge and its keys in the bottom one.
- **Motion says something or stays away.** What moves tells the learner what Keating is doing. It never holds up a key, never covers words that are being read, and stops altogether when there is nothing to tell.

![A question and its answer in one column of text, the side panel open beside them](assets/screenshots/tui-conversation.png)

## The page

Every surface hangs from the columns in `src/tui/page.ts`: a turn's glyph two cells in, words four cells in, two cells kept clear on the right. The page is at most 100 columns wide. A wider terminal gets margins, because the eye loses its place on longer lines, and a shorter one gives up blank rows before it gives up words:

| Terminal rows | What has gone |
| --- | --- |
| 30 and more | nothing |
| 18 to 29 | the margin above the header and below the status line |
| 12 to 17 | the blank row above the composer as well |
| 9 to 11 | the blank row under the header as well |
| fewer than 9 | the header |

A conversation longer than the page goes along with an answer only while its end is in view. Whoever has gone back to read stays where they are, whatever arrives below and however the window changes; a mark above the composer says that there is more, and when it is new. A click on it, or anything the learner sends or asks for, leads back to the end. Where text does not fit, a thumb as long as the part in view lies in the margin and can be dragged.

One surface fills the page at a time: the tour on a first run, the home screen until a conversation begins, then the transcript, or a page about a codebase in place of either. The composer and the status line keep their place under all but the tour. The side panel (`Ctrl+B`) stands beside the page on terminals of at least 88 columns by 22 rows, and its edge can be dragged.

## Home

Before the first word of a session the page shows what there is to do, read from local files: sessions to continue, cards that are due or topics that are fading, the codebase studied last and the project the learner is in, courses on disk, and always a question to start from. The questions change overnight, not on every visit. Where there is room, the last seven days stand under the list with the studied ones lit; days without study are left blank and never remarked upon.

While the composer is empty the arrow keys and Enter belong to the list, and the first letter typed takes them back. Choosing a question puts it in the composer to be changed or sent; nothing is sent by choosing. A notice of one short line is an aside: it is read in the status line and leaves the home screen up.

With no model connected the header says so and connecting one is the first row. A question asked anyway stays in the composer while the list of providers opens, so nothing has to be typed twice; `/login` opens the same list at any time.

## A codebase

![The overview of a small project: what it is, its parts in frames with a bar for how much code each holds, and what there is to do](assets/screenshots/tui-codebase.png)

`Ctrl+G` or `/codebase` opens a page about a repository, and `/codebase` takes its name as well: a folder, `owner/name`, or a link. Without a name it offers the project the learner is in first, those opened before under it, and a few that are worth reading. While a repository is being read the page says which files it is at, and Esc stops it.

Every page has something to read above what can be done. The composer keeps the keyboard, as on the home screen: while it is empty the arrow keys, Enter, Esc and the numbers belong to the page, and the first letter typed begins a question.

| Page | What stands on it |
| --- | --- |
| Overview | What it is, its parts, where it starts, who makes it and why, and what is due |
| Its parts | One level at a time, down to a file. `▼` is what the marked part uses, `▲` what uses it, `◆` both |
| Its story | Purpose, chapters, people and plans in the words of its makers, with where they stand. Every turning point opens |
| The course | Units, lessons and checkpoints. A step is read, answered or put together on the page, and settled by the lines behind it |
| Practice | Six questions, what is due first |
| Review a change | A commit, a range, a pull request, or what is not committed yet, step by step |
| Find something in it | Names and words, best match first |

A part is a frame with its name in the edge and a bar for how much code it holds; whatever uses others stands above them. Below 26 rows of page each part is one row instead. Code stands behind its line numbers. A line that is too long goes on in the next row, with `↪` in the margin (ASCII: `\`), and none is cut.

A question asked here takes along the lines that are on the page, as quoted material, and the conversation shows which. `Ctrl+G` leads from there back to the page, which has waited where it was. Asking the tutor in the middle of a checkpoint turns it into practice, and the status line says so before the question is sent.

![A step of a course: a function with the name of the next call taken out, and four names to choose from](assets/screenshots/tui-codebase-course.png)

What can be learned there, and what counts as shown, is in [Learn a codebase](codebase-learning.md#in-the-terminal-interface).

## Writing and answering

The composer grows with what is written in it, up to eight lines or half of a small page, and after that follows the cursor with a thumb at its edge. Lines that are pasted stay lines. While something is written the status line says how to start another one.

A quiz or a group of questions is asked one at a time, each in the way its kind wants to be answered: a choice from a list; several, marked with `●` and taken back the same way; a line for each blank; an order, picked place by place; or a passage, with room for a few lines from the start. The frame says which question of how many it is.

Cards the tutor sets are gone through the way Review does it: the front, the answer once the learner asks for it, and under it the ratings. The hint of a quiz question is read in a dialog that leads on to the quiz.

Esc keeps the answers and ratings given so far. `Ctrl+U` then says how many there are and goes on from there, or begins again. What was half written for the tutor moves to the composer, under anything already begun there.

What is handed in reads as the learner's own turn, with each question quoted above its answer. The result says what was right and which questions to look at again; talking them over is left to the tutor.

## Answers

![A worked derivation: stacked fractions, a brace over three cases, a table, a nested list and Python in color](assets/screenshots/tui-answer.png)

A tutor writes Markdown and TeX, and the page shows neither. `src/tui/terminal-markdown.ts` sets an answer for the width there is, and sets it again when that changes.

- **Formulas are drawn.** One on a line of its own gets the rows it needs, with fractions stacked and brackets as tall as what they hold. One inside a sentence stays on its line: `b/(2a)`, `√(x² + 1)`, `x ∈ ℝ` (ASCII: `sqrt(x^2 + 1)`, `x in R`). TeX is printed only where Keating does not know how to set it, and then all of it, never half translated.
- **Lists hang.** Numbers, bullets, and tasks use the interface's own marks, and a line that wraps continues under the words, however deep the list goes. Code and formulas inside an item keep its indent.
- **Code keeps every character.** It stands in behind a thin rule. `src/tui/highlighter.ts` colors it, in two dozen languages, without a grammar to load or a worker to wait for.
- **Signs mean what they meant.** `[0, 1]`, `~5`, `5*3`, and `snake_case` are printed as they were typed. Only what is truly emphasis, code, or a link becomes one.
- **Links say where they lead.** In a terminal that can open links the words are enough; in any other the address follows in parentheses.

While an answer is arriving, a mark that still lacks its partner is held back, so bold words, tables, and formulas appear set and their source never shows.

Quizzes, decks, and questions go through the same words before they are asked, and a quiz question stands under its level: Recall, Application, Transfer. What goes back to the tutor is its own text, untouched.

## Lists and dialogs

![The command palette over a dimmed page: commands in groups, what each is for, and its key at the right](assets/screenshots/tui-command-palette.png)

`src/tui/sacred-menu.ts` draws every list: the palette, the pickers, settings, the home screen, and the side panel.

- Rows are set in columns: a group's name in the margin, the label, supporting words, and at the right a hint (a key, an age, a setting's value).
- Exactly one row on the screen is a filled bar, and the keyboard is on it. A list without the keyboard keeps its place with `›` and a faint band, and `●` marks what is already in effect: the open session, the model in use.
- What had to be shortened in the selected row is printed in full under the list. Where a column of supporting words would cut most of them, it is left out and they are read there instead.
- More than seven options open on a filter: type to narrow, arrows to move, Enter to choose. A shorter list answers to a row's number or its first letter, and Space chooses as Enter does.

A dialog lies over the page it came from and dims it instead of hiding it. It is as large as what it has to say, stands clear of the side panel, and leaves the composer's frame whole; only on a terminal too short for that does it take the composer's place. Esc, `Ctrl+P`, or a click outside closes it, so no list ends in a row that says Cancel. Dialogs may lie on one another: a question that comes in while a list is open is answered first, and the list is still there afterwards.

Settings stay up while their values change. Review walks through the due cards one after another, question, answer, rating, and every rating says when the card would come back.

## Keys

| Key | What it does |
| --- | --- |
| Enter | Sends the question, or finishes an answer; on the home screen opens the selected row |
| `Ctrl+J` | Starts a new line in the composer or in an answer. So do Shift+Enter and Alt+Enter, where the terminal reports them |
| Home, End | The ends of the line; with Ctrl, the ends of the text |
| PgUp, PgDn | Go back and forth in the conversation, or on a page about a codebase, without leaving the composer; in a dialog, in the text above its choices |
| Tab, Shift+Tab | Tab moves on to the transcript and the side panel; in a dialog both move between its parts |
| Tab while typing | Finishes a `/command`, or browses project files for an `@reference` |
| Esc | Closes a dialog, leaves the side panel, or goes back from a page about a codebase |
| `Ctrl+P` or `:p` | Finds any command |
| `Ctrl+S`, `Ctrl+N` | Sessions; a new session |
| `Ctrl+L`, `Ctrl+O` | Library; courses |
| `Ctrl+G` | A codebase; from its page to the conversation, and back |
| ←, → | On a page about a codebase, the step before and the next one |
| `Ctrl+M` or `:m` | Chooses a model. Terminals that send Enter for `Ctrl+M` have `:m` |
| `Ctrl+T` | Cycles how long the model thinks |
| `Ctrl+X`, `Ctrl+R` | Stops a response; sends the last failed question again |
| `Ctrl+U`, `Ctrl+F` | What can be done with the document in hand; searches the transcript |
| `Ctrl+B` | Shows or hides the side panel |
| `Ctrl+C` | Leaves. The session stays saved |

A colon typed in an empty composer stands for Ctrl in all of these but `Ctrl+B` and `Ctrl+C`. Every command in the palette also answers to its name after a slash (`/review`, `/settings`, `/quit`), with `/models`, `/new`, and `/exit` as other names. A command nobody here knows goes to Pi as it was typed.

## The logo

![Eight moments of the opening: a beam traces the mark's outline, the forms are hatched in, the letters catch the light](assets/screenshots/tui-startup-frames.png)

There is no pasted art. `src/tui/brand/shape.ts` holds the outlines of the two forms that leave a K between them and of the letters in KEATING; everything the terminal shows of the logo is sampled from them at the size at hand. The letters are fitted to whole samples, so the gaps between them survive at eight dots high.

`planLogo` picks the richest treatment that fits a box: the lockup with drawn letters, the lockup with the name typed in the gap, the letters alone, the mark alone, or one line of type. A cell is filled in one of four ways:

| Encoding | Samples in a cell | Where |
| --- | --- | --- |
| Braille | 2 × 4 | Everywhere it can be trusted |
| Quarter blocks | 2 × 2 | On request, for fonts that draw Braille badly |
| Half blocks | 1 × 2 | The Linux console, whose font has no Braille |
| ASCII | 2 × 2, set in `8 d b P Y` | ASCII mode |

The mark opens every start. A beam traces its outline and keeps running round it for as long as Pi takes to come up; then the forms are hatched in and the letters catch the light. Typing meanwhile is never held back, and the rest of the show is skipped for it. On the home screen a band of light crosses the mark now and then, and every fourth time, or at a click, it makes one whole turn as a solid. With nobody at the keyboard it comes to rest.

## Motion

What Keating is doing is drawn on the composer's frame, where it takes no row of its own. The caption in the upper edge says the same in words, so the state is legible without color, without motion, and to a screen reader.

| Phase | What moves | When |
| --- | --- | --- |
| Thinking | Two comets circle the frame | Working out what to say |
| Reading | A gaze hops along the lower edge and sweeps back | Looking something up |
| Tool | Dashes ratchet round, like a paper feed | Making a plan, a map, a quiz |
| Grading | Notches are struck one by one | Marking work, checking facts |
| Speaking | The lower edge carries a voice | The answer is arriving |
| Waiting | A pulse runs out from the caption, then all holds still | A quiz, a deck, or a question is the learner's to answer |
| Error | The line breaks and stays broken | Something failed; the words are back in the composer |

A celebration takes less than two seconds and no keys. A quiz passed, a deck recalled, a step done, or days of study in a row send light along the composer's edge, and each mark that stands for something right throws sparks up behind the words. When a plan or a goal is finished for good, the sparks gather into the mark. What went badly is recorded where it always is and not remarked upon.

All of it runs on one clock, `src/tui/motion/scheduler.ts`: at most thirty frames a second, one timer set for whatever is due next, and no timer at all while nothing plays. Frames are pure functions of time, size, glyphs, and color depth that say how much light falls on a cell; `src/tui/motion/paint.ts` turns light into the theme's colors. With motion off, every surface shows the picture its animation would have ended on.

## What the terminal can do

Keating asks the terminal's environment and takes the best it can be sure of. These settle it by hand:

| Variable | What it settles |
| --- | --- |
| `KEATING_THEME=light` or `dark` | The theme. Otherwise `COLORFGBG` decides, and without it the theme is dark |
| `NO_COLOR`, `FORCE_COLOR=0` | No color. Selection becomes inverse video, and light is drawn by leaving dots out |
| `FORCE_COLOR=1`, `2`, `3` | 16 colors, 256, or all of them. Otherwise `COLORTERM` and `TERM` decide |
| `KEATING_ASCII=1` | ASCII only. Also under `TERM=dumb` and in the C and POSIX locales |
| `KEATING_NO_MOTION=1`, `REDUCE_MOTION=1` | Nothing moves. Also under `CI` and `TERM=dumb`, and when the output is not a terminal |
| `KEATING_LOGO_STYLE=braille`, `quadrant`, `half`, `ascii` | How the logo and the sparks are drawn |
| `KEATING_EDITOR_MODE=vim` | Vim keys in the composer |

![The home screen in ASCII at 80 by 24](assets/screenshots/tui-startup-compact.png)

## Component map

| Sacred contract | Keating implementation |
| --- | --- |
| Message, MessageViewer (gutter glyphs, no bubbles) | `src/tui/sacred-transcript.ts` |
| Generated components as Markdown | `src/tui/ui/render.ts`, `src/core/cards.ts` (`toolResultCard`) |
| ListItem, ActionListItem, selection state | `src/tui/sacred-menu.ts` |
| Input, TextArea | `src/tui/host/growing-input.ts` |
| A page to read above its choices | `src/tui/codebase/pages.ts` (what stands on it), `src/tui/codebase/blocks.ts` (how it is set), `src/tui/host/codebase-screen.ts` |
| Card, Window, Dialog, Popover behavior | `src/tui/overlay.ts` (what is said and how large), `src/tui/host/dialogs.ts`, `src/tui/host/dialog-frame.ts` |
| SidebarLayout, draggable handle | `src/tui/sacred-sidebar.ts` |
| TreeView | `src/tui/session-browser.ts` |
| Block loader | `src/tui/motion/signal.ts` on `src/tui/activity-signal.ts` |

An answer passes through four modules on its way to the page, each of them pure and testable without a terminal: `src/tui/terminal-markdown.ts` for its blocks, `src/tui/terminal-words.ts` for the words of a line, `src/tui/math.ts` for formulas, and `src/tui/highlighter.ts` for color.

Around them, `src/tui/opentui-host.ts` starts and stops the host, `host/shell.ts` builds the tree, `host/view.ts` is the only module that writes to it, `host/interaction.ts` decides what a key means, and `host/flows/` holds one module for each thing a learner can do. `src/tui/palette.ts` names the color roles; surfaces choose a role, never a color. `src/tui/chrome.ts` sets the header, the status line, and the caption.

Opaque values such as session paths remain separate from bounded display labels. Every surface has a Unicode and ASCII presentation, exposes keyboard focus, and retains direct click behavior where the terminal reports mouse events.

### Adding a surface

1. Decide what it shows in a pure module that takes facts and a `TuiPage` and returns rows and sizes, as `src/tui/home.ts` does. Test it at the edge sizes there.
2. Draw it in a class that owns its renderables under one `root` and reports choices through a callback, as `src/tui/host/home-screen.ts` does. Where one page follows another, `show` a page and wait for what is done with it, as `src/tui/host/flows/codebase-session.ts` does; then the way back is the way the learner came. Mount the root in `createTuiShell` and let `HostView.showSurface` decide when it is up.
3. Put what its choices do in a module under `src/tui/host/flows/`, and its command in `TUI_COMMANDS`; the palette, the slash command, and Tab completion follow from that.
4. Give it a story in `textbook/`.

A flow that only asks needs none of this: hand `presentSelect` its rows, or `chooseSeveral` in `src/tui/host/flows/common.ts` its options. A new tool gets its phase and its words in `src/tui/activity.ts`, and something new worth celebrating goes in `src/tui/celebration.ts`.

## Recorded proof

The landing-page tape deck uses two reproducible VHS recordings of the `keating tui` source host:

| Flow | Recording source | Documentation master | Landing asset |
| --- | --- | --- | --- |
| Messages, model picker, and complete-branch fork | `docs/tui-collaborative.tape` | `docs/assets/tui-collaborative.mp4` | `web/public/tapes/tui-collaborative.mp4` |
| First-run tour, name, and the home screen | `docs/tui-onboarding.tape` | `docs/assets/tui-onboarding.mp4` | `web/public/tapes/tui-onboarding.mp4` |

The onboarding tape deliberately starts without credentials, walks through the tour, then records how a name is set. The collaborative tape uses the loopback-only fixture in `scripts/tui-demo-provider.mjs` and `docs/fixtures/tui-demo-*.json`; it exercises the production transcript, model picker, session persistence, and fork tree without network access or operator secrets. Validate the sources with `vhs validate docs/*.tape` before recording them again.

Without VHS, `scripts/tui-capture.py` plays a scenario against the real interface under a pseudo-terminal, with the same loopback provider and a throwaway project, and `scripts/tui-render.mjs` turns the recording into PNGs with xterm.js:

```bash
python3 scripts/tui-capture.py home.json --out .keating/tui/captures
bun scripts/tui-render.mjs .keating/tui/captures/home.cast.json --out .keating/tui/captures
```

A scenario is a few lines of JSON, described at the top of the first script: a size, an environment, what to type, and the moments to photograph. The interface runs from source, but Pi loads Keating's built extension, so run `bun x tsc -p tsconfig.json` and `bun scripts/copy-core-templates.ts` once before.

## Component workshop and still frames

The [Textbook workshop](../textbook/README.md) lets you inspect the production
renderables with offline fixtures: the logo at every size and in every
encoding, each activity phase, the home screen, the tour, dialogs,
celebrations, the transcript, and the side panel, in light colors and in ASCII.
Run `devenv tasks run keating:textbook` and open <http://127.0.0.1:6007>.

The stills in this guide were made with the two scripts above, from the
production terminal host in a throwaway project with a few authored sessions,
cards, and a course, and the loopback demo provider. The documentation site has
its own set, regenerated with
`rtk devenv tasks run keating:docs-screenshots` from
[`docs/tui-screenshots.tape`](tui-screenshots.tape), with dates and revision in
the [capture manifest](../scripts/docs-site/assets/screenshots/captures.json).

## Upstream acknowledgment

The component behavior was studied from Sacred/SRCL's public component documentation and TypeScript sources, distributed under the MIT license. Keating's OpenTUI code is an independent adaptation and retains an acknowledgment in `src/tui/sacred.ts`.
