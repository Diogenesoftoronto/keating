/** What a missing library is called where people install software. */
const PACKAGES: Readonly<Record<string, { fedora: string; debian: string }>> = {
	"libatomic.so.1": { fedora: "libatomic", debian: "libatomic1" },
	"libgtk-3.so.0": { fedora: "gtk3", debian: "libgtk-3-0" },
	"libnss3.so": { fedora: "nss", debian: "libnss3" },
	"libsecret-1.so.0": { fedora: "libsecret", debian: "libsecret-1-0" },
};

/** An error and all that led to it, the one that began it last. */
function causes(error: unknown): string[] {
	const told: string[] = [];
	for (let at = error; at !== undefined && at !== null && told.length < 8; at = at instanceof Error ? at.cause : undefined) told.push(at instanceof Error ? at.message : String(at));
	return told;
}

/** What to tell a learner whose app cannot start. Nothing of theirs is lost by it, and that is what they ask themselves first. */
export function startFailure(error: unknown): { title: string; text: string } {
	const told = causes(error);
	const missing = told.map((message) => /\b(lib[\w.+-]+\.so(?:\.\d+)*)\b[^\n]*cannot open shared object file/.exec(message)?.[1]).find(Boolean);
	const title = "Keating cannot start";
	if (missing) {
		const names = PACKAGES[missing];
		const help = names ? `Install it with your system's software, and open Keating again:\n\nFedora: sudo dnf install ${names.fedora}\nDebian and Ubuntu: sudo apt install ${names.debian}` : "Install it with your system's software, and open Keating again.";
		return { title, text: `This computer lacks a library that Keating needs to open your lessons: ${missing}.\n\n${help}\n\nYour lessons are safe. Keating has not touched them.` };
	}
	const reason = (told.at(-1) ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
	return { title, text: `Something went wrong before Keating could open its window. Your lessons are still where they were.${reason ? `\n\n${reason}` : ""}` };
}
