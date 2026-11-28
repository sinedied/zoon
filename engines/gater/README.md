# gater

A trance gate for the tape track, programmed with the tape's own 16-step sequencer: while a note on the tape track
lasts its key holds the tracks marked for tape at a volume or on one side, retrigs them on every step, ratchets them,
bounces them left and right or cuts them; the sequencer's note lengths say how long. The play mode decides the rest:
the tracks pass between notes or are cut, each hit ducks them (a sidechain pump), or plays by chance.

| | |
|---|---|
| Kind | effect for the **tape track** only (`trackmask` 1024 = 0x400, `"tape": true`, flags 16: P2 bipolar). Install it into a tape slot (2–14) and pick it with tape + its black key; slot 1 keeps TE's tape. Experimental: an effect on tape has not been heard on an OP-Z yet (H-R2) |
| Slot | 21 (10 KB) |
| Plug id | 62906 (test), version 11 |
| Input | the tracks marked for tape (shift + track while on the tape track), at full level |
| Programming | put notes on the tape track's steps (or play its keys live). A note acts from its start to the end of the step its release falls in; then the gate rests again, as the play mode says. The sequencer's step length, note length and pattern length shape the rhythm (a note can be shorter than a step: set the sequencer's default step duration, and holds chop), and everything is saved with the pattern |
| P1 **length** | how much of each retrig, ratchet or ping-pong hit stays open: 2 % to 100 % (the preset: 140, 55 %; at 255 no gaps). Holds and silences ignore it: they last as long as the note, so a hold of 4 steps stays open for 4 steps |
| P2 **shape** | bipolar, the edges: hard at the centre (128: 1 ms, no clicks); **left a pumping swell** at 0 (45 % of P1's share of a hit to rise, 50 % to fall; holds too); **right a pluck**: each retrig, ratchet or ping-pong hit rises hard, then decays to silence by the end of its open time, the decay taking its last moments near the centre and all of it at 255, whatever the key's volume; the next hit never cuts it (P1 at 255 and P2 at 255: one pluck over the whole hit). A hold rises hard and its release falls as long as P1's share |
| **Play mode** (hold tape + the blue dial) | **retrig: pass**, between notes the tracks pass untouched. **mono: closed** (the preset), between notes they are cut while the sequencer plays (stopped they pass: nothing goes silent at stop, live keys still gate). **gate: duck**, the tracks pass and each hit dips them by the key's volume (ratchet 4: four full dips a step; the half keys dip to half; silence cuts); with P2 right a sidechain pump (a hard dip, the tracks coming back over the hit), left a smooth wobble. **loop: chance**, as closed, but each hit (each step of a hold) plays at full volume with the key's volume as its odds (hold 75 %: three steps in four; the half keys: one hit in two), else stays closed; silence never plays. Saved with the pattern; nothing else reads it on the tape |
| Level | **dry/wet**: 0 the marked tracks as without tape, 128 half dry, half gated, 255 only the gated signal. It is the tape **ducker**: the engine takes the marked tracks' dry signal away by that much and plays the gated signal in its place, so nothing doubles, and the gate keeps their loudness |
| Pan | the gated signal's left/right balance (TE's law) |
| Filter, resonance, FX1/FX2 sends | the tape's own, on the gated signal (a tape FX2 send crossfades it out of the main mix, as the OS does) |
| Mute | muting the tape lets the marked tracks through, ungated |
| Memory | none (`memRequest` 0) |
| CPU | `opz cycles` (target 150, 200 at the worst): about 29 cycles per sample while the tracks pass, duck or a gate sits open, about 14 while the gate rests closed; edges cost a few more, 81 at the worst (P1 and P2 jumping at random while the keys change, in any play mode) |

The keys (`keys` table in plug.json, one row per key, retunable in the workbench; key = (note − 53) mod 24):

| White | Lower octave (F3 to E4) | Upper octave (F4 to E5) |
|---|---|---|
| 1 | **hold**: open at 100 % while the note lasts | **retrig**: open for P1's share of every step the note covers |
| 2 | hold 75 % | retrig 75 % |
| 3 | hold 50 % | retrig 50 % |
| 4 | hold 25 % | retrig 25 % |
| 5 | **hold left**: the right side cut | retrig left |
| 6 | **hold right**: the left side cut | retrig right |
| 7 | **silence**: cut | silence |

| Black | Lower octave | Upper octave |
|---|---|---|
| 1 | **ratchet 2**: 2 hits per step | ratchet 2 at 50 % |
| 2 | ratchet 3 | ratchet 3 at 50 % |
| 3 | ratchet 4 | ratchet 4 at 50 % |
| 4 | **ping-pong 2**: 2 hits per step, left then right | ping-pong 2 at 50 % |
| 5 | ping-pong 4 | ping-pong 4 at 50 % |

Each row: `level` (% when open, in duck how deep each hit dips, in chance its odds; 0 = silence), `length` (`note`: open
while the note lasts; `p1`: open for P1's share of each hit, then closed to its end), `hits` (per step: 1, or 2–4) and
`side` (both, left, right, or ping-pong: left and right in turn). Velocity is ignored: the key sets the volume. A newer
note takes over from where the gate is (no click); a note still held when a later one is released plays on.

Preset ([presets.json](presets.json)): `gater`, slot 0 index 0 (the only one the OP-Z applies on the tape):
length 140 (55 %), shape 128 (hard edges), level 255 (only the gated signal), pan centre, play mode mono (closed).

Tests ([tests/](tests/)): `basic` (the classic trance gate, retrig, retrig, a half-step hold and a silence, then the
tracks passing), `keys` (all 24 keys, passing between them), `hold` (holds of half a step to 4 steps, the same at P1 100
% and 55 %, the volumes, a 2-step silence, a 3-step retrig), `pass` (no note: the marked lead as without tape, in the OS
chain), `closed` (mono: cut with no note, gated by a hold and a retrig, passing while stopped, then the play mode to
retrig and back), `duck` (gate: a retrig, a half-volume ratchet, the silence key, a pump with P2 right, then back to
retrig), `chance` (loop: retrigs at 100 and 50 %, a hold at 25 %, the silence key, stopped), `shape` (P1 across its
range, then P2 to each side, on ratchets), `hits` (the shortest ratchet hits, each step's first too; then plucks ending
with each hit), `drywet` (in the OS chain: the marked lead replaced at level 255, half and half at 128, dry at 0),
`mute`, `stopped` (live keys with the sequencer stopped) and `extremes` (every byte 0 and 255, every key, notes 0 and
127, 200 BPM, half gain).

In the workbench (`npm run bench`), the tape block has the tape's 24 keys named by the table, a 16-step grid (each
step plays the last key tapped for one step while the sequencer runs; it starts as the classic trance gate, retrig,
retrig, hold, silence, four times) and the ducker.

## How it works

- **Replacing, not adding.** The OS scales every marked track's dry signal and FX sends by `1 − ducker` from the block
  after the ducker is set, and resets it only at boot ([dev/docs/host.md § Tape track](../../dev/docs/host.md#tape-track)).
  The engine sets the ducker to the level every block (ramped: a full swing in 32 ms; 0 when the tape is muted) and
  outputs `in × e × gate`, with `e` the ducker it set one block earlier, the one the OS applies now: the marked tracks
  sound `in × (1 − e + e × gate)`. The gated signal goes through the drum/synth bus's soft clip (`x + (x − x³)/2`), as
  the dry signal does before the OS adds the tape, so turning the level up keeps the loudness.
- **The gate.** With no note the gate rests: open at 100 % on both sides in pass (and in closed and chance while the
  sequencer is stopped), else closed (moving there over an edge). Duck plays the gate inverted (the tracks at 1 − gate):
  at rest it is 0, a hit raises it to the key's volume (the silence key to 100 %); entering or leaving duck flips it, so
  the sound doesn't jump. Chance draws each hit as it begins (a fixed-seed random generator: the same sequence after
  every plug selection) and holds the gate at 0 for one that doesn't play. A note (from the next block) starts its first
  step. A hold's target is the key's level on the key's side(s) while the note lasts; a retrig, ratchet or ping-pong
  cuts each step it covers into the key's hits (a step / hits apart), the key's level inside a hit's open time (P1's
  share of the hit), else 0; with P2 right of its centre, 0 from the decay's start, falling at the key's volume over the
  decay's length so it lands at the open time's end. Within a note, each step after the first opens about 3 ms late (the
  wait below); its first hit stays open as long after it, so the shortest hits still sound. The release ends it at the
  end of that step: closed until then, then the gate rests again: so a hold shorter than a step chops it, a longer one
  stays open. A release within a tick and a block of a step's edge counts as on it, so notes of whole steps leave no
  gap. After each step's end the gate holds where it is for two blocks: the note-off or the next note arrives with the
  block, not with the sample. The gate moves towards its target no faster than the rise and fall slopes (P2, never
  shorter than 1 ms), so a new note, key or knob never clicks. A step is the tempo's sixteenth (key 4), counted from the
  note's start (a sequenced note starts on its step).
- **Note order.** A note-off of the same key that arrives just after that key was struck again is the old note's: the
  new one plays on. A note re-sent with velocity 0 (the OS does this for a note still held when a later one is
  released) takes over again without restarting its steps.
- **CPU.** The block is cut where the gate's target changes (a step or hit starts, an open time ends), then into runs
  where each side's weight (gate × ducker × output gain) is fixed or moves by a fixed step: an edge lands exactly on
  its target, a gain glide (after a pan or gain change) adds to the step. The bus shape and the weight fold into one
  16-bit gain on the 32-bit signal, x w (1.5 − 0.5 x²) = 2 x (a − b x²): seven Blackfin instructions per sample, in asm
  with the loads and stores paired (a C twin gives the simulator and the workbench the same bits); zeros when closed.
- Like TE's tape it writes the freeze byte (`!playing`) every block. It ignores note 255, which the OS sends right
  after `init` when the plug is selected.
