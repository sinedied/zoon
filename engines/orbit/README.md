# orbit

Modulation for the tape track: a flanger, through-zero flanger, chorus, ensemble, vibrato or phaser on the tracks
marked for tape, the type picked with the tape's keys and kept until the next key, so notes on the tape's sequencer
switch it on any step. P1 sets the sweep's rate, P2 a bipolar feedback.

| | |
|---|---|
| Kind | effect for the **tape track** only (`trackmask` 1024 = 0x400, `"tape": true`, flags `0x10`: P2's centre cue). Install it into a tape slot (2–14) and pick it with tape + its black key; slot 1 keeps TE's tape. Experimental: an effect on tape has not been heard on an OP-Z yet (H-R2) |
| Slot | 19 (10 KB) |
| Plug id | 62908 (test), version 1 |
| Input | the tracks marked for tape (shift + track while on the tape track), at full level |
| Keys | **latch**: a key (live or a note on a tape step) picks a type and it stays until the next key; the note's length doesn't matter. The first key (F) is **off**. The key is stored as the tape's FX timing, so each pattern keeps its own and a restart keeps it; a fresh pattern holds 5 (A#), the stereo flanger |
| P1 **rate** | the sweep's speed: 0.05 Hz at 0 to 10 Hz at 255 (exponential; the preset: 0.32 Hz); each key scales it (×¼ for the jet flanger up to ×4 for the vibratos) |
| P2 **feedback** | bipolar around the centre cue: full negative at 0 (hollow), none at 128, full positive at 255 (resonant, metallic), up to each key's feedback (95 % for the flangers, 60 % for the phasers, 20–30 % for the choruses, none for ensemble, vibrato and doubler). A soft limit in the loop keeps it from running away |
| Level | **dry/wet**: 0 the marked tracks as without tape, 128 half and half, 255 only the modulated signal (each type mixes its own dry part, as a flanger or phaser must). It is the tape **ducker**: orbit takes the marked tracks' dry signal away by that much and plays the modulated signal in its place, so nothing doubles and the loudness holds |
| Pan | the return's left/right balance (TE's law) |
| Filter, resonance, FX1/FX2 sends | the tape's own, on the return (with the level up, the tape's sends replace the marked tracks' own) |
| Mute | muting the tape lets the marked tracks through, unmodulated |
| Memory | 8.4 KB (`memRequest`): a 46 ms stereo line and the phaser's states, cleared by the first block |
| CPU | `opz cycles` (budget 600): about 233 cycles per sample for the flangers, 348 for the ensemble, 443 for a 12-stage phaser (the worst); 343 at most in the default cases |

The keys (`keys` table in plug.json, one row per key, retunable in the workbench; key = (note − 53) mod 24):

| Key | Type | Key | Type |
|---|---|---|---|
| F | **off** | F | phaser 4 |
| F# | jet flanger (slow, deep, ×¼) | F# | stereo phaser 4 |
| G | flanger | G | phaser 6 |
| G# | short flanger (metallic, ×2) | G# | stereo phaser 6 |
| A | through-zero flanger | A | phaser 8 |
| A# | **stereo flanger** (a fresh pattern's) | A# | stereo phaser 8 |
| B | stereo through-zero | B | phaser 12 |
| C | chorus | C | vibrato |
| C# | deep chorus (slow) | C# | stereo vibrato |
| D | wide chorus (2 voices) | D | deep vibrato |
| D# | shimmer chorus (fast, 2 voices) | D# | stereo phaser 12 |
| E | ensemble (3 voices, ×3) | E | doubler (2 short voices) |

Each row: `type` (off, flanger, through-zero, chorus, vibrato, phaser), `delay` and `depth` (the delay types' centre and
swing, ms), `voices` (chorus and vibrato taps, spread over the sweep), `stages`, `low` and `span` (the phaser's
allpasses, lowest corner and octaves above it), `spread` (the right channel's sweep ahead of the left, degrees),
`shape` (sine or triangle), `rate` (% of P1's), `mix` (the type's own wet part), `feedback` (% at P2's ends) and
`gain` (% to match the dry loudness). Velocity is ignored.

Preset ([presets.json](presets.json)): `orbit`, slot 0 index 0 (the only one the OP-Z applies on the tape): rate 90
(0.32 Hz), feedback 170 (a little positive), level 255 (only the modulated signal), pan centre.

Tests ([tests/](tests/)): `basic` (no note: the stereo flanger), `keys` (all 24 keys latched in turn), `feedback` (P2
across its range on the flanger and the phaser 8), `rate` (P1 across its range on the wide chorus and a phaser),
`drywet` (in the OS chain: level 255, 128, 0, then the off key), `mute`, `stopped` (live keys with the sequencer
stopped: the type stays after the note), `timing` (an FX timing outside the keys plays the default) and `extremes`
(every byte 0 and 255, every key, notes 0 and 127, 200 BPM, half gain).

In the workbench (`npm run bench`), the tape block has the tape's 24 keys named by the table, a 16-step grid (each
step plays the last key tapped: put a key on step 1 and another later to switch types within the pattern) and the
ducker.

## How it works

- **Replacing, not adding.** As gater: the OS scales every marked track's dry signal and FX sends by `1 − ducker` from
  the block after the ducker is set, and resets it only at boot
  ([dev/docs/host.md § Tape track](../../dev/docs/host.md#tape-track)). orbit sets the ducker to the level every block
  (ramped: a full swing in 32 ms; 0 when off or muted) and outputs `fx(in) × e`, with `e` the ducker it set one block
  earlier. The input goes through the drum/synth bus's soft clip (`x + (x − x³)/2`) first, as the dry signal does.
- **The latch.** `onNoteOn` writes the key into the tape's FX timing (sequencer keys 3 and 2 of track 10, as TE's
  delay does for FX1/FX2); `renderFX` reads it every block, so a pattern change switches type too, and a value outside
  the 24 keys plays the default.
- **Switching.** A new key fades the playing type into its own dry signal over 8 blocks (11.6 ms), takes the new
  row, and fades it in over 8 more once the ducker has (nearly) settled: the OS steps the ducker once per block, and
  those steps only cancel against the dry signal. The feedback fades with the type, so the line holds the plain input
  where the types meet. One type renders at a time.
- **Delay types** share one stereo line (2,048 frames, 46 ms, int16), written by the playing type with its first
  tap's feedback (`x + fb × tap`, soft-limited by `|fb| / 4 × u³`). Each tap reads with linear interpolation at
  `delay + depth × sweep`, the delays computed at the block's start and end and stepped per sample. Through-zero
  mixes a tap fixed at `delay` with one swept from 0 to twice that, so the comb passes through zero.
- **Phaser**: a chain of first-order allpasses `y = a (x − y₁) + x₁` (one multiply each, Q31 states at half scale,
  so low corners add no rumble), `a = (tan w − 1)/(tan w + 1)` with the corner swept exponentially from `low` over
  `span` octaves (at most 8.4 kHz), the chain's output fed back by P2 and mixed with the input.
- **Gains.** The fade, the type's mix, the ducker and TE's balance × `gain` fold into a dry and a wet coefficient per
  channel, computed per block and stepped per sample. The audio runs in Q15 with 16 × 16 multiplies; the return goes
  through a soft limit (unity to −6 dBFS, full scale at 1.5) so a phaser's spikes and high feedback round off
  instead of clipping.
