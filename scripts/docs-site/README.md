# Keating learner documentation

The guides at `https://docs.keating.help`. They are for people who learn with Keating. The developer handbook, `https://dev.keating.help`, is in [`scripts/dev-site`](../dev-site/README.md). The app is at `https://chat.keating.help/`, and downloads, prices and the privacy policy are at `https://keating.help/`.

## Build and look

From the root of the repository:

```sh
bun scripts/media.ts pull scripts/docs-site
bun scripts/docs-site/build.ts
```

The first line fetches the films and three pictures that are kept in the media bucket instead of git. It needs the bucket's credentials, which [`media.ts`](../media.ts) describes. Without those files the build stops with `Missing or invalid asset`. The second line writes the site into the ignored folder `public/`.

`devenv up caddy` builds the site and serves it at <http://localhost:4191>. After a change, run the build again, or `devenv tasks run keating:docs-site-build`.

## Write a guide

The pages are in four files in `content/`, read in this order: `getting-started.json`, `codebases.json`, `papers.json` and `learning.json`. The order decides the menu at the side, the list on the first page, and what comes next at the foot of a page. The first page itself is written in `build.ts`.

```ts
type Page = {
  slug: string;         // a-z, 0-9 and single hyphens; becomes /slug/
  title: string;
  description: string;
  group: string;        // its heading in the menu
  sections: Section[];
};
type Section = {
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
  code?: string;
  language?: string;    // what stands above the code
  links?: { label: string; href: string }[];
  screenshots?: { src: string; alt: string; caption: string; width: number; height: number }[];
  videos?: { src: string; caption: string; title?: string; poster?: string; captions?: string; aspect?: "16:9" | "9:16" | "1:1" }[];
  surfaceTabs?: SurfaceTab[]; // the same thing on the web, in the terminal app and on the command line
};
```

All text is plain. Markdown and HTML are shown as typed. Put links in `links` and commands in `code`.

- One page for one thing a person wants to do. Begin with how to do it. What it means, and what can go wrong, comes after.
- Write to "you", in short sentences and plain words. Explain a word the first time, or do without it.
- Name a button or a menu exactly as the screen does. Look at the screen, not at another guide.
- Say what a score or a mark shows, and what it does not. No guide may say that somebody has mastered or understood something because they read, watched or answered once.
- Say what needs an account, a key, a connection or money.

### Links

A link to another guide is `/slug/`, or `/slug/#section-heading-of-the-section`. A second heading with the same words gets `-2`. A link to anywhere else has to begin with `https://`. The build refuses unknown pages and sections, so it also tells you when you have renamed a heading that somebody links to.

The app links into the guides too: see [`tutorial-links.ts`](../../web/src/lib/tutorial-links.ts), the `docsPath` of each group in [`groups.tsx`](../../web/src/components/settings/groups.tsx), and [`JudgementSettings.tsx`](../../web/src/components/settings/JudgementSettings.tsx). The build cannot see those. Keep these pages and sections, or change the links with them:

- `/choose-a-model/#section-use-your-own-provider-key`
- `/connect-local-models/#section-ollama`, `#section-llama-cpp` and `#section-litellm`
- `/visual-guide/#section-sessions-and-settings`
- `/start-here/`, `/learning-with-keating/`, `/offline-tutor/`, `/install-keating/`, `/terminal/`, `/sessions-and-review/`, `/judgement-model/`, `/privacy-and-data/` and `/troubleshooting/`

## Pictures

A picture is a PNG in `assets/screenshots/`, named with small letters, digits and hyphens. It stands in the section that it explains. `alt` says what is on it for someone who cannot see it, `caption` says what to notice. `width` and `height` are its real size. The build checks them.

Pictures show public repositories, lessons written for the picture and learners who do not exist. Never use somebody's own chats, names or keys.

[`captures.json`](assets/screenshots/captures.json) says of every picture where it is from, how large the window was, what in it is made up, and when it was taken. The build refuses a picture without a record, a record that describes another file, and a record without a picture. So when you retake a picture, write down its new `sha256` and date as well.

| `from` | How it was made | How to take it again |
| --- | --- | --- |
| `app` | The web app in a headless Chromium with a light theme and reduced motion, with made-up lessons in its storage and every outside address blocked | Open the address in `shows` in a window of that size, bring it into the state of the picture, and crop it as before. A [walkthrough storyboard](../walkthroughs/README.md) can do the steps and take a still. |
| `terminal` | `scripts/tui-capture.py`, then `scripts/tui-render.mjs`. The window is in columns and rows. | Write a scenario as [`tui-capture.py`](../tui-capture.py) describes. It runs in a throwaway project against a demo provider on the same computer. |
| `walkthrough` | A still from the storyboard in `shows` | Record that storyboard again. |

Reduce a picture to 256 colors before you commit it. Most are then under 100 KB.

## Films

A film stands in a guide only when it shows steps that are hard to follow in words, and the words beside it have to work without it. Films of the launch, the brand or the landing page do not belong here.

The films were recorded from the storyboards in [`scripts/walkthroughs`](../walkthroughs/README.md) with a sample learner, Alex Rivera. The MP4 files are in the media bucket. Their posters and captions are in `assets/tapes/`. After recording one again, add it with `bun scripts/media.ts push <path>`.

`src` is `/assets/tapes/name.mp4`, `poster` is `/assets/tapes/posters/name.jpg`, and `captions` is `/assets/tapes/captions/name.vtt`. A film with a voice needs captions. Films never start by themselves.

## How the site is made

`build.ts` checks everything first, writes into a new folder, and only then replaces `public/`. A mistake therefore leaves the last good site in place. Navigation and guides work without JavaScript. `assets/site.js` adds the search and marks where you are on the page. `/` puts the cursor in the search, the arrow keys go through the results, and Escape closes them.

The look follows the developer site: paper, ink and green, Space Mono for headings and JetBrains Mono for labels. Both fonts are in `assets/` with their licenses, so no page asks another site for anything.

## Deploy

The service is `keating-docs`, with `scripts/docs-site` as its root, on port 8080. It is deployed apart from the app:

```sh
railway up "$(bun scripts/media.ts stage scripts/docs-site)" --path-as-root --no-gitignore --service keating-docs --environment production
```

`Staticfile`, `railpack.json` and `railway.toml` are the same as those of the developer site. `railpack.json` pins the version of Bun, once under `packages` and once in the path of the build command. Change both together. `railpack prepare scripts/docs-site --plan-out plan.json` shows the plan without deploying anything.

An address that does not exist gets the page `404.html` with the status 404. Leave `index_fallback` off, or every address would seem to exist.

After a deployment, look at the first page, a guide, a picture, a film and the search on the real site, and at an address that does not exist. A build that worked says nothing about these.
