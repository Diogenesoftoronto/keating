import { buildCodebaseIndex, buildCourse, buildTour, createMemorySource, type CodebaseCourse, type CodebaseIndex, type CodebaseTour, type FileTexts } from "../../../../shared/codebase/index.js";
import { NOTES } from "../../../../test/fixtures/codebase/notes-repository";

export interface Jotter {
	index: CodebaseIndex;
	files: FileTexts;
	tour: CodebaseTour;
	course: CodebaseCourse;
}

let made: Promise<Jotter> | undefined;

/** A small real repository, indexed, with its tour and its course. */
export function jotter(): Promise<Jotter> {
	made ??= buildCodebaseIndex(createMemorySource({ files: NOTES, name: "jotter" })).then(({ index, files }) => {
		const tour = buildTour(index, files);
		return { index, files, tour, course: buildCourse(index, files, { tour }) };
	});
	return made;
}
