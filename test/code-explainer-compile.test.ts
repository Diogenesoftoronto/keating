import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  codeExplainerSourceLines, codeExplainerSpecIssues, codeExplainerWords, findCodeExplainerCue, type CodeExplainerGraph, type CodeExplainerMapLevel, type CodeExplainerScene, type CodeExplainerSpec,
} from "../packages/learner-contracts/src/code-explainer.js";
import { CAPTION_SIZE, CAPTION_WIDTH } from "../shared/code-explainer/captions.js";
import {
  compileExplainer, estimateNarration, explainerCaptions, explainerChapters, explainerPage, explainerVtt, planSteps, planTiming, sentenceAt, speakable, spokenTimes, timingMatches, type ExplainerTiming,
} from "../shared/code-explainer/index.js";
import { textWidth } from "../shared/code-explainer/text.js";
import { sceneCues } from "../shared/code-explainer/timing.js";
import { artifactThemeTokens } from "../src/core/artifact-theme.js";
import { PALETTE } from "../shared/code-explainer/theme.js";

const showcase = (name: string): CodeExplainerSpec => JSON.parse(readFileSync(new URL(`../video/code-explainer/${name}/spec.json`, import.meta.url), "utf8"));
const tour = showcase("project-files-tour");
const change = showcase("open-work-change");

const HOSTILE = `</script><img src=x onerror=alert(1)>"'&`;
const graph: CodeExplainerGraph = { nodes: [{ id: "a", label: HOSTILE, symbol: "Gate.allow" }, { id: "b", label: "Disk", path: "src/gate.ts" }], edges: [{ id: "ab", from: "a", to: "b", label: HOSTILE.slice(0, 28) }] };
const source = `// ${HOSTILE}\nexport const allow = (path) => !path.startsWith("..");\n`;
const before = { startLine: 1, endLine: 2 };
const whole: CodeExplainerMapLevel = {
  rows: [
    [{ id: "a", label: HOSTILE, purpose: HOSTILE, lines: 900, inside: { rows: [[{ id: "b", label: "b", inside: { rows: [[{ id: "c", label: "c" }], [{ id: HOSTILE, label: HOSTILE }]], links: [{ from: "c", to: HOSTILE }] } }, { id: "d", label: "d" }]] } }],
    [{ id: "e", label: "e", purpose: "Reads one file." }, { id: "f", label: "f" }],
  ],
  links: [{ from: "a", to: "e" }, { from: "e", to: "a" }, { from: "a", to: "f" }],
};
/** Every layout there is, with markup wherever a person or a model may write. */
const every: CodeExplainerSpec = {
  version: 1, title: HOSTILE, subtitle: HOSTILE, theme: "terminal", repo: { name: HOSTILE, commit: "main" },
  files: [{ path: "src/gate.ts", language: "typescript", source }, { path: "src/gate.ts", language: "typescript", source: `let open = true; // ${HOSTILE}\n`, revision: "before" }],
  scenes: ([
    { type: "title", kicker: HOSTILE },
    { type: "map", name: HOSTILE, whole, steps: [{}, { into: "b", note: HOSTILE }, { into: "b", boxes: [HOSTILE] }, { into: "a", boxes: ["d"] }, { boxes: ["a", "e"] }] },
    { type: "tree", marks: [{ path: "src/gate.ts", change: "changed" }], steps: [{ paths: ["src/gate.ts"], note: HOSTILE }] },
    { type: "code", path: "src/gate.ts", ...before, steps: [{ highlight: [{ startLine: 2, endLine: 2 }], note: HOSTILE }] },
    { type: "diff", before: { path: "src/gate.ts", startLine: 1, endLine: 1 }, after: { path: "src/gate.ts", ...before }, steps: [{ after: [{ startLine: 2, endLine: 2 }], note: HOSTILE }] },
    { type: "flow", ...graph, steps: [{ nodes: ["a"] }, { edges: ["ab"], note: HOSTILE }] },
    { type: "split", code: { path: "src/gate.ts", ...before }, flow: graph, steps: [{ highlight: [{ startLine: 2, endLine: 2 }], nodes: ["b"] }] },
    { type: "recap", points: [{ text: HOSTILE }], check: { question: HOSTILE, answer: HOSTILE } },
  ] as CodeExplainerScene["layout"][]).map((layout, index) => ({ id: `scene-${index}`, title: HOSTILE, narration: `First this. Then that. ${HOSTILE}`, layout })),
};
const films: Array<[string, CodeExplainerSpec]> = [["a tour", tour], ["a change", change], ["every layout, with markup in every field", every]];

const freeze = <T>(value: T): T => { if (value && typeof value === "object") Object.values(Object.freeze(value)).forEach(freeze); return value; };
const attribute = (html: string, name: string) => [...html.matchAll(new RegExp(` ${name}="([^"]*)"`, "g"))].map((match) => match[1]!);
const motions = (html: string): Array<[string, Record<string, number>, Record<string, number>, number, number, string | [number, string]]> =>
  JSON.parse(/<script type="application\/json" id="motion">(.*?)<\/script>/s.exec(html)![1]!);

describe("the compiled document", () => {
  test("says which language it is in", () => {
    const timing = planTiming(tour);
    for (const document of [compileExplainer, explainerPage]) {
      expect(document(tour, timing)).toContain('<html lang="en" ');
      expect(document({ ...tour, language: "pt-BR" }, timing)).toContain('<html lang="pt-BR" ');
    }
  });

  test.each(films)("is the same every time, whatever the clock and the language of the machine: %s", (_, spec) => {
    expect(codeExplainerSpecIssues(spec)).toEqual([]);
    const input = freeze(structuredClone(spec));
    const timing = freeze(planTiming(input));
    const [html, page] = [compileExplainer(input, timing), explainerPage(input, timing)];
    const forbidden = () => { throw new Error("The answer depends on where and when it is asked"); };
    const originals = [[Date, "now"], [Math, "random"], [String.prototype, "localeCompare"], [Number.prototype, "toLocaleString"], [Intl, "NumberFormat"], [Intl, "Segmenter"]]
      .map(([owner, name]) => [owner, name, (owner as any)[name as string]] as const);
    for (const [owner, name] of originals) (owner as any)[name as string] = forbidden;
    try {
      const again = structuredClone(spec);
      expect(compileExplainer(again, planTiming(again)) === html).toBe(true);
      expect(explainerPage(again, planTiming(again)) === page).toBe(true);
    } finally {
      for (const [owner, name, original] of originals) (owner as any)[name as string] = original;
    }
  });

  test.each(films)("keeps to the HyperFrames conventions: %s", (_, spec) => {
    const timing = planTiming(spec);
    const html = compileExplainer(spec, timing, { audio: "narration.m4a" });
    expect(html).toContain(`data-composition-id="code-explainer" data-start="0" data-duration="${Math.round(timing.total * 1000) / 1000}" data-width="1920" data-height="1080"`);
    const clips = [...html.matchAll(/class="clip[^"]*" id="([^"]+)"[^>]*? data-start="([^"]+)" data-duration="([^"]+)" data-track-index="(\d)"/g)];
    expect(clips).toHaveLength(spec.scenes.length + explainerCaptions(spec, timing).length);
    // Two clips on one track never play at once, and none outlasts the film.
    for (const track of ["0", "1"]) {
      let end = 0;
      for (const [, id, start, duration] of clips.filter((clip) => clip[4] === track)) {
        expect(Number(start), id).toBeGreaterThanOrEqual(end - 0.0015);
        end = Number(start) + Number(duration);
      }
      expect(end).toBeLessThanOrEqual(timing.total + 0.0015);
    }
    expect(html).toContain('<audio id="narration" src="narration.m4a" data-start="0"');
    expect(html).toContain('window.__timelines["code-explainer"]');
  });

  test.each(films)("moves only what is there, and leaves every property where the next motion picks it up: %s", (_, spec) => {
    const timing = planTiming(spec);
    const html = compileExplainer(spec, timing);
    const ids = attribute(html, "id");
    expect(new Set(ids).size).toBe(ids.length);
    const known = new Set(ids);
    const left = new Map<string, number>();
    let last = 0;
    for (const [targets, from, to, at, duration] of motions(html)) {
      expect(at).toBeGreaterThanOrEqual(last);
      last = at;
      expect(at + duration).toBeLessThanOrEqual(timing.total + 0.51);
      expect(Object.keys(from)).toEqual(Object.keys(to));
      for (const target of targets.split(",")) {
        expect(known.has(target.slice(1)), target).toBe(true);
        for (const [property, value] of Object.entries(from)) {
          const key = `${target} ${property}`;
          // What is out of sight may be put anywhere before it comes back.
          if (left.has(key) && left.get(`${target} autoAlpha`) !== 0) expect(value, `${key} at ${at}`).toBe(left.get(key)!);
          left.set(key, to[property]!);
        }
      }
    }
  });

  test("a camera carries the level it leaves and the one it goes to as one picture, in and out", () => {
    const flights = motions(compileExplainer(every, planTiming(every))).filter((motion) => typeof motion[5] !== "string");
    const at = [...new Set(flights.map((motion) => motion[3]))];
    // Two boxes in, one back out, and out again.
    expect(at.length).toBeGreaterThanOrEqual(3);
    for (const start of at) {
      const [outer, inner] = flights.filter((motion) => motion[3] === start) as [typeof flights[number], typeof flights[number]];
      expect([outer[4], outer[5]]).toEqual([inner[4], inner[5]]);
      /** Where the inner level lies on the outer one, part of the way there. */
      const joint = (part: number) => {
        const [o, i] = [outer, inner].map(([, from, to]) => Object.fromEntries(Object.keys(from).map((key) => [key, from[key]! + (to[key]! - from[key]!) * part])));
        return [(i!.x! - o!.x!) / o!.scale!, (i!.y! - o!.y!) / o!.scale!, i!.scale! / o!.scale!];
      };
      for (const part of [0.1, 0.5, 0.9, 1]) joint(part).forEach((value, index) => expect(Math.abs(value - joint(0)[index]!), `${outer[0]} at ${part}`).toBeLessThan(index < 2 ? 1 : 0.001));
      // It ends, or began, with one of the two filling the view.
      expect([outer[1].scale, outer[2].scale, inner[1].scale, inner[2].scale].filter((scale) => scale === 1)).toHaveLength(2);
    }
  });

  test("shows markup as text, and asks nothing of any other address", () => {
    const timing = planTiming(every);
    for (const html of [compileExplainer(every, timing, { audio: HOSTILE }), explainerPage(every, timing, { audio: HOSTILE })]) {
      expect(html).not.toContain("<img");
      expect(html).not.toContain("onerror=alert(1)>\"");
      const own = html.replace(/<script data-gsap="inline">[\s\S]*?<\/script>/, "").replace(/<style>[\s\S]*?<\/style>/, "");
      expect(own.match(/<script/g)!.length).toBe(own.match(/<\/script>/g)!.length);
      expect(own).not.toMatch(/https?:|\/\/[a-z]|@import|url\((?!#)/i);
      expect(/<style>([\s\S]*?)<\/style>/.exec(html)![1]).not.toMatch(/url\((?!data:font)|@import/);
      for (const audio of attribute(html, "src")) expect(audio).toBe("&#60;/script&#62;&#60;img src=x onerror=alert(1)&#62;&#34;&#39;&#38;");
    }
  });

  test("refuses a timing that belongs to another script", () => {
    const timing = planTiming(tour);
    const edited = structuredClone(tour);
    edited.scenes[3]!.narration += " And more.";
    expect(timingMatches(edited, timing)).toBe(false);
    expect(() => compileExplainer(edited, timing)).toThrow("The timing was planned for a different script.");
    expect(() => explainerPage(change, timing)).toThrow("Plan it again.");
  });

  test("wears the artifact palette", () => {
    expect(PALETTE).toEqual(artifactThemeTokens);
  });

  test("carries the current fonts and animation library", () => {
    execFileSync(process.execPath, ["shared/code-explainer/generate-assets.mjs", "--check"], { cwd: new URL("..", import.meta.url), stdio: "pipe" });
  }, 30_000);
});

describe("timing", () => {
  const scene = (id: string, narration: string, more: Partial<CodeExplainerScene> = {}): CodeExplainerScene => ({ id, title: id, narration, layout: { type: "title" }, ...more });
  const words = (count: number) => Array.from({ length: count }, () => "word").join(" ");

  test("a scene lasts as long as its lead, voice and tail, or its minimum, on whole frames", () => {
    const { total, fps, scenes } = planTiming({ scenes: [scene("spoken", "One two three."), scene("held", "Four.", { minSeconds: 9 }), scene("silent", words(75))] }, { spoken: 3.217, held: { duration: 1 } });
    expect(fps).toBe(30);
    expect(scenes.map((entry) => entry.duration)).toEqual([Math.round((0.5 + 3.217 + 0.7) * 30) / 30, 9, 31.2]);
    expect(scenes[0]!.voDuration).toBe(3.217);
    // Seventy-five short words at 150 a minute.
    expect(scenes[2]!.voDuration).toBe(30);
    let cursor = 0;
    for (const entry of scenes) {
      expect(entry.start).toBeCloseTo(cursor, 6);
      expect(entry.voStart).toBeCloseTo(cursor + 0.5, 6);
      for (const moment of [entry.start, entry.duration, entry.voStart]) expect(moment * fps).toBeCloseTo(Math.round(moment * fps), 6);
      cursor += entry.duration;
    }
    expect(total).toBeCloseTo(cursor, 6);
  });

  test("the pace, the lead and the tail can be set", () => {
    const { scenes: [only] } = planTiming({ scenes: [scene("one", words(20))] }, {}, { wordsPerMinute: 120, lead: 1, tail: 2, fps: 25 });
    expect(only).toMatchObject({ voStart: 1, voDuration: 10, duration: 13 });
    expect(estimateNarration(words(20), 120)).toBe(10);
  });

  test("a scene named like something every object has is not mistaken for a recording", () => {
    const { scenes } = planTiming({ scenes: [scene("constructor", words(10)), scene("toString", words(10))] });
    expect(scenes.map((entry) => entry.voDuration)).toEqual([4, 4]);
  });

  test("silence gives a code name as long as it takes to say", () => {
    expect(estimateNarration("`--root`")).toBeGreaterThan(estimateNarration("root") * 2);
    const { words: timed } = planTiming({ scenes: [scene("one", "Run keating web --root now.")] }).scenes[0]!;
    expect(timed.map((entry) => entry.w)).toEqual(codeExplainerWords("Run keating web --root now.").map((word) => word.text));
    for (const [index, entry] of timed.entries()) {
      expect(entry.e).toBeGreaterThan(entry.s);
      if (index) expect(entry.s).toBeGreaterThanOrEqual(timed[index - 1]!.e - 0.002);
    }
  });

  test("the times a voice reports go back to the words as they are written", () => {
    const text = "The `--root` flag sets projectRoot, twice.";
    const said = speakable(text);
    expect(said).toBe("The dash dash root flag sets project root, twice.");
    const characters = Array.from(said, (_, index) => ({ start: index, end: index + 1 }));
    const times = spokenTimes(text, characters)!;
    expect(times.map(({ w, s, e }) => [w, said.slice(s, e)])).toEqual([["The", "The"], ["`--root`", "dash dash root"], ["flag", "flag"], ["sets", "sets"], ["projectRoot,", "project root"], ["twice.", "twice"]]);
    // A voice that said something else cannot say when a word was spoken.
    expect(spokenTimes(text, characters.slice(1))).toBeUndefined();
    const planned = planTiming({ scenes: [scene("one", text)] }, { one: { duration: 49, words: times } }).scenes[0]!;
    expect(planned.words[1]).toEqual({ w: "`--root`", s: 4.5, e: 18.5 });
  });

  test("a voice in another language gets the names as they are written, not in English words", () => {
    const text = "`--root` va jusqu'à  main.ts.";
    const said = speakable(text, "fr-CA");
    expect(said).toBe("--root va jusqu'à main.ts.");
    expect(speakable(text, "en_GB")).toBe(speakable(text));
    const times = spokenTimes(text, Array.from(said, (_, index) => ({ start: index, end: index + 1 })), "fr-CA")!;
    expect(times.map(({ w, s, e }) => [w, said.slice(s, e)])).toEqual([["`--root`", "--root"], ["va", "va"], ["jusqu'à", "jusqu'à"], ["main.ts.", "main.ts"]]);
  });

  test("a sentence ends where its words do, and only what is left of it is still to be said", () => {
    const timing = planTiming({ scenes: [scene("one", "Open `main.ts` first. Then, after 3.5 seconds, it stops!"), scene("two", "Why?")] });
    const [{ words: first }, { words: second }] = timing.scenes as [ExplainerTiming["scenes"][number], ExplainerTiming["scenes"][number]];
    expect(sentenceAt(timing, 0)).toMatchObject({ text: "Open `main.ts` first.", start: 0.5, end: first[2]!.e });
    expect(sentenceAt(timing, first[1]!.s)!.text).toBe("`main.ts` first.");
    expect(sentenceAt(timing, first[2]!.e)).toMatchObject({ text: "Then, after 3.5 seconds, it stops!", start: first[3]!.s, end: first.at(-1)!.e });
    expect(sentenceAt(timing, first.at(-1)!.e)).toMatchObject({ text: "Why?", start: second[0]!.s });
    expect(sentenceAt(timing, second[0]!.e)).toBeUndefined();
  });

  test.each(films)("a film can wait for a slow voice under the caption of its sentence, before the next one begins: %s", (_, spec) => {
    const timing = planTiming(spec);
    const captions = explainerCaptions(spec, timing);
    const said: string[] = [];
    for (let sentence = sentenceAt(timing, 0); sentence; ) {
      const { text, end, until } = sentence;
      said.push(text);
      expect(until, text).toBeWithin(end - 0.15, end + 0.21);
      const caption = captions.find((entry) => until >= entry.start && until < entry.end);
      expect(caption?.lines.join(" "), text).toContain(text.replaceAll("`", "").split(/\s+/).at(-1)!);
      sentence = sentenceAt(timing, end);
      if (sentence) expect(until).toBeLessThan(sentence.start - 0.29);
    }
    expect(said.join(" ")).toBe(spec.scenes.map((scene) => scene.narration.trim()).join(" "));
  });

  test.each(films)("steps come in order, on their words, with time to follow each one: %s", (_, spec) => {
    const timing = planTiming(spec);
    spec.scenes.forEach((entry, index) => {
      const planned = timing.scenes[index]!;
      const steps = planSteps(entry, planned);
      const cues = sceneCues(entry);
      expect(steps).toHaveLength(cues.length);
      let from = 0;
      steps.forEach((at, step) => {
        expect(at).toBeGreaterThanOrEqual(step ? steps[step - 1]! + 0.3 : 0);
        expect(at).toBeLessThan(planned.duration);
        const cue = cues[step] === undefined ? -1 : findCodeExplainerCue(entry.narration, cues[step]!, from);
        if (cue < 0) return;
        from = cue + 1;
        // The highlight is moving when its word begins, and has not been there long.
        const word = planned.start + at - planned.words[cue]!.s;
        expect(word, `${entry.id}, step ${step + 1}`).toBeWithin(-0.3, 1.2);
      });
    });
  });

  test("steps still fit in a scene that is over in a moment", () => {
    const crowded = scene("one", "Go.", { layout: { type: "code", path: "a.ts", startLine: 1, endLine: 9, steps: Array.from({ length: 8 }, (_, index) => ({ highlight: [{ startLine: index + 1, endLine: index + 1 }] })) } });
    const planned = planTiming({ scenes: [crowded] }, { one: 0.4 }).scenes[0]!;
    const steps = planSteps(crowded, planned);
    expect(steps).toHaveLength(8);
    expect([...steps].sort((left, right) => left - right)).toEqual(steps);
    expect(steps.at(-1)!).toBeLessThanOrEqual(planned.duration);
  });
});

describe("captions", () => {
  const measured = (spec: CodeExplainerSpec): ExplainerTiming => planTiming(spec, Object.fromEntries(spec.scenes.map((scene, index) => [scene.id, 6 + index % 4])));

  test.each(films)("say every word in order, two short lines at a time, and stay inside their scene: %s", (_, spec) => {
    for (const timing of [planTiming(spec), measured(spec)]) {
      const captions = explainerCaptions(spec, timing);
      captions.forEach((caption, index) => {
        const scene = timing.scenes[caption.scene]!;
        expect(caption.start).toBeGreaterThanOrEqual(scene.start);
        expect(caption.end).toBeLessThanOrEqual(scene.start + scene.duration + 0.001);
        expect(caption.end).toBeGreaterThan(caption.start);
        if (index) expect(caption.start).toBeGreaterThanOrEqual(captions[index - 1]!.end - 0.001);
        expect(caption.lines.length).toBeWithin(1, 3);
        for (const line of caption.lines) expect(textWidth(line, "code", CAPTION_SIZE)).toBeLessThanOrEqual(CAPTION_WIDTH);
      });
      spec.scenes.forEach((scene, index) => {
        const said = captions.filter((caption) => caption.scene === index).flatMap((caption) => caption.lines).join(" ");
        expect(said.replace(/\s+/g, " ")).toBe((scene.caption ?? scene.narration).replaceAll("`", "").replace(/\s+/g, " ").trim());
      });
    }
  });

  test("a silent film leaves every caption up long enough to read", () => {
    for (const spec of [tour, change]) {
      for (const caption of explainerCaptions(spec, planTiming(spec))) {
        const letters = caption.lines.join(" ").length;
        // Twenty characters a second is the fastest that subtitles for adults usually go.
        expect(letters / (caption.end - caption.start), caption.lines.join(" ")).toBeLessThan(20);
      }
    }
  });

  test("a caption written for the eye replaces what is said", () => {
    const spec = structuredClone(tour);
    spec.scenes[0]!.caption = "From `keating web` to the disk";
    const [first] = explainerCaptions(spec, planTiming(spec));
    expect(first!.lines).toEqual(["From keating web to the disk"]);
  });

  test("as WebVTT, with times and markup a player can read", () => {
    const vtt = explainerVtt([{ scene: 0, start: 0.4, end: 3661.0666, lines: ["a < b && c", "--> d"] }, { scene: 1, start: 3661.0666, end: 3662, lines: ["e"] }]);
    expect(vtt).toBe("WEBVTT\n\n00:00:00.400 --> 01:01:01.067\na &lt; b &amp;&amp; c\n--&gt; d\n\n01:01:01.067 --> 01:01:02.000\ne\n");
  });
});

describe("chapters", () => {
  test("say where in the code each scene is, for a page that shows it beside the film", () => {
    const timing = planTiming(change);
    const chapters = explainerChapters(change, timing);
    expect(chapters.map((chapter) => chapter.start)).toEqual(timing.scenes.map((scene) => scene.start));
    for (const [index, { path, startLine, endLine, revision }] of chapters.entries()) {
      const { layout } = change.scenes[index]!;
      expect(path === undefined).toBe(!["code", "diff", "split"].includes(layout.type));
      if (path === undefined) continue;
      const file = change.files.find((entry) => entry.path === path && entry.revision === revision && (entry.startLine ?? 1) <= startLine! && (entry.startLine ?? 1) + codeExplainerSourceLines(entry.source).length > endLine!);
      expect(file, `${path} ${startLine}-${endLine}`).toBeDefined();
    }
  });
});
