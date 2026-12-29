// What the pages of these tests share. The test reads what they tell from `/reports`.
export const report = {};
export const tell = (name, value = report) => fetch(`/${name}`, { method: "POST", body: JSON.stringify(value) });
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Runs one check and keeps what came of it, a refusal included. */
export async function check(name, run) {
	try { report[name] = await run() ?? null; } catch (error) { report[name] = `refused: ${error.message}`; }
	return report[name];
}
