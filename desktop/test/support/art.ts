/** The drawings that the tutor can put on a sort board by name. */
import { join } from "node:path";
import { ART, DIAGRAMS } from "../../../web/src/components/interactive-replies/sort-board/art.js";
import { contractDirectory } from "./contract.js";

export const artPath = join(contractDirectory, "art.json");

const written = (drawings: Record<string, unknown>) =>
  Object.entries(drawings).map(([name, drawing]) => `    ${JSON.stringify(name)}: ${JSON.stringify(drawing)}`).join(",\n");

export const writeArt = (): string => `{\n  "art": {\n${written(ART)}\n  },\n  "diagrams": {\n${written(DIAGRAMS)}\n  }\n}\n`;
