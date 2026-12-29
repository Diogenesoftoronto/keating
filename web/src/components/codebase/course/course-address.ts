import type { CodebaseSearch } from "../../../keating/codebase/address";
import type { CourseTarget } from "./study";

/** The part of an address that says where in the course one is. */
export function courseAddress({ unit, lesson, step, check }: CourseTarget): CodebaseSearch {
	return { view: "course", ...(unit ? { unit } : {}), ...(lesson ? { lesson } : {}), ...(step ? { step } : {}), ...(check ? { check } : {}) };
}
