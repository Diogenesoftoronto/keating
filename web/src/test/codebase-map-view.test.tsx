import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PLATE_SPACE } from "../../../shared/codebase/index.js";
import { litBy, pointAt, pointedFrom } from "../components/codebase/atlas/lit";
import { fullName } from "../components/codebase/atlas/drawing";
import { MapLevel, type BlankTry, type MapLevelProps } from "../components/codebase/atlas/MapLevel";
import { MapPanes } from "../components/codebase/atlas/MapPanes";
import { DeskProvider, type CodebaseDesk } from "../components/codebase/desk";
import { blankMap, codebaseMap, mapProgress, stationsOn } from "../keating/codebase/map";
import { createNavigator } from "../keating/codebase/navigate";
import { emptyProgress, withStopRead } from "../keating/codebase/progress";
import { BANK, INDEX, SHA, TOUR } from "./fixtures/codebase";

const NOW = 1_800_000_000_000;
const map = codebaseMap(INDEX);
const progress = withStopRead(emptyProgress("acme/serve", SHA, NOW), TOUR.stops[0]!.id, NOW);
const nothing = () => {};
const level = (props: Partial<MapLevelProps> = {}) => renderToStaticMarkup(<MapLevel map={map} id="" space={PLATE_SPACE} small={PLATE_SPACE} unit={1} states={mapProgress(map.atlas, TOUR, BANK, progress, NOW)}
	open={nothing} chooseLine={nothing} mode="links" stations={[]} read={new Set(Object.keys(progress.stops))} openStop={nothing} {...props} />);
const desk = { repo: INDEX.repo, navigator: createNavigator(INDEX), tour: TOUR, taught: TOUR, questions: BANK, progress, now: NOW } as unknown as CodebaseDesk;
const text = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("a level on the page", () => {
	test("each box says in words what the drawing says in arrows", () => {
		const labels = [...level().matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map((match) => match[1]!);
		const cli = labels.find((label) => label.startsWith("cli.ts"))!;
		expect(cli).toContain("Uses");
		expect(cli).toContain("server.ts");
		expect(labels.find((label) => label.startsWith("server.ts"))).toContain("Used by cli.ts");
		expect(labels).toHaveLength(map.plate("").rows.flat().length);
	});

	test("one box can be reached by Tab, and the arrow keys lead to the others", () => {
		expect(level().match(/tabindex="0"/gi)).toHaveLength(1);
	});

	test("pointing at a box says what the others give it and take from it", () => {
		const pointed = { kind: "box", id: "src/server.ts" } as const;
		const markup = text(level({ pointed, lit: litBy(map.plate(""), pointed) }));
		expect(markup).toContain("Takes startServer");
		expect(markup).toContain("Gives Config");
	});

	test("the tour's stops are buttons that say whether they were read", () => {
		const markup = level({ mode: "route", stations: stationsOn(map.atlas, "", TOUR) });
		expect(markup.match(/class="ca-station"/g)).toHaveLength(TOUR.stops.length);
		expect(markup).toMatch(/aria-label="Stop 1: [^"]*\. Read"/);
	});

	test("a map without its names gives none of them away", () => {
		const quiz = blankMap(map.plate(""))!;
		const blank: BlankTry = { ...quiz, names: [], chosen: {}, graded: false, choose: nothing };
		const markup = level({ mode: "blank", blank });
		for (const node of map.plate("").rows.flat()) expect(text(markup)).not.toContain(node.name);
		expect(markup).toContain('aria-label="Name of part 1"');
		expect(text(level({ mode: "blank", blank: { ...blank, names: quiz.names, graded: true, chosen: { "src/cli.ts": "server.ts" } } }))).toContain("You said server.ts");
	});

	test("what is under the pointer is read back from its mark, whatever is in its name", () => {
		const under = (mark?: Record<string, string>) => pointedFrom({ closest: () => (mark ? { dataset: { point: mark["data-point"] } } : null) } as unknown as EventTarget);
		expect(under(pointAt("library", "node:fs"))).toEqual({ kind: "library", id: "node:fs" });
		expect(under()).toBeUndefined();
		expect(pointedFrom(null)).toBeUndefined();
	});

	test("a group is named with its folder", () => {
		const node = map.atlas.nodes.get("")!;
		expect(fullName({ ...node, kind: "group", id: "src/live-*", name: "live-*", path: "src" })).toBe("src/live-*");
		expect(fullName({ ...node, kind: "group", id: "src/~rest", name: "9 more files", path: "src" })).toBe("9 more files in src");
		expect(fullName(node)).toBe("serve");
	});
});

describe("the map beside its note", () => {
	const page = (at?: string, file?: Parameters<typeof MapPanes>[0]["file"]) => renderToStaticMarkup(<DeskProvider value={desk}><MapPanes at={at} file={file} hideMargin={false} /></DeskProvider>);

	test("shows the whole repository, what starts it and what the learner has read", () => {
		const markup = text(page());
		expect(markup).toContain("Whole repository");
		expect(markup).toContain("Places read");
		expect(markup).toContain("Name the parts");
	});

	test("a program and a library of one name are told apart by their files", () => {
		const twins = { ...INDEX, entryPoints: [0, 2].map((file) => ({ file, kind: file ? "exports" as const : "main-function" as const, name: "serve", reason: "It is here." })) };
		const markup = renderToStaticMarkup(<DeskProvider value={{ ...desk, navigator: createNavigator(twins) }}><MapPanes hideMargin={false} /></DeskProvider>);
		expect(markup).toContain(`serve<small>${INDEX.files[0]!.path.split("/").pop()}</small>`);
		expect(markup).toContain(`serve<small>${INDEX.files[2]!.path.split("/").pop()}</small>`);
	});

	test("a part with two ways in says why of both", () => {
		const twice = { ...INDEX, entryPoints: ["The server starts here.", "The checker starts here."].map((reason, at) => ({ file: 0, kind: "bin" as const, name: `way-${at}`, reason })) };
		const markup = renderToStaticMarkup(<DeskProvider value={{ ...desk, navigator: createNavigator(twice) }}><MapPanes hideMargin={false} /></DeskProvider>);
		expect(markup).toMatch(/aria-label="[^"]*\. The server starts here\. The checker starts here\./);
	});

	test("a file is the deepest level: its code takes the place of the drawing", () => {
		const markup = page("src/server.ts", { reader: (lead) => <div className="code">{lead}</div>, note: <p>About the file</p> });
		expect(markup).toContain('class="code"');
		expect(markup).toContain("About the file");
		expect(markup).not.toContain('class="ca-box"');
		expect(markup).toContain('aria-current="location">server.ts');
	});

	test("an address that names nothing opens the closest part there is", () => {
		expect(page("src/gone/deleted.ts")).toBe(page());
	});
});
