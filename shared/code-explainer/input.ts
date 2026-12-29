/** Reads what an author hands over as JSON: a finished spec, or an outline with its files. */
import {
  codeExplainerOutlineIssues, codeExplainerSpecIssues, type CodeExplainerFile, type CodeExplainerOutline, type CodeExplainerSpec,
} from "../../packages/learner-contracts/src/code-explainer.js";
import { isRecord } from "../../packages/learner-contracts/src/validation.js";

export type ExplainerInput =
  | { kind: "spec"; spec: CodeExplainerSpec }
  | { kind: "outline"; outline: CodeExplainerOutline; files: CodeExplainerFile[] }
  | { kind: "invalid"; issues: string[] };

/** An outline has `steps` where a spec has `scenes`; everything else about the two is checked by their own validators. */
export function readExplainerInput(value: unknown): ExplainerInput {
  if (isRecord(value) && Object.hasOwn(value, "steps") && !Object.hasOwn(value, "scenes")) {
    const { files, ...outline } = value;
    const issues = codeExplainerOutlineIssues(outline, files);
    return issues.length ? { kind: "invalid", issues } : { kind: "outline", outline: outline as unknown as CodeExplainerOutline, files: files as CodeExplainerFile[] };
  }
  const issues = codeExplainerSpecIssues(value);
  return issues.length ? { kind: "invalid", issues } : { kind: "spec", spec: value as CodeExplainerSpec };
}
