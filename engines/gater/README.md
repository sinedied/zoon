# gater

A trance gate for the tape track, programmed with the tape's own 16-step sequencer: every note on the tape track opens
the gate on the tracks marked for tape, and the key it is on picks the gate: held for the note's length, a length from
a quarter to four times P1's, half volume, a ratchet of 2 to 4 hits, or one side only.

| | |
|---|---|
| Kind | effect for the **tape track** only (`trackmask` 1024 = 0x400, `"tape": true`, flags 0). Install it into a tape slot (2–14) and pick it with tape + its black key; slot 1 keeps TE's tape. Experimental: an effect on tape has not been heard on an OP-Z yet (H-R2) |
| Slot | 21 (10 KB) |
| Plug id | 62906 (test), version 3 |
| Input | the tracks marked for tape (shift + track while on the tape track), at full level |
| Programming | put notes on the tape track's steps (or play its keys live): each note opens the gate once. The sequencer's own step length, note length and pattern length shape the rhythm, and everything is saved with the pattern. With no note the gate stays closed |
| P1 **length** | how long a gate stays open: 2 % to 100 % of a sixteenth at the tempo (the preset: 55 %); the keys multiply it |
| P2 **shape** | the edges: hard at 0 (1 ms, no clicks), softer and longer up to a pumping swell at 255 (45 % of the gate to rise, 50 % to fall) |
| Level | **dry/wet**: 0 the marked tracks as without tape, 128 half dry, half gated, 255 only the gated signal. It is the tape **ducker**: the engine takes the marked tracks' dry signal away by that much and plays the gated signal in its place, so nothing doubles, and the gate keeps their loudness |
| Pan | the gated signal's left/right balance (TE's law) |
| Filter, resonance, FX1/FX2 sends | the tape's own, on the gated signal (a tape FX2 send crossfades it out of the main mix, as the OS does) |
| Mute | muting the tape lets the marked tracks through, ungated |
| Memory | none (`memRequest` 0) |
| CPU | `opz cycles` (target 150, 200 at the worst): about 14 cycles per sample while the gate is closed, about 50 while it is open, about 105 on its edges or while the output gain ramps after `init`; 172 at most |

The keys (`keys` table in plug.json, one row per key, retunable in the workbench; key = (note − 53) mod 24):

| Keys | White (F to E) | Black (F# to D#) |
|---|---|---|
| first octave | **hold** (open while the note lasts: the sequencer's gate time), ×¼, ×½, ×1, ×1½, ×2, ×4 of P1's length | ratchet 2, 3, 4 (that many hits in a sixteenth, each P1's share of its slot), left only, right only |
| second octave | the same seven at half volume | the same five at half volume |

Each row: `length` (% of P1's length; 0 = hold), `level` (%), `hits` (1–4; a hold ratchet repeats while the note
lasts) and `side` (both, left, right, or ping-pong: left and right in turn). Velocity is ignored: the key sets the
volume. The latest note starts a new gate from where the last one is (no click).

Preset ([presets.json](presets.json)): `gater`, slot 0 index 0 (the only one the OP-Z applies on the tape):
length 140 (55 %), shape 0, level 255 (only the gated signal), pan centre.

Tests ([tests/](tests/)): `basic` (×1 on every step: the classic chop), `keys` (all 24 keys), `hold` (notes of 1 to 4
steps on the hold key), `shape` (P1 and P2 across their range), `drywet` (in the OS chain: the marked lead replaced at
level 255, half and half at 128, dry at 0), `mute`, `stopped` (live keys with the sequencer stopped) and `extremes`
(every byte 0 and 255, every key, notes 0 and 127, 200 BPM, half gain).

In the workbench (`npm run bench`), the tape block has the tape's 24 keys named by the table, a 16-step grid (each
step plays the last key tapped while the sequencer runs; it starts as the classic trance gate, ×1 ×1 ×2 and a rest,
four times) and the ducker.

## How it works

- **Replacing, not adding.** The OS scales every marked track's dry signal and FX sends by `1 − ducker` from the block
  after the ducker is set, and resets it only at boot ([dev/docs/host.md § Tape track](../../dev/docs/host.md#tape-track)).
  The engine sets the ducker to the level every block (ramped: a full swing in 32 ms; 0 when the tape is muted) and
  outputs `in × e × gate`, with `e` the ducker it set one block earlier, the one the OS applies now: the marked tracks
  sound `in × (1 − e + e × gate)`. The gated signal goes through the drum/synth bus's soft clip (`x + (x − x³)/2`), as
  the dry signal does before the OS adds the tape, so turning the level up keeps the loudness.
- **The gate.** A note (from the next block) restarts the hit counter. Per sample the gate's target is the key's level
  while inside a hit's open time (hold: while the note lasts), else 0; the gate moves towards it no faster than the
  rise and fall slopes (P2, never shorter than 1 ms), so a new note, key or knob never clicks. A sixteenth is the
  tempo's (key 4); ratchets space their hits by a sixteenth / hits.
- **CPU.** The block is cut where the gate's target changes (a hit starts, an open time ends). A closed, silent
  block writes zeros; a stretch where the gate sits at its target and the gain is still costs the bus shape and one
  multiply per sample; only the edges and the gain's ramp run the full maths. All three give the same bits.
- Like TE's tape it writes the freeze byte (`!playing`) every block. It ignores note 255, which the OS sends right
  after `init` when the plug is selected, and the velocity-0 re-sends of a held note.
