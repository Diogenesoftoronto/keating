import { describe, expect, test } from "bun:test";
import { PLATE_SPACE } from "../../../shared/codebase/index.js";
import { blankMap, blankMapQuestion, codebaseMap, mapProgress, questionsIn, stationsOn } from "../keating/codebase/map";
import { emptyProgress, withAnswer, withStopRead, type CodebaseProgress } from "../keating/codebase/progress";
import { BANK, INDEX, SHA, TOUR } from "./fixtures/codebase";

const NOW = 1_800_000_000_000;
const map = codebaseMap(INDEX);
const start = () => emptyProgress("acme/serve", SHA, NOW);
const evidence = (progress: CodebaseProgress, id: string, now = NOW) => mapProgress(map.atlas, TOUR, BANK, progress, now).get(id)!;

describe("the map of a repository", () => {
	test("is worked out once, and draws a level the same way each time it is asked", () => {
		expect(codebaseMap(INDEX)).toBe(map);
		expect(map.plate("")).toBe(map.plate(""));
		expect(map.layout("", PLATE_SPACE)).toBe(map.layout("", { ...PLATE_SPACE }));
		expect(map.layout("", { ...PLATE_SPACE, width: 700 }).width).toBe(700);
	});

	test("a stop read and an answer given show on every box around them", () => {
		expect(evidence(start(), "").state).toBe("untouched");
		const stop = TOUR.stops.find((entry) => entry.path === "src/config/load.ts")!;
		const read = withStopRead(start(), stop.id, NOW);
		expect(evidence(read, "src/config/load.ts")).toMatchObject({ state: "started", stopsRead: 1 });
		expect(evidence(read, "")).toMatchObject({ state: "started", stops: TOUR.stops.length, stopsRead: 1 });
		expect(evidence(read, "src/server.ts").state).toBe("untouched");
	});

	test("a part is checked only once every stop is read and the answers about it hold", () => {
		const id = "src/config/load.ts";
		const about = questionsIn(map.atlas, map.atlas.nodes.get(id)!, BANK);
		expect(about.length).toBeGreaterThan(0);
		let progress = TOUR.stops.reduce((next, stop) => withStopRead(next, stop.id, NOW), start());
		expect(evidence(progress, id).state).not.toBe("checked");
		for (const question of about) progress = withAnswer(progress, question, 1, NOW);
		expect(evidence(progress, id).state).toBe("checked");
		expect(evidence(withAnswer(progress, about[0]!, 0, NOW), id).state).toBe("started");
	});

	test("the tour's stops sit at the box that holds their code", () => {
		const stations = stationsOn(map.atlas, "", TOUR);
		expect(stations.map((station) => station.number)).toEqual(TOUR.stops.map((_, position) => position + 1));
		for (const { box, stop } of stations) expect(map.atlas.nodes.get(box)!.files.map((file) => INDEX.files[file]!.path)).toContain(stop.path);
	});
});

describe("a map with its names taken off", () => {
	test("keeps a purpose as a clue unless it gives the name away", () => {
		const plate = map.plate("");
		const named = { ...plate, rows: [[{ ...plate.node, id: "a", name: "server.ts", purpose: "Starts the server." }, { ...plate.node, id: "b", name: "load-config.ts", purpose: "Reads settings." }, { ...plate.node, id: "c", name: "cli.ts", purpose: "The command." }]] };
		const blank = blankMap(named)!;
		expect(blank.names).toEqual(["cli.ts", "load-config.ts", "server.ts"]);
		expect(Object.fromEntries(blank.clues)).toEqual({ a: "", b: "Reads settings.", c: "The command." });
	});

	test("two boxes are no test, and the answer is kept like any other", () => {
		const plate = map.plate("");
		expect(blankMap({ ...plate, rows: [plate.rows.flat().slice(0, 2)] })).toBeUndefined();
		const question = blankMapQuestion(map.atlas, plate);
		const progress = withAnswer(start(), question, 0.5, NOW);
		expect(progress.questions["map:."]).toMatchObject({ kind: "structure", right: false, attempts: 1 });
	});
});
