# Code explainers

A code explainer is a short narrated film about real code: how a part of a codebase works, or what an update changed. The author, a person or a model, writes only data: which lines to show and what is said about them. Keating draws the film, times it to the voice and moves it.

The same data becomes:

- a player in the web app, with chapters, captions, narration and a transcript;
- a page that plays from disk in any browser, with nothing to install and no connection;
- an MP4, rendered by `keating explain`.

No model is needed for any of it. A silent film is complete: the captions carry every word.

## Make one

Save this as `greeting.json`. It is an *outline*: a title and the places to look at.

```json
{
  "title": "How the greeting is chosen",
  "kind": "tour",
  "steps": [
    {
      "title": "Asking for the words",
      "path": "src/greet.ts",
      "startLine": 3,
      "endLine": 6,
      "why": "`greet` asks `wordsFor` which words to use, and puts the name behind them. It knows nothing about languages.",
      "symbols": ["greet"],
      "edges": [{ "to": "src/words.ts", "label": "calls `wordsFor`", "line": 4 }]
    },
    {
      "title": "Finding the language",
      "path": "src/words.ts",
      "startLine": 1,
      "endLine": 5,
      "why": "`wordsFor` looks the language up in `WORDS`. A language that is not there gets the English words, so there is always something to say.",
      "symbols": ["wordsFor"],
      "focus": [
        { "startLine": 1, "endLine": 1, "note": "every language it knows" },
        { "startLine": 4, "endLine": 4, "note": "English when in doubt" }
      ]
    }
  ],
  "check": { "question": "What does greet say to someone whose language is not in the list?" },
  "files": [
    {
      "path": "src/greet.ts",
      "language": "typescript",
      "source": "import { wordsFor } from \"./words\";\n\nexport function greet(name: string, language: string): string {\n  const words = wordsFor(language);\n  return `${words}, ${name}!`;\n}\n"
    },
    {
      "path": "src/words.ts",
      "language": "typescript",
      "source": "const WORDS: Record<string, string> = { en: \"Hello\", sw: \"Habari\", el: \"Γεια σου\" };\n\nexport function wordsFor(language: string): string {\n  return WORDS[language] ?? WORDS.en;\n}\n"
    }
  ]
}
```

Then run:

```bash
keating explain greeting.json --no-render
```

Open the `player.html` it names. Leave out `--no-render` for an MP4 as well, and add `--voice` to have it read aloud.

`files` can be left out when the code is in the project you run the command from. Keating then reads the lines itself, from the commits in `repo` if you name them, or from the files as they are now.

## Outline or spec

| | Outline | Spec |
| --- | --- | --- |
| You write | `steps`: the places to look at and why | `scenes`: every scene, its narration and its picture |
| Keating adds | Title card, map or file tree, diagram, recap, what lights up when | Nothing |
| Use it for | Tours and updates that come from a tool | A film you want to direct yourself |

`outlineToSpec` turns the first into the second, without a model. Both are plain JSON, both are checked before anything is drawn, and `keating explain`, the web player and the tutor's tool accept either. The types and their validators are in [`packages/learner-contracts/src/code-explainer.ts`](../packages/learner-contracts/src/code-explainer.ts), with every limit in `CODE_EXPLAINER_LIMITS`.

### Outline

| Field | Meaning |
| --- | --- |
| `title`, `subtitle` | What the film is about. |
| `kind` | `tour` explains how something works. `change` explains an update. |
| `steps` | Up to 16 places, in the order that explains them best. |
| `opening` | Said after the title instead of announcing how many stops there are. |
| `seconds` | About how long to run, from 30 to 600. Sentences that do not fit are left out. Without it every sentence stays. |
| `repo` | `name`, and optionally `url`, `commit` and `baseCommit`. |
| `theme` | `paper` or `terminal`. |
| `paths` | Other paths of the repository, drawn faintly around the ones in the film. |
| `map` | The repository as boxes inside boxes, to begin with the whole of it and fly to where the steps are: `name` and `whole` as in the `map` layout below, `into` for the box the steps are in, and `boxes` for the ones there that hold their code. Best drawn from an index, as [in the web app](#in-the-web-app). |
| `marks` | For a change: what happened to whole files. |
| `check` | A question to end on. |
| `files` | The code, when it does not come from the project. |

A step has a `title`, a `why`, a `path`, a `startLine` and an `endLine`. The `why` is the narration, so write it to be heard: one to three sentences, with code names in backticks. Optionally:

| Field | Meaning |
| --- | --- |
| `focus` | Lines to light up in turn, each with an optional margin `note`. Without it, the lines that contain the names in `why` light up as they are said. |
| `symbols` | What the code defines, the most important name first. |
| `edges` | Where the code leads: `to` another step's id, path or symbol, or something outside the film. They become the arrows of the diagram. |
| `change`, `before` | For a change: `added`, `changed` or `removed`, and the old lines. The step of something removed points at the old side itself. |
| `id` | Kept as the id of the scene, so a page can match a scene to its own data. |

### Spec

A spec has a `version` of 1, a `title`, `files` and `scenes`, and optionally `subtitle`, `repo`, `theme` and `paths`. A scene has an `id`, a `title` that names its chapter, a `narration` and a `layout`. `caption` replaces the words on screen when they should differ from the spoken ones, and `minSeconds` keeps a scene up when little is said.

`language` says what the narration is written in when it is not English, as a tag such as `fr` or `pt-BR`. Voices and screen readers go by it. An outline has none, because the sentences Keating adds around your steps are in English.

| Layout | Shows | What a step points at |
| --- | --- | --- |
| `title` | A title card, with small pictures of the code to come. | It has no steps. |
| `map` | A whole repository as boxes, and a camera that flies into one until its inside fills the picture. `whole` has `rows` of boxes and the `links` between them. A box has a `label`, and optionally a `purpose`, its number of `lines` and an `inside`, which is another such level. `name` is what the whole is called. | `into`: the box to be in, or nothing for the whole. `boxes`: the ones to light there |
| `tree` | The part of the file tree around the paths that matter. `root` limits it to one folder, and `marks` label what was added, changed or removed. | `paths` |
| `code` | Up to 80 lines of one file. Longer panes scroll by themselves. | `highlight`: line ranges |
| `diff` | Old and new lines in one pane. The compiler works out what changed. Give only `after` for something new, only `before` for something removed. | `before` and `after`: line ranges on each side |
| `flow` | A diagram of up to 10 nodes, laid out for you. | `nodes` and `edges`, by id |
| `split` | Code beside a diagram. | `highlight`, `nodes` and `edges` |
| `recap` | Up to five points, and a question to answer. | A recap has `points` instead of steps |

```json
{
  "version": 1,
  "title": "One scene about greet",
  "files": [
    {
      "path": "src/greet.ts",
      "language": "typescript",
      "startLine": 40,
      "source": "export function greet(name: string, language: string): string {\n  const words = wordsFor(language);\n  return `${words}, ${name}!`;\n}\n"
    }
  ],
  "scenes": [
    {
      "id": "greet",
      "title": "Putting a greeting together",
      "narration": "The words come from wordsFor. Then greet adds the name and an exclamation mark.",
      "layout": {
        "type": "code",
        "path": "src/greet.ts",
        "startLine": 40,
        "endLine": 43,
        "steps": [
          { "cue": "The words come", "highlight": [{ "startLine": 41, "endLine": 41 }], "note": "any language" },
          { "cue": "Then greet adds", "highlight": [{ "startLine": 42, "endLine": 42 }] }
        ]
      }
    }
  ]
}
```

- A step's `cue` is some words of the narration. The step starts when they are said. Steps without a cue share the time between their neighbours.
- A file can be an excerpt. `startLine` says where it begins, and every line number in the film is the one the file has.
- `revision: "before"` marks the old side of a change.
- An empty `highlight` shows the whole pane at full strength.

### What is refused

Every path and every line range has to exist in `files`, every symbol has to appear in the lines it is said to be in, and every cue has to be spoken, in order. Unknown fields, characters that hide or reorder text, and paths that leave the repository are refused too. So a film can only point at code that is really there. The boxes of a map are the one exception, because a map shows far more of a repository than a film has sources for. Problems are reported with their place, such as `scenes[2].layout.steps[0].highlight[0] is lines 60-64, outside the window (lines 40-58).`

## Writing the narration

- One to two minutes teaches better than five. Make another film instead of a long one.
- Say what the code does and why it matters. Do not read it aloud.
- Write names as the source has them. `speakable` turns them into words for the voice: `--root` becomes "dash dash root", `stale-build-recovery.ts` becomes "stale build recovery dot T S". In a film told in another language they stay as they are, and the voice says them its own way.
- Name what is on screen. In a film made from an outline, a line lights up when its name is said.

`writeNarration(outline, complete, { files })` asks a model for the words instead. `complete` is a function you supply that sends one request and returns the reply. The reply is used only when all of it holds up: every step answered, short enough, no code read aloud, no names or line numbers the outline does not have. Otherwise every step keeps the words of its `why`, and `problems` says what was wrong.

## How time works

`planTiming(spec, narration?)` decides when everything happens. A scene lasts half a second, plus its narration, plus 0.7 seconds, or its `minSeconds` if that is longer. Lengths are whole frames at 30 a second.

- Without recordings, scenes are paced at 150 spoken words a minute, counted the way a voice would say them.
- With recordings, `narration` gives the measured length of each scene, and the time of each word when it is known. Captions and highlights then follow the voice.

The result has the shape the film scripts under `video/` write to `timing.json`, so their tools can read it. A timing belongs to one script. `timingMatches` tells whether it still does, and a film with someone else's timing is refused.

## In the web app

```tsx
import { CodeExplainerPlayer } from "../components/code-explainer/CodeExplainerPlayer";
import { codebaseMap } from "../keating/codebase/map";
import { outlineToSpec, tourOutline } from "../../../shared/code-explainer/index.js";

const made = tourOutline(tour, { stops: unit.film, title: unit.title, atlas: codebaseMap(index).atlas });
if (made) return <CodeExplainerPlayer spec={outlineToSpec(made.outline, made.files)} onChapter={({ path, startLine, endLine }) => path && open(path, startLine, endLine)} />;
```

- `tourOutline(tour, options)` makes an outline from a tour or some of its stops, and `changeOutline(walkthrough, options)` from the walkthrough of a change. Both work without a model or a server, aim for about two minutes at most, and return `null` when there are no lines to show.
- `atlas`, which `buildAtlas(index)` makes, has the film begin with the map of the repository as the app draws it. From there it flies into the part it is about, as deep as every file it visits still has a box to light. Without an `atlas`, a film shows the file tree instead, and `paths` gives it the neighbours of its files.
- `onChapter` is called when a film starts and whenever another scene comes on screen. It carries `path`, `startLine`, `endLine` and, for the old side of a change, `revision`, so the page around the film can open the same lines.
- `startAt` takes the id of a scene to open at, for someone coming back to a film.
- `audio` and `timing` add a recorded narration. They go together.
- `StoredCodeExplainer` plays a film kept as JSON, checks it first, and says so when it cannot be played.

A film without a recording is silent, and its captions and its pace carry it. When the learner's device has a voice for the film's language, the player offers to read it aloud as well. It is off until the learner asks. The voice gets one sentence at a time, each when the film reaches it, and the film waits for a voice that needs longer. When the browser cannot speak after all, the film goes on in silence and says so. Voices that work over the network are never used, because they would send the narration to someone else.

The player keeps the film in a sandboxed frame that can load nothing. It works with the keyboard, follows the light or dark theme when the film names none, and for a viewer who asked for less motion things fade in place instead of travelling.

The tutor makes films with the `code_explainer` tool. They play in the conversation and are kept in the library, where they can be downloaded as JSON. `keating explain` accepts that file.

## The command

```text
keating explain <film.json> [--out=DIR] [--voice[=NAME]] [--no-render]
```

It writes to `.keating/outputs/explainers/<title>/` unless `--out` names another folder:

| File | What it is |
| --- | --- |
| `player.html` | The film with controls, chapters and a transcript. Open it from disk. With `--voice` it needs `narration.m4a` beside it. |
| `<title>.mp4` | The video: 1920×1080, 30 frames a second, with captions. |
| `captions.vtt` | The captions, for players that show their own. |
| `narration.m4a` | The recorded narration, with `--voice`. |
| `index.html`, `gsap.js`, `meta.json`, `hyperframes.json` | The HyperFrames project the video is rendered from. |
| `spec.json`, `timing.json` | What the film was made from, and when everything in it happens. |

Where the code comes from, when it is not in `files`: current lines from `repo.commit`, or from the working copy; old lines from `repo.baseCommit`, or the parent of `repo.commit`, or the last commit.

### Recording

`--voice` records with Eleven v4 through [fal.ai](https://fal.ai), in the voice Alice unless you name another. It needs a key in `FAL_KEY`, or in skate as `fal_api_key@secrets`, and is billed to that key: about US$0.08 for 1,000 characters when this was written, so some 20 cents for a film of two and a half minutes. Only the spoken words are sent, never the code. `KEATING_OFFLINE=1` forbids recording.

Every line is kept under `.keating/cache/narration`, so running the command again records only what changed. Eleven v4 was chosen because it reports when each character is spoken. That is what lets a highlight land on its word, and code names such as `hasOpenWork` are where listening back goes wrong.

The track is levelled to −16 LUFS with [`src/core/code-explainer-voice.ts`](../src/core/code-explainer-voice.ts), which the film scripts under `video/spotlights` use too.

### Rendering

The MP4 needs four programs. When one is missing the command says which, and still writes everything else.

- **Chrome or Chromium.** A `chrome-headless-shell` from Puppeteer, Playwright or HyperFrames is preferred. `CHROME_PATH` names another.
- **ffmpeg with the libx264 encoder.** Some Linux distributions ship one without it. `FFMPEG_PATH` names another.
- **ffprobe that opens H.264.** The one that comes with a complete ffmpeg does. `FFPROBE_PATH` names another.
- **npx**, from Node.js. It fetches HyperFrames, at a pinned version, the first time.

HyperFrames steps through the page frame by frame, so a render takes a few minutes and never drops a frame. `PRODUCER_MAX_WORKERS` sets how many browsers share the work.

## How it is made

```text
outline ──outlineToSpec──▶ spec ──planTiming──▶ timing
                             └───────┬────────────┘
                        compileExplainer · explainerPage
                                     ▼
                     one HTML document, the same every time
```

Everything up to the document is in [`shared/code-explainer/`](../shared/code-explainer) and has no Node or browser dependency, so the terminal and the web app build the same bytes.

| Module | What it decides |
| --- | --- |
| `outline.ts`, `script.ts`, `narration.ts` | What is said, and what lights up while it is |
| `codebase.ts`, `codebase-map.ts` | How a tour or a change becomes an outline, and which part of the map it needs |
| `timing.ts`, `captions.ts`, `chapters.ts`, `speech.ts` | When things happen, and what is read and heard |
| `scenes.ts` | The picture of each layout |
| `pane.ts`, `tree.ts`, `flow-layout.ts`, `map-layout.ts`, `text.ts` | Where rows, folders, boxes, arrows and line breaks go, and which way a camera flies |
| `motion.ts` | What moves, as a list of data |
| `theme.ts`, `assets.ts` | Colours, type and the files every film carries |
| `compile.ts`, `page.ts` | The document for HyperFrames and the player, and the page that plays by itself |

What the document promises:

- **It is deterministic.** No clocks, no random numbers, no locale. Any moment can be shown without playing up to it, so scrubbing and rendering agree.
- **Nothing is measured in the browser.** Widths of letters come from the typefaces at build time, so lines break and boxes fit the same way everywhere, and the tests can check it without a browser.
- **It is self-contained.** Typefaces and GSAP are inside, and it loads nothing.
- **Text is only ever text.** Paths, code and narration are escaped, and characters that hide or reorder others are drawn as �.

`assets.ts` is generated. Run `node shared/code-explainer/generate-assets.mjs` after changing a typeface or the version of GSAP; `--check` tells whether it is up to date.

### Add a scene layout

1. Describe its data: add an interface to `CodeExplainerLayout` and its name to `CODE_EXPLAINER_LAYOUTS` in the contract.
2. Check it: add a case to `checkLayout`. Everything the picture relies on has to be refused here when it is wrong, because the compiler trusts a spec that passed.
3. Draw it: write a builder in `scenes.ts` and add it to `layoutHtml`. It returns markup for the area `MAIN` and records movement with `track.rest` (what the markup already shows) and `track.move` (what changes, and when). `planSteps` says when each step starts. Give every element that moves an id from `identifier`.
4. If the layout shows one piece of code, add it to `explainerChapters`, so that the page around the film can follow.
5. Add it to a showcase or a test spec, and look at it at several moments. Compile it twice and compare, or let `test/code-explainer-compile.test.ts` do so.

Move only transforms and opacity, and never have two motions change the same value of one element at the same time. The track refuses to move an element whose starting place it does not know.

## Showcases

| Film | Shows |
| --- | --- |
| [`video/code-explainer/project-files-tour`](../video/code-explainer/project-files-tour/spec.json) | A tour through several parts of Keating: how `keating web --root` ends up as a file on screen. |
| [`video/code-explainer/open-work-change`](../video/code-explainer/open-work-change/spec.json) | A change: how a language exercise learned to keep the page from reloading over an answer. |

```bash
keating explain video/code-explainer/open-work-change/spec.json
```

## Tests

```bash
bun test test/code-explainer-compile.test.ts test/code-explainer-layout.test.ts test/code-explainer-outline.test.ts test/code-explainer-cli.test.ts
(cd packages/learner-contracts && bun test ./test/code-explainer.test.ts)
(cd web && bun test ./src/test/code-explainer-film.test.ts ./src/test/code-explainer-tool.test.tsx)
(cd web && bun test ./src/test/code-explainer-player.browser.test.ts ./src/test/code-explainer-page.browser.test.ts)
```

None of them calls a service. The last two drive a real browser, with a silent recording in place of a voice.
