# gater

A trance gate for the tape track, programmed with the tape's own 16-step sequencer at a finer grain than its 1/16 steps:
while a note on the tape track lasts its key opens the first or the second half of each step, holds the tracks marked
for tape open (for its note, or half a step longer), on both sides or one, reverses or tremolos them, or cuts them; the
sequencer's note lengths say how long. The play mode decides the rest: the tracks pass between notes or are cut, each
step ducks them (a sidechain pump), or plays by chance.

| | |
|---|---|
| Kind | effect for the **tape track** only (`trackmask` 1024 = 0x400, `"tape": true`, flags 16: P2 bipolar). Install it into a tape slot (2–14) and pick it with tape + its black key; slot 1 keeps TE's tape. Experimental: an effect on tape has not been heard on an OP-Z yet (H-R2) |
| Slot | 21 (10 KB) |
| Plug id | 62906 (test), version 17 |
| Input | the tracks marked for tape (shift + track while on the tape track), at full level |
| Programming | put notes on the tape track's steps (or play its keys live). A note acts from its start to the end of the step its release falls in; then the gate rests again, as the play mode says. The keys' halves give the rhythm a 1/32 grain the sequencer's 1/16 steps lack: a 3/2 on one step is open a step and a half (a hold then a 1/2 is the same by hand), a 1/2 then a 2nd half on the next step is open across the step edge. The sequencer's note length and pattern length shape the rest (a note can be shorter than a step: set the sequencer's default step duration, and holds chop), and everything is saved with the pattern |
| P1 **split** | where each step splits: 10 % at 0, **50 % at 128** (the preset), 90 % at 255. The 1/2 keys open up to it, the 2nd half from it to the step's end (the two tile the step), a 3/2's extra step up to it (1.5 steps at 128). A swing knob: turn it to push the halves early or late. Holds, silences and the reverse ignore it. On the **tremolo** keys it is the rate, a cycle per 1/128 (0–47), 1/64, 1/32, **1/16** (112–143, a step: the preset), 1/8, 1/4, 1/2 or a bar (240–255), open on the beat from the note's start |
| P2 **shape** | bipolar, the edges: hard at the centre (128: 1 ms, no clicks); **left a pumping swell**, at 0 rising over the whole window and falling over the whole closed part after it, so a 1/2 is a smooth pump across its step and lands at 0 as the next step opens (a hold rises and falls over a step; a 3/2's extra half falls over the rest of its step); **right a release**: each window rises hard and stays fully open, then fades over up to the whole closed part after it (at 255 a 1/2's tail lands at 0 as the next step opens; a hold's falls over a step; a 3/2's over the rest of its extra step). Reverses and tremolos keep their own shape |
| **Play mode** (hold tape + the blue dial) | **retrig: pass**, between notes the tracks pass untouched. **mono: closed** (the preset), between notes they are cut while the sequencer plays (stopped they pass: nothing goes silent at stop, live keys still gate). **gate: duck**, the tracks pass and each window dips them by the key's volume (the 50 % keys dip to half; silence cuts); with P2 right a sidechain pump (a hard dip, the tracks coming back over the rest of the step), left a smooth wobble. **loop: chance**, as closed, but each step plays at full volume with the key's volume as its odds (the 50 % keys: one step in two), else stays closed; silence never plays. Saved with the pattern; nothing else reads it on the tape |
| Level | **dry/wet**: 0 the marked tracks as without tape, 128 half dry, half gated, 255 only the gated signal. It is the tape **ducker**: the engine takes the marked tracks' dry signal away by that much and plays the gated signal in its place, so nothing doubles, and the gate keeps their loudness |
| Pan | the gated signal's left/right balance (TE's law) |
| Filter, resonance, FX1/FX2 sends | the tape's own, on the gated signal (a tape FX2 send crossfades it out of the main mix, as the OS does) |
| Mute | muting the tape lets the marked tracks through, ungated |
| Memory | none (`memRequest` 0) |
| CPU | `opz cycles` (target 150, 200 at the worst): about 30 cycles per sample while the tracks pass, duck or a gate sits open, about 20 while the gate rests closed; edges and curves cost a few more, 70 at the worst (P1 and P2 jumping at random while the keys change); the fastest tremolo (1/128) at 400 BPM about 96, 105 at the worst |

The keys (`keys` table in plug.json, one row per key, retunable in the lab; key = (note − 53) mod 24):

**Lower octave (F3 to E4), both sides.** Each black key is the white key on its left at 50 %.

| White | | Black (50 %) |
|---|---|---|
| F | **1/2**: the step's first half (up to the split) | F#: 1/2 50 % |
| G | **3/2**: a hold, then the next step's first half: a step and a half for a one-step note | G#: 3/2 50 % |
| A | **hold**: open while the note lasts | A#: hold 50 % |
| B | **reverse**: rises across each step, then cuts at its end | |
| C | **2nd half**: the step's second half (from the split) | C#: 2nd half 50 % |
| D | **tremolo**: a smooth wave at P1's rate (a cycle a step at 128), open on the beat | D#: tremolo 50 % |
| E | **silence**: cut | |

**Upper octave (F4 to E5), one side each, mirrored.** The left half of the octave opens the left channel, the right
half the right channel (the other side cut), in the same order from each end: 1/2, 3/2, hold, each 50 % twin next to
its key towards the middle.

| Left side | | Right side | |
|---|---|---|---|
| F | 1/2 left | E | 1/2 right |
| F# | 1/2 left 50 % | D# | 1/2 right 50 % |
| G | 3/2 left | D | 3/2 right |
| G# | 3/2 left 50 % | C# | 3/2 right 50 % |
| A | hold left | C | hold right |
| A# | hold left 50 % | B | hold right 50 % |

A window key opens its part of every step its note covers: a 1/2 over 2 steps is open, closed, open, closed at 1/32.
A 3/2 is a hold that stays open half a step longer: through its note's last step (a release within a step counts as at
its end), then the next step up to the split, then closed to that step's end; a note on that step takes over at its
start, so leave it empty.
The 50 % keys dip half as deep in duck and play one step in two in chance.

Each row: `level` (% when open, in duck how deep it dips, in chance its odds; 0 = silence), `length` (the window in
each step: `note` while the note lasts, `1/2` up to the split, `3/2` a hold then the next step up to the split, `2nd
half` from the split to the step's end), `side` (both, left, right) and `curve` (gate; reverse: rises across the
window, then cuts; tremolo: a hold is a smooth wave at P1's rate, a window a smooth bump over it). Velocity is
ignored: the key sets the volume. A newer note takes over from where the gate is (no click); a note still held when a
later one is released plays on.

Preset ([presets.json](presets.json)): `gater`, slot 0 index 0 (the only one the OP-Z applies on the tape):
split 128 (50 %), shape 128 (hard edges), level 255 (only the gated signal), pan centre, play mode mono (closed).

Tests ([tests/](tests/)): `basic` (the classic trance gate, 1/2, 1/2, a half-step hold and a silence, then the tracks
passing), `keys` (all 24 keys, passing between them), `halves` (1/2 and 2nd half over 2 steps, 3/2 of one and two
steps, a hold then a 1/2, a 3/2 cut by the next note, a 1/2 left, the split moved to 70 %), `hold` (holds of half a
step to 4 steps, at 50 %, left and right, a 2-step silence, a 3-step 1/2), `pass` (no note: the marked lead as without
tape, in the OS chain), `closed` (mono: cut with no note, gated by a hold and a 1/2, passing while stopped, then the
play mode to retrig and back), `duck` (gate: a 1/2, a 1/2 at 50 %, the silence key, a pump with P2 right, then back to
retrig), `chance` (loop: 1/2 at 100 and 50 %, a hold at 50 %, the silence key, stopped), `curves` (a reverse, a
tremolo and a tremolo at 50 %), `rates` (the tremolo at 1/32, 1/4, 1/128 and a bar), `shape` (the split across its
range, then P2 to each side, on 1/2), `hits` (the split's extremes, 1/2 at 10 % and 2nd half at 90 %; then releases
after each half), `drywet` (in the OS chain: the marked lead replaced at level 255, half and half at 128, dry at 0),
`mute`, `stopped` (live keys with the sequencer stopped) and `extremes` (every byte 0 and 255, every key, notes 0 and
127, 200 BPM, half gain).

In the lab (`npm run lab`), the tape block has the tape's 24 keys named by the table, a 16-step grid (each
step plays the last key tapped for one step while the sequencer runs; it starts as the classic trance gate, 1/2, 1/2,
hold, silence, four times) and the ducker.

## How it works

- **Replacing, not adding.** The OS scales every marked track's dry signal and FX sends by `1 − ducker` from the block
  after the ducker is set, and resets it only at boot ([dev/docs/host.md § Tape track](../../dev/docs/host.md#tape-track)).
  The engine sets the ducker to the level every block (ramped: a full swing in 32 ms; 0 when the tape is muted) and
  outputs `in × e × gate`, with `e` the ducker it set one block earlier, the one the OS applies now: the marked tracks
  sound `in × (1 − e + e × gate)`. The gated signal goes through the drum/synth bus's soft clip (`x + (x − x³)/2`), as
  the dry signal does before the OS adds the tape, so turning the level up keeps the loudness.
- **The gate.** With no note the gate rests: open at 100 % on both sides in pass (and in closed and chance while the
  sequencer is stopped), else closed (moving there over an edge). Duck plays the gate inverted (the tracks at 1 − gate):
  at rest it is 0, a window raises it to the key's volume (the silence key to 100 %); entering or leaving duck flips it,
  so the sound doesn't jump. Chance draws each step as it begins (a fixed-seed random generator: the same sequence after
  every plug selection) and holds the gate at 0 for one that doesn't play. A note (from the next block) starts its first
  step. A hold's target is the key's level on the key's side(s) while the note lasts; a window key's is the key's level
  inside its window of each step (`[0, split)` for 1/2, `[0, split)` of the next step for a 3/2 after its note, `[split,
  step)` for the 2nd half; an edge's worth from a step's edge counts as on it, so no gap shorter than 1 ms), else 0.
  Within a note, each step after the first opens about 3 ms late (the wait below); a window from the step's start stays
  open as long after it, so the shortest windows keep their length. The release ends the note at the end of that step:
  closed until then, then the gate rests again: so a hold shorter than a step chops it, a longer one stays open. A
  release within a tick and a block of a step's edge counts as on it, so notes of whole steps leave no gap. After each
  step's end the gate holds where it is for two blocks: the note-off or the next note arrives with the block, not with
  the sample. The gate moves towards its target no faster than the rise and fall slopes (P2, never shorter than 1 ms;
  the fall, either side of the centre, up to the closed part after the window, the rise, left only, up to the window),
  so a new note, key or knob never clicks. A step is the tempo's sixteenth (key 4), counted from the note's start (a
  sequenced note starts on its step).
- **Curves.** A reverse or tremolo moves its target along its curve: per stretch of the block (64 samples at most) the
  gate goes straight to the curve's value at the stretch's end (never faster than a 1 ms edge), so a curve costs one
  sine or one multiply per stretch, not per sample. A reverse rises from 0 at the window's start (after the step's wait)
  to the key's volume 1 ms before its end, then cuts in 1 ms; a held tremolo's phase runs from the note's start (open on
  the beat), at P1's rate (a fast one moves in stretches of 1/16 of its cycle at most); a tremolo on a window is a
  raised cosine over it. Too short a window (under about 2 ms) falls back to the gate.
- **Note order.** A note-off of the same key that arrives just after that key was struck again is the old note's: the
  new one plays on. A note re-sent with velocity 0 (the OS does this for a note still held when a later one is
  released) takes over again without restarting its steps.
- **CPU.** The block is cut where the gate's target changes (a step starts, a window opens or ends), then into runs
  where each side's weight (gate × ducker × output gain) is fixed or moves by a fixed step: an edge lands exactly on
  its target, a gain glide (after a pan or gain change) adds to the step. The bus shape and the weight fold into one
  16-bit gain on the 32-bit signal, x w (1.5 − 0.5 x²) = 2 x (a − b x²): seven Blackfin instructions per sample, in asm
  with the loads and stores paired (a C twin gives the simulator and the lab the same bits); zeros when closed.
- Like TE's tape it writes the freeze byte (`!playing`) every block. It ignores note 255, which the OS sends right
  after `init` when the plug is selected.
