import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PLATE_SPACE, type CodebaseStory, type StoryPulse } from "../../../shared/codebase/index.js";
import { MapLevel } from "../components/codebase/atlas/MapLevel";
import { Reel } from "../components/codebase/atlas/Reel";
import { heatColour } from "../components/codebase/atlas/shade";
import { DeskProvider, type CodebaseDesk } from "../components/codebase/desk";
import { Now } from "../components/codebase/story/Now";
import { PartStory, StandingOut } from "../components/codebase/story/PartStory";
import { Timeline } from "../components/codebase/story/Timeline";
import { busiestOn, heatOf, scaleOf, stretchName, warmth } from "../keating/codebase/heat";
import { codebaseMap, mapProgress } from "../keating/codebase/map";
import { createNavigator } from "../keating/codebase/navigate";
import { emptyProgress } from "../keating/codebase/progress";
import { storyOfPart, streamsOf } from "../keating/codebase/story";
import { BANK, INDEX, SHA, TOUR } from "./fixtures/codebase";
import { STORY } from "./fixtures/codebase-story";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const map = codebaseMap(INDEX);
const { atlas } = map;
const plate = map.plate("");
const heat = heatOf(atlas, STORY)!;
const files = INDEX.files.map((file) => file.path);
const nothing = () => {};
const text = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'");
const withPulse = (pulse: Partial<StoryPulse>): CodebaseStory => ({ ...STORY, pulse: { ...STORY.pulse, ...pulse } });
const desk = (story: CodebaseStory) => ({ repo: INDEX.repo, navigator: createNavigator(INDEX), tour: TOUR, taught: TOUR, questions: BANK, progress: emptyProgress("acme/serve", SHA, NOW), story, now: NOW }) as unknown as CodebaseDesk;

describe("where the work went", () => {
	test("a stretch adds up its own steps, and a part adds up its files", () => {
		const naive = (paths: string[], step: number) => paths.reduce((sum, path) => {
			const changes = STORY.pulse.files[files.indexOf(path)]?.changes ?? [];
			for (let pair = 0; pair < changes.length; pair += 2) if (changes[pair]! > step - 3 && changes[pair]! <= step) sum += changes[pair + 1]!;
			return sum;
		}, 0);
		for (const [id, node] of atlas.nodes) {
			const inside = node.files.map((position) => files[position]!);
			for (let step = 0; step < heat.steps; step += 1) expect(heat.edits(id, step)).toBe(naive(inside, step));
			expect(heat.peak(id)).toBe(Math.max(...Array.from({ length: heat.steps }, (_, step) => naive(inside, step))));
			for (const child of node.children) expect(heat.edits(id, 10)).toBeGreaterThanOrEqual(heat.edits(child, 10));
		}
	});

	test("a part is there from its first change on", () => {
		const load = files.find((path) => path.endsWith("load.ts"))!;
		const first = STORY.pulse.files[files.indexOf(load)]!.changes[0]!;
		expect([heat.isThere(load, first - 1), heat.isThere(load, first)]).toEqual([false, true]);
		expect(heat.isThere("", 0)).toBe(true);
	});

	test("only a record that goes back to the beginning says that something was not there", () => {
		const partly = heatOf(atlas, withPulse({ filesFrom: 20 }))!;
		expect(partly.first).toBe(20);
		for (const id of atlas.nodes.keys()) expect(partly.isThere(id, 20)).toBe(true);
	});

	test("without changed files there is nothing to show", () => {
		expect(heatOf(atlas, withPulse({ files: INDEX.files.map(() => null) }))).toBeUndefined();
	});

	test("the scale of a level ends at the most any part on it ever had, so it holds still", () => {
		const most = scaleOf(heat, plate);
		for (const node of plate.rows.flat()) for (let step = 0; step < heat.steps; step += 1) expect(heat.edits(node.id, step)).toBeLessThanOrEqual(most);
		expect(plate.rows.flat().some((node) => heat.peak(node.id) === most)).toBe(true);
	});

	test("more edits are never lighter, one edit can be seen, and none has no colour", () => {
		const shades = [0, 1, 2, 10, 100, 400].map((edits) => warmth(edits, 400));
		expect(shades).toEqual([...shades].sort((a, b) => a - b));
		expect(shades[0]).toBe(0);
		expect(shades[1]).toBeGreaterThanOrEqual(0.1);
		expect(shades.at(-1)).toBe(1);
		expect(warmth(100, 400)).toBe(0.5);
		expect(heatColour(0, 400)).toBeUndefined();
		expect(heatColour(100, 400)).toContain("50%");
	});

	test("the busiest parts come first, and quiet ones are not named", () => {
		const { all, busiest } = busiestOn(heat, plate, heat.steps - 1);
		expect(all).toBe(heat.edits("", heat.steps - 1));
		expect(busiest.map((part) => part.edits)).toEqual(busiest.map((part) => part.edits).sort((a, b) => b - a));
		expect(busiest.every((part) => part.edits > 0)).toBe(true);
	});

	test("a stretch is named by where it ends, never later than the record", () => {
		expect(stretchName(heat, STORY, heat.steps - 1)).toBe("the three months to December 2026");
		const weekly = withPulse({ step: "week", start: "2026-10-05", all: new Array<number>(13).fill(1), files: STORY.pulse.files.map(() => ({ changes: [2, 1], recent: 1, fixes: 0 })) });
		expect(stretchName(heatOf(atlas, weekly)!, weekly, 12)).toMatch(/^the 13 weeks to .*18.*2026/);
		const lately = withPulse({ filesFrom: 32 });
		expect(stretchName(heatOf(atlas, lately)!, lately, 33)).toMatch(/^the time from /);
	});
});

describe("on the map", () => {
	const level = (step: number) => renderToStaticMarkup(<MapLevel map={map} id="" space={PLATE_SPACE} small={PLATE_SPACE} unit={1} states={mapProgress(atlas, TOUR, BANK, emptyProgress("acme/serve", SHA, NOW), NOW)}
		open={nothing} chooseLine={nothing} mode="heat" heat={{ heat, step, when: stretchName(heat, STORY, step) }} stations={[]} read={new Set()} openStop={nothing} />);

	test("each box says how much it was changed, in sight and for a screen reader", () => {
		const step = heat.steps - 1;
		const markup = level(step);
		for (const node of plate.rows.flat()) {
			const edits = heat.edits(node.id, step);
			expect(text(markup)).toContain(`${edits} edit${edits === 1 ? "" : "s"}`);
		}
		expect(markup).toMatch(/aria-label="server\.ts\.[^"]*edits? in the three months to December 2026\./);
		expect(markup).not.toContain("data-state=");
		expect(markup).toContain("color-mix(in oklab, var(--ca-hot)");
	});

	test("a part that was not there yet says so, and so do its arrows", () => {
		const markup = level(1);
		expect(text(markup)).toContain("not there yet");
		expect(markup).toMatch(/<g data-look="[a-z]+" data-shown="true" data-absent="true"/);
		expect(markup).toMatch(/class="ca-box"[^>]*data-absent="true"/);
	});

	test("nothing on the level moves while time does", () => {
		const boxes = (step: number) => [...level(step).matchAll(/class="ca-box"[^>]*style="([^"]*)"/g)].map(([, style]) => style!.replace(/background:[^;]*;?/, ""));
		expect(boxes(1)).toEqual(boxes(heat.steps - 1));
	});

	const reel = (story: CodebaseStory) => { const own = heatOf(atlas, story)!; const step = own.steps - 1; return renderToStaticMarkup(<Reel story={story} heat={{ heat: own, step, when: stretchName(own, story, step) }} node={atlas.nodes.get("")!} most={scaleOf(own, plate)} head={{ at: undefined, playing: false, set: nothing, toggle: nothing }} />); };

	test("the handle says in words which time it stands at, and in which chapter", () => {
		const markup = reel(STORY);
		expect(markup).toMatch(/<input type="range" min="0" max="33"[^>]*aria-valuetext="the three months to December 2026"/);
		expect(text(markup)).toContain("chapter 3, Stopping well");
		expect(text(markup)).toContain("not there yet");
	});

	test("a record of a few weeks has no time to move through, and says nothing about what was there", () => {
		const markup = reel(withPulse({ filesFrom: 32 }));
		expect(markup).not.toContain("type=\"range\"");
		expect(text(markup)).toContain("The time from");
		expect(text(markup)).not.toContain("not there yet");
	});
});

describe("the story of one part", () => {
	const told = (id: string, story = STORY) => text(renderToStaticMarkup(<DeskProvider value={desk(story)}><PartStory id={id} /></DeskProvider>));
	const load = files.find((path) => path.endsWith("load.ts"))!;

	test("adds up what is known about its files", () => {
		const { edits, fixes, last } = storyOfPart(atlas, STORY, "");
		expect({ edits, fixes, last }).toEqual({ edits: 58, fixes: 11, last: 33 });
	});

	test("a file tells how many commits changed it, when the last did, and what made it this way", () => {
		const words = told(load);
		expect(words).toContain("21 commits changed it, 4 of them to mend something");
		expect(words).toContain("The last was in February 2026");
		expect(words).toContain("What made it this way 2");
		expect(words.indexOf("Take the config watcher out again")).toBeLessThan(words.indexOf("Read the configuration before anything listens"));
	});

	test("a part nobody has written about has no story", () => {
		const silent: CodebaseStory = { ...STORY, moments: [], threads: [], people: [], direction: { parts: [], planned: [], wanted: [] }, pulse: { ...STORY.pulse, files: INDEX.files.map(() => null) } };
		expect(renderToStaticMarkup(<DeskProvider value={desk(silent)}><PartStory id={load} /></DeskProvider>)).toBe("");
		expect(renderToStaticMarkup(<DeskProvider value={desk(silent)}><StandingOut /></DeskProvider>)).toBe("");
	});

	test("the whole repository names the parts that stand out", () => {
		expect(text(renderToStaticMarkup(<DeskProvider value={desk(STORY)}><StandingOut /></DeskProvider>))).toContain("Changed ten times in the last three months");
	});

	test("the files at the top of a repository are called by a name, not by a dot", () => {
		const top: CodebaseStory = { ...STORY, direction: { ...STORY.direction, parts: [{ ...STORY.direction.parts[0]!, module: "." }] } };
		expect(text(renderToStaticMarkup(<DeskProvider value={desk(top)}><StandingOut /></DeskProvider>))).toContain("The top folder");
		expect(text(renderToStaticMarkup(<DeskProvider value={desk(top)}><Now /></DeskProvider>))).toContain("The top folder");
	});
});

describe("a history whose changed files are known only lately", () => {
	const timeline = (filesFrom: number) => {
		const story = withPulse({ filesFrom });
		return renderToStaticMarkup(<Timeline story={story} streams={streamsOf(atlas, story)} boxesOf={() => new Set()} follow={nothing} openChapter={nothing} openMoment={nothing} />);
	};

	test("shows all commits together, and the parts from where they are known", () => {
		const story = withPulse({ filesFrom: 20 });
		expect(streamsOf(atlas, story)[0]).toMatchObject({ box: null, name: "all of it" });
		expect(streamsOf(atlas, STORY)[0]!.box).not.toBeNull();
		expect(text(timeline(20))).toContain("Which files changed was not read");
		expect(text(timeline(20))).not.toContain("Part by part since");
	});

	test("a short stretch is shown part by part beside the whole, not as specks at its end", () => {
		const words = text(timeline(31));
		expect(words).toMatch(/Part by part since .*2026/);
		expect(words).not.toContain("Which files changed was not read");
	});

	test("the table says what was not read, and never calls it nothing", () => {
		const rows = [...timeline(31).matchAll(/<tr><th scope="row">(.*?)<\/tr>/g)].map(([, row]) => text(row!));
		expect(rows[0]).not.toContain("not read");
		expect(rows.slice(1).every((row) => row.includes("not read"))).toBe(true);
	});
});
