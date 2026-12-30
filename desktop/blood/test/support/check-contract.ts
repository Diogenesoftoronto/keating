// Holds what cards have sent against the contract that all Keating apps share. Takes the payloads as a list on its input,
// and gives a list of what is wrong with them. Needs Bun.
import { validateUiActionAgainstDocument, validateUiActionReceipt, validateUiDocument } from "../../../../packages/learner-contracts/src/ui.ts";

const problems: string[] = [];
for (const { type, action, sourceDocument, receipt } of JSON.parse(await Bun.stdin.text())) {
	if (!validateUiDocument(sourceDocument)) problems.push(`${type}: the document`);
	if (!validateUiActionAgainstDocument(action, sourceDocument)) problems.push(`${type}: the action`);
	if (!validateUiActionReceipt(receipt)) problems.push(`${type}: the receipt`);
}
console.log(JSON.stringify(problems));
