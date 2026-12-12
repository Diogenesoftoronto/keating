import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { SessionCard } from "../components/SessionCard";
import { CATEGORY_KEYS, categoryMeta } from "../components/session-card-visuals";
import { hasSubjectEmblem, SubjectEmblem } from "../components/session-emblems/SubjectEmblem";
import manifest from "../components/session-emblems/manifest.json";
import type { SessionMetadata } from "../types/session";

const emblems = join(import.meta.dir, "../components/session-emblems");
const done = async () => {};
const session: SessionMetadata = {
  id: "s", title: "Quantum mechanics intro", messageCount: 3, preview: "", thinkingLevel: "off",
  createdAt: "2026-12-01", lastModified: "2026-12-01",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
};

test("every subject has one emblem and the sheet matches its manifest", async () => {
  expect([...manifest.subjects].sort()).toEqual([...CATEGORY_KEYS].sort());
  expect(CATEGORY_KEYS.every(hasSubjectEmblem)).toBe(true);
  expect(manifest.columns * manifest.rows).toBeGreaterThanOrEqual(manifest.subjects.length);
  const sheet = await sharp(readFileSync(join(emblems, "sheet.webp"))).metadata();
  expect([sheet.width, sheet.height, sheet.hasAlpha]).toEqual([manifest.columns * manifest.tile, manifest.rows * manifest.tile, true]);
});

test("an emblem shows its subject's tile at any size and is hidden from assistive tech", () => {
  const index = manifest.subjects.indexOf("cs");
  const html = renderToStaticMarkup(<SubjectEmblem subject={categoryMeta("cs")} size={20} bare />);
  expect(html).toContain('data-subject="cs"');
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain(`background-size:${manifest.columns * 20}px ${manifest.rows * 20}px`);
  expect(html).toContain(`background-position:${-(index % manifest.columns) * 20}px ${-Math.floor(index / manifest.columns) * 20}px`);
});

test("a root row leads with the emblem and colours its bar; a fork keeps the dot", () => {
  const props = { session, onLoad: done, onFork: done, onRename: done, onDelete: done };
  const root = renderToStaticMarkup(<SessionCard {...props} />);
  expect(root).toContain('data-subject="physics"');
  expect(root).toContain(`--session-accent:${categoryMeta("physics").accent}`);
  expect(root).not.toContain("session-entry__category-dot");
  expect(root).toContain("Physics");
  const fork = renderToStaticMarkup(<SessionCard {...props} emblem={false} />);
  expect(fork).not.toContain("subject-emblem");
  expect(fork).toContain("session-entry__category-dot");
});
