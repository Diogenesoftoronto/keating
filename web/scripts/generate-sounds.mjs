#!/usr/bin/env node
// Generate, measure, choose and encode the recorded half of Keating's sound design. The other half is
// synthesized at run time (web/src/keating/sound/recipes.ts); docs/design/sound-identity.md says which is which and why.
//
//   node web/scripts/generate-sounds.mjs                    # make every sound that is missing, then the manifest
//   node web/scripts/generate-sounds.mjs --only bell,page   # a subset (names from ASSETS)
//   node web/scripts/generate-sounds.mjs --force            # new takes for sounds that already ship
//   node web/scripts/generate-sounds.mjs --rebuild          # choose and encode again from the cached takes
//   node web/scripts/generate-sounds.mjs --compare sfx      # the model comparison behind the choice below (or: music)
//   node web/scripts/generate-sounds.mjs --measure a.wav …  # print the measurements of any audio files
//   node web/scripts/generate-sounds.mjs --dry-run          # what would be generated, and its price
//
// Nobody listens during a run, so a take has to earn its place twice. First it is measured, after shaping, the way it
// would be heard: the right number of events, length and spectral balance, a quiet floor, no clipping. Then an audio
// model that is not told what the sound should be says what it hears. A take that fails either is rejected, and a sound
// with too few passing takes fails the run.
//
// Shaping: filtered to the band the whole palette shares, trimmed to its onset, faded, tuned when it is pitched, brought
// to its category's loudness, and encoded as mono MP3, the one format every current browser decodes in decodeAudioData
// (December 2026: Opus is still partial in desktop Safari, AAC in Firefox).
//
// Takes are cached under --work (default: the system temp directory) and never committed. web/public/sounds/*.mp3 and
// manifest.json are; the manifest records each file's prompt, model, seed, licence and measurements. ElevenLabs takes no
// seed, so its files cannot be made again bit for bit: a sound that already ships is left alone unless --force names it.
//
// The fal calls are paid. The key is read from FAL_KEY or `skate get fal_api_key@secrets` at run time and is never
// written; every call is logged to ledger.json in the work directory, and a run that would take that ledger past
// FAL_BUDGET (default $5) stops.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] && !args[index + 1].startsWith("--") ? args[index + 1] : fallback;
};
const WORK = resolve(option("work", process.env.SOUND_WORK ?? join(tmpdir(), "keating-sounds")));
const BUDGET_USD = Number(process.env.FAL_BUDGET ?? 5);
const CONCURRENCY = 6;
const RATE = 48_000;
const MS = RATE / 1000;
/** The band every recorded sound shares, so the palette sounds like one quiet room: small speakers stop near 200 Hz, and air above this is what makes a click shrill. */
const HIGHPASS_HZ = 90, LOWPASS_HZ = 6500;
/** No file may peak above this, so a few cues at once still reach the limiter with room. */
const CEILING_DB = -3;
/** How far a click's peaks may be held down for it to reach its loudness. Beyond this it is a different sound. */
const MOST_LIMITING_DB = 9;

// ── Models ────────────────────────────────────────────────────────────────────────────────────────────────────────────
// `usd` is fal's list price for one call of that length; `raw` describes headerless samples to ffmpeg.
const PCM = ["-f", "s16le", "-ar", "48000", "-ac", "1"];
const elevenLabsEffects = (version) => ({
  input: (prompt, seconds) => ({ text: prompt, duration_seconds: Math.max(0.5, seconds), prompt_influence: 0.6, output_format: "pcm_48000" }),
  usd: (seconds) => 0.002 * Math.max(0.5, seconds),
  raw: PCM,
  licence: `Generated with ElevenLabs Sound Effects ${version} through fal.ai, which lists the model for commercial use.`,
});
const MODELS = {
  sfx: {
    "elevenlabs/sound-effects/v3": elevenLabsEffects("v3"),
    "fal-ai/elevenlabs/sound-effects/v2": elevenLabsEffects("v2"),
    "mirelo-ai/sfx2.1/text-to-audio/mono": {
      input: (prompt, seconds) => ({ prompt, duration: seconds, num_samples: 1, upload_audio_format: "wav" }),
      usd: (seconds) => 0.015 * seconds,
      licence: "Generated with Mirelo SFX 2.1 through fal.ai, which lists the model for commercial use.",
    },
    "sonilo/v1.1/text-to-sound-effects": {
      input: (prompt, seconds) => ({ prompt, duration: Math.max(0.5, seconds), audio_format: "wav" }),
      usd: (seconds) => 0.0018 * Math.max(0.5, seconds),
      licence: "Generated with Sonilo v1.1 through fal.ai, which describes its output as safe for commercial use.",
    },
    "fal-ai/stable-audio-3/small/sfx/text-to-audio": {
      input: (prompt, seconds) => ({ prompt, duration: Math.max(1, seconds), output_format: "wav" }),
      usd: () => 0.0206,
      licence: "Generated with Stable Audio 3 Small SFX through fal.ai, which lists the model for commercial use.",
    },
    "bytedance/seed-audio-1.5/text-to-audio": {
      input: (prompt, seconds) => ({ prompt: `Sound effect only, about ${seconds} seconds, no speech, no music: ${prompt}`, output_format: "wav", sample_rate: 48_000 }),
      usd: () => 0.025, // $0.15 a minute; the model chooses the length, so this assumes ten seconds
      licence: "Generated with Seed Audio 1.5 through fal.ai, which lists the model for commercial use.",
    },
    "cassetteai/sound-effects-generator": {
      input: (prompt, seconds) => ({ prompt, duration: Math.max(1, Math.round(seconds)) }),
      usd: () => 0.01,
      licence: "Generated with CassetteAI Sound Effects through fal.ai, which lists the model for commercial use.",
    },
  },
  music: {
    "elevenlabs/music/v2.5": {
      input: (prompt, seconds) => ({ prompt, music_length_ms: Math.max(3000, Math.round(seconds * 1000)), force_instrumental: true, output_format: "pcm_48000" }),
      usd: () => 0.6, // $0.60 a minute, rounded up to the minute
      raw: ["-f", "s16le", "-ar", "48000", "-ac", "2"],
      licence: "Generated with ElevenLabs Music v2.5 through fal.ai, which lists the model for commercial use.",
    },
    "fal-ai/lyria3": {
      input: (prompt) => ({ prompt }),
      usd: () => 0.04,
      licence: "Generated with Google Lyria 3 through fal.ai, which lists the model for commercial use.",
    },
    "google/lyria-3.5": {
      input: (prompt) => ({ prompt }),
      usd: () => 0.1,
      licence: "Generated with Google Lyria 3.5 through fal.ai, which lists the model for commercial use.",
    },
    "fal-ai/stable-audio-3/medium/text-to-audio": {
      input: (prompt, seconds) => ({ prompt, duration: seconds, output_format: "wav" }),
      usd: () => 0.0376,
      licence: "Generated with Stable Audio 3 Medium through fal.ai; its makers state it was trained on fully licensed data for commercial use.",
    },
    "fal-ai/stable-audio-3/small/music/text-to-audio": {
      input: (prompt, seconds) => ({ prompt, duration: seconds, output_format: "wav" }),
      usd: () => 0.0217,
      licence: "Generated with Stable Audio 3 Small Music through fal.ai, which lists the model for commercial use.",
    },
    "sonilo/v1.1/text-to-music": {
      input: (prompt, seconds) => ({ prompt, duration: Math.max(1, Math.round(seconds)), num_samples: 1 }),
      usd: (seconds) => 0.0025 * Math.max(10, Math.round(seconds)),
      licence: "Generated with Sonilo v1.1 through fal.ai, which describes its output as licensed and safe for commercial use.",
    },
  },
};
const ALL_MODELS = { ...MODELS.sfx, ...MODELS.music };
/**
 * Compared in December 2026 on eight sounds of the palette, three takes each: takes that passed both the measurements and
 * the listener, of 24. ElevenLabs v3 13, ElevenLabs v2 13, Seed Audio 1.5 10, Stable Audio 3 Small SFX 7, Mirelo SFX 2.1 6,
 * Sonilo v1.1 6, CassetteAI 4. The two ElevenLabs versions fail on different sounds, so both make takes: v3 is the better
 * hand on paper, wood and tin, v2 on pencil strokes and on a bell that stays low enough to be kind.
 */
const DEFAULT_MODELS = ["elevenlabs/sound-effects/v3", "fal-ai/elevenlabs/sound-effects/v2"];
/**
 * Compared on three stingers, two takes each: takes that passed both, Stable Audio 3 Small Music 4 of 6, Stable Audio 3
 * Medium 2 of 6, Sonilo v1.1 1 of 6, Lyria 3 and Lyria 3.5 none of 8 (they write half a minute of music whatever they are
 * asked for, so a stinger is an arbitrary cut of it). ElevenLabs Music v2.5 passed 1 of 2 at sixty cents a take, with a single
 * note each time. Medium makes the takes even so: its marimba is mostly heard as wood, and Small's as an electronic chime.
 * No model would write a tune that falls when it was asked to, so `arcade.lose` is arranged from the mallet instead.
 */
const MUSIC_MODELS = ["fal-ai/stable-audio-3/medium/text-to-audio"];
/**
 * The blind listener: an audio model through fal's router, charged by the token. Check a new one on recordings whose
 * content is known before trusting it. Of twelve short system sounds (piano, trumpet, guitar, camera shutter …) this one
 * named most in December 2026, while Gemini 3.8 Flash named none.
 */
const LISTENER = { endpoint: "openrouter/router/audio", model: option("listener", "openai/gpt-6.3-astra"), usd: 0.003 };

// ── Assets ────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Each entry is one sound of the palette; `ship` says how many different takes of it are kept, so a sound that repeats
// never repeats exactly. `seconds` is what a model is asked for and `takes` how many each of `models` makes. The rest are
// the gates: `active` (audible length, ms), `centroid` (where the spectrum balances, Hz), `events` (how many separate
// sounds, for the ones that are struck), `ring` (a note: it must be tonal, and is tuned to the nearest of these pitch
// classes), `pitch` (where its fundamental may lie, Hz), `climbs` (a stinger: it is moved to the house key, has to stay in
// it and to end at home, and climbs over this many notes) and `hears` (what the blind listener has to say). `keep` caps the
// shipped length, `fade` sets the tail, and `attack` cuts whatever comes earlier than that many milliseconds before the
// peak, so a click answers the hand that asked for it.
const CATEGORY_LUFS = { interface: -30, learning: -26, companion: -28, games: -28, music: -22 };
const DRY = "Close microphone, dry studio recording, no reverb, no background noise, no music, no voice.";
/** A major pentatonic, the notes every pitched sound in Keating shares: A B C♯ E F♯. */
const HOUSE = [9, 11, 1, 4, 6], HOME = [9, 1, 4], ONLY_A = [9];
const PAPER = /paper|card|page|flip|rustl|envelope|book|leaf/i;
const PENCIL = /pencil|pen\b|writ|draw|scratch|scrib|chalk|marker|paper/i;
const CLICK = /click|clack|key|switch|button|latch|snap|clip|lock|mechan|relay|lever/i;
const PHRASE = "Played dry and close in a small room. No drums, no bass, no strings, no voice, no reverb.";
/** A tune has to be played on something that could stand in the room. */
const WOOD = /piano|marimba|xylophone|kalimba|wood/i;
// A flight has its own bank and manifest. Generate with --recess --work .keating/sound-work.
// Three different takes for the things that can happen repeatedly in one flight.
const OUT = join(WEB, "public/sounds", flag("recess") ? "recess" : "");
const prop = (prompt, hears, keep, centroid, extra = {}) => ({
  category: "games", ship: 3, takes: 5, seconds: Math.max(0.5, keep / 1000 + 0.1),
  active: [Math.min(100, keep / 4), keep], centroid, keep, fade: Math.min(80, keep / 4),
  hears, prompt: `${prompt} ${DRY}`, ...extra,
});
const ASSETS = flag("recess") ? {
  launch: prop("A spring-loaded toy launcher releases with one heavy mechanical clunk and a fast low rush of compressed air.", /clunk|thud|mechan|spring|air|whoosh|puff|release|snap|switch|clack/i, 650, [260, 3200], { ship: 1 }),
  thrust: prop("A short low soft puff of air from a small leather bellows, a warm smooth rushing whoosh.", /air|whoosh|puff|rush|wind|swoosh|swish|spray|blow/i, 340, [240, 3000]),
  nib: prop("One small spring-loaded brass button clicked once, very soft and close, one tiny muted dry tick.", CLICK, 85, [850, 3800], { attack: 6, events: [1, 2] }),
  tap: prop("One short hollow knock on a solid wooden toy with a wood mallet. A single warm low tap.", /wood|mallet|knock|thud|tap|thump|drum|block|clunk/i, 130, [170, 1600], { attack: 8, events: [1, 2] }),
  scatter: prop("A small handful of wooden toy blocks tumbling together onto a desk, a quick chunky clattering impact.", /block|wood|drop|clatter|rattl|tumb|knock|clack|fall|scatter/i, 340, [350, 3100], { attack: 45 }),
  ink: prop("One single large water droplet falling into a cup of water. A short wet plop, with a tiny splash and a very distinct watery tail.", /paint|wet|liquid|water|plop|drip|spla|drop|bubble|squelch/i, 190, [260, 3200], { attack: 20, lowpass: 2300 }),
  gate: prop("One sturdy old brass sliding bolt latch opening in two quick mechanical clicks with a little metal slide.", /bolt|latch|slide|metal|lock|mechan|click|clack/i, 360, [600, 3600], { lowpass: 1700 }),
  eureka: prop("One big soft deep bass drum struck with a felt beater, low rich round booming impact decaying away.", /^(?!.*buzz).*(drum|thud|boom|thump|kick|impact)/i, 580, [85, 1000], { attack: 15, takes: 9 }),
  wall: prop("A thick heavy hardback book slammed shut on a solid wood desk. One weighty muffled impact.", /book|paper|door|slam|thud|thump|knock|wood|impact/i, 320, [160, 1800], { attack: 20 }),
  compass: prop("A pencil jotting down one short word on paper: a few quick, light scratches.", PENCIL, 560, [1100, 4300], { seconds: 0.7, takes: 14, models: ["fal-ai/elevenlabs/sound-effects/v2"] }),
  cell: prop("Two large soft water bubbles rising through thick liquid with a quick double gurgling bloop.", /water|bubble|gurg|liquid|bloop|plop|drip|drop/i, 400, [180, 2400]),
  metronome: prop("A hardwood stick tapping a hollow wooden block once. One clean hollow wooden tick with a short woody decay.", /wood|tick|clock|tap|metronome|knock/i, 145, [390, 2500], { attack: 10, takes: 9, models: ["elevenlabs/sound-effects/v3"] }),
  carbon: prop("One sheet of paper being rapidly pulled through a mechanical typewriter roller with a brief ratcheting chatter.", /paper|typewriter|ratchet|mechan|roller|printer|gear|crank|machine|rattl|motor|wind/i, 465, [520, 3750], { lowpass: 2150 }),
  projector: prop("An old film projector starting with a short fast steady flutter of mechanical clicks from its spinning reel.", /projector|mechan|film|rattl|click|camera|machine|gear|whir/i, 465, [520, 3500], { lowpass: 1750 }),
  clip: prop("A big sprung metal binder clip snapping shut once, a quick sharp mechanical snap with a little metallic tail.", CLICK, 175, [750, 4000], { attack: 10 }),
  pinwheel: prop("A little wooden propeller swings rapidly through the air. One short fast airy whoosh, a low gust of wind.", /flutter|flap|wind|air|fan|whoosh|swoosh|swish|propeller|gust/i, 380, [220, 3500], { takes: 12, models: ["fal-ai/elevenlabs/sound-effects/v2"] }),
  magnet: prop("Several small heavy brass coins dropping together on a metal tray. A brief metallic clinking rattle.", /metal|washer|coin|steel|chain|clink|jingle|rattl/i, 375, [850, 4200], { lowpass: 2350 }),
} : {
  // The desk: what the learner's own hands do.
  card: {
    category: "interface", ship: 3, takes: 8, seconds: 0.6, active: [50, 420], centroid: [1200, 5500], hears: PAPER,
    prompt: `One stiff paper index card flipped over by hand: a single quick flick and a light papery snap. ${DRY}`,
  },
  page: {
    category: "interface", ship: 2, takes: 8, seconds: 1.0, active: [220, 950], centroid: [1000, 5500], hears: PAPER,
    prompt: `One page of a hardback book turned by hand: a single soft, slow paper rustle. ${DRY}`,
  },
  key: {
    category: "interface", ship: 3, takes: 8, seconds: 0.5, active: [40, 220], centroid: [900, 4000], events: [1, 2], attack: 10, hears: CLICK,
    prompt: `One key pressed once on an old mechanical typewriter: a single short muted clack of metal type on paper. ${DRY}`,
  },
  jot: {
    category: "interface", ship: 2, takes: 8, seconds: 0.7, active: [200, 720], centroid: [1200, 5500], fade: 90, hears: PENCIL,
    prompt: `A pencil jotting down one short word on paper: a few quick, light scratches. ${DRY}`,
  },
  tick: {
    category: "learning", ship: 3, takes: 8, seconds: 0.5, active: [80, 480], centroid: [1200, 5500], events: [1, 3], hears: PENCIL,
    prompt: `A pencil drawing one quick check mark on paper: a very short stroke and a longer one, light and fast. ${DRY}`,
  },
  knock: {
    category: "learning", ship: 2, takes: 8, seconds: 0.5, active: [20, 260], centroid: [120, 1500], events: [1, 1], attack: 8, hears: /knock|thud|thump|tap|wood|door|desk/i,
    prompt: `One soft, low knock of a knuckle on a solid wooden desk: warm, muffled, a single hit. ${DRY}`,
  },
  stamp: {
    category: "learning", ship: 2, takes: 8, seconds: 0.5, active: [30, 340], centroid: [150, 1200], events: [1, 2], attack: 12, hears: /stamp|thud|thump|knock|slam|punch|book|wood|paper/i,
    prompt: `A wooden rubber stamp pressed once onto paper on a desk: one soft, solid thump. ${DRY}`,
  },
  bell: {
    category: "learning", ship: 1, takes: 8, seconds: 2.0, active: [400, 1600], centroid: [500, 3200], events: [1, 1], ring: HOME, pitch: [600, 2400], attack: 8, keep: 1500, fade: 600, hears: /bell|gong|bowl/i,
    prompt: `A small brass desk bell struck once with a soft felt mallet: one warm, mellow, low ding that rings and slowly fades away. ${DRY}`,
  },
  // The instrument behind every tuned cue: one note, played at other pitches by the player.
  mallet: {
    category: "learning", ship: 1, takes: 12, seconds: 1.5, active: [200, 1300], centroid: [400, 1600], events: [1, 1], ring: ONLY_A, pitch: [400, 480], attack: 8, keep: 1200, fade: 400, hears: /marimba|xylophone|kalimba|mallet|vibraphone|glocken|piano|thumb|music box|wood/i,
    prompt: "One single note, A4, played once on a rosewood marimba with a medium rubber mallet: a short woody knock of the mallet, then a warm round tone that dies away quickly. Close microphone, dry studio recording, no reverb, no background noise, no voice.",
  },
  // The robot's hardware: it is rigid, so it clicks, latches and lands; it never bends or bounces.
  setdown: {
    category: "companion", ship: 2, takes: 8, seconds: 0.5, active: [20, 320], centroid: [250, 4000], events: [1, 2], attack: 8, hears: /tap|knock|set|plac|put|drop|toy|plastic|metal|wood|object|table|desk|click|thud/i,
    prompt: `A small solid toy robot of tin and plastic set down once on a wooden desk: one short firm tap with a tiny metal rattle. ${DRY}`,
  },
  attach: {
    category: "companion", ship: 2, takes: 8, seconds: 0.5, active: [20, 300], centroid: [500, 5000], events: [1, 2], attack: 30, hears: CLICK,
    prompt: `A small metal and plastic part pushed firmly into its socket until it locks: one crisp mechanical click. ${DRY}`,
  },
  detach: {
    category: "companion", ship: 1, takes: 8, seconds: 0.5, active: [20, 300], centroid: [500, 5000], events: [1, 2], attack: 30, hears: CLICK,
    prompt: `A small plastic and metal clip released by hand: one light unlatching click. ${DRY}`,
  },
  crate: {
    category: "companion", ship: 2, takes: 8, seconds: 1.2, active: [200, 1200], centroid: [250, 4000], hears: /wood|crate|box|creak|latch|door|drawer|hinge|chest|lid|cabinet/i,
    prompt: `The lid of a small wooden crate opened by hand: a metal latch flips, then the wooden lid knocks open. ${DRY}`,
  },
  lock: {
    category: "companion", ship: 1, takes: 8, seconds: 0.8, active: [60, 650], centroid: [600, 5200], hears: /lock|latch|key|click|metal|bolt|mechan/i,
    prompt: `A small brass padlock springing open: a short key turn and one soft metal click. ${DRY}`,
  },
  brush: {
    category: "companion", ship: 2, takes: 10, seconds: 0.7, active: [200, 720], centroid: [900, 5000], events: [1, 3], fade: 90, hears: /brush|paint|broom|sweep|swip|strok/i,
    prompt: `A wide paint brush loaded with paint, dragged once across a wooden board: one slow, soft bristly stroke. ${DRY}`,
  },
  // Games: chalk and a stopwatch.
  // Three toy machines. The player layers these dry close-ups with the desk and the pitched voice.
  brass: {
    category: "games", ship: 3, takes: 6, seconds: 0.5, active: [30, 340], centroid: [550, 4800], events: [1, 3], attack: 12, hears: /metal|click|switch|clack|lock|snap|clink|latch|button|key|plug/i,
    prompt: `A wire jack pushed into a brass socket once, a firm short metal click and a delicate clink. ${DRY}`,
  },
  spark: {
    category: "games", ship: 3, takes: 13, seconds: 0.75, active: [35, 440], centroid: [600, 5400], keep: 360, fade: 70, hears: /electric|static|spark|zap|crack|buzz|sizz|pop|short circuit/i,
    prompt: `A faulty electrical cable short circuits: one little low voltage electrical buzz with irregular static crackles, then silence. ${DRY}`,
  },
  glass: {
    category: "games", ship: 1, takes: 7, seconds: 1.2, active: [180, 1190], centroid: [500, 3500], events: [1, 2], ring: HOME, pitch: [430, 1900], attack: 14, fade: 300, hears: /glass|chime|bell|ring|ding|clink/i,
    prompt: `A single soft tap on a thick crystal glass, one round warm low resonant ding fading smoothly. ${DRY}`,
  },
  roller: {
    category: "games", ship: 3, takes: 7, seconds: 0.75, active: [125, 740], centroid: [250, 4300], keep: 570, fade: 90, hears: /paper|roll|gear|mechan|printer|typewriter|lever|ratchet|clack|crank|machine|drawer|slid/i,
    prompt: `One turn of a heavy mechanical typewriter paper feed roller. A short rolling ratchet sound ending in a satisfying low clunk. ${DRY}`,
  },
  rip: {
    category: "games", ship: 3, takes: 12, seconds: 0.7, active: [120, 690], centroid: [800, 5200], keep: 520, fade: 60, hears: /rip|tear|paper|card|tape|peel/i,
    prompt: `A single fast crisp rip, a sheet of thick paper torn neatly along a perforation. ${DRY}`,
  },
  flutter: {
    category: "games", ship: 3, takes: 8, seconds: 1.1, active: [140, 735], centroid: [600, 5100], keep: 600, fade: 100, hears: /flap|flutter|wing|paper|card|page|book|rustl|flip/i,
    prompt: `Soft paper rustling. A paperback book riffled once by hand, several thin pages rapidly flipping over each other. ${DRY}`,
  },
  puff: {
    category: "games", ship: 3, takes: 10, seconds: 0.6, active: [110, 600], centroid: [300, 4900], keep: 460, fade: 120, hears: /air|puff|hiss|spray|swoosh|whoosh|steam|blow|sweep|brush|wind/i,
    prompt: `One small squeeze of a rubber air bulb: a short soft puff of air with a rounded whoosh. ${DRY}`,
  },
  tape: {
    category: "games", ship: 1, takes: 10, seconds: 1.1, active: [90, 590], centroid: [700, 5300], keep: 490, fade: 60, hears: /tape|peel|adhesive/i,
    prompt: `Sticky masking tape peeling slowly off a cardboard box with a sticky irregular crackle, adhesive stretching and tearing. ${DRY}`,
  },
  match: {
    category: "games", ship: 3, takes: 18, seconds: 0.7, active: [150, 700], centroid: [650, 5200], keep: 640, fade: 100, hears: /match|light|strik|flame|scratch|scrap|ignite|flint|fire/i,
    prompt: `One wooden match struck on a matchbox, a scratch then a little burst of flame. ${DRY}`,
  },
  chalk: {
    category: "games", ship: 3, takes: 8, seconds: 0.5, active: [10, 170], centroid: [600, 5000], events: [1, 1], attack: 8, hears: /chalk|tap|click|pencil|pen\b|knock|board|wood|tick/i,
    prompt: `A piece of chalk tapped once on a slate blackboard: one short, dry, light click. ${DRY}`,
  },
  clock: {
    category: "games", ship: 2, takes: 8, seconds: 0.5, active: [8, 170], centroid: [600, 5000], events: [1, 1], attack: 8, hears: /clock|tick|watch|metronome|click|tap|mechan|wood/i,
    prompt: `One single tick of an old wooden mechanical metronome: small, dry and soft. ${DRY}`,
  },
  // Stingers, for the few moments that end something. One to five seconds, in the house key.
  win: {
    category: "music", ship: 1, takes: 8, seconds: 3, active: [900, 3000], centroid: [250, 2600], climbs: [3, 9], keep: 3000, fade: 600, models: MUSIC_MODELS, hears: WOOD,
    prompt: `Solo marimba, A major pentatonic, 120 BPM. A bright little melody of five notes that climbs and resolves on one broad, ringing A major chord. The "well done" tune of a quiet study game. ${PHRASE}`,
  },
  finale: {
    category: "music", ship: 1, takes: 8, seconds: 5, active: [1800, 5000], centroid: [250, 2600], climbs: [4, 14], keep: 5000, fade: 1000, models: MUSIC_MODELS, hears: WOOD,
    prompt: `Soft felt piano and marimba, A major pentatonic, 120 BPM. A calm melody of eight notes that climbs and resolves on one broad, ringing A major chord. The closing tune for finishing a course of study: proud but modest. ${PHRASE}`,
  },
};
const COMPARED = { sfx: ["card", "tick", "key", "knock", "bell", "mallet", "setdown", "crate"], music: ["win", "finale"] };

// ── Audio in, audio out ───────────────────────────────────────────────────────────────────────────────────────────────
const floats = (out) => new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));

function decode(path, inputFormat = []) {
  return floats(execFileSync("ffmpeg", ["-v", "error", ...inputFormat, "-i", path, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 1 << 28 }));
}

function writeWav(path, samples) {
  const data = Buffer.alloc(samples.length * 3);
  for (let i = 0; i < samples.length; i += 1) data.writeIntLE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 8_388_607), i * 3, 3);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + data.length, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24); header.writeUInt32LE(RATE * 3, 28); header.writeUInt16LE(3, 32); header.writeUInt16LE(24, 34);
  header.write("data", 36); header.writeUInt32LE(data.length, 40);
  writeFileSync(path, Buffer.concat([header, data]));
}

/** Mono 44.1 kHz MP3 at a constant 96 kbit/s, with the header browsers read to skip the encoder's delay, and no tags. */
function encodeMp3(wav, mp3) {
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", wav, "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "96k", "-map_metadata", "-1", "-id3v2_version", "0", "-write_id3v1", "0", "-bitexact", mp3]);
}

// ── Measurement ───────────────────────────────────────────────────────────────────────────────────────────────────────
const db = (value) => (value > 0 ? 20 * Math.log10(value) : -Infinity);
const round = (value, places = 1) => (Number.isFinite(value) ? Number(value.toFixed(places)) : null);

function biquad(input, [b0, b1, b2, a1, a2]) {
  const out = new Float64Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < input.length; i += 1) {
    const x = input[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y; out[i] = y;
  }
  return out;
}
// ITU-R BS.1770 K-weighting at 48 kHz: a high shelf, then a high-pass.
const K_SHELF = [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585];
const K_HIGHPASS = [1, -2, 1, -1.99004745483398, 0.99007225036621];

/** A second-order Butterworth filter; `side` is 1 for a high-pass and -1 for a low-pass. */
function butterworth(frequency, side) {
  const w = (2 * Math.PI * frequency) / RATE, alpha = Math.sin(w) * Math.SQRT1_2, cos = Math.cos(w), a0 = 1 + alpha, b = (1 + side * cos) / 2 / a0;
  return [b, -2 * side * b, b, (-2 * cos) / a0, (1 - alpha) / a0];
}

/**
 * Loudness of a short sound: the loudest 400 ms of K-weighted signal, in LUFS (the "momentary" measure of EBU R 128).
 * A sound shorter than the window is measured against the whole window, so a 30 ms click reads as quiet as it is heard.
 * Integrated loudness needs seconds of programme and gates away most of a one-shot, which is why it is recorded in the
 * manifest but is not what the files are levelled by.
 */
function momentaryLufs(samples) {
  const weighted = biquad(biquad(samples, K_SHELF), K_HIGHPASS), window = Math.round(0.4 * RATE);
  let sum = 0, best = 0;
  for (let i = 0; i < weighted.length; i += 1) {
    sum += weighted[i] * weighted[i];
    if (i >= window) sum -= weighted[i - window] * weighted[i - window];
    if (sum > best) best = sum;
  }
  return best > 0 ? -0.691 + 10 * Math.log10(best / window) : -Infinity;
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const step = (-2 * Math.PI) / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < size / 2; k += 1) {
        const cos = Math.cos(step * k), sin = Math.sin(step * k), a = start + k, b = a + size / 2;
        const tr = re[b] * cos - im[b] * sin, ti = re[b] * sin + im[b] * cos;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}

/** The power spectrum of one Hann window. */
function frame(samples, start, size) {
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let i = 0; i < size; i += 1) re[i] = (samples[start + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  fft(re, im);
  return re.subarray(0, size / 2).map((value, i) => value * value + im[i] * im[i]);
}

/** Average power spectrum (75% overlap). */
function spectrum(samples, size = 4096) {
  const power = new Float64Array(size / 2);
  let frames = 0;
  for (let start = 0; start === 0 || start + size <= samples.length; start += size / 4) {
    frame(samples, start, size).forEach((value, i) => { power[i] += value; });
    frames += 1;
  }
  for (let i = 0; i < power.length; i += 1) power[i] /= frames;
  return { power, hz: RATE / size };
}

/** Peak level of each millisecond, in dBFS. */
function envelope(samples) {
  const out = new Float64Array(Math.ceil(samples.length / MS));
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.abs(samples[i]), at = Math.floor(i / MS);
    if (value > out[at]) out[at] = value;
  }
  return out.map(db);
}

/** Where the sound starts and stops: the first millisecond within 40 dB of the peak, and the last within `tail` dB of it. */
function extent(env, tail = 50) {
  const peakDb = env.reduce((max, value) => Math.max(max, value), -Infinity);
  let first = -1, last = -1;
  for (let i = 0; i < env.length; i += 1) {
    if (first < 0 && env[i] > peakDb - 40 && env[i] > -70) first = i;
    if (env[i] > peakDb - tail && env[i] > -70) last = i;
  }
  return { peakDb, first: Math.max(0, first), last: Math.max(0, last) };
}

/** The strongest partial between two frequencies, interpolated between bins. */
function strongest({ power, hz }, from, to) {
  let at = Math.max(1, Math.ceil(from / hz));
  for (let i = at; i < Math.min(power.length - 1, to / hz); i += 1) if (power[i] > power[at]) at = i;
  const a = power[at - 1], b = power[at], c = power[at + 1] ?? 0, curve = a - 2 * b + c;
  return { hz: (at + (curve ? (0.5 * (a - c)) / curve : 0)) * hz, power: b };
}

/** How much of the sound sits on each pitch class (0 is C), read from its spectral peaks where notes are unambiguous. */
function chroma(samples) {
  const { power, hz } = spectrum(samples, 16_384), out = new Float64Array(12);
  for (let i = Math.ceil(105 / hz); i * hz < 2200; i += 1) {
    if (power[i] > power[i - 1] && power[i] >= power[i + 1]) out[((Math.round(69 + 12 * Math.log2((i * hz) / 440)) % 12) + 12) % 12] += power[i];
  }
  const total = out.reduce((sum, value) => sum + value, 0) || 1;
  return out.map((value) => value / total);
}

/** How well a phrase fits the house key when moved by some semitones: its share of house notes, and of home-chord notes in its last third. */
function fit(samples, semitones = 0) {
  const { first, last } = extent(envelope(samples)), end = samples.subarray(Math.round(first + (last - first) * 0.66) * MS, (last + 1) * MS);
  const share = (profile, notes) => notes.reduce((sum, note) => sum + profile[(((note - semitones) % 12) + 12) % 12], 0);
  return { house: share(chroma(samples), HOUSE), home: share(chroma(end), HOME) };
}

/**
 * The tune of a phrase: its notes in order, as semitones from A4. A note starts where the spectrum jumps, and its pitch is
 * the strongest partial that was not sounding just before.
 */
function melody(samples) {
  const short = 2048, hop = 10 * MS, long = 8192, hz = RATE / long, jumps = [], notes = [];
  let before = new Float64Array(short / 2);
  for (let at = -short; at + short / 2 < samples.length; at += hop) {
    const now = frame(samples, at, short).map(Math.sqrt);
    let jump = 0;
    for (let i = Math.ceil((150 * short) / RATE); i < (3500 * short) / RATE; i += 1) jump += Math.max(0, now[i] - before[i]);
    jumps.push({ at: at + short * 0.75, jump });
    before = now;
  }
  const most = Math.max(...jumps.map(({ jump }) => jump));
  for (let i = 1; i < jumps.length - 1; i += 1) {
    const { at, jump } = jumps[i], last = notes.at(-1);
    if (jump < most * 0.15 || jump < jumps[i - 1].jump || jump <= jumps[i + 1].jump) continue;
    if (last && at - last.at < 90 * MS) { if (jump > last.jump) notes.pop(); else continue; }
    const now = frame(samples, at, long).map(Math.sqrt), prior = frame(samples, at - long, long).map(Math.sqrt);
    const { hz: pitch } = strongest({ power: now.map((value, bin) => Math.max(0, value - prior[bin])), hz }, 170, 2200);
    notes.push({ at, jump, note: Math.round(12 * Math.log2(pitch / 440)) });
  }
  return notes.map(({ note }) => note);
}
const NOTE_NAMES = ["A", "A♯", "B", "C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯"];
const noteName = (note) => `${NOTE_NAMES[((note % 12) + 12) % 12]}${4 + Math.floor((note + 9) / 12)}`;

function measure(samples) {
  const env = envelope(samples), { peakDb, first, last } = extent(env);
  let clipped = 0, squares = 0;
  for (const value of samples) { if (Math.abs(value) >= 0.999) clipped += 1; squares += value * value; }
  // Separate events: peaks of a 10 ms envelope within 18 dB of the loudest, 60 ms apart with a 10 dB dip between.
  const smooth = env.map((_, i) => env.subarray(Math.max(0, i - 5), i + 5).reduce((max, value) => Math.max(max, value), -Infinity));
  let events = 0, valley = Infinity, lastPeak = -Infinity, lastAt = -1;
  for (let i = 1; i < smooth.length - 1; i += 1) {
    valley = Math.min(valley, smooth[i]);
    if (smooth[i] <= peakDb - 18 || smooth[i] < smooth[i - 1] || smooth[i] <= smooth[i + 1]) continue;
    if (lastAt < 0 || (i - lastAt >= 60 && Math.min(smooth[i], lastPeak) - valley >= 10)) { events += 1; lastPeak = smooth[i]; lastAt = i; valley = Infinity; }
    else if (smooth[i] > lastPeak) { lastPeak = smooth[i]; lastAt = i; }
  }
  const finite = (values) => [...values].filter(Number.isFinite).sort((a, b) => a - b);
  const sounding = finite(env.subarray(first, last + 1)), whole = finite(env);
  const { power, hz } = spectrum(samples.subarray(first * MS, (last + 1) * MS));
  let total = 0, weighted = 0, logSum = 0, arithmetic = 0, bins = 0;
  const bands = { low: 0, lowMid: 0, mid: 0, high: 0, air: 0 };
  for (let i = 1; i < power.length; i += 1) {
    const f = i * hz;
    total += power[i]; weighted += power[i] * f;
    bands[f < 250 ? "low" : f < 1000 ? "lowMid" : f < 4000 ? "mid" : f < 10_000 ? "high" : "air"] += power[i];
    if (f >= 100 && f <= 12_000) { logSum += Math.log(power[i] + 1e-30); arithmetic += power[i]; bins += 1; }
  }
  return {
    ms: Math.round(samples.length / MS),
    peakDb: round(peakDb),
    rmsDb: round(db(Math.sqrt(squares / Math.max(1, samples.length)))),
    lufs: round(momentaryLufs(samples)),
    leadMs: first,
    tailMs: Math.max(0, env.length - 1 - last),
    activeMs: last - first + 1,
    attackMs: Math.max(0, env.indexOf(peakDb) - first),
    events,
    clipped,
    // The quietest tenth of the take against its peak: ambience, hiss or a held room tone raise it.
    floorDb: round((whole[Math.floor(whole.length * 0.1)] ?? -Infinity) - peakDb),
    // The median level while it sounds against the peak: near 0 for a steady texture, far below for a strike.
    bodyDb: round((sounding[Math.floor(sounding.length / 2)] ?? -Infinity) - peakDb),
    centroidHz: Math.round(total ? weighted / total : 0),
    peakHz: Math.round(strongest({ power, hz }, 150, 8000).hz),
    // 0 is a pure tone, 1 is white noise.
    flatness: round(bins && arithmetic ? Math.exp(logSum / bins) / (arithmetic / bins) : 0, 3),
    balance: Object.fromEntries(Object.entries(bands).map(([name, value]) => [name, round(total ? (100 * value) / total : 0, 0)])),
  };
}

/** EBU R 128 integrated loudness and true peak as ffmpeg reports them, recorded beside our own measure. */
function ebur128(path) {
  const result = spawnSync("ffmpeg", ["-v", "info", "-nostats", "-i", path, "-af", "ebur128=peak=true", "-f", "null", "-"], { encoding: "utf8", maxBuffer: 1 << 26 });
  const summary = result.stderr.slice(result.stderr.lastIndexOf("Summary:"));
  const number = (label) => {
    const match = summary.match(new RegExp(`\\b${label}:\\s+(-?[\\d.]+)`));
    return match && Number(match[1]) > -69 ? Number(match[1]) : null;
  };
  return { integratedLufs: number("I"), truePeakDb: number("Peak") };
}

const line = (name, m) => `${name.padEnd(34)} ${String(m.ms).padStart(5)}ms act ${String(m.activeMs).padStart(4)} lead ${String(m.leadMs).padStart(4)} atk ${String(m.attackMs).padStart(3)} ev ${m.events} pk ${String(m.peakDb).padStart(6)} lufs ${String(m.lufs).padStart(6)} floor ${String(m.floorDb).padStart(6)} body ${String(m.bodyDb).padStart(6)} cen ${String(m.centroidHz).padStart(5)} f0 ${String(m.peakHz).padStart(5)} flat ${String(m.flatness).padStart(5)} bal ${Object.values(m.balance).join("/")}${m.clipped ? ` CLIP ${m.clipped}` : ""}`;

// ── Shaping ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Semitones from a frequency to the nearest of these pitch classes. */
function toNearest(hz, pitchClasses) {
  const midi = 69 + 12 * Math.log2(hz / 440);
  let best = Infinity;
  for (let note = Math.floor(midi) - 7; note <= Math.ceil(midi) + 7; note += 1) {
    if (pitchClasses.includes(((note % 12) + 12) % 12) && Math.abs(note - midi) < Math.abs(best)) best = note - midi;
  }
  return best;
}

function resample(samples, semitones) {
  const from = join(WORK, `tune-${process.pid}.wav`);
  writeWav(from, samples);
  const out = floats(execFileSync("ffmpeg", ["-v", "error", "-i", from, "-af", `asetrate=${Math.round(RATE * 2 ** (semitones / 12))},aresample=${RATE}`, "-ac", "1", "-f", "f32le", "-"], { maxBuffer: 1 << 28 }));
  rmSync(from);
  return out;
}

/**
 * Holds down only the peaks that stand above the ceiling: the gain each one needs is held for 1.5 ms either side and
 * eased in and out, so a click can reach its loudness without clipping. Returns the most it took off, in dB.
 */
function limit(samples, ceilingDb) {
  const ceiling = 10 ** (ceilingDb / 20), reach = Math.round(1.5 * MS), width = 2 * reach + 1;
  const needed = Float64Array.from(samples, (value) => Math.min(1, ceiling / Math.max(1e-9, Math.abs(value))));
  const held = needed.map((_, i) => { let least = 1; for (let j = Math.max(0, i - reach); j <= Math.min(needed.length - 1, i + reach); j += 1) least = Math.min(least, needed[j]); return least; });
  let sum = width, most = 1;
  for (let i = -reach; i < samples.length; i += 1) {
    sum += (held[i + reach] ?? 1) - (held[i - reach - 1] ?? 1);
    if (i < 0) continue;
    samples[i] *= sum / width;
    most = Math.min(most, sum / width);
  }
  return -db(most);
}

/** Filter, tune, trim to the onset, cap the length, fade both ends and set the level. Returns the samples and what was done. */
function shape(samples, asset) {
  let work = Float32Array.from(biquad(biquad(samples, butterworth(HIGHPASS_HZ, 1)), butterworth(asset.lowpass ?? LOWPASS_HZ, -1)));
  let tunedBy = 0;
  if (asset.ring) tunedBy = toNearest(measure(work).peakHz, asset.ring);
  // Moving a phrase further than this would change its instruments too.
  if (asset.climbs) tunedBy = [0, 1, -1, 2, -2, 3, -3].map((by) => ({ by, fit: fit(work, by) })).reduce((best, next) => (next.fit.house + next.fit.home > best.fit.house + best.fit.home + 0.05 ? next : best)).by;
  if (Math.abs(tunedBy) > 0.03) work = resample(work, tunedBy);
  const env = envelope(work), { peakDb, first, last } = extent(env, asset.ring || asset.climbs ? 50 : 36);
  const start = Math.max(0, first - 2, asset.attack == null ? 0 : env.indexOf(peakDb) - asset.attack), end = Math.min(last + 12, start + (asset.keep ?? 1500), Math.ceil(work.length / MS));
  work = work.slice(start * MS, end * MS);
  const fadeIn = Math.min(work.length, 2 * MS), fadeOut = Math.min(work.length, (asset.fade ?? 40) * MS);
  for (let i = 0; i < fadeIn; i += 1) work[i] *= i / fadeIn;
  for (let i = 0; i < fadeOut; i += 1) work[work.length - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeOut);
  // Limiting costs a little loudness, so set the level twice.
  let limitedDb = 0;
  for (let pass = 0; pass < 2; pass += 1) {
    const gain = 10 ** ((CATEGORY_LUFS[asset.category] - momentaryLufs(work)) / 20);
    for (let i = 0; i < work.length; i += 1) work[i] *= gain;
    limitedDb += limit(work, CEILING_DB);
  }
  return { samples: work, tunedBy: round(tunedBy, 2), limitedDb: round(limitedDb), fit: asset.climbs ? { ...fit(work), notes: melody(work) } : null };
}

// ── Choosing a take ───────────────────────────────────────────────────────────────────────────────────────────────────
/** Why a take cannot ship, or an empty list. Measured after shaping, as it would be heard. */
function faults(m, asset, shaped) {
  const out = [];
  const outside = (value, [min, max], what, unit) => { if (value < min || value > max) out.push(`${what} ${value}${unit}, wanted ${min} to ${max}`); };
  if (m.clipped) out.push(`clips (${m.clipped} samples)`);
  outside(m.activeMs, asset.active, "sounds for", " ms");
  outside(m.centroidHz, asset.centroid, "centroid", " Hz");
  if (asset.events) outside(m.events, asset.events, "events", "");
  if (asset.pitch) outside(m.peakHz, asset.pitch, "pitch", " Hz");
  if (asset.ring && m.flatness > 0.05) out.push(`not tonal (flatness ${m.flatness})`);
  if (shaped.limitedDb > MOST_LIMITING_DB) out.push(`too peaky (${shaped.limitedDb} dB of limiting to reach its level)`);
  if (shaped.fit) {
    const { house, home, notes } = shaped.fit, tune = notes.map(noteName).join(" ");
    if (house < 0.85) out.push(`out of key (${Math.round(house * 100)}% house notes)`);
    if (home < 0.75) out.push(`does not end at home (${Math.round(home * 100)}% home chord)`);
    if (!notes.every((note) => HOUSE.includes((((note + 9) % 12) + 12) % 12))) out.push(`leaves the house notes (${tune})`);
    outside(notes.length, asset.climbs, "notes", ` (${tune})`);
    // A tune climbs when its highest note comes late and lies a third or more above the first.
    const highest = Math.max(...notes);
    if (notes.lastIndexOf(highest) < (notes.length - 1) / 2 || highest - notes[0] < 4) out.push(`does not climb (${tune})`);
  }
  return out;
}

/** What the blind listener's answer adds to the faults. */
function misheard(heard, asset) {
  const out = [];
  if (!asset.hears.test(heard.heard)) out.push(`heard as “${heard.heard}”`);
  if (heard.voice) out.push("has a voice in it");
  if (heard.hiss) out.push("has hiss or hum behind it");
  if (heard.broken) out.push("sounds broken");
  if (heard.harsh > 5) out.push(`harsh (${heard.harsh}/10)`);
  return out;
}

/** Lower is better: distance from the middle of the wanted length and balance, the raw take's noise floor, and how harsh it was heard to be. */
function score(m, raw, asset, heard) {
  const off = (value, [min, max]) => Math.abs(Math.log(value) - (Math.log(min) + Math.log(max)) / 2) / ((Math.log(max) - Math.log(min)) / 2);
  return off(m.activeMs, asset.active) + off(m.centroidHz, asset.centroid) + Math.max(0, raw.floorDb + 60) / 10 + (asset.ring ? m.flatness * 20 : 0) + (heard ? heard.harsh / 4 : 0);
}

// ── fal ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
let cachedKey;
/** skate keeps one lock on its database, so a second reader fails for a moment: wait and ask again. */
function key() {
  if (cachedKey) return cachedKey;
  if (process.env.FAL_KEY) return (cachedKey = process.env.FAL_KEY);
  for (let attempt = 0; ; attempt += 1) {
    const result = spawnSync("skate", ["get", "fal_api_key@secrets"], { encoding: "utf8" });
    if (result.status === 0 && result.stdout.trim()) return (cachedKey = result.stdout.trim());
    if (attempt === 9 || !/lock/i.test(`${result.stderr}${result.stdout}`)) throw new Error("Could not read the fal key: set FAL_KEY or store fal_api_key@secrets in skate.");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500 + attempt * 300);
  }
}

async function json(url, init = {}) {
  const response = await fetch(url, { ...init, headers: { Authorization: `Key ${key()}`, "Content-Type": "application/json", ...init.headers }, signal: AbortSignal.timeout(120_000) });
  const body = await response.text();
  if (!response.ok) throw new Error(`${response.status} from fal: ${body.slice(0, 400)}`);
  return JSON.parse(body);
}

async function run(endpoint, input) {
  const queued = await json(`https://queue.fal.run/${endpoint}`, { method: "POST", body: JSON.stringify(input) });
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const status = await json(queued.status_url);
    if (status.status === "COMPLETED") return { ...(await json(queued.response_url)), requestId: queued.request_id };
    if (status.status !== "IN_QUEUE" && status.status !== "IN_PROGRESS") throw new Error(`fal request ended as ${status.status}`);
    await new Promise((resume) => setTimeout(resume, 1500));
  }
  throw new Error(`fal did not finish ${endpoint} within five minutes (request ${queued.request_id}).`);
}

const ledgerPath = join(WORK, "ledger.json");
const readLedger = () => (existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : []);
let spent = 0;
function charge(entry) {
  writeFileSync(ledgerPath, `${JSON.stringify([...readLedger(), { ...entry, at: new Date().toISOString() }], null, 2)}\n`);
}
function reserve(usd) {
  if (spent + usd > BUDGET_USD) throw new Error(`FAL_BUDGET of $${BUDGET_USD} would be passed after $${spent.toFixed(2)}. Raise it to continue.`);
  spent += usd;
}

const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
const takeStem = (model, prompt, seconds, index) => join(WORK, "takes", digest(model, prompt, seconds, index));
const cached = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);
const store = (path, value) => { writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`); return value; };

/** One take of one prompt: cached on disk by model, prompt, length and take number. Returns its record, or null when it may not be made now. */
async function take(model, prompt, seconds, index, label) {
  const spec = ALL_MODELS[model];
  if (!spec) throw new Error(`No input mapping for ${model}. Known: ${Object.keys(ALL_MODELS).join(", ")}`);
  const stem = takeStem(model, prompt, seconds, index), known = cached(`${stem}.json`);
  if (known || flag("rebuild")) return known;
  if (flag("dry-run")) { spent += spec.usd(seconds); return null; }
  reserve(spec.usd(seconds));
  const result = await run(model, spec.input(prompt, seconds));
  const audio = result.audio?.url ? result.audio : Array.isArray(result.audio) ? result.audio[0] : result.audio_file ?? result.audios?.[0];
  if (!audio?.url) throw new Error(`fal returned no audio for ${label}: ${JSON.stringify(result).slice(0, 300)}`);
  const download = await fetch(audio.url, { signal: AbortSignal.timeout(120_000) });
  if (!download.ok) throw new Error(`Could not download ${label} (${download.status}).`);
  const bytes = Buffer.from(await download.arrayBuffer());
  // ElevenLabs' "pcm" formats are headerless samples; everything else names its own container.
  const headerless = spec.raw && !/^(RIFF|ID3)/.test(bytes.subarray(0, 4).toString("latin1"));
  const path = `${stem}.${headerless ? "pcm" : (audio.file_name ?? audio.url).split(".").pop().split("?")[0].slice(0, 4) || "wav"}`;
  writeFileSync(path, bytes);
  charge({ label, model, usd: round(spec.usd(seconds), 4), requestId: result.requestId });
  return store(`${stem}.json`, { path, inputFormat: headerless ? spec.raw : [], model, prompt, seconds, index, seed: result.seed ?? result.seeds?.[0] ?? null, requestId: result.requestId });
}

/** What an audio model hears, without being told what the sound should be. The clip is played three times: one alone is too short to judge. */
async function listen(samples, label) {
  const question = `The same short sound is played three times. Judge one playing of it. Reply with one line of JSON and nothing else, in this shape: {"heard": "the object and the action making the sound, in under 12 words", "voice": false, "hiss": false, "broken": false, "harsh": 2}\n"voice" is true if a person or a voice is in it. "hiss" is true if there is steady hiss, hum or room noise behind it. "broken" is true if it is garbled, distorted or cut off in the middle. "harsh" is 0 for soft, 10 for painfully shrill or startling.`;
  const stem = join(WORK, "heard", digest(LISTENER.model, question, createHash("sha256").update(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)).digest("hex")));
  const known = cached(`${stem}.json`);
  if (known) return known;
  const gap = Math.round(0.6 * RATE), thrice = new Float32Array((samples.length + gap) * 3);
  for (let i = 0; i < 3; i += 1) thrice.set(samples, i * (samples.length + gap));
  writeWav(`${stem}.wav`, thrice);
  encodeMp3(`${stem}.wav`, `${stem}.mp3`);
  reserve(LISTENER.usd);
  const result = await run(LISTENER.endpoint, { model: LISTENER.model, prompt: question, temperature: 0, reasoning: true, audio_url: `data:audio/mpeg;base64,${readFileSync(`${stem}.mp3`).toString("base64")}` });
  charge({ label: `listen ${label}`, model: `${LISTENER.endpoint} (${LISTENER.model})`, usd: round(result.usage?.cost ?? LISTENER.usd, 5), requestId: result.requestId });
  const answer = String(result.output).match(/\{[\s\S]*\}/)?.[0];
  if (!answer) throw new Error(`The listener did not answer in JSON for ${label}: ${String(result.output).slice(0, 200)}`);
  return store(`${stem}.json`, JSON.parse(answer));
}

async function pool(jobs) {
  const queue = [...jobs], failures = [];
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try { await job(); } catch (error) { failures.push(error instanceof Error ? error.message : String(error)); }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return failures;
}

// ── Commands ──────────────────────────────────────────────────────────────────────────────────────────────────────────
async function compare() {
  const kind = option("compare", "sfx"), takes = Number(option("takes", 3));
  const models = option("models", Object.keys(MODELS[kind]).join(",")).split(","), names = option("only", COMPARED[kind].join(",")).split(",");
  const rows = [];
  const failures = await pool(models.flatMap((model) => names.flatMap((name) => Array.from({ length: takes }, (_, index) => async () => {
    const asset = ASSETS[name], entry = await take(model, asset.prompt, asset.seconds, index, `compare ${name} ${model} #${index}`);
    if (!entry) return;
    const shaped = shape(decode(entry.path, entry.inputFormat), asset), m = measure(shaped.samples), measured = faults(m, asset, shaped);
    const heard = await listen(shaped.samples, `compare ${name} ${model} #${index}`);
    rows.push({ model, name, index, m, measured, heard, misheard: misheard(heard, asset) });
  }))));
  if (flag("dry-run")) { console.log(`${models.length} models, ${names.length} sounds, ${takes} takes each: about $${spent.toFixed(2)} at list prices, without the listening.`); return; }
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.model.localeCompare(b.model) || a.index - b.index);
  for (const row of rows) console.log(`${line(`${row.name} ${row.model.replace(/^fal-ai\//, "").slice(0, 22)} #${row.index}`, row.m)}\n${"".padEnd(8)}“${row.heard.heard}” harsh ${row.heard.harsh}${[...row.measured, ...row.misheard].map((fault) => `\n${"".padEnd(8)}✗ ${fault}`).join("")}`);
  console.log(`\n${"model".padEnd(50)} takes  measured ok  heard ok   both  harsh`);
  for (const model of models) {
    const own = rows.filter((row) => row.model === model), share = (test) => `${own.filter(test).length}/${own.length}`;
    const mean = (value) => (own.length ? own.reduce((sum, row) => sum + value(row), 0) / own.length : 0).toFixed(1);
    console.log(`${model.padEnd(50)} ${String(own.length).padStart(5)}  ${share((row) => !row.measured.length).padStart(11)}  ${share((row) => !row.misheard.length).padStart(8)}  ${share((row) => !row.measured.length && !row.misheard.length).padStart(5)}  ${mean((row) => row.heard.harsh).padStart(5)}`);
  }
  if (failures.length) console.log(`Failed:\n${failures.join("\n")}`);
  console.log(`Ledger: $${readLedger().reduce((sum, entry) => sum + (entry.usd ?? 0), 0).toFixed(2)} so far.`);
}

const filesOf = (name) => Array.from({ length: ASSETS[name].ship }, (_, index) => (ASSETS[name].ship === 1 ? `${name}.mp3` : `${name}-${index + 1}.mp3`));
function selected() {
  const only = option("only", "").split(",").filter(Boolean), unknown = only.filter((name) => !(name in ASSETS));
  if (unknown.length) throw new Error(`Unknown sound: ${unknown.join(", ")}`);
  return Object.entries(ASSETS).filter(([name]) => !only.length || only.includes(name));
}

const manifestPath = join(OUT, "manifest.json");

async function generate() {
  mkdirSync(OUT, { recursive: true });
  const manifest = cached(manifestPath) ?? { files: {} }, problems = [], candidates = new Map();
  const wanted = selected().filter(([name]) => flag("force") || flag("rebuild") || filesOf(name).some((file) => !existsSync(join(OUT, file))));
  const failures = await pool(wanted.flatMap(([name, asset]) => (asset.models ?? DEFAULT_MODELS).flatMap((model) => Array.from({ length: asset.takes }, (_, index) => async () => {
    const entry = await take(model, asset.prompt, asset.seconds, index, `${name} ${model} #${index}`);
    if (!entry) return;
    const source = decode(entry.path, entry.inputFormat), raw = measure(source), shaped = shape(source, asset), m = measure(shaped.samples), found = faults(m, asset, shaped);
    // A take that already failed by measurement is not worth asking about.
    const heard = found.length ? null : await listen(shaped.samples, `${name} ${model} #${index}`);
    if (heard) found.push(...misheard(heard, asset));
    candidates.set(name, [...(candidates.get(name) ?? []), { label: `${name} ${model.split("/")[0].slice(0, 10)} #${index}`, entry, shaped, m, heard, faults: found, score: score(m, raw, asset, heard) }]);
  }))));
  if (flag("dry-run")) { console.log(`${wanted.length} sounds to generate, about $${spent.toFixed(2)} at list prices.`); return; }
  for (const [name, asset] of wanted) {
    const all = (candidates.get(name) ?? []).sort((a, b) => a.label.localeCompare(b.label)), passing = all.filter((c) => !c.faults.length).sort((a, b) => a.score - b.score);
    if (flag("verbose")) for (const c of all) console.log(`${line(`${c.label}${c.faults.length ? " ✗" : ""}`, c.m)} score ${round(c.score, 2)}${c.heard ? `\n        “${c.heard.heard}” harsh ${c.heard.harsh}` : ""}${c.faults.map((fault) => `\n        ✗ ${fault}`).join("")}`);
    if (passing.length < asset.ship) { problems.push(`${name}: ${passing.length} of ${all.length} takes passed, ${asset.ship} needed (${all.filter((c) => c.faults.length).map((c) => `${c.label}: ${c.faults.join(", ")}`).join(" | ") || "nothing generated"})`); continue; }
    filesOf(name).forEach((file, index) => {
      const best = passing[index], wav = join(WORK, `${name}-${index}.wav`), mp3 = join(OUT, file);
      writeWav(wav, best.shaped.samples);
      encodeMp3(wav, mp3);
      const bytes = readFileSync(mp3), shipped = measure(decode(mp3));
      manifest.files[file] = {
        category: asset.category,
        model: best.entry.model,
        prompt: best.entry.prompt,
        seed: best.entry.seed,
        request: best.entry.requestId,
        chosen: `${index + 1} of ${passing.length} passing takes, ${all.length} made`,
        licence: ALL_MODELS[best.entry.model].licence,
        ...(best.shaped.tunedBy ? { tunedBySemitones: best.shaped.tunedBy } : {}),
        ...(best.shaped.fit ? { notes: best.shaped.fit.notes.map(noteName).join(" ") } : {}),
        heardAs: best.heard.heard,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        measured: { ...shipped, ...ebur128(mp3) },
      };
      console.log(line(`${file} ← ${best.label}`, shipped));
    });
  }
  const known = new Set(Object.keys(ASSETS).flatMap(filesOf));
  manifest.files = Object.fromEntries(Object.entries(manifest.files).filter(([file]) => known.has(file)).sort(([a], [b]) => a.localeCompare(b)));
  const total = Object.values(manifest.files).reduce((sum, file) => sum + file.bytes, 0);
  store(manifestPath, { note: "Written by web/scripts/generate-sounds.mjs. lufs is the loudest 400 ms, K-weighted.", format: "MP3, mono, 44.1 kHz, 96 kbit/s", totalBytes: total, files: manifest.files });
  console.log(`${Object.keys(manifest.files).length} files, ${(total / 1024).toFixed(0)} KB. Ledger: $${readLedger().reduce((sum, entry) => sum + (entry.usd ?? 0), 0).toFixed(2)} so far.`);
  if (failures.length || problems.length) throw new Error(`Not finished:\n${[...failures, ...problems].join("\n")}`);
}

function measureFiles(paths) {
  for (const path of paths) {
    const loudness = ebur128(path);
    console.log(line(basename(path), measure(decode(path))), `I ${loudness.integratedLufs ?? "n/a"} TP ${loudness.truePeakDb ?? "n/a"} ${(statSync(path).size / 1024).toFixed(1)}KB`);
  }
}

mkdirSync(join(WORK, "takes"), { recursive: true });
mkdirSync(join(WORK, "heard"), { recursive: true });
spent = flag("dry-run") ? 0 : readLedger().reduce((sum, entry) => sum + (entry.usd ?? 0), 0);
if (flag("measure")) measureFiles(args.slice(args.indexOf("--measure") + 1).filter((arg) => !arg.startsWith("--")));
else if (flag("compare")) await compare();
else await generate();
