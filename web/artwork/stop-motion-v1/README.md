# Keatingbot stop-motion v1

22 generated sequences (176 authored poses): idle, listening, thinking, speaking,
success, waving, loading, walking, sitting, flipping, reading, music, science,
maths, coding, chemistry, biology, physics, astronomy, palaeontology, electronics,
and mycology.
Each sheet has eight poses in four columns and two rows, read left to right.
The canonical identity reference is `web/public/brand/mascot-full.png`.

`raw/` preserves the image model's original PNG sheets. Its attempted transparent
outputs contained a painted checkerboard, so these sheets instead use a uniform
magenta background for production extraction. Do not serve the raw sheets.

The preparation script `web/scripts/prepare-stop-motion.py` creates
transparent, normalized head and body atlases. Final production files belong in
`web/public/brand/stop-motion-v1/` as AVIF; intermediate PNGs remain here under
`prepared/`. Original brand PNGs must remain unchanged.

The component uses stepped frame changes, authored pauses, visibility pausing,
and reduced-motion support. Preview all states and variants using the KeatingBot
`StopMotionGallery` Storybook story; `Frames` exposes all eight atlas cells.
He is a rigid robot. His housing, screen, cuffs and boots never bend, stretch,
breathe or sway, and he moves only at his joints, which turn and hold. All of
that is in the authored frames; the component adds no motion of its own.

Background extraction and frame slicing use ImageMagick, as authorized by the
user. From the repository root, regenerate with:

```sh
rtk proxy python3 web/scripts/prepare-stop-motion.py
```

Each AVIF atlas is 1024×512, with eight 256×256 cells, quality 75 and 4:4:4
chroma. `prepared/report.json` records dimensions, transparency and byte sizes.
The original generated sheets and all existing brand PNGs remain intact.

Open `preview.html` through a static server rooted at `web/` to inspect light and
dark backgrounds, pause playback, and freeze any of the eight frames. It uses the
production animation CSS and verifies every referenced AVIF loads.

Chat uses one full-body mascot above the composer instead of repeated assistant
profile images. Recording and response activity take priority over study-topic
animations. The route loading screen uses the dedicated loading sequence.
Assets load on demand; animation pauses offscreen and respects reduced motion.
The gallery was checked in Chromium on light/dark backgrounds and at 375px;
all 42 referenced atlases loaded (walking/flip compact views reuse body sheets).
Browser checks confirmed no mobile overflow, and no animation under reduced
motion. The actual authenticated chat still needs
an end-to-end browser check. Focused tests and the web typecheck pass.
These local changes have not been deployed to production.

## Paint and kit

A learner can paint him and dress him, and no look needs a sheet of its own. The
browser does it from two things every sheet has:

- a part map in `web/public/brand/stop-motion-v1/parts/`: which pixels are his
  housing, his boots and his glass. The rest are never painted.
- its rows in `web/src/components/companion/bot-rig.json`: for every frame, the
  corners of the glass, the hatch a topper plugs into, the ball of the antenna,
  and where the drawn eyes and mouth sit.

A new or redrawn sheet needs both, and so does the flight sheet in
`web/src/components/recess/art/`. From the repository root:

```sh
node web/scripts/bot-parts/masks.mjs --only body-idle,head-idle
bun web/scripts/bot-parts/build.ts --only body-idle --check .keating/bot-check
```

The first command finds the parts with SAM 3.1 on fal, at about a cent a call. It
keeps its masks in `.keating/bot-parts/`, which is not committed; a machine
without them must ask again, about $3 for every sheet. The second writes the map
and the rig, and draws what it measured over each frame. Look at those pictures:
where SAM misreads a frame, the tables at the top of `build.ts` set it by hand.

His kit is drawn by `web/scripts/generate-bot-kit.mjs`, with masters in
`web/artwork/bot-kit/`.

The 3D bot of the live stage wears the same look through
`web/src/components/companion/bot-model.ts`, which repaints the flat colours of
his model. A rebuilt model has to keep what that relies on: ivory housing and
jade trim, hard parts named `…Shell` with the boots as `Boot…`, and the lid and
the ball of the antenna where `LID` and `BALL` put them.
