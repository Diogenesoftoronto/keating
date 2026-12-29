/** The browser and the CLI must hold a teaching policy to the same defaults and bounds. */
import { expect, test } from "bun:test";
import * as cli from "../../../src/core/policy";
import { parsePolicyFromStorage } from "../keating/browser-tools/improvement";
import { clampPolicy, clampWeights, DEFAULT_POLICY, DEFAULT_WEIGHTS } from "../keating/core";

const saved = (content: string) => ({ id: "policy-1", name: "Saved", content, createdAt: 1, updatedAt: 1, active: true });

test("score weights add up to one, as they do in the CLI", () => {
	expect(Object.values(DEFAULT_WEIGHTS).reduce((sum, weight) => sum + weight, 0)).toBeCloseTo(1, 10);
	expect(DEFAULT_WEIGHTS).toEqual(cli.DEFAULT_WEIGHTS);
	expect(DEFAULT_POLICY).toEqual(cli.DEFAULT_POLICY);
	const lopsided = { masteryGain: 3, retention: 1, engagement: 1, transfer: 1, confusion: 1 };
	expect(clampWeights(lopsided)).toEqual(cli.clampWeights(lopsided));
});

test("a saved policy with unusable settings gets the defaults, never NaN", () => {
	const policy = parsePolicyFromStorage(saved(JSON.stringify({ formalism: 0.9, socraticRatio: "often", exerciseCount: "four", diagramBias: null })));
	expect(policy).toEqual({ ...DEFAULT_POLICY, name: "policy-1", formalism: 0.9 });
	expect(clampPolicy({ ...DEFAULT_POLICY, exerciseCount: Number.NaN }).exerciseCount).toBe(DEFAULT_POLICY.exerciseCount);
});

test("a policy written as Markdown still reads", () => {
	const policy = parsePolicyFromStorage(saved("# Policy\n- formalism: 0.25\n- exerciseCount: 9"));
	expect(policy).toEqual({ ...DEFAULT_POLICY, name: "policy-1", formalism: 0.25, exerciseCount: 5 });
});
