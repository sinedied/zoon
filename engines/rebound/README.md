# rebound

A stereo ping pong delay for FX1 and FX2: each echo bounces to the other side, timed by the track's FX timing like the
OP-Z's own delay, darker or brighter with the tone knob, and as long as you like with the feedback.

| | |
|---|---|
| Kind | effect: FX1, FX2 (`trackmask` 768 = 0x300), flags 0x20 (the sending tracks' sends are squared, as for TE's delay) |
| Slot | 25 (10 KB; 2.8 KB used) |
| Name | **rebound** in the apps (the plug's name); the device file is still `engines/pingpong.engine` (`plug.json` `name`, its working name), so that a new version updates the version 1 tried on an OP-Z in place: on the device an engine is its path, and slot 25 and plug id 62902 belong to `pingpong`'s. The status table and `dev/sdk/memory-slots.md` say `pingpong` until the rename below |
| Plug id | 62902, version 4 |
| P1 **feedback** | one echo (0) to long trails (255): each echo is the previous one × 0.92 P1 |
| P2 **tone** | the repeats' low-pass, as TE's delay: 117 Hz (dark) at 0 to flat (bright) at 255 |
| Time | the FX track's timing, as TE's delay: hold the FX track and press a key (white keys 1/128 to 4 bars, black keys 1 to 10 sixteenths) at the project tempo; pitch bend pushes the tempo by up to 64 BPM. Changes glide over ~0.37 s. Up to 11.88 s on FX1, 1.48 s on FX2 (its smaller pool): longer times clamp |
| Pan, level | the OS holds them at centre and full on FX tracks; the track's LFO can move them: pan is then the echoes' left/right balance, as TE's effects (left = min(2(1 − p), 1), right = min(2p, 1)), and level the output level, times the FX track's mixer level and mute. The output is wet only: the OS adds the dry signal by the FX track's dry level (byte 12, 255 in the presets) |
| Filter, resonance | the OP-Z's own track filter, after the echoes |
| Notes on the FX track | set its timing (keys 53–76), as TE's delay |
| Memory | asks for 2 MB (`memRequest`): two lines of 11.88 s on FX1; FX2's 256 KB pool gives 1.48 s each |
| CPU | `opz cycles` (target 150, 200 at the worst): 102 cycles per sample steady, 115 at the worst (a block where a tap starts reading, or wraps round its line); 125 / 131 with every tweak away from its default (spread 50, low cut 250, wow 100). Version 2 took 295, version 3 (no low cut) 94 / 107 |

Tweaks (plug.json, live in the workbench; constants on the device):

| Tweak | Default | |
|---|---|---|
| spread | 100 % | how far the echoes swing: 100 hard left and right, 0 both in the middle |
| start | left | the side of the first echo |
| offset | 100 % | the second side's delay against the first: 75 or 150 for a swung or dotted feel |
| saturation | 30 % | soft clipping in the loop (`y − d·y³/3`): rounder repeats at high feedback |
| lowcut | 100 Hz | a one-pole high-pass in the loop, 0 to 500 Hz (0 off: compiled out): once per round trip, so each repeat is thinner than the last instead of piling up low end |
| wow | 0 % | tape-like drift of the repeats (a 0.55 Hz wow and a 6.5 Hz flutter, up to 2.2 ms) |

Presets ([presets.json](presets.json)), slot 0: `rebound` (index 0, what the OP-Z applies when the plug is chosen),
`dub` (long and dark) and `bright taps` (short and bright).

Tests ([tests/](tests/)): `basic` (a click per beat, the default 3/16, feedback and tone swept, the LFO on pan),
`timing` (notes on the FX track from 1/128 to 4 bars at 96 BPM), `tempo` (a sixteenth at 180 BPM on a saw, then pitch
bend), `fx2` (noise at full feedback on FX2, a bar at 60 BPM clamped to 1.48 s), `extremes` (every knob at 0 and 255 on
a full-scale sweep, the shortest and longest timings, half gain, bend both ways, the LFO chopping the level), `wrap` (a
4-bar delay at 100 BPM for 20 s: echoes read across the wrap once FX1's lines are full), `lowcut` (a 5 Hz rumble into
long trails stays ~25 dB down).

Experimental: version 1 (as `pingpong`) played on an OP-Z. Version 2 changed only the plug's name; version 3 is the
CPU rewrite (295 → 107 cycles per sample at the worst), checked in the simulator, the device build, the crash check
and the cycle count only; version 4 adds the low cut in the loop (at 0 it renders exactly as version 3). An update
runs on the OP-Z after a restart. Next to version 1 it sounds the same, with small
differences: the loop's soft clip acts once per round trip (on A's write) instead of on both lines, a glide lands on
its time exactly (version 1 stopped up to 1.5 ms short), the wow drifts without its per-block steps, the tails decay
to digital silence, and both lines are 64 frames (1.5 ms) shorter.

**Before release, rename the device file to `rebound`**: `name` in `plug.json`, the rows of `engines/README.md` and
`dev/sdk/memory-slots.md`, keeping slot 25 and plug id 62902, and raise both versions. Only on an OP-Z that holds no
`engines/pingpong.engine` (factory reset): with it, `rebound` would share its slot (both load at boot, one overwriting
the other) and the app refuses the install.

## How it works

- Two mono lines (int16) in the effect's pool. The input, (L + R) / 2, plus B's echo × feedback goes through the low
  cut (`v − LP(v)`, a one-pole) and the soft clip into line A; A's echo plays on the start side and, × feedback, goes into line B; B's echo plays on the other
  side. Each tap is read with linear interpolation (the time glides and drifts) and goes through the tone's one-pole
  low-pass. The two echoes are mixed by the spread, then TE's balance × level × gain, ramped a quarter per block.
- The delay is `frames = whole-note frames at 1 BPM × the timing's fraction / tempo`, computed with a reciprocal (no
  division) when the timing, tempo or offset changes, and glides 1/256 of the way per block to a new value, landing
  exactly.
- **Cost.** Audio in Q15 with 16 × 16 multiplies picking register halves (one instruction each), the tone filters' states
  and the low cut's in Q30 with a 32 × 16 multiply, both output gains in one register (a two-lane add ramps them),
  two Q15 constants per register (tone and feedback, low cut and −feedback: each multiply reads its half), one
  hardware loop. The lines are interleaved (A and B side by side: one write pointer) and written backwards, so a tap's
  two frames are one frame apart; a guard frame after the last (a copy of frame 0, written once per block) means no
  read needs a wrap mask. A block runs in segments where nothing
  changes: usually one; a second where a tap's position wraps round its line (once per line length) or starts reading
  written frames.
- **No clearing.** `init` (interrupts masked) clears the state and the two guard frames, and sizes the lines by the
  track. The pool still holds the previous plug's bytes: until a line is full, a tap reads its silent guard frame
  wherever it would reach past what was written since `init`, to the exact frame, so no stale audio ever sounds or
  feeds back and no block clears memory.
- **Silence.** The echoes round to nearest, B's feedback rounds up and A's down: what is left of a sound dies within a
  round trip instead of circling at −1 LSB.
