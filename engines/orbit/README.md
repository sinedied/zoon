# orbit

Modulation for the tape track: a chorus, ensemble, vibrato, flanger, through-zero flanger or phaser on the tracks marked
for tape, the type picked with the tape's keys and kept until the next key, so notes on the tape's sequencer switch it
on any step. The choruses sit to the left, the flangers and phasers to the right, and up an octave the same types
drift like a worn tape. P1 sets the sweep's rate, P2 the depth (or the feedback on flangers and phasers), pan the
stereo spread, and the tape's play mode whether notes restart the sweep or gate the effect.

| | |
|---|---|
| Kind | effect for the **tape track** only (`trackmask` 1024 = 0x400, `"tape": true`, flags `0x10`: P2's centre cue, which the tape shows anyway; P1 never gets one there). Install it into a tape slot (2–14) and pick it with tape + its black key; slot 1 keeps TE's tape. Experimental: installed on an OP-Z; raise `engine_version` and `plug.version` with every binary change |
| Slot | 19 (10 KB) |
| Plug id | 62908 (test), version 7 (v7: the key's LED comes back after the sequencer's resets, the glide fixed at 11.6 ms; v6: the key map below, drifting sweeps, the flanger reaching the jet, no loop mode; patterns saved with v5 hold other types) |
| Input | the tracks marked for tape (shift + track while on the tape track), at full level |
| Keys | **latch**: a key (live or a note on a tape step) picks a type and it stays until the next key. The first key (F) is **off**. The key is stored as the tape's FX timing, so each pattern keeps its own, a restart keeps it, and the OS lights it (every note relights it, as TE's delay does); a fresh pattern holds 5 (A#), the chorale |
| Play mode | the tape track's note style (hold track + blue dial, in thirds as its LED; the preset: mono), which nothing else reads on the tape. **retrig**: every note restarts the sweep at its bottom (a jet swoosh per hit). **mono**: the sweep runs free. **gate**: the type plays only while a note lasts (a held key, or a step's note length), restarting its sweep, and the tracks pass between notes. A restart glides the sweep there (11.6 ms) while the type sounds, at once while it rests |
| P1 **rate** | the sweep's speed: 0.05 Hz at 0 to 10 Hz at 255 (exponential; the preset: 0.32 Hz); each key scales it (×1 for the flangers and phasers up to ×4 for the vibrato) |
| P2 **depth / feedback** | **doubler, choruses, ensemble, chorale, vibrato: depth**: near no sweep at 0 (1/16 of the key's), the key's at the centre, the widest the delay allows at 255 (down to 0 ms and up to twice the delay). **Flangers, through-zero, phasers: feedback**, bipolar around the centre cue: full negative at 0 (hollow), none at 128, full positive at 255 (resonant, metallic), up to each key's feedback (95 % for the flangers, 50–75 % for the phasers); a soft limit in the loop keeps it from running away. The flanger with P1 slow (about 23) and P2 near 255 is v5's jet flanger |
| Pan **spread** | the right channel's sweep against the left: 0 mono (both sides sweep together), 128 a quarter turn (90°), 255 opposite (180°) |
| Level | **dry/wet**: 0 the marked tracks as without tape, 128 half and half, 255 only the modulated signal (each type mixes its own dry part, as a flanger or phaser must). It is the tape **ducker**: orbit takes the marked tracks' dry signal away by that much and plays the modulated signal in its place, so nothing doubles and the loudness holds |
| Filter, resonance, FX1/FX2 sends | the tape's own, on the return (with the level up, the tape's sends replace the marked tracks' own) |
| Mute | muting the tape lets the marked tracks through, unmodulated |
| Memory | 16 KB (`memRequest`): two mirrored 46 ms lines and the phaser's states; nothing cleared (the first 32 blocks only refill the lines) |
| CPU | `opz cycles` (cycles per sample, steady / with feedback, then the worst block: a fade, the gain or the level moving the mix): off 17; chorus and vibrato 80, worst 88; doubler and wide chorus 131, worst 131; ensemble and chorale 162, worst 181; flangers 78 / 124, worst 132; through-zero 90 / 128, worst 148; phaser 2 92 / 144, worst 154; phaser 4 and the high phaser 150 / 181, worst 181. Drifting, 2–3 more (the drifting ensemble's worst block 184). Retrig and gate about the same. The effect budget (target 150, at most 200 in a block): the 3-voice types and the 4-stage phasers pass 150 (tight), every block stays under 185. Against v5: the 3-voice types' worst block 183 → 181, phaser 4's 183 → 181, but its steady cost 128 → 150 (GCC's registers: the variant that keeps every block lowest). Where these sit against TE's own engines: [dev/docs/cpu.md](../../dev/docs/cpu.md) |

The keys (`keys` table in plug.json, one row per key, retunable in the lab; key = (note − 53) mod 24). Neighbouring
keys stay in one family; the lower octave sweeps smoothly, the upper one drifts:

| Key | Lower octave | Upper octave |
|---|---|---|
| F | **off** | high phaser (from 800 Hz; no drifting version) |
| F# (1/6) | doubler (2 short voices) | drift doubler |
| G | chorus | drift chorus |
| G# (2/7) | wide chorus (2 voices) | drift wide chorus |
| A | ensemble (3 voices) | drift ensemble |
| A# (3/8) | **chorale** (3 voices, all wet; a fresh pattern's) | drift chorale |
| B | vibrato (×4) | warble |
| C | flanger (the jet's range: 0.2–7.8 ms) | drift flanger |
| C# (4/9) | short flanger (metallic, ×2) | drift short flanger |
| D | through-zero flanger | tape flange |
| D# (5/0) | phaser 2 (one gentle notch) | drift phaser 2 |
| E | phaser 4 (from 150 Hz, 5 octaves) | drift phaser 4 |

Each row: `type` (off, flanger, through-zero, chorus, vibrato, phaser), `delay` and `depth` (the delay types' centre and
swing, ms; on chorus types the depth P2's centre gives), `voices` (chorus and vibrato taps, spread over the sweep),
`stages`, `low` and `span` (the phaser's allpasses, 2 or 4, lowest corner and octaves above it), `shape` (sine,
triangle or drift), `rate` (% of P1's), `mix` (the type's own wet part), `feedback` (% at P2's ends, flanger,
through-zero and phaser) and `gain` (% to match the dry loudness). Velocity is ignored.

Preset ([presets.json](presets.json)): `orbit`, slot 0 index 0 (the only one the OP-Z applies on the tape): rate 90
(0.32 Hz), P2 128 (each key as tuned: no feedback, the key's depth), pan 128 (90° spread), level 255 (only the
modulated signal), play mode mono (byte 128).

Tests ([tests/](tests/)): `basic` (no note: the chorale), `keys` (all 24 keys latched in turn), `feedback` (P2 across
its range on the flanger and phaser 4), `depth` (P2 across its range on the chorus and the vibrato), `rate` (P1
across its range on the wide chorus and phaser 4), `spread` (pan across its range on the flanger, the chorus and
phaser 4), `drift` (the warble, the tape flange, the drifting phaser 4, the drifting chorale retriggered), `drywet`
(in the OS chain: level 255, 128, 0, then the off key), `mute`, `stopped` (live keys with the sequencer stopped: the
type stays after the note), `timing` (an FX timing outside the keys plays the default), `modes` (retrig, gate and
mono on the flanger) and `extremes` (every byte 0 and 255, every key, notes 0 and 127, 200 BPM, half gain). The others
play mono.

In the lab (`npm run lab`), the tape block has the tape's 24 keys named by the table, a 16-step grid (each
step plays the last key tapped for one step: put a key on step 1 and another later to switch types within the
pattern), the play mode and the ducker.

## How it works

- **Replacing, not adding.** As gater: the OS scales every marked track's dry signal and FX sends by `1 − ducker` from
  the block after the ducker is set, and resets it only at boot
  ([dev/docs/host.md § Tape track](../../dev/docs/host.md#tape-track)). orbit sets the ducker to the level every block
  (ramped: a full swing in 32 ms; 0 when off or muted) and outputs `fx(in) × e`, with `e` the ducker it set one block
  earlier. The return goes through the drum/synth bus's soft clip (`x + (x − x³)/2`), as the dry signal does, so the
  level keeps the loudness; the same curve rounds off a phaser's spikes and resonant feedback.
- **The latch.** `onNoteOn` writes the key into the tape's FX timing (sequencer keys 3 and 2 of track 10, as TE's
  delay does for FX1/FX2). Key 3, the flag that lights the timing's key, is set on every note (the plug switch's 255
  and the held notes the OS sends again included), as TE's delay and fdnreverb do: the sequencer's resets clear it,
  and only a new key would set it again otherwise. `renderFX` reads the timing every block, so a pattern change switches type too, and a value outside
  the 24 keys plays the default.
- **Play modes** (byte 17 in thirds, `((params[17] >> 23) × 3) >> 8`, as the tape dial's LED: retrig, mono, gate). The
  sweep's phase lives in the state and the block's end follows it (its start is the last block's end), so moving it
  never clicks: a restart (retrig and gate notes) sets a destination that moves with the sweep, and the phase glides
  there in 8 steps (11.6 ms) while the type sounds, or jumps while it rests at its dry signal. Gate holds the type at
  its dry signal between notes, with the ducker at the level (a repeated note's late release is ignored, as gater's).
- **Drift** (the upper octave, `shape` drift): 5/8 of the sweep's sine plus 3/8 of a second sine on its own phase,
  running at ~0.617 × the first (shifts only) and never reset, the right channel's at −spread, shared by the voices.
  The companion is slower so the wobble never moves the pitch faster than the plain sweep would; the sum wanders
  without repeating and stays within ±1. A fresh sweep (a new key, a jump at rest) holds its end over the first
  block, where the type fades in from its dry signal anyway.
- **Switching.** A new key fades the playing type into its own dry signal over 8 blocks (11.6 ms), takes the new
  row, and fades it in over 8 more once the ducker has (nearly) settled: the OS steps the ducker once per block, and
  those steps only cancel against the dry signal. The feedback and its soft limit fade with the type, so the line
  holds the plain input where the types meet. One type renders at a time.
- **Delay types** read one line per channel (2,048 frames, 46 ms, int16), mirrored (each frame written at `w` and
  `w + 2048`) so a tap reads backwards from the write head without wrapping, walked by plain pointers (a 64-frame
  block never wraps). The playing type writes it with its first tap's feedback (`x + fb × tap`, soft-limited by
  `|fb| / 4 × u³`) where it has one. Each tap reads with linear interpolation (one multiply) at
  `delay + depth × sweep`, its delay in Q15 frames computed at the block's end (the start is the last block's end)
  and stepped per sample. Through-zero mixes a tap fixed at `delay` with one swept from 0 to twice that, so the comb
  passes through zero.
- **Phaser**: a chain of 2 or 4 first-order allpasses `y = a (x − y₁) + x₁` (two notches at most; each stage costs
  ~16 cycles per sample, the classic 4-stage sound for the least), one 32 × 16 multiply each: the coefficient in Q15
  (three instructions on the Blackfin instead of six), the Q31 states at half scale (at low corners, where the poles
  sit near DC, a 16-bit signal's error came out at −39 dBFS under a −26 dBFS signal), `a = (tan w − 1)/(tan w + 1)` with the corner swept exponentially from `low` over `span` octaves
  (at most 8.4 kHz), the chain's output fed back by P2 and mixed with the input.
- **Gains and cost.** The fade, the type's mix, the ducker and the tape's gain fold into a dry and a wet coefficient
  computed per block. Each type renders one channel at a time in a loop specialised for its taps, its feedback (none
  at P2's centre), through-zero, and whether the coefficients move this block (a fade, the gain or the level: they
  then step per sample, else they hold); the phaser's chain unrolled for 2 and 4 stages. Audio in Q15 with 16 × 16
  multiplies; no division, no buffer clearing. On the Blackfin a few multiplies are inline asm, with the same bits
  as their C (which opzsim and the goldens run; the device build's output hashes match a copy with the asm off on
  every key): a mix sums in the accumulator and saturates once on the way out, reading the per-block coefficients'
  top halves where they sit (no shift per sample while they ramp); the clip's cube is a truncated 16-bit square;
  the taps' delays are Q16, so the interpolation multiplies the fraction as an unsigned half, without a mask; the
  lines take two frames per store.
