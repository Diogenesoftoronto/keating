import { expect, it } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Opt in against an already running web app; deterministic tests need no server.
const origin = process.env.KEATING_LANDING_TEST_URL;
it.skipIf(!origin)("the landing story, codebase, paper, study, games, films and destinations work in the browser", async () => {
  const driver = fileURLToPath(new URL("../../../docs/design/2026-11-19-review-chat-mockups/src/tools/harness/cdp.mjs", import.meta.url));
  const scratch = await mkdtemp(join(tmpdir(), "keating-landing-test-"));
  const steps: Record<string, unknown>[] = [];
  const checks: string[] = [];
  function check(label: string, expression: string) {
    steps.push({ eval: `(${expression}) ? ${JSON.stringify("PASS " + label)} : ${JSON.stringify("FAIL " + label)}` });
    checks.push(label);
  }
  const story = "document.querySelector('.lp-play')";
  const buttons = "document.querySelectorAll('.lp-beats button')";
  const beat = story + ".dataset.beat";
  const toggle = ".lp-play-toggle";
  const reaction = "document.querySelector('.frustration-clip video')";
  const opening = "document.querySelector('.lp-invitation')";
  const firstTurn = `[...${opening}.querySelectorAll('.lp-first-turn')].find(panel => panel.checkVisibility())`;
  const turnText = `(${firstTurn}?.innerText ?? '')`;
  function openingButton(label: string) {
    return `[...${opening}.querySelectorAll('button')].find(button => button.checkVisibility() && button.textContent.trim() === ${JSON.stringify(label)})`;
  }
  function chooseOpening(id: string) {
    steps.push({ eval: `${opening}.querySelector('a[href="#${id}"]').click()` }, { wait: 100 });
  }
  function clickOpeningButton(label: string) {
    steps.push({ eval: openingButton(label) + ".click()" }, { wait: 80 });
  }
  function writeInOpening(value: string) {
    steps.push({ eval: `(field => {
      field.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })(${firstTurn}.querySelector('input, textarea'))` }, { wait: 60 });
  }
  function waitFor(condition: string) {
    steps.push({ eval: `(async () => {
      const deadline = performance.now() + 8000;
      while (!(${condition}) && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    })()` });
  }
  steps.push({ eval: `new Promise(resolve => {
    const deadline = performance.now() + 12000;
    function waitForLanding() {
      if (document.querySelector('${toggle}') || performance.now() >= deadline) resolve();
      else setTimeout(waitForLanding, 50);
    }
    waitForLanding();
  })` });
  check("landing omits eyebrows and repeated example labels", "!document.querySelector('.lp .k-eyebrow, .lp-disc') && !document.querySelector('.lp').innerText.includes('Example lesson')");
  check("hero uses Keating Broadside with its standard letterforms", "((style) => style.fontFamily.includes('Keating Broadside') && !style.fontVariantLigatures.includes('discretionary-ligatures'))(getComputedStyle(document.querySelector('main h1')))");
  check("four real story buttons", buttons + ".length === 4");
  check("the opening offers a personal topic and a one-click example above the fold",
    `document.querySelector('main h1').innerText.replace(/\\s+/g, ' ').trim() === 'What do you keep looking up?' && ${openingButton("Ask me one question")}?.getBoundingClientRect().bottom <= innerHeight && !!${openingButton("Try an example")}`);
  check("a visitor can start from a topic, a codebase, a paper, a sentence, a hunch or a sketch",
    `[...${opening}.querySelectorAll('.lp-activity-picker a')].map(tab => tab.lastChild.textContent).join() === 'topic,codebase,paper,sentence,hunch,sketch'`);
  check("the cooling sketch is fetched on demand", "!performance.getEntriesByType('resource').some(entry => entry.name.includes('cooling-sketch'))");
  steps.push({ scrollTo: ".lp-play", top: 85 }, { wait: 200 });
  steps.push({ eval: buttons + "[0].focus();" + buttons + "[0].click()" }, { wait: 1750 });
  check("selection holds the chosen beat", beat + " === '0' && " + buttons + "[0].getAttribute('aria-pressed') === 'true'");
  steps.push({ clickSel: toggle }, { hoverSel: ".lp-stack" });
  waitFor(beat + " === '1'");
  check("story advances under the pointer", beat + " === '1' && " + story + ".matches(':hover')");
  steps.push({ clickSel: toggle }, { wait: 1800 });
  check("pause holds the current beat", beat + " === '1'");
  steps.push({ eval: buttons + "[0].click()" }, { clickSel: toggle }, { scrollTo: ".lp-own" }, { wait: 1800 });
  check("offscreen play holds its place", beat + " === '0'");
  steps.push({ scrollTo: ".lp-chart" }, { wait: 450 });
  check("study chart animates when scrolled into view", "document.querySelector('.lp-chart').dataset.entered === 'true' && getComputedStyle(document.querySelector('.lp-chart .lp-up')).animationName === 'lp-chart-grow' && getComputedStyle(document.querySelector('.lp-chart .lp-nil')).animationName === 'lp-chart-point'");
  // A silent recording has its turn while it is on screen.
  const flight = "document.querySelector('[data-game=recess] video')";
  steps.push({ scrollTo: "[data-game=recess]", top: 120 });
  waitFor(flight + ".currentTime > 0.2");
  check("the game on screen plays without sound", `!${flight}.paused && ${flight}.muted && [...document.querySelectorAll('[data-game] video')].filter(video => !video.paused).length === 1`);
  steps.push({ scrollTo: ".frustration-clip" }, { wait: 900 });
  check("the original CRT reaction plays once, silently and without controls",
    `${reaction}.currentSrc.includes('office-rage') && ${reaction}.muted && !${reaction}.loop && ${reaction}.currentTime > 0 && !document.querySelector('.frustration-clip :is(button, input, video[controls])')`);
  steps.push({ reduce: true }, { eval: `new Promise(resolve => {
    const deadline = performance.now() + 2000;
    function checkPaused() {
      if ((${reaction}.paused && ${reaction}.hidden) || performance.now() >= deadline) resolve();
      else setTimeout(checkPaused, 50);
    }
    checkPaused();
  })` });
  check("reduced motion shows the reaction poster", `${reaction}.paused && ${reaction}.hidden && !!document.querySelector('.frustration-clip img')`);
  steps.push({ scrollTo: ".lp-hero" });
  check("reduced motion rests on the last beat", beat + " === '3' && " + buttons + "[3].getAttribute('aria-pressed') === 'true'");
  check("visual play has a text alternative", story + ".querySelector('.lp-stack').ariaHidden === 'true' && " + story + ".querySelector('.lp-sr').textContent.includes('cannot recall')");
  // The harness starts with a fresh profile. Disable the optional on-device model too.
  steps.push({ eval: "void Object.defineProperty(window, 'LanguageModel', { configurable: true, value: undefined })" });
  chooseOpening("try-a-topic");
  clickOpeningButton("Try an example");
  check("the Moon example starts with a question on the page", `/crescent/i.test(${turnText})`);
  clickOpeningButton("Earth’s shadow");
  check("the Moon follow-up builds on the selected explanation", `/lamp/i.test(${turnText})`);
  chooseOpening("test-a-hunch");
  clickOpeningButton("Try an example");
  check("the hunch example asks how the learner measures the effect of music", `/music/i.test(${turnText}) && /fewer mistakes/i.test(${turnText})`);
  clickOpeningButton("Use my own words");
  writeInOpening("I seem to finish my drawing sooner with music.");
  clickOpeningButton("Reply");
  const nextHunch = `/what else could explain/i.test(${turnText})`;
  waitFor(nextHunch);
  check("a written reply to the example gets a guided follow-up", `${nextHunch} && /guided practice/i.test(${turnText}) && !!${openingButton("Continue in chat")}`);
  chooseOpening("unpack-a-sentence");
  clickOpeningButton("Try an example");
  check("the sentence example asks about the learner’s reading of a recipe", `/egg whites/i.test(${turnText}) && /bubbles/i.test(${turnText})`);
  clickOpeningButton("Edit sentence");
  const passage = "A bike can keep moving when its pedals are still.";
  writeInOpening(passage);
  clickOpeningButton("Work through this line");
  const guidedSentence = `/which words in that sentence/i.test(${turnText})`;
  waitFor(guidedSentence);
  check("a personal sentence starts guided practice without a model", `${guidedSentence} && ${turnText}.includes(${JSON.stringify(passage)}) && /guided practice/i.test(${turnText})`);
  chooseOpening("draw-a-prediction");
  clickOpeningButton("Evenly");
  clickOpeningButton("Compare my curve");
  check("the accessible cooling comparison uses the visitor's prediction",
    `document.querySelector('.cooling-feedback[role=status]').innerText.includes('57.5°C') && document.querySelector('.cooling-feedback').innerText.includes('50°C') && !!${openingButton("Try again")}`);
  const coolingCanvas = "document.querySelector('.cooling-board canvas')?.width > 1";
  waitFor(coolingCanvas);
  check("the prediction loads its p5 drawing with reduced motion", coolingCanvas);
  clickOpeningButton("Try again");
  steps.push({ scrollTo: ".cooling-board", top: 200 }, { wait: 200 }, { clickSel: ".cooling-board" });
  clickOpeningButton("Compare my curve");
  check("a pointer mark changes the prediction at ten minutes", "Math.abs(parseFloat(document.querySelector('.cooling-key--guess').innerText.replace('You ', '')) - 50) < 0.5");
  chooseOpening("try-a-topic");
  check("returning to a topic preserves its follow-up", `/lamp/i.test(${turnText})`);
  clickOpeningButton("Edit topic");
  writeInOpening("https://github.com/pallets/flask");
  check("the topic field recognizes a repository", `!!${openingButton("Open this repository")} && /that is a repository/i.test(${turnText})`);
  writeInOpening("https://arxiv.org/abs/2201.11903");
  check("the topic field recognizes a paper", `!!${openingButton("Open this paper")} && /that is a paper/i.test(${turnText})`);
  writeInOpening("Moon phases");
  check("a topic stays a topic", `!!${openingButton("Ask me one question")}`);
  for (const [id, target] of [["open-a-codebase", "#codebases"], ["open-a-paper", "#papers"]] as const) {
    chooseOpening(id);
    check(id + " takes an address and shows one opened", `!!${firstTurn}.querySelector('input[inputmode=url]') && !!${firstTurn}.querySelector('a[href="${target}"]') && !!${openingButton("Open it")}`);
  }
  const map = "document.querySelector('.lp-map-example')", told = "document.activeElement.closest('.lp-margin-told')";
  const press = (place: string, label: string) => steps.push({ eval: `[...${place}.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()` }, { wait: 150 });
  steps.push({ scrollTo: ".lp-map-example" });
  waitFor(map + ".querySelectorAll('[data-part]').length > 8");
  press(map, "app.py");
  check("a wrong file gets a hint and keeps the question", `${map}.querySelector('.lp-margin-hint').innerText.length > 20 && !!${map}.querySelector('[data-tried]')`);
  press(map, "globals.py");
  check("the code settles the question about Flask", `${told}?.innerText.includes('Yes.') && ${map}.querySelectorAll('.lp-map-proof a[href^="/code/pallets/flask/blob/"]').length === 8`);
  const paper = "document.querySelector('.lp-paper-example')";
  steps.push({ scrollTo: ".lp-paper-example" });
  waitFor(paper + ".querySelectorAll('.pp-text p').length > 1");
  press(paper, "One adult who crossed the mud alone");
  check("the paper settles a wrong guess with its own words", `${told}?.innerText.includes('Not quite.') && ${paper}.querySelector('mark[data-highlight]').textContent.length > 20`);
  check("the marked words are in view", `((mark, page) => mark.top >= page.top && mark.bottom <= page.bottom)(${paper}.querySelector('mark[data-highlight]').getBoundingClientRect(), ${paper}.querySelector('.lp-paper-page').getBoundingClientRect())`);
  press(paper, "Next question");
  check("a second question follows", `!!${paper}.querySelector('.lp-margin-ask') && !${paper}.querySelector('mark[data-highlight]')`);
  check("the open index is listed by its questions", "document.querySelectorAll('.lp-paper-questions a[href*=\u0022/papers#\u0022]').length >= 5 && document.querySelectorAll('.lp-paper-questions li').length >= 5");
  for (const [index, topic] of ["photosynthesis", "recursion", "probability"].entries()) {
    steps.push({ eval: `document.querySelectorAll('.lp-tabs button')[${index}].click()` }, { wait: 60 },
      { eval: "document.querySelector('.lp-guess button').click()" }, { wait: 60 });
    check(topic + " gives feedback", "document.querySelector('.lp-th [aria-live=polite]').textContent.length > 10");
  }
  steps.push({ eval: "document.querySelectorAll('.lp-tabs button')[1].click()" }, { wait: 80 });
  check("the exercise waits for a guess", "!document.querySelector('.landing-practice')");
  steps.push({ eval: "document.querySelector('.lp-guess button').click()" });
  waitFor("document.querySelector('.landing-practice .keating-select')");
  steps.push(
    { eval: "document.querySelector('.landing-practice .keating-select').scrollIntoView({ block: 'center' })" }, { wait: 250 },
    { eval: "document.querySelector('.landing-practice .keating-select').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))" }, { wait: 400 });
  check("the return-value select opens anchored under its trigger", "(t => { const m = document.querySelector('.keating-select-menu'); if (!m) return false; const a = t.getBoundingClientRect(), b = m.getBoundingClientRect(); return Math.abs(b.left - a.left) < 2 && b.top - a.bottom >= 0 && b.top - a.bottom < 16; })(document.querySelector('.landing-practice .keating-select'))");
  steps.push({ eval: "[...document.querySelectorAll('.keating-select-option')].find(o => o.textContent.includes('A. 0')).click()" }, { wait: 250 });
  check("choosing a return value fills the slot and enables lock-in", "document.querySelector('.landing-practice [data-matching-row]').textContent.includes('0') && [...document.querySelectorAll('.landing-practice button')].some(b => b.textContent.includes('Lock in'))");
  check("composer is decorative", "!document.querySelector('.lp-dock :is(input,textarea,button,a,[tabindex])')");
  check("study chart links to the paper and keeps the results accessible", "!document.querySelector('.lp-chart :is(table, details)') && !!document.querySelector('.lp-chart a[href*=\"10.1073/pnas.2422633122\"]') && document.querySelector('.lp-chart figure').getAttribute('aria-label').includes('−17%') && document.querySelectorAll('.lp-row').length === 3");
  check("study chart stays still with reduced motion", "getComputedStyle(document.querySelector('.lp-chart .lp-up')).animationName === 'none'");
  steps.push({ eval: "document.querySelector('#short-reviews button').click()" }, { wait: 60 },
    { eval: "document.querySelector('#short-reviews button').click()" }, { wait: 60 });
  check("sample review reveals its answer", "document.querySelector('#short-reviews').textContent.includes('From the carbon dioxide in the air.')");
  check("three pictures of what Keating keeps", "document.querySelectorAll('.lp-keeps .lp-vig-name').length === 3");
  check("session, codebase, paper, course and guide destinations", "['/chat','/download','/courses','/papers','/learn','/chat?courseMode=create'].every(href => [...document.querySelectorAll('main a')].some(a => a.getAttribute('href') === href)) && !!document.querySelector('main a[href^=\u0022/code/\u0022]') && !!document.querySelector('.lp-own a[href*=\u0022start-here\u0022]')");
  check("four real walkthroughs", "document.querySelectorAll('.lp-clips a[href^=\u0022/landing/walkthroughs/\u0022] img').length === 4");
  const rail = "document.querySelector('.lp-clips')";
  const clipBoxes = "[...document.querySelectorAll('.lp-clips > li')].map(clip => clip.getBoundingClientRect())";
  check("desktop reads at the 150% reference scale", "getComputedStyle(document.querySelector('.landing-page')).zoom === '1.5'");
  check("the walkthroughs stand in one row, with no hidden track", `(b => b.every((box, i) => Math.abs(box.top - b[0].top) < 2 && (i === 0 || box.left > b[i - 1].right)))(${clipBoxes}) && ${rail}.scrollWidth <= ${rail}.clientWidth`);
  const filmToggle = ".lp-intro .lp-half > button";
  const filmPlayer = "document.querySelector('.lp-intro .landing-video')";
  const film = "document.querySelector('.lp-intro video')";
  // The zoomed desktop nav is taller than the harness default 80px scroll offset.
  steps.push({ scrollTo: filmToggle, top: 200 }, { wait: 250 }, { clickSel: filmToggle }, { wait: 900 });
  check("the film opens and plays with custom controls", `!${filmPlayer}.hidden && !${film}.controls && ${film}.currentTime > 0 && !!document.querySelector('.lp-intro track[kind=captions]')`);
  steps.push({ scrollTo: '.lp-intro button[aria-label="Mute"]', top: 200 }, { wait: 200 }, { clickSel: '.lp-intro button[aria-label="Mute"]' }, { wait: 150 });
  check("the custom mute button controls the film audio", `${film}.muted && !!document.querySelector('.lp-intro button[aria-label="Unmute"]')`);
  steps.push({ resize: [320, 800] }, { wait: 100 });
  check("custom film controls fit on a phone", "document.querySelector('.lp-intro .landing-video__controls').scrollWidth <= document.querySelector('.lp-intro .landing-video__controls').clientWidth");
  steps.push({ scrollTo: filmToggle, top: 200 }, { wait: 250 }, { clickSel: filmToggle }, { wait: 100 });
  steps.push({ eval: "document.documentElement.dataset.fx = 'off'; document.documentElement.classList.add('dark')" }, { wait: 60 });
  check("film closes and pauses", `${filmPlayer}.hidden && ${film}.paused`);
  check("phone fits", "document.documentElement.scrollWidth <= innerWidth");
  check("phone lays the walkthroughs out in pairs", `(b => Math.abs(b[0].top - b[1].top) < 2 && b[1].left > b[0].right && b[2].top > b[0].bottom && Math.abs(b[2].left - b[0].left) < 2)(${clipBoxes})`);
  check("phone swipes the cards, and the keyboard reaches them", "[...document.querySelectorAll('.lp-cards')].every(row => row.scrollWidth > row.clientWidth && row.tabIndex === 0)");
  check("phone keeps the original layout scale", "getComputedStyle(document.querySelector('.landing-page')).zoom === '1'");
  steps.push({ eval: "document.querySelector('.pub-compact-toggle').click()" }, { wait: 100 });
  check("phone publication menu exposes the site links and fits the viewport",
    "document.querySelector('.pub-compact-toggle').getAttribute('aria-expanded') === 'true' && !!document.querySelector('#publication-menu a[href=\u0022/download\u0022]') && document.documentElement.scrollWidth <= innerWidth");
  try {
    const path = join(scratch, "steps.json");
    await writeFile(path, JSON.stringify(steps));
    const process = Bun.spawn(["node", driver, origin!, "1440", "900", path], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(process.stdout).text(), new Response(process.stderr).text(), process.exited]);
    expect(code, stderr).toBe(0);
    for (const label of checks) expect(stdout, label).toContain('EVAL "PASS ' + label + '"');
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 90000);
