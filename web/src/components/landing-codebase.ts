import type { AtlasPlate, CodebaseIndex } from "../../../shared/codebase/index.js";
import type { CodebaseMap } from "../keating/codebase/map";

/**
 * What the landing page says about the repository it shows. `scripts/landing-codebase.ts` cuts the
 * data and `web/src/test/landing-codebase.test.ts` holds every sentence here against it.
 */
export interface LandingCodebase {
  index: CodebaseIndex;
  /** The lines that settle the question: one import in each part that leans on the answer. */
  proof: Array<{ path: string; line: number; text: string }>;
  /** The course Keating builds from the whole repository. */
  course: { units: string[]; minutes: number };
}

export const CODEBASE_FILE = "/landing/codebases/flask.json";
export const FLASK = {
  name: "Flask", address: "/code/pallets/flask", commit: "49943b5a94413a530761350f04e896f76e8d620e", files: 225,
  /** The part the page opens, and the file in it that its question is about. */
  level: "src/flask", answer: "src/flask/globals.py", short: 100,
};
export const codebaseQuestion = "Eight of these lean on one file shorter than a hundred lines. Which one?";
export const codebaseChoices = ["__init__.py", "app.py", "globals.py", "wrappers.py"].map(name => ({ id: `${FLASK.level}/${name}`, label: name }));
export const courseUnits = [
  "Find your way around", "Follow one call from start to end", "Inside `src/flask`", "Inside `src/flask/sansio`",
  "Inside `src/flask/json`", "How it is tested", "Make a change",
];

/** A file of the commit that is drawn, opened in Keating at one of its lines. */
export const lineAddress = (path: string, line?: number): string => `${FLASK.address}/blob/${FLASK.commit}/${path}${line ? `#L${line}` : ""}`;

/** The parts of a level that take something from one of its boxes. */
export const leaningOn = (plate: AtlasPlate, id: string): string[] => [...new Set(plate.links.filter(link => link.to === id).map(link => link.from))];

/** What a wrong answer says about the code, so that the next look at the map is a better one. Code is in backticks. */
export function codebaseReply(map: CodebaseMap, id: string): string {
  const { name, lines } = map.atlas.nodes.get(id)!;
  const plate = map.plate(FLASK.level);
  const [others, wanted] = [leaningOn(plate, id), leaningOn(plate, FLASK.answer).length];
  if (lines >= FLASK.short) return `${others.length === wanted ? `Just as many lean on \`${name}\`, but it` : `\`${name}\``} has ${lines.toLocaleString("en")} lines. Look for a short one.`;
  if (!others.length) return `\`${name}\` is short, but nothing here leans on it.`;
  return `\`${name}\` is short, but only ${others.length === 1 ? `\`${map.atlas.nodes.get(others[0]!)!.name}\` leans` : `${others.length} lean`} on it.`;
}
