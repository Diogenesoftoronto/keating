# Sound identity

Keating is a terminal in a paper study room with a small rigid robot for company. It sounds like that room: tactile,
warm and quiet. Paper, pencil, chalk, a typewriter key, relay clicks and CRT blips, servo chirps from the robot, a desk
bell for something finished. Never casino-like, never shrill, always short. A mistake sounds like information, not
punishment.

## Three voices

| voice | what it is | how it is made |
|---|---|---|
| the desk | what the learner's hands do: cards, pages, pencil, stamp, chalk, and a wooden mallet and a bell for notes | recordings |
| the terminal | the machine at work: a relay (`relay`), a soft square-wave blip (`blip`) | synthesized |
| the robot | a coin-sized speaker (`beep`), a motor (`servo`) and a catch (`latch`), over recorded hardware clicks | mostly synthesized |

The robot is rigid, so its sounds start, run at one speed and stop. Nothing in it bends, bounces or squeaks.

## Rules

- **One key.** Every note is on the A major pentatonic (A B C♯ E F♯), so cues that overlap still agree. A game that raises
  `pitch` by one for each answer in a row stays in it too: the player moves a raised note to the nearest one in the key.
- **Up is right, a step down is not quite.** The step from E down to D is the one departure from the key. It means "not
  quite" in questions, games and Recess alike: soft, low, and quieter than the sound for a right answer.
- **Short.** A click lasts about a tenth of a second, an answer about one at most, the end of something about two. The tune
  that closes a course is the longest, at three.
- **At once.** A press is answered while the finger is still on it. A flicked card rustles for up to a quarter of a second
  before it slaps, too softly to hear, so a recording is joined where it comes within 20 dB of its loudest moment
  (`onset.ts`). The browser test measures how long after the press a cue can be heard.
- **Never alone.** A cue repeats something the screen already says. With sound off, nothing is lost.
- **Never uninvited.** Nothing plays before the learner has touched the page, in a hidden tab, or during a voice call.
- **One way to silence it.** Settings, Sound turns off everything Keating plays by itself, Recess included. "Essential only"
  keeps how an answer went, a finished reply, an error and the end of something.

## The arcade

The count brings in the recordings of the game about to start. Its switches and tools play at the games level.
Winning and losing still use the shared music level. The room stays quiet between moves so there is time to read.

- **Trace.** A brass jack clicks as it seats. A quiet electrical buzz and a rising note follow. The current ticks at
  each pin, a loose end crackles twice in warning, and a blown fuse drops a step. The lamp closes the switch,
  rings the glass and fills in the low notes of the chord.
- **Misprint.** A ratchet pulls a card through. A key and a low thump set the type 60 ms later. A pencil marks
  a good strike. A dull stamp and the falling step mark lost ink. The finished sheet tears off and the stamp
  lands 140 ms into the tear.
- **Bookmoth.** A slip flicks, wings rustle and a bite tears the page. A match scrapes under the lamp's glass
  note, smoke puffs the wings aside, and tape peels before the paper settles. The lamp glass and the strip of
  tape each have one take. They pair with a different click, scrape or card on each use.

## Loudness

A short sound is judged by its loudest moment, so cues are levelled by their loudest eighth of a second (K-weighted, in LUFS),
measured through the real player at the default volumes.

| category | level | why |
|---|---|---|
| learning feedback | −27 | how an answer went matters most, so interface and companion sounds step back while it speaks |
| music | −28 | the rare tune at the end of something |
| games | −29 | |
| companion | −31 | company, not an alert |
| interface | −34 | clicks, felt more than heard |

A few cues sit off their category on purpose: a wrong answer 1.5 dB lower, a ticking clock and a cursor move 3 to 4 dB
lower, a finished reply and an error 2 dB higher.

## In flight

In Recess, a shot has the click of a little spring. A glancing hit knocks on wood. When the toy comes apart you hear the
pieces land. A low drum gives Eureka its weight. These sounds can carry further than a desk click, so several pellets
hitting together share one clatter. The music under them follows the flight and ducks under an answer.

The gate latch answers at once. Each right answer starts one note higher, up to the fifth step. A miss goes back down
from E to D and the next run starts on A again. A question about the twelve semitones still plays all twelve.

The flight fetches its recordings from `web/public/sounds/recess/` when sound starts. A machine fetches its own three
takes during its entrance or first warning. If a recording is late the synthesizer plays alone. The effects follow Game
sounds and the score follows Music. To make these recordings, pass `--recess` to the generator below.

## Where things are

- `web/src/keating/sound/cue.ts` is all a surface needs: `playCue("quiz.correct")`.
- `catalogue.ts` says what each cue is made of. An id it does not list falls back by pattern, so a new game can emit
  `arcade.<game>.<event>` before anyone has thought about its sound.
- `recipes.ts` holds the synthesized sounds, `player.ts` the mixing, `settings.ts` the learner's choices.
- `web/public/sounds/` holds the recordings. `manifest.json` has the prompt, model, seed, licence and measurements of each.
- Recess keeps its own synthesizer (`web/src/components/recess/engine/audio.js`) and follows the same settings.

To add a cue, build it from sounds that are already here, then run `bun test src/test/sound-cues.browser.test.ts` in `web`: it
reports the loudness of a cue that is off, and `level` in the catalogue is what corrects it. For a new recording, add an entry to
`web/scripts/generate-sounds.mjs`, which generates several takes, measures them, asks an audio model what it hears without
telling it what the sound should be, and keeps the best.
