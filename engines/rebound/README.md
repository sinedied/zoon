# rebound

A stereo ping pong delay for FX1 and FX2: each echo bounces to the other side, timed by the track's FX timing like the
OP-Z's own delay, darker or brighter with the tone knob, and as long as you like with the feedback.

| | |
|---|---|
| Kind | effect: FX1, FX2 (`trackmask` 768 = 0x300), flags 0x20 (the sending tracks' sends are squared, as for TE's delay) |
| Slot | 25 (10 KB) |
| Name | **rebound** in the apps (the plug's name); the device file is still `engines/pingpong.engine` (`plug.json` `name`, its working name), so that version 2 updates the version 1 tried on an OP-Z in place: on the device an engine is its path, and slot 25 and plug id 62902 belong to `pingpong`'s. The status table and `dev/sdk/memory-slots.md` say `pingpong` until the rename below |
| Plug id | 62902, version 2 |
| P1 **feedback** | one echo (0) to long trails (255): each echo is the previous one × 0.92 P1 |
| P2 **tone** | the repeats' low-pass, as TE's delay: 117 Hz (dark) at 0 to flat (bright) at 255 |
| Time | the FX track's timing, as TE's delay: hold the FX track and press a key (white keys 1/128 to 4 bars, black keys 1 to 10 sixteenths) at the project tempo; pitch bend pushes the tempo by up to 64 BPM. Changes glide over ~0.37 s. Up to 11.9 s on FX1, 1.49 s on FX2 (its smaller pool): longer times clamp |
| Pan, level | the OS holds them at centre and full on FX tracks; the track's LFO can move them: pan is then the echoes' left/right balance, as TE's effects (left = min(2(1 − p), 1), right = min(2p, 1)), and level the output level, times the FX track's mixer level and mute. The output is wet only: the OS adds the dry signal by the FX track's dry level (byte 12, 255 in the presets) |
| Filter, resonance | the OP-Z's own track filter, after the echoes |
| Notes on the FX track | set its timing (keys 53–76), as TE's delay |
| Memory | asks for 2 MB (`memRequest`): two lines of 11.9 s on FX1; FX2's 256 KB pool gives 1.49 s each |
| CPU | 295 cycles per sample at most (`opz cycles`): **over budget** (target 150, 200 at the worst) |

Tweaks (plug.json, live in the workbench; constants on the device):

| Tweak | Default | |
|---|---|---|
| spread | 100 % | how far the echoes swing: 100 hard left and right, 0 both in the middle |
| start | left | the side of the first echo |
| offset | 100 % | the second side's delay against the first: 75 or 150 for a swung or dotted feel |
| saturation | 30 % | soft clipping in the loop (`y − d·y³/3`): rounder repeats at high feedback |
| wow | 0 % | tape-like drift of the repeats (a 0.55 Hz wow and a 6.5 Hz flutter, up to 2.2 ms) |

Presets ([presets.json](presets.json)), slot 0: `rebound` (index 0, what the OP-Z applies when the plug is chosen),
`dub` (long and dark) and `bright taps` (short and bright).

Tests ([tests/](tests/)): `basic` (a click per beat, the default 3/16, feedback and tone swept, the LFO on pan),
`timing` (notes on the FX track from 1/128 to 4 bars at 96 BPM), `tempo` (a sixteenth at 180 BPM on a saw, then pitch
bend), `fx2` (noise at full feedback on FX2, a bar at 60 BPM clamped to 1.49 s), `extremes` (every knob at 0 and 255 on
a full-scale sweep, the shortest and longest timings, half gain, bend both ways, the LFO chopping the level).

Experimental: version 1 (as `pingpong`) played on an OP-Z. Version 2 changes only the plug's name and versions; an
update runs on the OP-Z after a restart.

**Before release, rename the device file to `rebound`**: `name` in `plug.json`, the rows of `engines/README.md` and
`dev/sdk/memory-slots.md`, keeping slot 25 and plug id 62902, and raise both versions. Only on an OP-Z that holds no
`engines/pingpong.engine` (factory reset): with it, `rebound` would share its slot (both load at boot, one overwriting
the other) and the app refuses the install.

## How it works

- Two mono lines (int16) in the effect's pool. The input, (L + R) / 2, goes into line A; A's echo plays on the start
  side and, × feedback, goes into line B; B's echo plays on the other side and, × feedback, goes back into A. Each
  tap is read with linear interpolation (the time glides and drifts) and goes through the tone's one-pole low-pass;
  each write through the soft clip. The two echoes are mixed by the spread, then TE's balance × level × gain, ramped a
  quarter per block.
- The delay is `frames = whole-note frames at 1 BPM × the timing's fraction / tempo`, computed per block with a
  reciprocal (no division), and glides 1/256 of the way per block to a new value.
- `init` (interrupts masked) only clears the state and sizes the lines by the track. The pool still holds the previous
  plug's bytes: `renderFX` clears 1024 frames of each line per block ahead of the write head, and what isn't cleared
  yet reads as silence, so no stale audio ever sounds or feeds back.
