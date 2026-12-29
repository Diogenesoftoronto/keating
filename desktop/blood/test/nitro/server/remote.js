// Runs in the page what the test sends, one after the other, and tells what came of it.
for (;;) {
	const { id, code } = await (await fetch("/order")).json();
	const answer = { id };
	try { answer.value = await new Function(`return (async () => (${code}))()`)(); } catch (error) { answer.error = error.message; }
	await fetch("/answer", { method: "POST", body: JSON.stringify(answer) });
}
