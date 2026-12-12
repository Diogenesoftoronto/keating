import type { KeatingStorage } from "../keating/storage";

/**
 * Visual helpers for the mobile/tablet session card grid. Kept free of React/JSX
 * so the categorisation + sizing logic stays unit-testable.
 */

/** A language someone is learning. Each is a subject of its own, so French is not filed with Japanese. */
export type LanguageKey =
	| "spanish"
	| "french"
	| "german"
	| "italian"
	| "portuguese"
	| "english"
	| "dutch"
	| "russian"
	| "greek"
	| "latin"
	| "turkish"
	| "arabic"
	| "hindi"
	| "chinese"
	| "japanese"
	| "korean";

export type CategoryKey =
	| "science"
	| "math"
	| "physics"
	| "chemistry"
	| "astronomy"
	| "earth-science"
	| "materials-science"
	| "history"
	| "cs"
	| "language"
	| "arts"
	| "molecular-biology"
	| "ecology-environment"
	| "human-anatomy"
	| "microbiology"
	| "law"
	| "politics"
	| "economics"
	| "philosophy"
	| "visual-arts"
	| "music"
	| "performing-arts"
	| "design"
	| "linguistics"
	| "literature"
	| "creative-writing"
	| "language-learning"
	| LanguageKey
	| "general";

export interface CategoryMeta {
	key: CategoryKey;
	label: string;
	/** A shorter name for narrow places such as a filter chip or a row's fact line. */
	short?: string;
	/** Accent hex used to tint the hero band gradient (theme-agnostic via opacity). */
	accent: string;
}

const CATEGORY_META: Record<CategoryKey, CategoryMeta> = {
	science: { key: "science", label: "Science", accent: "#1e9b50" },
	math: { key: "math", label: "Math", accent: "#2563eb" },
	physics: { key: "physics", label: "Physics", accent: "#4f46e5" },
	chemistry: { key: "chemistry", label: "Chemistry", accent: "#0891b2" },
	astronomy: { key: "astronomy", label: "Astronomy & Space", short: "Astronomy", accent: "#1e40af" },
	"earth-science": { key: "earth-science", label: "Earth Science", short: "Earth", accent: "#0d9488" },
	"materials-science": { key: "materials-science", label: "Materials Science", short: "Materials", accent: "#9333ea" },
	history: { key: "history", label: "History", accent: "#f59e0b" },
	cs: { key: "cs", label: "Computer Science", short: "CS", accent: "#8b5cf6" },
	language: { key: "language", label: "Language", accent: "#f43f5e" },
	arts: { key: "arts", label: "Arts", accent: "#ec4899" },
	"molecular-biology": { key: "molecular-biology", label: "Molecular Biology", short: "Mol. Biology", accent: "#059669" },
	"ecology-environment": { key: "ecology-environment", label: "Ecology & Environment", short: "Ecology", accent: "#65a30d" },
	"human-anatomy": { key: "human-anatomy", label: "Human Anatomy & Physiology", short: "Anatomy", accent: "#dc2626" },
	microbiology: { key: "microbiology", label: "Microbiology & Disease", short: "Microbiology", accent: "#7c3aed" },
	law: { key: "law", label: "Law", accent: "#ea580c" },
	politics: { key: "politics", label: "Politics & Governance", short: "Politics", accent: "#dc2626" },
	economics: { key: "economics", label: "Economics", accent: "#ca8a04" },
	philosophy: { key: "philosophy", label: "Philosophy & Ethics", short: "Philosophy", accent: "#7c3aed" },
	"visual-arts": { key: "visual-arts", label: "Visual Arts", accent: "#ec4899" },
	music: { key: "music", label: "Music", accent: "#d946ef" },
	"performing-arts": { key: "performing-arts", label: "Performing Arts", accent: "#f43f5e" },
	design: { key: "design", label: "Design", accent: "#fb7185" },
	linguistics: { key: "linguistics", label: "Linguistics", accent: "#f59e0b" },
	literature: { key: "literature", label: "Literature", accent: "#f97316" },
	"creative-writing": { key: "creative-writing", label: "Creative Writing", short: "Writing", accent: "#fb923c" },
	"language-learning": { key: "language-learning", label: "Language Learning", short: "Languages", accent: "#fbbf24" },
	spanish: { key: "spanish", label: "Spanish", accent: "#e8590c" },
	french: { key: "french", label: "French", accent: "#3b5bdb" },
	german: { key: "german", label: "German", accent: "#b08900" },
	italian: { key: "italian", label: "Italian", accent: "#2f9e44" },
	portuguese: { key: "portuguese", label: "Portuguese", accent: "#0c9488" },
	english: { key: "english", label: "English", accent: "#6741d9" },
	dutch: { key: "dutch", label: "Dutch", accent: "#f08c00" },
	russian: { key: "russian", label: "Russian", accent: "#a61e4d" },
	greek: { key: "greek", label: "Greek", accent: "#0b7285" },
	latin: { key: "latin", label: "Latin", accent: "#8d6e4a" },
	turkish: { key: "turkish", label: "Turkish", accent: "#15aabf" },
	arabic: { key: "arabic", label: "Arabic", accent: "#1b7f5c" },
	hindi: { key: "hindi", label: "Hindi", accent: "#ae3ec9" },
	chinese: { key: "chinese", label: "Chinese", accent: "#e03131" },
	japanese: { key: "japanese", label: "Japanese", accent: "#e64980" },
	korean: { key: "korean", label: "Korean", accent: "#1c7ed6" },
	general: { key: "general", label: "General", accent: "#64748b" },
};

export const CATEGORY_KEYS = Object.keys(CATEGORY_META) as CategoryKey[];

// Ordered so earlier categories win ties. Keywords are matched as whole-ish
// tokens against the lower-cased title.
const CATEGORY_KEYWORDS: Array<[CategoryKey, string[]]> = [
	["physics", ["physics", "quantum", "relativ", "mechanics", "wave", "field", "thermodynamic", "entropy", "electromagnetic", "optics", "particle", "nuclear", "astrophysic", "cosmology", "string theory", "gravity", "motion", "force", "energy", "momentum", "velocity", "acceleration", "fluid", "plasma", "condensed matter"]],
	["math", ["math", "calculus", "algebra", "geometry", "equation", "theorem", "proof", "integral", "derivative", "vector", "matrix", "probability", "statistic", "trigonometry", "number theory", "topology", "differential", "linear algebra", "combinatorics", "graph theory", "set theory", "logic"]],
	["cs", ["programming", "javascript", "typescript", "python", "rust", "golang", "algorithm", "data structure", "compiler", "react", "function", "recursion", "code", "software", "api", "database", "machine learning", "neural", "computer"]],
	["chemistry", ["chemistry", "atom", "molecule", "reaction", "compound", "element", "periodic", "acid", "base", "bond", "ionic", "covalent", "organic chemistry", "inorganic", "biochemistry", "catalysis", "stoichiometry", "equilibrium", "redox", "electrochemistry", "polymer"]],
	["astronomy", ["astronomy", "astrophysics", "planet", "star", "galaxy", "universe", "cosmology", "black hole", "nebula", "supernova", "telescope", "exoplanet", "orbit", "gravity", "solar system", "constellation", "dark matter", "dark energy", "big bang", "space"]],
	["earth-science", ["geology", "earth", "plate tectonic", "volcano", "earthquake", "mineral", "rock", "fossil", "sediment", "metamorphic", "igneous", "weather", "climate", "ocean", "atmosphere", "hydrology", "meteorology", "glacier", "erosion", "geologic"]],
	["materials-science", ["material", "nanotechnology", "semiconductor", "metallurgy", "ceramic", "composite", "polymer", "crystallography", "alloy", "superconductor", "graphene", "carbon fiber", "biomaterial", "smart material", "phase transition", "diffusion", "strain", "stress", "fatigue", "corrosion"]],
	["molecular-biology", ["dna", "rna", "gene", "genome", "protein", "enzyme", "chromosome", "replication", "transcription", "translation", "mutation", "nucleotide", "amino acid", "polymerase", "mitosis", "meiosis", "cell cycle", "molecular"]],
	["human-anatomy", ["anatomy", "physiology", "organ", "tissue", "muscle", "bone", "cardiovascular", "nervous system", "endocrine", "digestion", "respiratory", "immune system", "lymphatic", "renal", "skeletal", "homeostasis", "neuron", "synapse", "hormone", "circulatory"]],
	["ecology-environment", ["ecosystem", "biodiversity", "conservation", "habitat", "species", "population", "community", "biosphere", "niche", "symbiosis", "food web", "trophic", "sustainability", "pollution", "climate change", "extinction", "biome", "ecological"]],
	["microbiology", ["bacteria", "virus", "pathogen", "infection", "microbiology", "antibiotic", "vaccine", "microbiome", "fungus", "parasite", "epidemiology", "pandemic", "immunology", "antibody", "antigen", "vector", "transmission", "virulence", "sterilization"]],
	["law", ["law", "legal", "court", "statute", "litigation", "jurisdiction", "precedent", "contract", "tort", "constitutional", "criminal law", "civil law", "property", "evidence", "procedure", "appeal", "injunction", "liability", "compliance", "regulation"]],
	["politics", ["politics", "government", "democracy", "election", "parliament", "congress", "policy", "diplomacy", "international relation", "democratic", "authoritarian", "ideology", "campaign", "lobbying", "bureaucracy", "public administration", "civic", "voting", "legislation", "executive"]],
	["economics", ["economics", "economy", "market", "supply", "demand", "inflation", "gdp", "recession", "fiscal", "monetary", "microeconomics", "macroeconomics", "trade", "tariff", "exchange rate", "investment", "stock", "bond", "banking", "finance", "capitalism", "socialism"]],
	["philosophy", ["philosophy", "ethics", "moral", "epistemology", "metaphysics", "logic", "existentialism", "utilitarianism", "deontology", "virtue", "aesthetics", "ontology", "phenomenology", "consciousness", "free will", "determinism", "skepticism", "empiricism", "rationalism", "philosophical"]],
	["visual-arts", ["painting", "drawing", "sculpture", "photography", "printmaking", "ceramic", "installation", "collage", "watercolor", "oil painting", "acrylic", "charcoal", "pastel", "mixed media", "figure drawing", "landscape", "portrait", "abstract", "realism", "art history"]],
	["music", ["music", "composition", "melody", "harmony", "rhythm", "orchestra", "symphony", "jazz", "classical", "opera", "piano", "violin", "guitar", "drum", "singing", "choir", "band", "music theory", "notation", "improvisation", "conducting", "recording", "mixing"]],
	["performing-arts", ["theatre", "drama", "acting", "dance", "ballet", "modern dance", "choreography", "play", "scene", "monologue", "stage", "directing", "playwright", "improvisation", "mime", "puppetry", "circus", "performance art", "stand-up", "opera", "musical theatre"]],
	["design", ["design", "graphic design", "ui design", "ux design", "interior design", "industrial design", "fashion design", "typography", "layout", "branding", "logo", "illustration", "3d modeling", "animation", "motion graphics", "color theory", "grid system", "wireframe", "prototype", "user research"]],
	["language-learning", ["language learning", "vocabulary", "conjugation", "tense", "pronunciation", "listening", "speaking", "reading", "translation", "bilingual", "multilingual", "fluency"]],
	["linguistics", ["linguistics", "phonology", "phonetic", "morphology", "syntax", "semantics", "pragmatics", "sociolinguistics", "psycholinguistics", "historical linguistics", "language acquisition", "dialect", "accent", "register", "discourse", "generative", "transformational", " corpus", "phoneme", "morpheme"]],
	["literature", ["literature", "novel", "short story", "fiction", "nonfiction", "poetry", "poem", "drama", "play", "literary criticism", "genre", "narrative", "protagonist", "antagonist", "theme", "symbolism", "metaphor", "allegory", "satire", "romanticism", "modernism", "postmodernism"]],
	["creative-writing", ["creative writing", "fiction writing", "storytelling", "plot", "character", "setting", "dialogue", "narrative arc", "worldbuilding", "fan fiction", "flash fiction", "memoir", "autobiography", "journal", "blog", "copywriting", "scriptwriting", "screenplay", "pitch", "outline", "draft"]],
	["science", ["biology", "cell", "photosynthesis", "chemistry", "molecule", "atom", "reaction", " evolution", "neuron", "physiology", "organism"]],
	["history", ["history", "historical", "empire", "revolution", "ancient", "medieval", "war", "dynast", "civilization", "century", "renaissance", "treaty", "colonial"]],
	["arts", ["art", "painting", "music", "pigment", "color theory", "composition", "sculpture", "design", "architecture", "film", "cinema", "photography", "drawing"]],
	["language", ["language", "grammar", "vocabulary", "essay", "writing", "poetry", "literature", "rhetoric", "syntax", "verb", "sentence"]],
];

/** How a title may name each language: in English and in the language itself, lower-cased. */
const LANGUAGE_NAMES: Array<[LanguageKey, string[]]> = [
	["spanish", ["spanish", "español", "espanol", "castellano"]],
	["french", ["french", "français", "francais"]],
	["german", ["german", "deutsch"]],
	["italian", ["italian", "italiano"]],
	["portuguese", ["portuguese", "português", "portugues"]],
	["english", ["english"]],
	["dutch", ["dutch", "nederlands"]],
	["russian", ["russian", "русский"]],
	["greek", ["greek", "ελληνικά"]],
	["latin", ["latin"]],
	["turkish", ["turkish", "türkçe"]],
	["arabic", ["arabic", "العربية"]],
	["hindi", ["hindi", "हिन्दी", "हिंदी"]],
	["chinese", ["chinese", "mandarin", "中文", "汉语", "漢語", "普通话"]],
	["japanese", ["japanese", "nihongo", "日本語"]],
	["korean", ["korean", "한국어"]],
];

const WORD_CHARACTER = /[\p{L}\p{N}]/u;
/** Kana, Han and Hangul names sit inside running text without spaces around them. */
const WRITTEN_WITHOUT_SPACES = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
/** "Latin America" and "Greek mythology" name a place or a culture, not a language being learned. */
const NOT_THE_LANGUAGE = /^\s+(?:americ|mytholog|cuisine|food|cooking|culture)/;
/** Words that only turn up when the language itself is being studied. */
const STUDY_WORDS = /vocab|grammar|conjugat|pronunc|phrase|fluen|translat|subjunctive|\btenses?\b|\bverbs?\b|\b[abc][12]\b|kanji|hiragana|katakana|hanzi|pinyin|cyrillic|hangul|devanagari/;
const STUDY_VERB_BEFORE = /\b(?:learn|study|studying|practi[cs]|speak)\w*\s+$/;
const STUDY_NOUN_AFTER = /^\s+(?:for|lessons?|class|course|practice|basics|101|homework)\b/;
/** The general language subjects; a named language is more exact than either. */
const ANY_LANGUAGE = new Set<CategoryKey>(["language-learning", "language"]);

interface LanguageMention {
	key: LanguageKey;
	start: number;
	end: number;
}

/** The first language a lower-cased title names, if any. */
function namedLanguage(text: string): LanguageMention | null {
	let first: LanguageMention | null = null;
	for (const [key, names] of LANGUAGE_NAMES) {
		for (const name of names) {
			for (let start = text.indexOf(name); start >= 0; start = text.indexOf(name, start + 1)) {
				const end = start + name.length;
				const standsAlone = WRITTEN_WITHOUT_SPACES.test(name)
					|| (!WORD_CHARACTER.test(text.charAt(start - 1)) && !WORD_CHARACTER.test(text.charAt(end)));
				if (!standsAlone || NOT_THE_LANGUAGE.test(text.slice(end))) continue;
				if (!first || start < first.start) first = { key, start, end };
				break;
			}
		}
	}
	return first;
}

/**
 * Whether the title is about learning the language it names: "French for a weekend", "say thanks in Japanese",
 * or the language as a heading, "Japanese: particles".
 */
function studiesLanguage(text: string, { start, end }: LanguageMention): boolean {
	const before = text.slice(0, start);
	const after = text.slice(end);
	return STUDY_WORDS.test(text)
		|| STUDY_VERB_BEFORE.test(before)
		|| STUDY_NOUN_AFTER.test(after)
		|| (!before.trim() && /^\s*[:–—-]\s/.test(after))
		|| (/\bin\s+$/.test(before) && /^\s*(?:$|[:;,.!?–—-])/.test(after));
}

/**
 * The subject a session title belongs to. A language being learned is its own subject. A title that names a
 * language without clearly studying it goes to whichever other subject claims it first ("The French Revolution" is
 * history) and to the language only when none does.
 */
export function categorize(title: string | undefined | null): CategoryMeta {
	if (!title?.trim()) return CATEGORY_META.general;
	// The leading space lets a keyword written with one (" evolution", so "revolution" stays history) match the first word too.
	const text = ` ${title.toLowerCase()}`;
	const language = namedLanguage(text);
	if (language && studiesLanguage(text, language)) return CATEGORY_META[language.key];
	for (const [key, keywords] of CATEGORY_KEYWORDS) {
		if (!keywords.some((kw) => text.includes(kw))) continue;
		return CATEGORY_META[language && ANY_LANGUAGE.has(key) ? language.key : key];
	}
	return CATEGORY_META[language?.key ?? "general"];
}

export function categoryMeta(key: CategoryKey): CategoryMeta {
	return CATEGORY_META[key];
}

/** Soft gradient for a category hero band, usable as an inline `background`. */
export function categoryGradient(accent: string): string {
	return `linear-gradient(135deg, ${accent}33 0%, ${accent}1a 55%, ${accent}0d 100%)`;
}

/* ── Artifact heroes ───────────────────────────────────────────────────── */

export type ArtifactHeroType = "map" | "animation" | "plan";

export interface ArtifactHero {
	type: ArtifactHeroType;
	/** All saved artifact types, so filtering is not limited to the preview winner. */
	types?: ArtifactHeroType[];
	topic: string;
	/** Inline SVG markup for lesson maps; absent for other artifact types. */
	svg?: string;
}

// Richness order: a rendered map beats an animation beats a plan.
const HERO_RANK: Record<ArtifactHeroType, number> = { map: 3, animation: 2, plan: 1 };

/**
 * Build a `sessionId -> ArtifactHero` lookup so cards can show a real artifact
 * preview (lesson-map SVG) instead of a plain colour tile. One batched read of
 * the artifact stores; sessions without artifacts simply fall through to colour.
 */
export async function buildArtifactHeroMap(
	storage: Pick<KeatingStorage, "getLessonMaps" | "getAnimations" | "getLessonPlans">,
): Promise<Map<string, ArtifactHero>> {
	const [maps, animations, plans] = await Promise.all([
		storage.getLessonMaps(),
		storage.getAnimations(),
		storage.getLessonPlans(),
	]);

	const heroes = new Map<string, ArtifactHero>();
	const consider = (sessionId: string | undefined, hero: ArtifactHero) => {
		if (!sessionId) return;
		const existing = heroes.get(sessionId);
		const types = [...new Set([...(existing?.types ?? (existing ? [existing.type] : [])), hero.type])];
		const preview = !existing || HERO_RANK[hero.type] > HERO_RANK[existing.type] ? hero : existing;
		heroes.set(sessionId, { ...preview, types });
	};

	for (const m of maps) consider(m.sessionId, { type: "map", topic: m.topic, svg: m.svgContent });
	for (const a of animations) consider(a.sessionId, { type: "animation", topic: a.topic });
	for (const p of plans) consider(p.sessionId, { type: "plan", topic: p.topic });
	return heroes;
}

/* ── Masonry sizing ────────────────────────────────────────────────────── */

export const MASONRY_ROW_PX = 8;
export const MASONRY_GAP_PX = 12;

/**
 * Rough initial row span (used before the live ResizeObserver measurement kicks
 * in, and in tests). Generous on purpose so first paint never clips content.
 */
export function estimateRowSpan(opts: {
	titleLength: number;
	previewLength: number;
	hasSvgHero: boolean;
}): number {
	const titleLines = Math.min(3, Math.max(1, Math.ceil(opts.titleLength / 22)));
	const previewLines = Math.min(4, Math.max(1, Math.ceil(opts.previewLength / 30)));
	const heroPx = opts.hasSvgHero ? 132 : 72;
	const heightPx = 24 /* padding */ + heroPx + 12 + titleLines * 20 + previewLines * 16 + 24 /* meta */;
	return pxToSpan(heightPx);
}

export function pxToSpan(heightPx: number): number {
	return Math.max(6, Math.ceil((heightPx + MASONRY_GAP_PX) / (MASONRY_ROW_PX + MASONRY_GAP_PX)));
}
