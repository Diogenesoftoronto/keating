# Keating terminal workshop

[Textbook](https://textbook.sh) provides the terminal equivalent of Storybook:
a searchable catalog with a live OpenTUI preview in the browser or a native
terminal. Keating's web stories remain in `web/`; terminal stories live here.

## Start

Install the root dependencies with `devenv tasks run keating:install`, then:

```bash
devenv tasks run keating:textbook
# Browser: http://127.0.0.1:6007
devenv tasks run keating:textbook-tui
devenv tasks run keating:check-textbook
```

`devenv up` includes the `textbook` process alongside `storybook` (6006).
For direct Bun use: `bun run textbook`, `bun run textbook:tui`, or
`bun run textbook:check` from the repository root. Use the individual task to
work on terminal components without starting the other development processes.

The scripts scope discovery to this directory, so React Storybook files are
never imported into the terminal workshop. The catalog draws the production
renderables, on the production theme and clock, with authored fixture data. It
does not start Pi, call inference, load real sessions, or require credentials.
Selecting an action or session updates the fixture preview; it does not invoke
the application's account or file actions.

## Catalog

- Logo: the opening, the mark at rest, every size, every encoding.
- Activity: a whole turn on the composer's frame, then each phase by itself.
- Home: a returning learner, a first visit, a topic that is fading, a short
  terminal.
- Tour: the first page, the keys, no provider yet, the last page.
- Composer: empty, a long question, a pasted passage that scrolls.
- Dialogs: a question, several answers, something to put in order, a card to
  rate, a long list with its filter, a panel that stays up, something to lose, a
  line and a passage to write, a secret.
- Celebrations: a quiz, days in a row, a step, a goal reached.
- Transcript: empty, teaching conversation, Markdown table/code, a worked
  derivation, streaming, generated components, tool failure.
- Sidebar: session branches, empty sessions, session focus, narrow layout.
  Navigation and session activation update the preview.

Every group also shows its light theme and its ASCII fallback.

Use Textbook's viewport controls to inspect narrow and wide terminals. Click
the preview to focus it; Tab and arrow keys explore interactive controls, and a
click plays the opening, a celebration, or the phases again.

The root override keeps the workshop and the application on the same OpenTUI
runtime. The check task loads every story and renders it at two sizes to catch
incompatible APIs. Recheck the workshop when upgrading either dependency.
Workshop code is outside `src/` and excluded from the shipped CLI build.

## Add a story

Create `*.stories.ts` in this directory, export metadata with `defineStories`,
then export named `story` definitions. Render the production component with
deterministic fixture state. Avoid real sessions, credentials, network calls,
and filesystem mutation. Run `keating:check-textbook` after changes.

Build on `StoryStage` in `stage.ts`. It stands for one terminal: pass `LIGHT`,
`ASCII`, or `INDEXED` and it has that theme, those glyphs, and a clock that
keeps still where the terminal would. Lay out in `whenSized`, take keys in
`whenPressed`, and release listeners and native styles in `whenClosed`; the
stage stops its clock by itself. `lesson.ts` puts a conversation and the real
composer behind a component that lies over them, and `fixtures.ts` has the
learner, the sessions, and the evening they all share.

## Documentation visual coverage

The learner guides show pictures of the running apps. The
[capture notes](../scripts/docs-site/README.md#screenshot-contract) say what a
picture and its caption need, and where its source is recorded. The
[terminal guide](../docs/sacred-tui.md#component-workshop-and-still-frames) has
stills of its own.

Some pictures show a component or a lesson with authored data. They show how a
screen looks. They do not prove that a payment, a download or the delivery of a
course works.

Existing tools can supply real captures: `video/shared/capture.mjs` captures
Storybook stories or app routes, `scripts/capture-web-clips.mjs` records web
fixture flows, `docs/tui-collaborative.tape` / `docs/tui-onboarding.tape`
record the source TUI with VHS, and `scripts/tui-capture.py` with
`scripts/tui-render.mjs` does so without it. Textbook adds a repeatable way to
inspect terminal component states; those previews are fixtures, not end-to-end
app proof.

When refreshing docs images, record source commit, capture date, viewport,
surface, fixture/live status, and visible state alongside the image. Preserve
accurate captions and alt text. Current screenshot validation checks dimensions
and captions but does not establish release freshness. The workshop runs
locally; it does not publish a new service.
