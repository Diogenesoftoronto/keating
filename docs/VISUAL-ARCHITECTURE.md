# Visual architecture

A picture in Keating has a teaching job: it shows how things hang together, or how something changes. This page says what Keating draws, where each picture comes from, and which parts a model writes.

The [developer handbook](https://dev.keating.help) and [the architecture guide](ARCHITECTURE.md) describe the parts around it.

## From a topic to a picture, on the command line

```mermaid
flowchart LR
  topic[Topic] --> plan[Lesson plan]
  policy[Teaching policy] --> plan
  plan --> map[Concept map]
  topic --> manifest[Manifest and storyboard]
  policy --> manifest
  manifest --> model{{Model writes the scene}}
  model --> scene[Animated scene]
```

Everything here is saved under `.keating/outputs/`, as text that you can read, compare and change.

| Command | What it makes | Written by |
| --- | --- | --- |
| `keating plan <topic>` | the order of a lesson (`src/core/lesson-plan.ts`) | fixed rules |
| `keating map <topic>` | a concept map as Mermaid source (`src/core/map.ts`) | fixed rules, from the plan |
| `keating animate <topic>` | a folder with an animated scene (`src/core/animation.ts`) | fixed rules and the model |

The folder of an animation holds:

- `manifest.json` and `storyboard.md`. They follow from the topic and the teaching policy. The manifest says which kind of scene was picked, and why.
- `scene.html`. The model writes it, with the kind of scene as a hint. When no model answers, Keating saves a fixed scene instead. The scene loads its animation library from the network.
- `player.html`, `README.md` and `keating-artifact-theme.css`, to look at the scene in a browser.

So a map is the same every time, and a scene is not. Look at a scene before you teach with it.

## In the web app

- **Diagrams and maps in a lesson** can be changed by the learner. `packages/learner-contracts/src/diagram-edit.ts` holds the rules, so that a changed diagram means the same on every client.
- **Interactive replies** are figures with something to move or enter. The model chooses one and fills it in, and `web/src/components/interactive-replies/` draws it.
- **Animated scenes in a chat** come from the tutor's tools in `web/src/keating/browser-tools/`.
- **The map of a repository** is drawn from its index, without a model. Every arrow stands for lines of code that you can open (`shared/codebase/atlas.ts`).
- **The figures of a paper** are pictures of its own pages. Keating does not redraw them (`shared/papers/layout.ts`).

## Films about code

`shared/code-explainer` turns places in the code, and a few words about each, into a narrated film. It draws the film each time it plays. The code always comes from the repository. The words come from the tour of the repository, from a change, or from the tutor when a learner asked for the film. See [films about code](code-explainers.md).

## What evaluation has to do with it

Teaching experiments judge what the tutor says, not what it draws. The reports of `evolve` say which policy changes were proposed, and none of them is applied. The reports of `prompt-evolve` say why a revision of a prompt was preferred. Nothing chooses a kind of scene from such results today: the topic decides it.

## Why Mermaid source

A map is saved as the text it is drawn from. You can change it by hand, see in a comparison what changed, and keep it beside the reports of the same topic.
