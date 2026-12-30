import { expect, test } from "bun:test";
import { readAgain, recorded } from "./support/teaching-evolution";

test("the web app still reads the recorded attempts to teach better as it did", async () => {
	const file = recorded();
	expect(JSON.parse(JSON.stringify(await readAgain(file)))).toEqual(file.cases);
});
