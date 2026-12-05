# rebound

A stereo ping pong delay for FX1 and FX2: each echo bounces to the other side, timed by the FX track like the OP-Z's
own delay. Feedback runs from one echo to endless trails, then runaway and hold; P2 narrows the stereo image left of
its centre and adds tape flutter and chorus drift right of it; the filter darkens or thins the trails a little more
with each repeat.

| | |
|---|---|
| Kind | effect: FX1, FX2 (`trackmask` 768 = 0x300), flags 0x30: P2 bipolar (the centre LED cue), the sends squared (as for TE's delay) |
| Slot | 25 (10 KB; 7.8 KB used) |
| Name | **rebound** in the apps; the device file stays `engines/pingpong.engine` (`plug.json` `name`) so that new versions update the version 1 tried on an OP-Z in place (on the device an engine is its path; slot 25 and plug id 62902 are `pingpong`'s, as the status table and `dev/sdk/memory-slots.md` say) until the rename below |
| Plug id | 62902, version 14 |
| Keys (time) | the FX track's timing, as TE's delay: hold the FX track and press a key (white keys 1/128 to 4 bars, black keys 1 to 10 sixteenths), or play notes 53–76 on it (every note relights the key, as TE's delay does); at the project tempo, which pitch bend pushes by up to 64 BPM. Changes glide over ~0.37 s. Up to 11.88 s on FX1, 1.48 s on FX2 (its smaller pool): longer times clamp |
| P1 **feedback** | 0–253: one echo to long trails, up to 0.96 per echo. **254, runaway**: unity feedback with the input still in; the loop's low cut, soft clip (at least `x − x³/3`) and low-pass shape a bounded dub build-up that keeps going after the input stops. **255, hold**: the input fades out over a block (1.5 ms) and the lines copy each other bit for bit while new sounds pass by; turn it down to let the trail decay and the input back in. The sending tracks still play dry (see the freeze below) |
| P2 **width** | bipolar, a plain ping pong at the centre. Left of it, the stereo depth: both echoes in the middle at 0 (mono) to hard left and right at the centre. Right of it, a tape flutter on both taps and each side's own chorus drift (the second side 1.31 × faster), rising to the `flutter` and `chorus` tweaks at 255: the repeats waver and the sides detune |
| Filter | the OS track filter on the echoes (it runs after every FX engine; the filter-page flag acts on instruments only), and the loop's filters follow it, so each repeat is filtered once more. Centre (bytes 118–139): the loop flat but for `lowcut`. Left: the loop's low-pass at the OS low-pass's real −3 dB, no lower than `floor`; at resonance 0 (Q 0.2) ~2.3 octaves below the OS label (6.4 kHz at byte 112, 1.4 kHz at 96, 540 Hz at 80, labelled 16.5, 6.5 and 2.6 kHz), higher with resonance (at 25 %, Q 1: 1.3 kHz at 64, 7.9 kHz at 96): darker repeats. Right: the loop's low cut at the OS high-pass's label once above `lowcut` (150 Hz at 170, 520 Hz at 192, 1.8 kHz at 213, 8.4 kHz at 240): thinner repeats |
| Resonance | the OS filter's only |
| LFO | every target but pitch and attack: P1 (down from 255, a hold lets go and comes back), P2, filter (the loop's too), resonance, level, and **pan: the time**, by up to `lfo_time` both ways (a sine: vibrato, a square: jumps; the depth down inverts it). Pan because on FX1/FX2 the OS pins it to its centre whatever the pattern holds, so it swings both ways in every project; attack only moves from its stored byte (0 in most; versions 5 to 10 read it), and the pitch word only reaches instrument voices |
| Pan, level | pinned at centre and full by the OS on FX tracks; only the LFO moves them. The echoes stay centred; level × the FX track's mixer level and mute is the output. Wet only: the OS adds the dry signal by the FX track's dry level (byte 12, 255 in the presets) |
| Memory | asks for 2 MB (`memRequest`): two lines of 11.88 s on FX1; FX2's 256 KB pool gives 1.48 s each |
| CPU | `opz cycles` (target 150, 200 at the worst), steady / worst block: 72 / 75 at P2's centre (78 once the line is full), 76 / 79 full modulation (87 full line), 83 / 86 left of the centre (89 full line); 64–74 holding, 104 in a block fading into or out of a hold; the filter at either end adds 2–3 (worst real steady LP + stereo/mod + LFO: 90–94) |

**A clean freeze**: the OS mixes each sending track's dry signal by the FX track's **dry level** (255, send/return, in
the presets), which an engine can't change. For hold to play the loop alone, set it to 0 %: the send then crossfades
each track's dry signal into rebound (`dry × (1 − send²)`: gone at a full send, three quarters left at half), so the
tracks only sound through the echoes, and at P1 255 only the loop sounds.

Tweaks (plug.json, live in the lab; constants on the device):

| Tweak | Default | |
|---|---|---|
| start | left | the first echo's side |
| offset | 100 % | the second side's delay against the first: 75 or 150 for a swung or dotted feel |
| saturation | 30 % | soft clip in the loop (`y − d·y³/3`): rounder repeats at high feedback; at least 100 % at P1 254 |
| lowcut | 100 Hz | a one-pole high-pass in the loop, 0–500 Hz (0: off unless the filter's right side asks for one), once per round trip: repeats thin out instead of piling up low end |
| floor | 500 Hz | the lowest the loop's low-pass goes, 100–2000 Hz: the darkest single pass (the trails still darken repeat after repeat) |
| flutter | 0.10 ms | P2's flutter on both taps at its top: a 6.5 Hz drift of the time, a gentle warble (±7 cents) |
| chorus | 1.5 ms | each side's own drift at P2's top |
| chorus_rate | 0.42 Hz | the start side's chorus rate; the other side runs 1.31 × faster |
| lfo_time | 5.0 ms | how far the LFO on pan moves the time, either way |

The drift (flutter, chorus, the LFO's push; the push earlier first) is clamped to what the shortest delay leaves: at
the shortest times (1/128 at fast tempos) the modulation gets shallower instead of reading ahead of the write head.

Presets ([presets.json](presets.json)), slot 0: `rebound` (index 0, applied when the plug is chosen: P1 130, P2 at the
centre), `dub` (P1 225, a little flutter and chorus, the OS filter at 2.5 kHz), `bright taps` (short) and `mod` (P1
189, full modulation).

Tests ([tests/](tests/)): `basic` (clicks at the default 3/16; feedback, P2 and the LFO on pan swept), `timing` (FX
track notes, 1/128 to 4 bars), `tempo` (180 BPM, then bend), `fx2` (runaway and full modulation on FX2, clamped to
1.48 s), `extremes` (every knob at 0 then 255 on a full-scale sweep, the shortest and longest timings, half gain, bend
both ways, the LFO on level, the filter at 25 Hz, notes latching pan 0), `wrap` (4 bars at 100 BPM for 20 s: reads
across the wrap), `lowcut` (a 5 Hz rumble stays ~25 dB down), `hold` (bit for bit, later clicks kept out), `runaway`
(builds up, stays bounded), `stereo` (P2 0, 64, 128: L/R correlation 1, 0.63, 0), `modulation` (P2 160–255: the sides
decorrelate), `lfo_time` (a 5.4 Hz sine then a square, the depth both ways), `filter` (the trails' highs 20–24 dB down
at 64, their lows 8–9 dB down at 200).

**Experimental**: version 1 (as `pingpong`) played on an OP-Z; versions 3 to 14 are checked in the simulator, the
device build, the crash check and the cycle count only (an update runs on the OP-Z after a restart).

- v2 the plug's name; v3 the CPU rewrite (295 → 107 cycles); v4 the loop's low cut (102 / 115); v5 runaway, hold, P2's
  width and modulation, the LFO on attack (at P2's centre it renders as v4 with P2 at 170); v6 the flutter split from
  the wow (107 / 130).
- v7 no wow, the filter steering the loop, the LFO on attack centred (128 in the presets), exact holds with the push;
  v8 a truly flat centre and the loop's low cut at the OS high-pass's label (v7 sat both filters an octave outside the
  label, ~3.3 octaves from the OS filter at resonance 0: barely heard); v9 drops the `tone` tweak, rendering as v8.
- v10 the loop's low-pass at the OS low-pass's real −3 dB, down to `floor`, both filters from tables of the OS's
  columns; v11 the time's LFO from attack to pan (the depth down did nothing where a pattern held attack 0, as every
  one saved before v7), the echoes' balance dropped.
- v12 bit-identical Blackfin assembly leaf loops (same, adjacent-frame, dual, fade and hold, with and without cross-mix;
  C twin `run_c` kept for the simulator and WASM), out-of-line cold per-block helpers, fast single-segment path, cached
  `lowcut` / `floor` coefficients, scalar gain ramp (clamping negative `gain`), guard frame initialized before publishing
  `s->line`, and unsigned mask for whole-frame hold push: 72 / 75 (78 full line) vs 111 / 112 in v11, worst 104 vs 130,
  fast-path stack 200 B (312 B worst case vs 332 B), 0 LSB difference across all 13 goldens.
- v13 gentler P2 modulation defaults (`flutter` 0.10 ms, `chorus` 1.5 ms, `chorus_rate` 0.42 Hz: ~±16 cents peak detune
  instead of ±48); v14 the timing's key lit again after the sequencer's resets (its flag set on every note, the plug
  switch's 255 included, as TE's delay).

To try on an OP-Z: P2's centre LED cue; P1 at 254 (runaway) and 255 (hold, then back down; with the dry level at 0 %);
the LFO on pan, depth up and down, in an old project (and that its pitch target does nothing); the LFO on P1 down from
255 (a hold that lets go and comes back); the filter both ways, and the LFO on it, on long trails.

**Before release, rename the device file to `rebound`**: `name` in `plug.json`, the rows of `engines/README.md` and
`dev/sdk/memory-slots.md`, keeping slot 25 and plug id 62902, and raise both versions. Only on an OP-Z that holds no
`engines/pingpong.engine` (factory reset): with it, `rebound` would share its slot (both load at boot, one overwriting
the other) and the app refuses the install.

## How it works

- **The loop.** Two mono int16 lines in the effect's pool. The input, (L + R) / 2, plus B's echo × feedback goes
  through the low cut (`v − LP(v)`, one-pole) and the soft clip into line A; A's echo plays on the start side and,
  × feedback, goes into line B; B's echo plays on the other. Each tap is read with linear interpolation through the
  loop's one-pole low-pass (so the first echo is filtered about twice, by it and the OS). Left of P2's centre each
  side moves towards the other (`a − c·(a − b)`), then level × gain, ramped a quarter per block.
- **The filter knob**, per block: its word gives the OS filter's column (a third of an octave, 25 Hz to 20 kHz on
  either side of the flat columns), resonance the row (Q 0.2 to 16). Two tables of one-pole coefficients
  (`k_loop_lp`, `k_loop_hp`, from the OS filter's RBJ coefficients at 44.1 kHz), interpolated as the OS interpolates
  its own, give the loop's filters (so the low-pass goes flat over the column before the centre, as the OS's).
- **Hold** swaps in a loop where each line gets the other's raw tap (no input, feedback, filter, clip or rounding:
  exact on a whole frame; the LFO's push rounds to whole frames while holding, a drift lands exactly once it stops);
  the echoes still play through the loop's low-pass. The input fades over the block before (and after) through a gain
  ramp in that block's loop.
- **The time**: `frames = whole-note frames at 1 BPM × the timing's fraction / tempo`, with a reciprocal (no division)
  when the timing, tempo or offset changes, gliding 1/256 of the way per block and landing exactly. Each tap's drift
  (flutter, its own chorus sine, the LFO's push) is computed per block and folded into its per-sample step: free per
  sample.
- **Cost.** Q15 audio with 16 × 16 multiplies on register halves; the filters' states in Q30 (32 × 16); a scalar output
  gain ramp; two Q15 constants per register. On Blackfin, ten standalone leaf assembly loops (`same`, `adj`, `dual`,
  `fade`, `hold` × plain / cross-mix, tail-called through `segment()` with 0 stack bytes, bit-identical to the C twin
  `run_c()` used in the simulator and WASM) run zero-overhead `LSETUP` hardware loops with zero stack spills, zero
  `I += M` arithmetic, paired loads/stores, dual-MAC interpolation, and 32-bit packed `[P2--]` line writes; `adj`
  handles steady full-line play at `offset == 100 %` (where `frames_b == frames_a - 1`). Cold per-block helpers
  (`recompute_delays`, `mod_drift`, `loop_filter`, `onepole_hz`, `glide`, `run_split`) stay out of line so `renderFX`
  keeps a single-segment fast path (~200 B stack on 99.9 % of blocks, 312 B worst case). The lines are interleaved (one
  write pointer) and written backwards, with a guard frame after the last (a copy of frame 0, once per block): no read
  needs a wrap mask. `build/pingpong.lst` shows 12 `LSETUP` (the 10 leaf loops, plus `init` and the `start == right`
  stereo swap).
- **No clearing.** `init` (interrupts masked) clears the state and the guard frames and sizes the lines by the track.
  The pool still holds the previous plug's bytes: until a line is full, a tap reads its silent guard frame wherever it
  would reach past what was written since `init`, so no stale audio sounds or feeds back and no block clears memory.
- **Silence.** The echoes round to nearest, B's feedback up and A's down: what is left of a sound dies within a round
  trip instead of circling at −1 LSB.
