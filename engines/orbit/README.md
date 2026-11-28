# orbit

Modulation for the tape track: a flanger, through-zero flanger, chorus, ensemble, vibrato or phaser on the tracks
marked for tape, the type picked with the tape's keys and kept until the next key, so notes on the tape's sequencer
switch it on any step. P1 sets the sweep's rate, P2 the feedback (or the depth on chorus types), pan the stereo spread,
and the tape's play mode whether notes restart the sweep, gate the effect or lock the sweep to the beat.

| | |
|---|---|
| Kind | effect for the **tape track** only (`trackmask` 1024 = 0x400, `"tape": true`, flags `0x10`: P2's centre cue, which the tape shows anyway; P1 never gets one there). Install it into a tape slot (2–14) and pick it with tape + its black key; slot 1 keeps TE's tape. Experimental: an effect on tape has not been heard on an OP-Z yet (H-R2) |
| Slot | 19 (10 KB) |
| Plug id | 62908 (test), version 5 |
| Input | the tracks marked for tape (shift + track while on the tape track), at full level |
| Keys | **latch**: a key (live or a note on a tape step) picks a type and it stays until the next key. The first key (F) is **off**. The key is stored as the tape's FX timing, so each pattern keeps its own, a restart keeps it, and the OS lights it; a fresh pattern holds 5 (A#), the flanger |
| Play mode | the tape track's note style (hold track + blue dial; the preset: mono), which nothing else reads on the tape. **retrig**: every note restarts the sweep at its bottom (a jet swoosh per hit). **mono**: the sweep runs free. **gate**: the type plays only while a note lasts (a held key, or a step's note length), restarting its sweep, and the tracks pass between notes. **loop**: the sweep locked to the sequencer, one cycle per power of two of steps (1 step to 16 bars) nearest P1 × the key's rate at the tempo, its bottom on the pattern's first step; free at that rate while stopped. A restart or the sequencer's position glides the sweep there (11.6 ms, the tweak `glide`) while the type sounds, at once while it rests. Unproven on a device: that the dial writes byte 17 on the tape |
| P1 **rate** | the sweep's speed: 0.05 Hz at 0 to 10 Hz at 255 (exponential; the preset: 0.32 Hz); each key scales it (×¼ for the jet flanger up to ×4 for the vibratos); in loop mode rounded to a power of two of steps |
| P2 **feedback / depth** | **flanger, through-zero, phaser: feedback**, bipolar around the centre cue: full negative at 0 (hollow), none at 128, full positive at 255 (resonant, metallic), up to each key's feedback (95 % for the flangers, 50–80 % for the phasers); a soft limit in the loop keeps it from running away. **Chorus, ensemble, doubler, vibrato: depth**: near no sweep at 0 (1/16 of the key's), the key's at the centre, the widest the delay allows at 255 (down to 0 ms and up to twice the delay) |
| Pan **spread** | the right channel's sweep against the left: 0 mono (both sides sweep together), 128 a quarter turn (90°), 255 opposite (180°) |
| Level | **dry/wet**: 0 the marked tracks as without tape, 128 half and half, 255 only the modulated signal (each type mixes its own dry part, as a flanger or phaser must). It is the tape **ducker**: orbit takes the marked tracks' dry signal away by that much and plays the modulated signal in its place, so nothing doubles and the loudness holds |
| Filter, resonance, FX1/FX2 sends | the tape's own, on the return (with the level up, the tape's sends replace the marked tracks' own) |
| Mute | muting the tape lets the marked tracks through, unmodulated |
| Memory | 16 KB (`memRequest`): two mirrored 46 ms lines and the phaser's states; nothing cleared (the first 32 blocks only refill the lines) |
| CPU | `opz cycles` (cycles per sample, steady / with feedback, then the worst block: a fade, the gain or the level moving the mix): chorus and vibratos 78, worst 88; flangers 77 / 120, worst 131; through-zero 88 / 126, worst 142; wide chorus and doubler 128, worst 131; ensemble and chorale 162, worst 183; phaser 2 95 / 137, worst 155; phaser 4 126 / 175, worst 183; off 17. Retrig and gate cost about 2 more; loop 12–14 more in `opz cycles` (worst 197–198 on the ensemble and phaser 4), ~5 of it the bench's emulated sequencer reads (one load each on the device). The effect budget (target 150, at most 200 in a block): the ensemble, the chorale and the phasers with feedback pass 150, every block stays under 200 (tight). v3 peaked at 248 (phaser 4 fading), the same sound. Where these sit against TE's own engines: [dev/docs/cpu.md](../../dev/docs/cpu.md) |

The keys (`keys` table in plug.json, one row per key, retunable in the workbench; key = (note − 53) mod 24):

| Key | Type | Key | Type |
|---|---|---|---|
| F | **off** | F | phaser 2 (one gentle notch) |
| F# | jet flanger (slow, deep, ×¼) | F# | slow phaser 4 (×¼) |
| G | soft flanger (sine, less feedback) | G | phaser 4 |
| G# | short flanger (metallic, ×2) | G# | fast phaser 4 (×4) |
| A | through-zero flanger | A | wide phaser 4 (from 150 Hz, 5 octaves) |
| A# | **flanger** (a fresh pattern's) | A# | deep phaser 4 (from 100 Hz, more feedback) |
| B | slow through-zero (×½) | B | high phaser 4 (from 800 Hz) |
| C | chorus | C | vibrato (×4) |
| C# | deep chorus (×½) | C# | slow deep vibrato |
| D | wide chorus (2 voices) | D | deep vibrato (×4) |
| D# | shimmer chorus (2 voices, ×4) | D# | chorale (a 3-voice vibrato) |
| E | ensemble (3 voices, ×3) | E | doubler (2 short voices) |

Each row: `type` (off, flanger, through-zero, chorus, vibrato, phaser), `delay` and `depth` (the delay types' centre and
swing, ms; on chorus types the depth P2's centre gives), `voices` (chorus and vibrato taps, spread over the sweep),
`stages`, `low` and `span` (the phaser's allpasses, 1 to 4, lowest corner and octaves above it), `shape` (sine or triangle),
`rate` (% of P1's), `mix` (the type's own wet part), `feedback` (% at P2's ends, flanger, through-zero and phaser) and
`gain` (% to match the dry loudness). Velocity is ignored.

Preset ([presets.json](presets.json)): `orbit`, slot 0 index 0 (the only one the OP-Z applies on the tape): rate 90
(0.32 Hz), P2 128 (each key as tuned: no feedback, the key's depth), pan 128 (90° spread), level 255 (only the
modulated signal), play mode mono (byte 96).

Tweak: `glide` (1.5 to 46 ms, 11.6 ms), how long a restart or the sequencer's position takes to reach the sweep.

Tests ([tests/](tests/)): `basic` (no note: the flanger), `keys` (all 24 keys latched in turn), `feedback` (P2 across
its range on the flanger and the deep phaser 4), `depth` (P2 across its range on the chorus and the deep vibrato),
`rate` (P1 across its range on the wide chorus and a phaser), `spread` (pan across its range on the flanger, the
chorus and the wide phaser 4), `drywet` (in the OS chain: level 255, 128, 0, then the off key), `mute`, `stopped` (live
keys with the sequencer stopped: the type stays after the note), `timing` (an FX timing outside the keys plays the
default), `modes` (retrig, gate and loop on the flanger) and `extremes` (every byte 0 and 255, every key, notes 0 and
127, 200 BPM, half gain). The others play mono.

In the workbench (`npm run bench`), the tape block has the tape's 24 keys named by the table, a 16-step grid (each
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
  delay does for FX1/FX2); `renderFX` reads it every block, so a pattern change switches type too, and a value outside
  the 24 keys plays the default.
- **Play modes** (`params[17] >> 29`, zones of 64 as TE's drum sampler reads them). The sweep's phase lives in the
  state and the block's end follows it (its start is the last block's end), so moving it never clicks: a restart
  (retrig and gate notes) or the sequencer's position (loop) sets a destination that moves with the sweep, and the
  phase glides there in 2^`glide` steps while the type sounds, or jumps while it rests at its dry signal. Loop counts
  the steps since play (keys 6 and 7, the tempo read only when the tick moves), runs at the locked rate and, at each
  tick, pulls the phase an eighth of the way to the tick's place (half a block after it, as the tick read is one
  ahead); farther than 1/32 of a turn it glides. Gate holds the type at its dry signal between notes, with the ducker
  at the level (a repeated note's late release is ignored, as gater's). `sweep()` is compiled for size: the slot is
  full (10,100 of 10,240 bytes).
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
- **Phaser**: a chain of up to 4 first-order allpasses `y = a (x − y₁) + x₁` (two notches at most; each stage costs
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
