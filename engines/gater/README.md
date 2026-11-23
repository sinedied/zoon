# gater

A trance gate for the tape track, programmed with the tape's own 16-step sequencer: the tracks marked for tape pass
untouched until a note plays on the tape track, and while it lasts its key holds them at a volume or on one side,
retrigs them on every step, ratchets them, bounces them left and right or cuts them; the sequencer's note lengths say
how long.

| | |
|---|---|
| Kind | effect for the **tape track** only (`trackmask` 1024 = 0x400, `"tape": true`, flags 0). Install it into a tape slot (2–14) and pick it with tape + its black key; slot 1 keeps TE's tape. Experimental: an effect on tape has not been heard on an OP-Z yet (H-R2) |
| Slot | 21 (10 KB) |
| Plug id | 62906 (test), version 7 |
| Input | the tracks marked for tape (shift + track while on the tape track), at full level |
| Programming | put notes on the tape track's steps (or play its keys live). A note acts from its start to the end of the step its release falls in; then the tracks pass again. With no note (nothing programmed, the sequencer stopped) they pass untouched. The sequencer's step length, note length and pattern length shape the rhythm (a note can be shorter than a step: set the sequencer's default step duration, and holds chop), and everything is saved with the pattern |
| P1 **length** | how much of each retrig, ratchet or ping-pong hit stays open: 2 % to 100 % (the preset: 55 %; at 100 % no gaps). Holds and silences ignore it: they last as long as the note, so a hold of 4 steps stays open for 4 steps |
| P2 **shape** | the edges: hard at 0 (1 ms, no clicks), softer and longer up to a pumping swell at 255 (45 % of P1's share of a hit to rise, 50 % to fall; on holds too) |
| Level | **dry/wet**: 0 the marked tracks as without tape, 128 half dry, half gated, 255 only the gated signal. It is the tape **ducker**: the engine takes the marked tracks' dry signal away by that much and plays the gated signal in its place, so nothing doubles, and the gate keeps their loudness |
| Pan | the gated signal's left/right balance (TE's law) |
| Filter, resonance, FX1/FX2 sends | the tape's own, on the gated signal (a tape FX2 send crossfades it out of the main mix, as the OS does) |
| Mute | muting the tape lets the marked tracks through, ungated |
| Memory | none (`memRequest` 0) |
| CPU | `opz cycles` (target 150, 200 at the worst): about 28 cycles per sample while the tracks pass or a gate sits open or closed; edges cost a few more, 56 at the worst (ping-pong hits shorter than an edge, P1 at 0) |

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

Each row: `level` (% when open; 0 = silence), `length` (`note`: open while the note lasts; `p1`: open for P1's share
of each hit, then closed to its end), `hits` (per step: 1, or 2–4) and `side` (both, left, right, or ping-pong: left
and right in turn). Velocity is ignored: the key sets the volume. A newer note takes over from where the gate is (no
click); a note still held when a later one is released plays on.

Preset ([presets.json](presets.json)): `gater`, slot 0 index 0 (the only one the OP-Z applies on the tape):
length 140 (55 %), shape 0, level 255 (only the gated signal), pan centre.

Tests ([tests/](tests/)): `basic` (the classic trance gate, retrig, retrig, a half-step hold and a silence, then the
tracks passing), `keys` (all 24 keys, passing between them), `hold` (holds of half a step to 4 steps, the same at P1
100 % and 55 %, the volumes, a 2-step silence, a 3-step retrig), `pass` (no note: the marked lead as without tape, in
the OS chain), `shape` (P1 and P2 across their range, on ratchets), `drywet` (in the OS chain: the marked lead
replaced at level 255, half and half at 128, dry at 0), `mute`, `stopped` (live keys with the sequencer stopped) and
`extremes` (every byte 0 and 255, every key, notes 0 and 127, 200 BPM, half gain).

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
- **The gate.** With no note the gate is open at 100 % on both sides: the tracks pass. A note (from the next block)
  starts its first step. A hold's target is the key's level on the key's side(s) while the note lasts; a retrig,
  ratchet or ping-pong cuts each step it covers into the key's hits (a step / hits apart), the key's level inside a
  hit's open time (P1's share of the hit), else 0. Within a note, each step after the first opens about 3 ms late (the
  wait below). The release ends it at the end of that step: closed until then, then the gate
  passes again: so a hold shorter than a step chops it, a longer one stays open. A release within a tick and a block of
  a step's edge counts as on it, so notes of whole steps leave no gap. After each step's end the gate holds where it
  is for two blocks: the note-off or the next note arrives with the block, not with the sample. The gate moves towards
  its target no faster than the rise and fall slopes (P2, never shorter than 1 ms), so a new note, key or knob never
  clicks. A step is the tempo's sixteenth (key 4), counted from the note's start (a sequenced note starts on its
  step).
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
