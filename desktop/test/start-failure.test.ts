import { expect, test } from "bun:test";
import { startFailure } from "../src/start-failure.js";

test("a library that is missing is named, with the way to get it", () => {
	const error = new Error("Cannot load addon 'file:///opt/Keating/resources/app.asar.unpacked/node_modules/rocksdb-native/prebuilds/linux-x64/rocksdb-native.node'", {
		cause: new Error("libatomic.so.1: cannot open shared object file: No such file or directory"),
	});
	const { title, text } = startFailure(error);
	expect(title).toBe("Keating cannot start");
	expect(text).toContain("libatomic.so.1");
	expect(text).toContain("sudo dnf install libatomic\n");
	expect(text).toContain("sudo apt install libatomic1\n");
	expect(text).toContain("Your lessons are safe.");
	expect(text).not.toContain("app.asar");
	const other = startFailure(new Error("libodd-2.so.4: cannot open shared object file: No such file or directory")).text;
	expect(other).toContain("libodd-2.so.4");
	expect(other).not.toContain("sudo");
});

test("anything else is told by what began it, and briefly", () => {
	const circle = new Error("The port is taken.");
	circle.cause = circle;
	expect(startFailure(new Error("Startup failed", { cause: new Error("No space left\n  on device") })).text).toEndWith("still where they were.\n\nNo space left on device");
	expect(startFailure(circle).text).toEndWith("The port is taken.");
	expect(startFailure("x".repeat(5000)).text.length).toBeLessThan(600);
	expect(startFailure(undefined).text).toBe("Something went wrong before Keating could open its window. Your lessons are still where they were.");
});
