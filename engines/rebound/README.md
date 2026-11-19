# rebound

A stereo ping pong delay for FX1 and FX2: each echo bounces to the other side, timed by the track's FX timing like the
OP-Z's own delay. Feedback runs from a single echo to endless trails, then runaway and hold at the top of the knob; P2
narrows the stereo image to the left of its centre and adds tape-like flutter and chorus drift to the right; the filter
knob darkens or thins the trails a little more with each repeat.

| | |
|---|---|
| Kind | effect: FX1, FX2 (`trackmask` 768 = 0x300), flags 0x30: P2 bipolar (the centre LED cue), the sending tracks' sends squared (as for TE's delay) |
| Slot | 25 (10 KB; 7.3 KB used) |
| Name | **rebound** in the apps (the plug's name); the device file is still `engines/pingpong.engine` (`plug.json` `name`, its working name), so that a new version updates the version 1 tried on an OP-Z in place: on the device an engine is its path, and slot 25 and plug id 62902 belong to `pingpong`'s. The status table and `dev/sdk/memory-slots.md` say `pingpong` until the rename below |
| Plug id | 62902, version 10 |
| Keys (time) | the FX track's timing, as TE's delay: hold the FX track and press a key (white keys 1/128 to 4 bars, black keys 1 to 10 sixteenths) at the project tempo; pitch bend pushes the tempo by up to 64 BPM. Changes glide over ~0.37 s. Up to 11.88 s on FX1, 1.48 s on FX2 (its smaller pool): longer times clamp |
| P1 **feedback** | 0 to 253: one echo to long trails, each echo up to 0.96 × the previous one. **254, runaway**: unity feedback with the input still feeding in; the loop's low cut, soft clip (at least `x − x³/3` there) and, left of the filter's centre, its low-pass shape a dub build-up that stays bounded and keeps going after the input stops. **255, hold**: the input fades out over a block (1.5 ms) and the lines copy each other unchanged: the loop repeats as it is, bit for bit, while new sounds pass by; turn it down to let the trail decay and the input in again. The sending tracks still play dry over the loop (see the freeze below) |
| P2 **width/mod** | bipolar, the centre for a plain ping pong. Left of the centre: the stereo depth, both echoes in the middle at 0 (mono) to hard left and right at the centre. Right of it: the modulation, a tape flutter on both taps and each side's own chorus drift (the second side runs 1.31 × faster), both rising from the centre to the `flutter` and `chorus` tweaks at 255: each repeat wavers a bit more, and the two sides detune against each other |
| Filter | the OP-Z's own track filter on the echoes (it runs after every FX engine: the flag that hands the filter page to an engine only acts on instruments), and the loop's filters with it, so the trails change with each repeat. Its centre (bytes 118–139 for the loop): the loop flat but for the `lowcut` tweak (100 Hz). Left of it: the loop's low-pass sits where the OS low-pass really is 3 dB down, no lower than `floor` (500 Hz): at resonance 0 (Q 0.2) the OS filter is gentle and its real −3 dB about 2.3 octaves below its label (the loop's low-pass at 6.4 kHz at byte 112, 2.6 kHz at 104, 1.4 kHz at 96, 990 Hz at 90, 730 Hz at 85, 540 Hz at 80, then the floor, where the OS shows 16.5 kHz, 10.4 kHz, 6.5 kHz, 4.6 kHz, 3.5 kHz and 2.6 kHz); with resonance up it rises with the OS's (at 25 %, Q 1: 1.3 kHz at byte 64, 3.2 kHz at 80, 7.9 kHz at 96). The first echo is filtered about twice, by the OS and the loop, and each repeat once more. Right of it: the loop stays flat and its low cut sits at the OS high-pass's label once that is above `lowcut` (150 Hz at byte 170, 330 Hz at 184, 520 Hz at 192, 840 Hz at 200, 1.8 kHz at 213, 3.3 kHz at 224, 8.4 kHz at 240): each repeat thinner. The LFO on the filter sweeps the trails too |
| Resonance | the OS filter's only |
| LFO | every target does something but pitch: P1 (feedback; down from 255 it lets a hold go and come back), P2 (width or modulation), filter, resonance, pan (the echoes' balance), level, and **attack**: the time moved by up to `lfo_time`, later with the LFO's depth up and earlier with it down, so the LFO wobbles the echoes' pitch (a sine: vibrato, a square: jumps). Attack has no page on FX tracks: the presets hold it at 128, its centre, since the LFO moves a word from the knob's value in proportion (from 0, as before version 7, the depth down had nothing to move). A pattern that stored rebound's sound before version 7 keeps attack at 0: there the echoes come `lfo_time` (5 ms) early and only the depth up moves them; picking rebound where it has no stored sound applies the preset. The workbench keeps its bytes in the browser the same way: load a preset there. The pitch target only reaches instrument voices: on an FX track it does nothing |
| Pan, level | the OS holds them at centre and full on FX tracks; the track's LFO can move them: pan is then the echoes' left/right balance, as TE's effects (left = min(2(1 − p), 1), right = min(2p, 1)), and level the output level, times the FX track's mixer level and mute. The output is wet only: the OS adds the dry signal by the FX track's dry level (byte 12, 255 in the presets) |
| Notes on the FX track | set its timing (keys 53–76), as TE's delay |
| Memory | asks for 2 MB (`memRequest`): two lines of 11.88 s on FX1; FX2's 256 KB pool gives 1.48 s each |
| CPU | `opz cycles` (target 150, 200 at the worst), steady / worst block, with the presets' attack: 111 / 112 at P2's centre, 114 / 116 with full modulation, 120 / 122 with P2 left of the centre (the stereo mix); 91–94 while holding, 130 in a block where the input fades into or out of a hold; the filter at either end adds 1 or 2. Version 2 took 295, version 4 102 / 115, version 6 107 / 130, version 8 the same as 7 |

**A clean freeze**: the OS mixes each sending track's dry signal by the FX track's **dry level** (255, send/return, in
the presets), which an engine can't change. For hold to play the loop alone, set the FX track's dry level to 0 %: the
send then crossfades each track's dry signal into rebound (`dry × (1 − send²)`: gone at a full send, three quarters
left at half), so the tracks only sound through the echoes, and once P1 is at 255 only the loop sounds.

Tweaks (plug.json, live in the workbench; constants on the device):

| Tweak | Default | |
|---|---|---|
| start | left | the side of the first echo |
| offset | 100 % | the second side's delay against the first: 75 or 150 for a swung or dotted feel |
| saturation | 30 % | soft clipping in the loop (`y − d·y³/3`): rounder repeats at high feedback; at least 100 % at P1 254 |
| lowcut | 100 Hz | a one-pole high-pass in the loop, 0 to 500 Hz (0 off unless the filter's right side asks for one): once per round trip, so each repeat is thinner than the last instead of piling up low end |
| floor | 500 Hz | the lowest the loop's low-pass goes left of the filter's centre, 100 to 2000 Hz: the darkest a single pass gets (the trails still darken below it repeat after repeat, and the OS filter on top) |
| flutter | 0.33 ms | P2's flutter on both taps at its top: a 6.5 Hz drift of the time, heard as a warble (±23 cents at 0.33 ms) |
| chorus | 2.5 ms | each side's own drift at P2's top |
| chorus_rate | 0.70 Hz | the start side's chorus rate; the other side runs 1.31 × faster |
| lfo_time | 5.0 ms | how far the LFO on attack pushes the time |

The drift (flutter, chorus and the LFO's push, the push earlier first) is clamped to what the shortest delay leaves: at the shortest times
(1/128 at fast tempos, a few ms) the modulation gets shallower instead of reading ahead of the write head.

Presets ([presets.json](presets.json)), slot 0, all with attack at 128 (the LFO on attack's centre): `rebound` (index 0,
what the OP-Z applies when the plug is chosen: P1 130, P2 at the centre), `dub` (P1 225, a little flutter and chorus,
the OS filter at 2.5 kHz), `bright taps` (short) and `mod` (P1 189, full modulation).

Tests ([tests/](tests/)): `basic` (a click per beat, the default 3/16, feedback swept, P2 from narrow through the centre
into the modulation, the LFO on pan), `timing` (notes on the FX track from 1/128 to 4 bars at 96 BPM), `tempo` (a
sixteenth at 180 BPM on a saw, then pitch bend), `fx2` (noise into the runaway and full modulation on FX2, a bar at
60 BPM clamped to 1.48 s), `extremes` (every knob at 0, then 255: hold and full modulation, on a full-scale sweep, the
shortest and longest timings, half gain, bend both ways, the LFO chopping the level; attack 0, as a pattern saved before version 7, and the filter's low-pass at 25 Hz), `wrap`
(a 4-bar delay at 100 BPM for 20 s with P2's modulation: echoes read across the wrap once FX1's lines are full), `lowcut` (a 5 Hz rumble into long trails
stays ~25 dB down), `hold` (clicks, then P1 255: the loop repeats bit for bit and the later clicks stay out, then P1
down), `runaway` (a saw into P1 254 builds up and stays bounded), `stereo` (P2 0, 64, 128: L/R correlation 1, 0.63,
0), `modulation` (P2 160, 192, 255 on a held saw: the sides decorrelate), `lfo_time` (the LFO on attack around 128, depth
up: a sine at 5.4 Hz then a square; depth down: the sine earlier), `filter` (clicks into long trails, the filter at 64
then 200 then 128: the trails' highs 20–24 dB down on the left, their lows 8–9 dB down on the right).
Every scenario sets attack to 128, as the presets.

Experimental: version 1 (as `pingpong`) played on an OP-Z. Version 2 changed only the plug's name; version 3 is the
CPU rewrite (295 → 107 cycles per sample at the worst); version 4 adds the low cut in the loop; version 5 the new
controls (P1's runaway and hold, P2's width and modulation, the LFO on attack; the tone moves to a tweak); version 6
splits the flutter from the wow (its own tweak; the wow was 2.2 ms with the flutter fixed at 15 % of it, 1.87 and
0.33 ms); version 7 removes the wow (P2's flutter and chorus both rise from its centre), lets the filter knob steer the
loop's filters (`follow`), centres the LFO on attack (128 in the presets: the depth down moves the echoes earlier) and
holds exactly with the push on (in whole frames while holding); version 8 makes the centre flat (`tone` 255, truly flat)
and replaces `follow`: the loop's low-pass falls `slope` times faster than the OS low-pass's label, its low cut sits at the
OS high-pass's label (version 7 kept both an octave outside the label, so about 3.3 octaves outside what the OS filter
does at resonance 0: barely heard); version 9 drops the `tone` tweak (the loop is flat at the filter's centre and right
of it), rendering as version 8; version 10 puts the loop's low-pass where the OS low-pass really is 3 dB down (with its
resonance), down to `floor` (replacing `slope`), and its low cut exactly at the OS high-pass's label, both from tables
of the OS filter's columns. Versions 3 to 10 are checked in the simulator, the device build, the crash check and the cycle count only; an
update runs on the OP-Z after a restart. With P2 at its centre and the old feedback slope, version 5 renders exactly as
version 4 with its P2 at 170.

To try on an OP-Z: P2's centre LED cue; P1 at 254 (runaway) and 255 (hold, then back down; with the dry level at 0 %);
the LFO on attack, depth up and down (and that its pitch target does nothing); the LFO on P1 down from 255 (a hold that
lets go and comes back); the filter both ways, and the LFO on it, on long trails.

**Before release, rename the device file to `rebound`**: `name` in `plug.json`, the rows of `engines/README.md` and
`dev/sdk/memory-slots.md`, keeping slot 25 and plug id 62902, and raise both versions. Only on an OP-Z that holds no
`engines/pingpong.engine` (factory reset): with it, `rebound` would share its slot (both load at boot, one overwriting
the other) and the app refuses the install.

## How it works

- Two mono lines (int16) in the effect's pool. The input, (L + R) / 2, plus B's echo × feedback goes through the low
  cut (`v − LP(v)`, a one-pole) and the soft clip into line A; A's echo plays on the start side and, × feedback, goes
  into line B; B's echo plays on the other side. Each tap is read with linear interpolation (the time glides and
  drifts) and goes through the loop's one-pole low-pass (flat but left of the filter's centre). Left of P2's centre each side moves towards the other by the
  cross-mix (`a − c·(a − b)`), then TE's balance × level × gain, ramped a quarter per block.
- **The filter knob**, per block: its word gives the OS filter's column (a third of an octave each, 25 Hz to 20 kHz on
  either side of the flat columns) and its resonance the row (Q 0.2 to 16). Two tables of one-pole coefficients
  (`k_loop_lp`, `k_loop_hp`), computed from the OS filter's RBJ coefficients at 44.1 kHz, give the loop's low-pass 3 dB
  down where each low-pass column and row really is, and its low cut 3 dB down at each high-pass column's label; the
  engine interpolates them between columns and rows as the OS interpolates its coefficients (so the low-pass goes
  flat over the column before the centre, as the OS's). The floor and the `lowcut` tweak bound them.
- **Hold** swaps in a loop where each line gets the other's raw tap (no input, feedback, filter, clip or rounding: with
  the delay on a whole frame the copy is exact; the LFO's push is rounded to whole frames while holding, and a drift
  lands exactly once it stops moving); the echoes still play through the loop's low-pass. The input fades over the block before
  (and the block after), through a gain ramp in that block's loop.
- The delay is `frames = whole-note frames at 1 BPM × the timing's fraction / tempo`, computed with a reciprocal (no
  division) when the timing, tempo or offset changes, and glides 1/256 of the way per block to a new value, landing
  exactly. Each tap adds its drift: the flutter (both taps), its own chorus sine, the LFO's push; computed per block
  and folded into the tap's per-sample step, so modulation costs nothing per sample.
- **Cost.** Audio in Q15 with 16 × 16 multiplies picking register halves (one instruction each), the low-pass filters' states
  and the low cut's in Q30 with a 32 × 16 multiply, both output gains in one register (a two-lane add ramps them),
  two Q15 constants per register (low-pass and feedback, low cut and the clip's k), one hardware loop per variant (hold,
  the stereo mix, a fade block: six on the device). The lines are interleaved (A and B side by side: one write
  pointer) and written backwards, so a tap's two frames are one frame apart; a guard frame after the last (a copy of
  frame 0, written once per block) means no read needs a wrap mask. A block runs in segments where nothing changes:
  usually one; a second where a tap's position wraps round its line (once per line length) or starts reading written
  frames. The hardware loops are fragile: renderFX's registers run short around them, and with the segment's tap
  set-up inlined in version 7 four of the six lost theirs (120 cycles per sample instead of 113): `seg_tap` stays out
  of line, and `build/pingpong.lst` should show 8 `LSETUP` (the 6 loops, plus two small copies).
- **No clearing.** `init` (interrupts masked) clears the state and the two guard frames, and sizes the lines by the
  track. The pool still holds the previous plug's bytes: until a line is full, a tap reads its silent guard frame
  wherever it would reach past what was written since `init`, to the exact frame, so no stale audio ever sounds or
  feeds back and no block clears memory.
- **Silence.** The echoes round to nearest, B's feedback rounds up and A's down: what is left of a sound dies within a
  round trip instead of circling at −1 LSB.
