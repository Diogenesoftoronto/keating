import { parseRepoRef, type RepoRef } from "../../../../shared/codebase/index.js";
import { isSameRepository, repositoryName, savedSplat } from "../../keating/codebase/address";
import { courseStanding, isBegun } from "../../keating/codebase/course-progress";
import { listCodebases, listProgress, loadCodebase, type ShelfEntry } from "../../keating/codebase/store";
import { nextWords, type NextWords } from "../codebase/course/next-words";

/** What a link to a repository begins with. A bare `owner/name` is not taken for one, because a topic can look like that: TCP/IP does. */
const LINK = /^(?:https?:\/\/|ssh:\/\/|git@|rad:|(?:www\.)?github\.com\/|tangled\.(?:org|sh)\/)/i;

/** The repository that a learner pasted a link to, or undefined for anything else. */
export function linkedRepository(text: string): RepoRef | undefined {
	const value = text.trim();
	if (!LINK.test(value)) return undefined;
	const parsed = parseRepoRef(value);
	return parsed.ok ? parsed.ref : undefined;
}

/** The copy of a linked repository on this device, of the linked folder if there is one. */
export async function copyOf(ref: RepoRef): Promise<ShelfEntry | undefined> {
	const copies = (await listCodebases()).filter(({ repo }) => isSameRepository(ref, repo));
	return copies.find(({ repo }) => (repo.subpath ?? "") === ref.subpath) ?? copies[0];
}

/** The course of a repository that the learner has begun. */
export interface BegunCourse {
	key: string;
	name: string;
	/** What follows `/code/` in its address. */
	address: string;
	studiedAt: number;
	/** Absent where the copy moved on and its course has to be made again, which happens when it is opened. */
	units?: { shown: number; total: number };
	next?: NextWords;
}

/** Reading a course means reading all that is kept of its repository. */
const MOST = 8;

/** Repositories whose course the learner has begun, the latest first, each with what comes next in it. */
export async function begunCourses(now: number): Promise<BegunCourse[]> {
	const [entries, progress] = await Promise.all([listCodebases(), listProgress()]);
	const begun = entries.flatMap((entry) => {
		const { course: record, studiedAt = 0 } = progress.get(entry.key) ?? {};
		return record && isBegun(record) ? [{ entry, record, studiedAt }] : [];
	}).sort((a, b) => b.studiedAt - a.studiedAt).slice(0, MOST);
	return Promise.all(begun.map(async ({ entry, record, studiedAt }): Promise<BegunCourse> => {
		const { key, repo } = entry;
		const course = (await loadCodebase(key))?.documents.course;
		const standing = course && courseStanding(course, record, now);
		return {
			key, name: repositoryName(repo) + (repo.subpath ? `/${repo.subpath}` : ""), address: savedSplat(entry), studiedAt,
			...(course && standing ? { units: { shown: standing.shown, total: standing.units.length }, next: nextWords(course, record, standing, now) } : {}),
		};
	}));
}
