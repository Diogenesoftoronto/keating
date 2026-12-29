import { Suspense, useState } from "react";
import type { CourseUnit } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Loading } from "../../../design-system/kit";
import { lazyChunk } from "../../../lib/lazy-chunk";
import { CodeSpans } from "../../lesson/CodeSpans";
import { useDesk } from "../desk";

const View = lazyChunk(() => import("./UnitFilmView"));

/** The film that opens a unit. It is made from the code when someone asks to watch it. */
export function UnitFilm({ unit }: { unit: CourseUnit }) {
	const { tour } = useDesk();
	const [watching, setWatching] = useState(false);
	const stops = unit.film!.flatMap((id) => tour.stops.find((stop) => stop.id === id) ?? []);
	if (!stops.length) return null;
	return <section className="cc-film" aria-label="Film of this unit">
		{watching ? <Suspense fallback={<Loading label="Making the film" />}><View unit={unit} /></Suspense>
			: <button type="button" className="cc-film-open" onClick={() => setWatching(true)}><span><KeatingGlyph name="play" size={20} /></span>
				<span><b>Watch the code first</b><small>A short film through {stops.slice(0, 3).map((stop, at) => <span key={stop.id}>{at > 0 && (at === Math.min(stops.length, 3) - 1 && stops.length <= 3 ? " and " : ", ")}<CodeSpans text={stop.title} /></span>)}{stops.length > 3 && ` and ${stops.length - 3} more`}. It gives you a picture to start from, and shows nothing about what you know.</small></span></button>}
	</section>;
}
