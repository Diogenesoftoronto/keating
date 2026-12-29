import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const contractDirectory = fileURLToPath(new URL("../../contract/", import.meta.url));

/** Turns the recipes of a case file into the long values they describe; contract/README.md lists them. */
export function expand(value: any): any {
  if (Array.isArray(value)) return value.map(expand);
  if (!value || typeof value !== "object") return value;
  const fields = Object.entries(value) as [string, any][];
  const [recipe, argument] = fields.length === 1 ? fields[0]! : ["", undefined];
  switch (recipe) {
    case "$repeat": return argument[0].repeat(argument[1]);
    case "$join": return argument.map(expand).join("");
    case "$fill": return Array.from({ length: argument[1] }, () => expand(argument[0]));
    case "$fields": return Object.fromEntries(Array.from({ length: argument[0] }, (_, index) => [expand(argument[1]) + index, expand(argument[2])]));
    case "$nest": {
      let nested = expand(argument[1]);
      for (let level = 0; level < argument[0]; level += 1) nested = [nested];
      return nested;
    }
    case "$any": return value;
  }
  // fromEntries keeps a field named __proto__ a field.
  return Object.fromEntries(fields.map(([name, item]) => [name, expand(item)]));
}

export function cases(name: string): any {
  return JSON.parse(readFileSync(`${contractDirectory}cases/${name}.json`, "utf8"));
}

/** `exact` compares whole objects; otherwise fields that the case does not name are ignored. */
export function matches(actual: any, expected: any, exact: boolean): boolean {
  if (expected && typeof expected === "object" && expected.$any === true) return actual !== undefined;
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((item, index) => matches(actual[index], item, exact));
  if (expected && typeof expected === "object") {
    if (!actual || typeof actual !== "object" || Array.isArray(actual)) return false;
    const names = Object.keys(expected);
    if (exact && Object.keys(actual).filter((name) => actual[name] !== undefined).length !== names.length) return false;
    return names.every((name) => matches(actual[name], expected[name], exact));
  }
  return Object.is(actual, expected);
}
