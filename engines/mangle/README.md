# mangle

A glitch multi-effect for the tape track, after dblue's Glitch: every key plays its own effect on the tracks marked
for tape while it is held, live or from notes on the tape's sequencer (a step and its length), from retrigger, roll,
reverser, tape stop and scratch to delay, gater, distortion, lofi and a random key. P1 and P2 mean what each effect
needs; with no note the marked tracks pass untouched.

| | |
|---|---|
| Kind | effect for the **tape track** only (`trackmask` 1024 = 0x400, `"tape": true`, flags `0x10`: P2's centre cue). Install it into a tape slot (2–14) and pick it with tape + its black key; slot 1 keeps TE's tape. In development: an effect on tape has not been heard on an OP-Z yet (H-R2) |
| Slot | 2 (50 KB; op-free's last slot, taken when zoon's range ran out: [dev/sdk/memory-slots.md](../../dev/sdk/memory-slots.md)) |
| Plug id | 62916, version 1 |
| Input | the tracks marked for tape (shift + track while on the tape track), at full level |
| Keys | **momentary**: an effect plays from its note's start to its end (a held key, or a step's length on the tape's sequencer), then the marked tracks pass again. The last note wins; the same key struck again restarts its effect from there (a new capture). Delay, reverse delay and comb ring out after their note; any other key cuts their tail, the first key (F, no effect) too |
| P1, P2 | per key, below. Lengths are synced to the tempo (16ths, triplets T, dotted); a P1 or P2 step lock gives each step its own |
| Level | **dry/wet** while an effect plays: 0 the marked tracks as without tape, 255 only the effect. It is the tape **ducker**: mangle takes the marked tracks' dry signal away by that much and plays the effect in its place, so nothing doubles. With no effect playing the ducker is 0 and mangle returns nothing |
| Pan | the return's left/right balance (TE's law) |
| Filter, resonance, FX1/FX2 sends | the tape's own, on the effect only (they don't touch the marked tracks while no effect plays) |
| Mute | muting the tape lets the marked tracks through, clean |
| Velocity | ignored |
| Memory | 1.5 MB of the tape's 2 MB pool (`memRequest`): a 5.9 s tape ring and a 3 s echo line, nothing cleared |
| CPU | `opz cycles` (cycles per sample; target 150, 200 at the worst): no effect 13; while an effect plays 42–129 by key and knobs, 182 in its worst block (a switch or a start: the fade's two returns). Per key below |

The keys (`keys` table in plug.json, one row per key, retunable in the workbench; key = (note − 53) mod 24). The lower
octave replays the tape (the last seconds of the marked tracks), the upper one echoes and processes them:

| Key | Effect | P1 | P2 |
|---|---|---|---|
| F | **no effect** | | |
| F# | **retrigger**: the slice at the note's start, repeated | length 1/64 … 1/2 | pitch per repeat −12 … +12 st (centre none) |
| G | **roll**: a repeat that keeps getting shorter | first repeat 1/32 … 1/4 | each repeat ×1 … ×½ (to 9 ms) |
| G# | **reverser**: the last chunk, backwards, chunk after chunk | chunk 1/32 … 1 bar | speed ½× … 1× (centre) … 2× |
| A | **shuffler**: slices of the last 8 played out of order | slice 1/64 … 1/4 | chaos: 25 % … every slice (centre), then reversed, double and half-speed slices too |
| A# | **stretcher**: slow motion, the pitch kept | speed ½ … 1/16 | grain 10 … 150 ms |
| B | **freeze**: the instant at the note's start, held | grain 20 … 500 ms | spread 0 … 1 s around it |
| C | **tape stop** | stop 1/32 … 2 bars | brakes late (left) … linear (centre) … early (right) |
| C# | **backspin**: spun back, slowing to a stop | length 1/16 … 1 bar | speed 1× … 4× backwards |
| D | **scratch**: back and forth behind the note's start | one stroke 1/2 … 1/32 | depth 5 … 200 ms |
| D# | **pitch shift** | window 10 … 100 ms | −12 … +12 st (centre unison) |
| E | **cloud**: grains from the last half second | grain 10 … 200 ms | pitch scatter 0 … ±12 st, up to half the grains backwards |
| F | **modulation**: chorus or flanger | rate 0.05 … 10 Hz | chorus, deeper to the left; flanger (centre), more feedback to the right |
| F# | **delay** | time 1/64 … 1/2 | feedback 0 … 95 %, darker repeats |
| G | **reverse delay**: each chunk echoed backwards | chunk 1/16 … 1/2 | feedback 0 … 95 % |
| G# | **comb**: a pitched resonance | pitch C1 … C6 | feedback −95 % (hollow) … +95 % (ringing) |
| A | **gater** | rate 1/4 … 1/64 | open 10 … 90 %, edges from 1 ms to a swell |
| A# | **tremolo/pan** | rate 1 bar … 1/32 | tremolo (left), half each (centre), auto-pan (right) |
| B | **distortion** (its level held) | drive 0 … +40 dB | soft clip … hard clip (centre) … wavefolder |
| C | **lofi** | bits 16 … 2 | sample rate 44.1 … 1 kHz |
| C# | **ring mod** | 20 Hz … 4 kHz | glides over a bar: down 3 octaves (left) … none (centre) … up (right) |
| D | **freq shifter** (mono) | feedback 0 … 90 % | shift −2 kHz … 0 (centre) … +2 kHz, finer near the centre |
| D# | **filter sweep** over the note | sweep 1/16 … 4 bars | low-pass closing 15 kHz → 150 Hz (left), high-pass opening 20 Hz → 6 kHz (right); resonance grows towards each end |
| E | **random**: an effect per step | chance per step, never … always | seed: each value its own sequence |

CPU per key (`opz cycles` on a copy with the key held, steady by P1/P2 / worst block): retrigger 47–89 / 116, roll
47–64 / 112, reverser 56–72 / 170, shuffler 47–59 / 111, stretcher 54–76 / 106, freeze 54 / 106, tape stop 42–43 /
96, backspin 42–43 / 95, scratch 62 / 115, pitch shift 43–109 / 115, cloud 43–102 / 117, modulation 105–111 / 164,
delay 102–118 / 154, reverse delay 109–113 / 161, comb 119–122 / 174, gater 79–86 / 138, tremolo/pan 49 / 102,
distortion 59–119 / 172, lofi 50–59 / 112, ring mod 54 / 107, freq shifter 129 / 181, filter sweep 107–118 / 171,
random up to 129 / 182. The stock `opz cycles` cases: 13 without notes, 130 / 176 with notes switching effects every
four blocks. Where these sit against TE's own: [dev/docs/cpu.md](../../dev/docs/cpu.md).

**Random** draws on every step its key is held: with P1's chance an effect (each row weighted by its `chance`
column) with its own random P1 and P2, else nothing. The draws follow the sequencer's step and P2, so a pattern plays
the same glitches on every loop; turn P2 for others.

Each row: `type` (the effect: rearrange the keys in the workbench), `chance` (random's weight) and `gain` (% to match
the dry loudness).

Preset ([presets.json](presets.json)): `mangle`, slot 0 index 0 (the only one the OP-Z applies on the tape): P1 128,
P2 128 (the centre: every effect's middle setting), pan 128, level 255 (only the effect while one plays).

Tests ([tests/](tests/)): `basic` (retrigger, delay with its tail, tape stop, the dry signal between), `tape` (the 11
tape effects), `echoes` (modulation, delay, reverse delay and comb, with their tails), `processors` (the 7
processors), `random` (16 steps of draws), `switch` (effects back to back, the same key on consecutive steps, a tail
cut by the no-effect key), `drywet` (in the OS chain: level 255, 128, 0, 255), `mute`, `stopped` (live keys, the
sequencer stopped), `extremes` (every key with P1 and P2 at 0, then 255, back to back), `slow` (40 BPM, the longest
lengths) and `fast` (200 BPM, the shortest).

In the workbench (`npm run bench`), the tape block has the 24 keys named by the table and a 16-step grid: put keys on
steps, their length is the effect's.

## How it works

- **Passing, then replacing.** With no effect playing mangle sets the ducker to 0 and returns nothing, so the marked
  tracks pass as without tape (the tape's filter and sends don't touch them). A note ramps the ducker to the level
  over 4 blocks while the return carries the dry signal, `shape(x) − shape((1 − e) x)` with `shape` the drum/synth
  bus's soft clip (`x + (x − x³)/2`): with the ducked dry signal through the bus it sums to the undisturbed one
  whatever the ducker's step (the OS applies a ducker one block late, constant over a block:
  [dev/docs/host.md § Tape track](../../dev/docs/host.md#tape-track)). Once the ducker holds, the return crossfades into
  the effect over two blocks (2.9 ms, a smoothstep). A release crossfades back to the dry signal, then ramps the
  ducker to 0. A different key fades the playing effect out the same way first (latency: two blocks); the same key
  restarts in place.
- **The tape ring** records the marked tracks all the time (1 MB: 2¹⁸ frames, 5.9 s, both channels in a word, Q15)
  and every tape effect reads it. Retrigger, roll, reverser, shuffler and the varispeed effects (tape stop,
  backspin, scratch) read it through two playheads: a head that jumps hands its old position to the second one, which
  fades out over 128 samples (a smoothstep), so a slice edge never clicks. Whole frames at 1× are copied, anything
  else is interpolated. A stretcher, freeze, cloud or pitch shift plays two grains with triangle windows half a grain
  apart. An effect that holds old audio (retrigger, freeze…) stops the ring before it would overwrite it, past
  ~5.8 s.
- **The echo line** (512 KB, 3 s) is written only while an echo effect plays; its taps read nothing written before
  the effect started (the first echo comes a delay after the note), the send ramps over two blocks, and an echo's
  tail holds the ducker until it falls below −54 dBFS for 16 blocks after a whole echo.
- **Freq shifter**: Niemitalo's 90° allpass pair (four second-order sections each, the two chains as the two lanes of
  one vector register; in z⁻² so the even and odd samples run separate states), rounded multiplies (truncation left a
  DC that leaked the carrier at −30 dB), rotated by a sine from the OS's table. Image rejection ~−50 dB, noise
  ~−70 dBFS.
- **Filter sweep**: Zavalishin's trapezoidal state-variable filter in Simper's form, stable at any cutoff at the sample
  rate (`v1 = c² D ic1 + s c D v3`, `v2 = ic2 + g v1`, with `s, c = sin, cos (π f / fs)` and `D = 1 / (1 + k s c)`: one
  reciprocal per block), Q31 states, three 32 × 16 multiplies per channel.
- **Cost**: everything runs on frames as the Blackfin's 2 × 16 vectors (one instruction for both channels: an
  interpolation in three, the soft clip in six), with the host's copy of the same arithmetic for the simulator. One
  effect renders per block. Integers only, no division in the sample loop, nothing cleared.
