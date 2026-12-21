# Host: how the OS turns the 18 bytes into sound

What OS 1.2.45 does around an engine, from the moment a parameter byte changes to the sample that reaches the codec: parameter words, envelope, voices, pitch, LFO, the track filter, the mixer, the FX tracks and the master stage. It fixes the **engine contract** ([§ Contract](#the-engine-contract)): which parameters the engine must handle itself so every OP-Z page works. zoon's simulator models this chain ([dev/sim](../sim/README.md#the-host-model), `chain on`: what it leaves out is listed there).

Read from the user's own `os.ldr` (SHA-256 `5be99760…bde07`) and TE's engines with Ghidra 12 (Blackfin+ extension) and `bfin-elf-objdump`, November 2026, the tables regenerated from zoon's formulas and compared word by word. Nothing here was measured on a device unless labelled [proven] (the hardware checks: [open-questions.md](open-questions.md#hardware-ab-checklist-host-fidelity)). Labels: [README](README.md#evidence-labels). Addresses are device addresses in 1.2.45, `Synth` is the synth object (`[0x11900000]`).

## The chain in one block

`FUN_801184c0`, called from the audio interrupt `0x8002325c` once per 64-frame block [code]:

```text
per track: smooth params 0-11 ─► LFO rewrites one word ─► voices: engine render ADDS into the track buffer
                                                           (the engine applies velocity, envelope, PAN and LEVEL)
instrument track (0-7) ─► track filter p8/p9 (unless flag 0x04; bass track: + make-up gain) ─► DC blocker
   ─► × 8·group level × track gain ─┬─► FX1 in    × s1' (s1² for delay or flag 0x20)
                                    ├─► FX2 in    × s2' · (1 − s1'(1 − dry1))
                                    ├─► tape in   × 1 if the track is marked for tape
                                    └─► drum bus (1-4) / synth bus (5-8) × (1 − s1'(1 − dry1))(1 − s2'(1 − dry2)) × mute
   (a track marked for tape: its FX1, FX2 sends × (1 − ducker), its bus gain ramped to × (1 − ducker); the ducker
   set in the previous block)
buses ─► sum ─► soft clip 1.5x − 0.5x³ ─► main
external input (track 13) ─► filter ─► DC ─► OS pan/level ─► main / FX1 / FX2 / tape
tape   renderFX ─► filter ─► DC ─► main × (1 − tape s2), FX1 in × tape s1, FX2 in × tape s2
FX1    renderFX ─► filter ─► DC ─► main (unity: the effect applies its own level and balance)
FX2    renderFX ─► filter ─► DC ─► main
master renderFX IN PLACE (out = NULL) ─► filter ─► DC ─► bounce tap ─► compressor ("punch")
       ─► × (1 + 3v²) master level ─► drive (master P2) ─► (interrupt) × volume knob ─► codec
```

## Who handles each byte

| # | Byte | The OS | The engine |
|---|---|---|---|
| 0, 1 | P1, P2 | smoothed, latched at notes, LFO targets 0–31 / 32–63 | **reads both in `render` every block** |
| 2–5 | attack, decay, sustain, release | smoothed, attack is LFO target 128–159, the ADSR callback turns them into rates | **passes the raw words to `updateParametersADSR` every block**, steps and applies the level |
| 6, 7 | FX1 / FX2 send | the mixer's sends and dry crossfade | never |
| 8, 9 | filter, resonance | the track filter (unless plug flag `0x04`), LFO targets 64–95 / 96–127 | only with flag `0x04` (then it must filter itself) |
| 10 | pan | **nothing on instrument and FX tracks**, LFO target 192–223, FX1/FX2: pinned to centre ([§ FX tracks](#fx-tracks)) | **applies it** ([§ Pan and level](#pan-and-level-the-engines-job)) |
| 11 | level | **nothing on instrument and FX tracks**, LFO target 224–255, FX1/FX2: pinned to full | **applies it**, with velocity |
| 12 | portamento (FX tracks: dry level) | pitch glide, on FX1/FX2 the dry level of the sending tracks, on drum tracks it keeps the dial and the engine's byte stays 0 [proven] | never |
| 13–16 | LFO depth, speed, target, shape (arp track: arpeggiator speed, pattern, style, range) | the LFO, on the arp track the [arpeggiator](#arpeggiator) | never |
| 17 | note style | voice allocation (poly/mono/legato) | never (TE's drum sampler reads it as its play mode) |

[code: every TE synth engine (13 of 14 call the ADSR callback; all 14 read pan and level), the OS mix function, the LFO, `Voice::render` `0x8012e2c0`, which reads only `params[12]` before calling `render`.]

## Parameter words

- **Words**: byte `b` → `b·0x808080 + (b >> 1)` (0…`0x7FFFFFFF`). Every source (knob, preset, MIDI CC, step lock, arpeggiator) sets bytes [code].
- **Smoothing** (`0x801183d8`, per block, both layers): params 0–11 `w ← 63·(w >> 6) + (t >> 6) + (t >> 25)` (≈ 93 ms to 63 %), a word already equal to its target left alone (`0x8011842a`). 12–17 jump. The targets are rewritten from the bytes at every sequencer tick (96 PPQN: a byte change reaches its target within a tick) by `setTargetParameters` (`0x80117808`), which pins FX1/FX2's pan and level there ([§ FX tracks](#fx-tracks)) [code; code app `Sequencer::tick`].
- **Note latch** (`0x801179d8`): a note writes all 18 words of its track straight into the smoothed array: every sounding voice of the track jumps to the note's bytes (step locks) [code, proven (H-23)].
- **LFO**: after smoothing, a per-block copy (`0x0800b8ac`) with one word rewritten ([§ LFO](#lfo)). That copy is the `params` of `render` and of FX1/FX2's `renderFX`. Tape and master get the smoothed words, without LFO [code].
- **Arp track (6)**: no LFO (bytes 13–16 drive the [arpeggiator](#arpeggiator)). The copy takes only words 0–13, so `params[14..17]` are the **previous track's** (lead) words [code].
- **Range**: every word stays in 0…`0x7FFFFFFF` and can jump across the whole range in one block [code, proven].

## Envelope

The engine owns the per-sample stepping, the host owns the stages. Record (`ADSR *env`, voice `+0x30`) [code]:

| Offset | Field | Written by |
|---|---|---|
| `+0x00` | attack step = `A[a >> 24]` | every `updateParametersADSR` call |
| `+0x04` | level (Q31) | the engine, per sample (the OS sets 0 at note start) |
| `+0x08`, `+0x0C` | coefficient, step | the callbacks (the OS at note start, steal and kill) |
| `+0x10` | stage: 0 idle (voice freed), 1 attack, 2 decay, 3 sustain, 4 release, 5 fade, 7 hold (drums) (6 has no writer) | |
| `+0x14` | **gate** (key held) | OS: 1 at note start, 0 at note-off, steal, kill, free |
| `+0x15` | release request | OS: 1 at note-off, **cleared only by `updateParametersADSR`** |

`updateParametersADSR(env, a, d, s, r)` (`0x800314c0`) [code]:

```text
env.attack = A[a >> 24];  dcoef = max(R[d >> 24], R[1]);  rcoef = R[r >> 24]
if release flag: if stage != 0 { coef = rcoef; step = 0; stage = 4 }  (from ANY stage, fades included); clear it
stage 1: level < 0x7EB851EC (0.99) ? { coef = 1; step = attack } : stage 2 and fall through
stage 2: level > s ? { coef = dcoef; step = 0 } : { stage = 3; return }   (decay runs one more block)
stage 3: coef = 1; step = (s − level) >>> 8
stage 4: level <= 0x0010624D (−66 dB) ? idle : { coef = rcoef; step = 0 }
stage 5/6: level <= 0x0010624D ? idle : step = −min(level·0x4D7A786C >>> 6, −step)
idle: stage = 0; step = 0; coef = 0x70000000
```

- **Per sample** the engine does `r = coef·level; level = r + (1 − r³)·step` and multiplies its output by `level` [code, TE `saw013a`; `ep` and `analoga` use `level = coef·level + step`, which differs only in attack].
- **Tables** (static data, also `cb->releaseTable` = `R`), regenerated by zoon to **±1 LSB** of the device's [code + num]. OS 1.3.3 (the app build) runs the same stage machine and tables [code app `updateParametersADSR`]:
  - attack step `A[i] = round(2³¹ · 0.00574198125 · e^(−11.1·i/127))`, `A[0] = 10·A[1]` (`0x06BC10B0`)
  - decay/release `R[i] = round(2³¹ · e^(−1/τᵢ))`, `τᵢ = 0.957620 + 248.822678·i + 11.724448·e^(10.1·i/127)` samples, `R[0] = 0x7C4074F7` (τ = 33.647).
- **Times** (computed, index `i` = byte >> 1): attack to 0.99 = `2.017/A[i]` samples: byte 0 → 0.84 ms, 2 → 8.7 ms, 32 → 32 ms, 64 → 131 ms, 128 → 2.1 s, 192 → 35 s, 255 → ~9 minutes. Decay/release T60 = 6.9·τ: byte 0 → 5.3 ms (decay floors at index 1: 41 ms), 32 → 0.63 s, 64 → 1.27 s, 128 → 2.8 s, 255 → 50 s. The voice is freed 7.6·τ after full scale.
- **Steal and kill** (`0x8012e160`, `0x8012dfae`): stage 5, coef `0x7F000000`, step = −level/256, gate and release 0: about 5 blocks (7 ms) from full scale to idle. No `onNoteOff` for a stolen voice. The new note waits for the fade to end (`Voice::render`), so **mono always has a ~6–7 ms gap** [code]. A note-off for the waiting note cancels it and turns the fade into a release, calling `onNoteOff` with the voice's sounding (old) note (`0x8012df2c`) [code].
- **Drums** (`updateParametersAHD`, `0x80031688`): attack step `1/(a_end − pos)` per block, hold forces full level, decay with the `shape` curve. Note-off is ignored (the release flag is never cleared) [code].
- **An engine that never calls `updateParametersADSR`** never sees note-off: the voice never reaches stage 0, is never freed and eats polyphony (TE's `analoga` instead drives the record itself from the gate byte) [code].

## Voices and note styles

| | |
|---|---|
| Voices per track and layer | kick, snare, perc, sample, bass 2 · lead 3 · arp 2 · chord 4 (6 with "generous chords") [code `0x815C7ACC`] |
| Layers | two separate voice ranges of 22 (19 used, the same counts) [code `0x815C7ACC`]: layer 0 plays the sequencer's steps (drones too), layer 1 live keys (`Sequencer::triggerNote`/`noteOn` → `playNote(…, layer)`). Each layer has its own latched words, targets, smoothing, LFOs and vibrato and never steals the other's voices. They share bend, the track's last note and the CPU budget, and the track filter uses layer 0's LFO'd words for both [code; code app `Sequencer::triggerNote`, `noteOn`, `Synth::latchParameters`] |
| Note style (synths) | bytes 0–85 poly, 86–170 mono, 171–255 legato. **Bass forces poly to mono** [code `0x8010c974`] |
| Note style (drums) | 64–127 mono, else retrigger (a retriggered key fades its previous voice first) |
| Poly allocation | same note on the same plug > the last free voice > the oldest released > the oldest held |
| Mono, legato | always the track's first voice. Legato on a gated voice: new target pitch only, **no `onNoteOn`, no envelope or LFO retrigger**. A note-off returns to a held key (by legato) only in legato style and only for a live key: the most recent live key still held [inferred: its age field]. Sequencer note-offs and mono (bass's forced mono included) release [code `0x8010e426`; code app `Sequencer::noteOff`] |
| Plug switch on a voice | freed abruptly (stage 0, `0x8012e010`, before its function pointers change: no render meets the old plug's state), then `init(state, track, packId, mem, scratch)` on that state, and the track's filter byte rewritten from the new plug's flag `0x04` (only then: [§ track filter](#the-instrument-track-after-the-engine)). The note then starts as any other [code `0x8012d278`] |
| `init`'s `mem` (instruments) | a **per-voice 8 KB buffer** (`0x8156FAB8 + voice·0x2000`, 44 of them, not cleared between plugs), `arg2` = the plug's sample-pack id, `scratch` = 2 KB at `0x8156F2B8` [code `0x8012d3e4`; untested, Q-Z4] |
| Velocity | the note's byte, unchanged (no curve). Sequencer and preview notes default to 100, velocity 0 is reserved for legato [code] |
| `onNoteOn`'s `params` | a copy of the note's latched words with the LFO applied (`0x0802EEDC`). A stolen voice's waiting note gets the block's words, re-evaluated by the LFO at its start |

## Pitch and portamento

`Voice::render` (`0x8012e2c0`), per voice per block [code]:

- Target `pitch(note) = round(2³²·440·2^((note − 69)/12)/44100)` × the global tuning. Drum tracks `1024` × tuning.
- **Portamento** (byte 12): `rate = 32 + ((((0x7FFFFFFF − p) >> 16)·0xCCCD) >> 20)`. Per block `current += rate·(target − start)/44100`, stopped at the target: the **glide takes 64/rate seconds whatever the interval** (byte 1: 38 ms, 128: 76 ms, 192: 147 ms, 255: 2 s). Legato with portamento 0 glides in 16 ms. A new note glides from the track's last note that **started a voice** (`0x8012e202`), and legato notes don't move it (`0x8012e0c0`).
- Then bend (±200 cents) and vibrato (the LFO's pitch word) are applied, each in **whole cents, floored**: bend `(b·200) >> 31`, vibrato `(v·400) >> 31` with `v = sat(2·(word − ½))` (±400 cents per full-scale word, ±191 from the LFO) (`0x8012E37C`). `render` gets `pitch` = last block's end and `pitchSlope = (end − pitch) >> 6`. `pitch` can exceed `0x7FFFFFFF`.

## LFO

`FUN_8012d994`, per track and block on the smoothed words (and at every voice start for note-triggered shapes). Not on the arp track, tape or master [code]:

| Target byte | 0–31 | 32–63 | 64–95 | 96–127 | 128–159 | 160–191 | 192–223 | 224–255 |
|---|---|---|---|---|---|---|---|---|
| Destination | P1 | P2 | filter | resonance | attack | pitch (vibrato) | pan | level |

| Free-running (TE's name) | Bytes | Restarted at every voice start (TE's name) | Bytes | Wave (both) |
|---|---|---|---|---|
| sine | 0–21 | **bell** | 128–148 | the same wave. On P1…level `(1 − cos)/2` from 0, so a note-triggered one rises from the knob to the top and back: a bell. On pitch and pan a sine from 0 |
| triangle | 22–42 | triangle | 149–170 | triangle from 0 (up, then down) |
| square | 43–63 | square | 171–191 | P1…level: a clipped sine (×4), high first. Pitch and pan: a true square |
| saw | 64–85 | saw | 192–212 | ramp **up** from 0 |
| random | 86–106 | random | 213–233 | sample and hold, 15 levels, a new one twice per cycle (and at each restart) |
| gyro | 107–127 | **saw (single)** | 234–255 | gyro: the accelerometer's tilt (bipolar on every destination, on pitch and pan with a ±3.7 % dead zone). Saw (single): **one linear ramp down** from the top to 0 over one LFO period, then 0 (the knob's value) until the next voice start |

Shape index `((word >> 16)·6) >> 14` (≈ 21.3 bytes each). Wave handlers `0x815C7C28`, one-shot `0x8012DCE0`: `v = (0xFFFFFFFF − φ) >> 1`, and its phase stops at `0xFFFFFFFF` [code].

- **Depth** (byte 13, bipolar): bytes **124–130 = off**. Up: `pos = 2·max(d − 0x41800000, 0)` (0.977 at 255), down: `neg = 0x7C000000 − 2·min(d, 0x3E000000)` (0.969 at 0). Unipolar shapes move the word **multiplicatively**: `w − w·v·neg² + (1 − w)·v·pos²` (never past 0 or 1). Bipolar shapes (pitch, pan, tilt) add `v·a·|a|` (`a = pos − neg`, halved on pitch). Result clamped at 0.
- **Speed** (byte 14): 0–127 synced, `K·0.0622` cycles per beat with `K = 256, 128 … 2` per 16 bytes (1/64 note … 2 bars), 0.44 % slow against the sequencer, at the project's whole BPM (tempo nudges ignored). 128–255 free, phase step `inc = 2x⁴ + 100000` per block with `x = (word − 0x3FFFFFFF) >> 23`, which is `byte − 128` for bytes 128–254 but **128 at byte 255** (its word is `0x7FFFFFFF`): 62 s per cycle at 128, 2.8 s at 160, 5.4 Hz at 192, 27 Hz at 224, 81 Hz at 254, **86 Hz (8 blocks) at 255** [code, proven (H-23)].
- **Saw (single)** is linear in the parameter word, unipolar on every destination (not halved on pitch: up to +381 cents): with depth up it falls from `knob + 0.954·(1 − knob)` to the knob, with depth down it rises from `0.06·knob` to the knob. It is not an exponential: on level (a linear gain in every engine) it is a straight amplitude fade, on the filter (third-octave columns) a sweep exponential in Hz, on pitch linear in cents [code].
- **Restarts** (`0x8012D8E2`: phase 0, a new random value for shapes ≥ 128, a pan LFO alternates its start phase 0 / ½): at every **voice start** of the track when the shape byte is ≥ 128, through `Voice::noteOn` → `0x801182B0` → `0x8012DDCE` (reset, then one evaluation that advances the phase a block, **whatever the shape**: a 4-note chord moves it 4 blocks) [code]. That covers a free voice, **a stolen or fading voice's waiting note** (it starts from `Voice::render` through the same `Voice::noteOn`, evaluating into the block's words, which the track's later voices then render with), mono (every note steals voice 0) and a same-note retrigger. Not on a **legato** glide (a key while another is held: no voice start), not on the arp track (no LFO). The LFO is per track and layer, so a restart moves every voice of the track. With the sequencer stopped, a live key (layer 1) restarts the sequencer layer's LFO of the track too [code `0x80118316`]. A **note on FX1/FX2** (not 255, a plug switch) restarts that track's LFO the same way, after the effect's `onNoteOn` (`0x8012CF08`). Synced free-running shapes also restart at every play-key press (no random draw) [code app `Lfo::onPlay`].
- **S&H** draws 15 levels twice per cycle from the OS's shared generator (seed `0x56CE` at boot, `[0x810159E8]`, the DMX light animations draw from it too). An LFO starts with no value and no half drawn, so a random shape draws at its first evaluation [code; code app `Lfo::Lfo`].
- TE's "no LFO" bytes: depth 128, speed 100, target 255, shape 0 [code: factory presets].

## Arpeggiator

On the arp track (track 7 on the unit, index 6) the LFO page is the arpeggiator: bytes 13–16 are **speed** (green), **pattern** (blue), **style** (yellow) and **range** (red), read from the track's current bytes (after the step's parameter locks) whenever they are needed. Byte 17 keeps its note-style meaning. `Arpeggio.cpp` in the OS: driver `0x80032A38` (called every sequencer tick from `0x8010F0CC`), one arp step `0x80032994` → `0x8003261C`, pattern pick `0x800320B8`, reset `0x80031C2A` [code; the note choice, velocity, length and counters confirmed by running the OS's own code in an emulator on 33 cases]. Not yet heard on a unit: the [A/B checklist](open-questions.md#hardware-ab-checklist-host-fidelity) has it.

| Speed byte 13 | off | 4–31 | 32–63 | 64–95 | 96–127 | 128–159 | 160–191 | 192–223 | 224–255 |
|---|---|---|---|---|---|---|---|---|---|
| Ticks per arp step (`byte >> 5`, table `0x81004E74`) | 0–3 | 96 | 48 | 32 | 24 | 16 | 12 | 8 | 6 |
| Note value | – | 1/4 | 1/8 | 1/8T | 1/16 | 1/16T | 1/32 | 1/32T | 1/64 |

| Pattern byte 14 (`byte·3 >> 7`) | 0–42 | 43–85 | 86–127 | 128–170 | 171–213 | 214–255 |
|---|---|---|---|---|---|---|
| Pattern | manual (press order) | up | down | up/down | down/up | random |

| Style byte 15 (`byte·3 >> 7`) | 0–42 | 43–85 | 86–127 | 128–170 | 171–213 | 214–255 |
|---|---|---|---|---|---|---|
| Style | 1 plain | 2 top note +12 on steps 2, 5, 8 | 3 bass, arp of the notes above it | 4 as 3, bass +12 on 3 and 6 | 5 arp +0, +7, +12 | 6 bass, soft arp note held two steps |

**Range** (byte 16) is continuous: with `n` notes held, `floor(3·n·byte/256)` octave copies are added (copy `i` = held note `i mod n` + 12·(`i div n` + 1), in press order, folded under 128, duplicates dropped, **velocity 100**), so 1 to 3.99 octaves. With one note: 0–85 one octave, 86–170 two, 171–255 three [code `0x800320D2`; emulated]. Random ignores the range.

- **Off**: speed bytes 0–3. The test is made at each note-on (`0x8010D548`, `0x8010DFBE`): with it off, the arp track plays its notes like any synth track (2 voices per layer, note style, portamento). Notes taken in while it was on keep being arpeggiated until they are released: the driver never tests byte 13, so they run at `L` = 96 (1/4) [code `0x80032A38`; code app].
- **Input**: with the arp on, every note-on for the track (keys, MIDI **and the sequencer's own steps** on that track) is only registered as a held note and does not sound. The held list is in note-on order (the OS's 50-note active table, shared with every track's notes). Muting the arp track drops the sequencer's held notes at once. Live keys keep feeding it [code; code app `Sequencer::updateArpeggio`].
- **Clock**: the sequencer tick (24 per sixteenth, 96 PPQN, 27,562.5/BPM samples), which runs whether the sequencer plays or not. The arp keeps its own tick counter and fires every `L` ticks. Stopped: after a reset, the first note plays on the first tick after the key, and the grid is anchored there. Playing: the grid is kept on the sixteenths (else "Ouch arp out of sync" and a re-align). After a reset a key in ticks 0–3 of a sixteenth plays at once, one in ticks 4–9 waits for `clock ≡ 0`, one in ticks 10–23 anchors at the next sixteenth. Grids longer than a sixteenth start at the re-align step, not the bar (at 1/64 a key in ticks 10–14 first fires at tick 14, off the grid: an unsigned modulo). Play start restarts the style and pattern [code `0x80032A38`, `0x8010BB90`; code app]. With an external clock the playing rule applies while stopped [inferred].
- **Reset**: 25 consecutive ticks with no held note (one sixteenth and a tick) end every note sounding on the arp track (a direct one too) and restart the style and the pattern. A key pressed again sooner carries on where it was. Play start and continue, a jump of the global step, a **project** change (not a pattern change) and a UI control reset it too [code `0x80031C2A` and its 4 callers; code app `Sequencer::setCurrentProjectOrPattern`, `TrackContext::onCC`]. Play start and stop also end every sounding sequencer note, the arp's included, before anything else (stop keeps the arp's counters and grid) [code app `Sequencer::resetPlaybackState`].
- **Order**: up/down sort by note number (down/up the reverse). The ping-pong plays the end notes once (C E G → C E G E C E …). Position `pos mod N` with `pos` counting the steps' moves (`>`, `<`) from the reset, so adding or releasing a note moves the next index without restarting. Random draws from the held notes with the OS's shared, hardware-seeded `rand()` (repeats allowed) [code; emulated].
- **Styles** are scripts read at boot from `system/content/arpeggiators/01.txt`–`06.txt` on the unit (the OS has identical built-in copies), compiled into steps (`0x80031A02`) [code; data]. A step plays the next arp note, the lowest or the highest held note, or the arp over all held notes but the lowest (or the highest). Modifiers add semitones (+12 per octave sign, or a scale degree 0, 2, 4, 5, 7, 9, 11), move the pattern position (+1 or −1), set a velocity level (0–9 → 4, 8, 16, 32, 64, *the key's*, 108, 114, 120, 127, default the key's), tie (one more silent step) or change one sound byte by ±12…±60. A style file may also play an absolute note (`A`–`Z`: 60 + the degree, velocity 100) and the arp over all but the highest held note (`/!`) [code app `parseCode`]. Per loop, with A = the next arp note (position +1), B = the lowest held note, T = the highest, U = the arp over all but the lowest:

  | Style | Steps |
  |---|---|
  | 1 | A |
  | 2 | A, T+12, A, A, T+12, A, A, T+12 |
  | 3 | B, U, B, B, U, B, B, U |
  | 4 | B, U, B+12, B, U, B+12, B, U |
  | 5 | A, A+7, A+12 (each takes the next arp note) |
  | 6 | B (with P2 +36), A at velocity 64 lasting two steps, a silent step |

- **Style byte change**: a step's sound-byte change is applied in `playNote` to the copy of the track's bytes that the note latches, for **every** note on the arp track, using the step *after* the one just played: in style 6 the P2 +36 lands on the soft note, and with the arp off (or idle) and style 6 selected, every note on the track gets P2 +36. `applyArpeggioParameters` runs in `playNote` on every note of track 6, at the already-advanced counter [code `0x80031DB8`, `0x8010CC40`; code app]. As any latch, it jumps the smoothed word, which then glides back to the knob's value.
- **Note length**: poly and mono: the track's note-length setting (3, 6, 10, 24, 48, 96, 192 or 384 ticks by `byte >> 5`, default byte 64 → 10 ticks). Legato: `L·(2 + ties) − 1` ticks, so notes overlap and glide (no `onNoteOn`, no envelope restart). Mono with portamento slides from note to note (TE's "sliding arp") [code `0x80032742`, `0x80107936`].
- **Velocity**: the chosen held note's (octave copies 100), unless the style sets a level [code].
- **Output**: each note goes through the track's normal step path (the step's parameter locks and components, the master track's transpose) into `playNote` on the sequencer layer, then the usual latch, voice allocation and envelope [code `0x8010CCFC` → `0x8010C894`]. A step's *multiply* component divides `L` [code; component names inferred].
- **Swing** (the project's swing byte `b`): `g` ticks, 0 for `d = |b − 127| ≤ 4`, else `min(10·(d − 4)/123 + 1, 10)`, late above 127 and early below (`0x80108436`). A note fires on the grid in even sixteenths of the global step and at phase `g` (early: `L + g`) in odd ones, so odd sixteenths' notes move by `g` ticks. A phase the grid never reaches drops them: **at 1/64 with `g` ≥ 6 or ≤ −7 (bytes ≥ 193, ≤ 49) and at 1/32T with `g` ≥ 8 or ≤ −9, half the notes are silent**. `g = −L` merges one note per odd sixteenth. Notes swung past the global step's wrap are lost. It applies while stopped too, on the free-running step [code `0x80032C0E`; code app]. The UI's swing value for a byte is unknown.
- **No LFO** on the arp track whatever these bytes hold: the mixer skips it (`0x8011881A`) [code].

## The instrument track after the engine

- **Track filter** (`FUN_11a00e18`) [code + num]: one 12 dB/oct biquad (transposed direct form II) on the `rFilterCoeffs` grid: columns 0–29 low-pass and 35–64 high-pass at the ISO third octaves 25 Hz…20 kHz (RBJ cookbook), 30–34 flat. Rows Q 0.2, 0.4, 0.6, 0.8, 1, then 4, 8, 16 (low-pass) or 2, 3, 4 (high-pass). Column `f >> 25`, row `min(res >> 27, 7)`, **bilinear in the coefficients**. Q stops rising at resonance byte 112. Columns 31–33 are `(1, 0, 0, 0, 0)` (b0, b1/2, b2, a1/2, a2), but 30 is `(1, ¼, ½, ¼, ½)` and 34 `(1, −¾, ½, −¾, ½)`: flat too (zeros on the poles), yet they shape the blends into 29 and 35 [code: both builds' tables; num: TE's OS run on an emulator matches zoon's model to −103 dB].
  - Filter bytes: 0 LP 25 Hz, 64 LP 1 kHz, 112 LP 16 kHz, **120–135 flat**, 140 HP 25 Hz, 192 HP 500 Hz, 255 HP 20 kHz. No bypass: the biquad always runs. In the blends (bytes 116–119, 136–139), at resonance 0: byte 117 −1.3 dB at 10 kHz and −7.4 dB at 15 kHz, 118 −6.2 dB at 15 kHz, 139 −2.1 dB at 50 Hz and −1.8 dB at 200 Hz (the high-pass fades in instead of switching on at 140).
  - The resonance also drives the first state: `s1 ← s1 − k·s1³` with `k = res⁴` (byte 128: 0.064, 255: 1.0). The upper half of the knob adds drive, not Q.
  - Coefficients move a quarter of the way per block, linearly per frame. When the filter was skipped (no voice rendered, flag `0x04`) the next run starts from zero state.
  - **Bass track (4)**: after the filter, `x·(1 + 3b)` with `b = 4·max(0, 0.25 − f)`: up to +12 dB as the low-pass closes below 1 kHz.
  - Runs only if a voice rendered this block and the track's filter byte (`0x1190576c + track`) is set [code]. That byte is not read from the plug playing: it is set to 1 for every track at boot (`0x80117f2c`) and written only in the voice note-on, **when the voice changes plug** (`0x8012d39c` skips `init` and the write when the voice already holds the note's plug): 0 if the new plug has flag `0x04` (`0x8012d42e`), else 1. So it follows the last plug switch on any voice of the track. On a track whose patterns play a `0x04` plug and other engines, after a pattern change the OS filter can run on top of the `0x04` plug's own (double filtering, clicks: heard with `ph3`, 2026-11-14) until one of its notes takes a voice another plug held. The voice allocator prefers a voice that already holds the plug, so it can stick. The other way, the other engine plays unfiltered. Each flip starts or stops the filter mid-sound (from zero state: a step). A `0x04` plug on a track no other plug uses in any pattern never meets it: every switch on that track is to it. [code; the mechanism behind what was heard is inferred, Q-Z18; the app build only sets the byte at boot (its voice note-on is empty), so it can't settle it]
- **DC blocker** (`FUN_11a01548`): `y = x − x₁ + (1 − 2⁻¹⁰)·y₁` (−3 dB at 6.85 Hz), on every instrument, FX, tape and master path [code].
- **Gains**: `y = 8·Gg·gain·x`, saturating. `Gg` is the mixer's drum (tracks 1–4) or synth (5–8) level `w`: `0.1w + 0.0125` up to the middle, then `0.9375(w − 0.5) + 0.0625`. So `8·Gg` is 0.1 at 0, 0.515 at byte 128, 4.25 at 255. `gain` is a per-track byte (default 255, set only over SysEx, `0x80109fd0`), **not the level parameter**, ramped per value by `(target − current) >> 7` (FX tracks: not ramped). The module send takes `y` before it [code; code app `Synth::render`].
- **Sends and dry** (`s1, s2` = the track's bytes 6/7, LFO'd, `dry1, dry2` = FX1/FX2 byte 12) [code]:

  | Destination | Gain on `y` |
  |---|---|
  | FX1 in | `s1'` with `s1' = s1²` if FX1's plug is TE's `delay` (id 34) or has flag `0x20`, else `s1` |
  | FX2 in | `s2'·(1 − s1'(1 − dry1))` (`s2'` squared likewise for FX2's plug) |
  | tape in | 1 if the track is marked for tape (never ducked) |
  | drum/synth bus | `(1 − s1'(1 − dry1))·(1 − s2'(1 − dry2))` × `(1 − ducker)` if marked for tape × mute: a gain ramped linearly to that product across each block |
  | FX1, FX2 | × `(1 − ducker)` if marked for tape, constant for the block ([§ Tape track](#tape-track)) |
  | all of the above | × `1 − m·(1 − w)` with a module (`m` its send, `w` the external input's byte 12) [code app] |

  Dry level 255 keeps the dry signal (send/return). 0 crossfades it into the effect (insert-like): at 100 % send a track is then heard only through the effect [proven]. Mute acts on the bus path only: a muted track still feeds FX and tape.
- **Idle tracks**: after 1,000 blocks (1.45 s) without a rendered voice the DC blocker and the mix of that track are skipped (its gain and bus ramps still move halfway to their targets per block). After boot every track mixes for its first 1,000 blocks [code app].
- **Buses**: drum + synth, saturated, then `1.5x − 0.5x³` (small-signal +3.5 dB) into the main mix. FX, tape and input returns are added after it, unclipped [code `0x80118d84`].

## Pan and level: the engine's job

**The OS never applies `params[10]` or `params[11]` on instrument or FX tracks** (its only pan stage is the external input's): its instrument path has no read of them [code], and the app build's track loop reads only words 6–9 (10 and 11 for the external input alone) [code app `Synth::render`]. Every TE instrument engine applies them in `render` every block and at note-on [code, 14 of 14]:

```text
g   = level · v · trackGain(track) · keyTrack(pitch)           v = velocity · 0x01020408 + (velocity >> 4)  (127 → 1.0)
gL  = g · min(2(1 − pan), 1)        gR = g · min(2·pan, 1)     (centre: both 1.0; no −3 dB law)
per block: each gain moves (target − current) >> 8 per sample: a quarter of the way; onNoteOn sets them directly
```

- `trackGain` (set in `init` from `track`): bass 0.5, lead 0.375, arp 0.5, chord 0.3125, every other track 0.5. Several engines scale it (e.g. bass 0.425 in `saw013a`/`digital`, 0.75 in `ministringshort`) [code].
- `keyTrack`: 0.8 up to C4, then 0.7 at C5, 0.6 at C6, 0.5 at C7, 0.4 at C8, 0.25 at C9 and 0 from C10, interpolated within each octave by the squared fraction (linear in Hz) [code; `organ` uses 1.0].
- Engines with internal stereo fold it with the same two terms: `L = g[b(½ + a/2)·A + (½ − a/2)·B]`, `R = g[(½ − b/2)·A + a(½ + b/2)·B]` with `a = min(2p, 1)`, `b = min(2(1 − p), 1)` [code, `digital`].
- So at level 128, velocity 127, lead, C4: `g ≈ 0.15`. At level 255 on bass `g = 0.4` (−8 dBFS) × the oscillator's peak.

## TE's synths' levels (measured)

What TE's synth engines (firmware 1.2.45) put out, before the OS's track filter, DC blocker and mixer: their `.engine` files run as they are on the device bench (`opz cycles --binary … --dump`) with the OS's host model, in a build of the GNU simulator that runs the Blackfin+ instructions they use (not in the repository: [dev/sim/README.md](../sim/README.md#the-device-bench), engines without source). K = K-weighted rms in dB (unweighted by time): over 0.2–0.95 s for held notes, over 2 s for lines [num].

- **The gain law is the formula above**: linear in level (64 → 255: +6.0, +3.5, +2.5 dB a step) and in velocity, bass and arp 2.5 dB over lead, chord 1.6 dB under it, the key gain as given (analoga, ph3 the same within 0.1 dB). TE's BF70x code multiplies 32 × 32 bits (fractional: the product doubled, rounded at bit 31, saturated).
- **Each engine's own scale under `g` differs.** A held C3 on lead, level 128, velocity 100 (`g` = 0.118, −18.6 dB):

  | Engine (settings) | Peak dBFS | K | Peak against `g` |
  |---|---|---|---|
  | `analoga` (P1 0: saw only, filter 128: flat, resonance 0) | −26.8 | −34.6 | −8.2 dB |
  | `saw013a` (P1, P2 0) | −18.5 | −28.3 | 0 |
  | `ph3` v9 (clean saw, cutoff 255) | −18.2 | −21.8 | +0.4 |

- **`analoga`** (plug 10, flags 0x14: it filters itself, "saw, sub, noise with filter envelope"). Lead, level 128, velocity 100, C3, held. Peak / K:
  - P1, the oscillator mix (eight waypoints: P1's top 3 bits pick a pair, the rest crossfades them): 0 −27.0 / −34.6, 64 −28.6 / −35.1, 128 −31.3 / −36.1, 192 −30.1 / −36.0, 255 −28.5 / −35.6: the loudness within 1.5 dB.
  - P2, the filter envelope's amount, bipolar (no change across bytes ~124–131): at filter 64 and resonance 128, 0 −28.9 / −35.9 to 255 −22.8 / −34.0, the peak +6 dB and the loudness +2 dB.
  - Filter, a low-pass below 128 (flat from ~119): K −61.8 at 0, −52.7 at 32, −39.7 at 64, −35.7 at 96, −34.6 at 128.
  - Resonance, at filter 64: K −39.7 at 0, −36.1 at 64, −35.1 at 128, −29.8 at 192, −27.5 at 255: **12 dB louder, uncompensated** (a 303's passband drops as its resonance rises instead).
  - A line of sixteenths (filter 48, resonance 160, decay 40, sustain 0): peaks −20.5 to −22.7 dBFS, K −31 to −33.5.
- **TE's synth presets** (`plugPresets.json`, 8 synth plugs): level bytes 71–179, mostly 100–142, 128 the most common. Each played as a 2 s line of sixteenths (velocity 100) on its slot's track at its default octave (`cluster`, `digital`, `saw013a`, `chord` and `volt`: `electric`, `ministringshort` and `fm003b` need host features the bench lacks): median K bass −30.8, lead −28.2, arp −28.0, chord −32.8 (single notes), most within ±4 dB of it. Median peaks −20 to −26 dBFS. **`volt` is the loud one**: K −23 to −24 on bass, −19 to −22 on lead, −15 to −22 on arp, peaks −3.5 to −10 dBFS at levels 76–159 (its chain reaches ~3.8 × `g`, full scale near level 210 on bass), with a DC offset up to −22 dBFS the OS's blocker takes off. TE's bass presets (octave −2) sit low: their 30–120 Hz band is 14–28 dB over 400–1500 Hz (`saw013a`, `volt`), 40–50 dB for the near-sine basses of `cluster` and `chord`.
- **At level 128**: every preset again, its level byte set to 128, as the same lines (engines without flag `0x04`, TE's synths and `supasaw`, measured after the OS's track filter, and wide voices' K taken per channel, the powers averaged). TE's median K: bass −29.9, lead −28.1, arp −27.8, chord −32.3. Each engine's presets against it (median): `saw013a` −0.9, `cluster` +2.2, `digital` −1.6, `chord` −0.4 (its lead and arp presets mostly cut by their own high-pass, filter 162–211), `volt` +7.5. zoon's: `supasaw` v7 0.0, `bonze` v15 −3.8, `ph3` v15 about −2.4, `fuse` v4 +7.7 (with `volt`).
- **Peak doesn't tell loudness**: peak over rms runs from 3 dB (`ph3`'s clean saw through its filter, `fuse`'s sine) and 7 dB (`analoga`) to 11 dB (`supasaw`'s high-passed saws) and 17 dB (`bonze`'s glottal pulses). At one loudness `bonze` peaks 10 dB over `analoga`, so the peak against `g` (the table above) can't set an engine's level.
- **So** "−8 dBFS at level 255 on bass" is a full-scale oscillator through TE's gains, not TE's loudest voice: its chains run from 8 dB under it (`analoga`) to 12 dB over (`volt`). zoon's loudness target, TE's median at level 128, is a design rule: [kinds.md](../../.agents/skills/opz-engine/references/kinds.md) § Synth.

## FX tracks

What `renderFX(params, pitchBend, state, in, out, gain)` gets [code]: FX1/FX2 the LFO'd words, tape and master the smoothed ones. `in` = the summed sends (FX1/FX2), the tape bus (tape) or the main mix (master). `gain` = the track's gain byte × mute (master: 1.0). After it the OS runs the track filter (params 8/9) and the DC blocker and **adds the result to the main mix at unity**. It applies no pan, level or dry/wet. **An `out` left unwritten is not silence**: FX1 and FX2 share one `out` that nothing clears (FX1 would re-add FX2's last filtered return, FX2 FX1's current one), and the tape's is the instrument scratch buffer (the last instrument track's filtered signal) [code app `Synth::render`; device `0x11901a04`, `0x11901e04`].

**TE's convention** (delay, reverb, fdnreverb, dist, crush, chorus2) [code, emulated]: output **wet only**. `pan` is the **left/right balance of the wet return** (`L = min(2(1 − p), 1)`, `R = min(2p, 1)`), not dry/wet. `level × gain` is the output level. Both ramp a quarter of the way per block. The dry signal is the OS's (byte 12 of the FX track). No TE effect reads params 2–9 or 13–17. Chorus (master) is the exception: it processes `in` in place.

- **Pan and level never reach FX1/FX2 from their bytes**: FX1/FX2 have only two pages (P1, P2, filter, resonance and the LFO, no mix page), and `setTargetParameters` pins their layer-0 targets to centre (`0x3FFFFFFF`) and full (`0x7FFFFFFF`) at every sequencer tick, so a TE effect there returns at unity and centre [code `0x80117808`; code app `Synth::setTargetParameters`, both builds; TE's guide]. Only the LFO (targets pan 192–223 and level 224–255, on the per-block copy) moves them, and briefly a note on the FX track: its latch writes all 18 words from the bytes, which glide back to the pinned targets [code]. An effect still applies TE's balance × level × `gain`: that is how the LFO reaches its return. **Tape** gets its smoothed bytes (no LFO, no pinning): pan and level apply as the effect applies them. **Master** gets its smoothed bytes too (no LFO), with `gain` 1.0. TE's chorus reads P1 only.
- **LFO on FX1/FX2**: a note on the FX track (not 255) restarts it after `onNoteOn` ([§ LFO](#lfo)). Every target rewrites the per-block copy `renderFX` gets, so an effect can read the attack word (`params[2]`, target 128–159, no page edits it on FX tracks) as a free modulation source. The **pitch** target's word only reaches instrument voices (`Voice::render`), so on an FX track it changes nothing [inferred; `engines/rebound` v5 reads attack, unheard]. The LFO moves a word from its value in proportion ([§ LFO](#lfo)): from the byte 0 a negative depth has nothing to move, so a source read both ways needs 128 in the preset (`engines/rebound` v7). An effect may also read the filter word (`params[8]`, LFO'd) and follow it in its own filters: the OS filter still runs after it (rebound v7's loop). **Pan** is the one LFO target centred in every pattern on FX1/FX2 (pinned to `0x3FFFFFFF` whatever the bytes hold, a bipolar target: the depth up and down both move it), so an effect that needs no balance can take it as a two-way modulation source (`engines/rebound` v11, for its time). Attack keeps whatever a pattern stored (no page edits it), 0 in most: a negative depth has nothing to move.
- **Bend**: MIDI pitch bend on an FX track's channel is stored per FX track [code `0x8012d024`] and reaches `renderFX` as `pitchBend`, the same signed word as an instrument's ±200 cents: `sat(1.05·(v − 8192)/8192)` for the 14-bit value `v`, so ±1.0 in the wheel's last 2.4 % [code app `Sequencer::pitchBend`]. The device's `0x0666…` multiply near `0x80107fe0` is very likely that +5 % [inferred]. The global channel bends tracks 1–8 only, never an effect, and the UI has no bend for FX tracks. TE's delay, reverb, dist and crush read it, not fdnreverb, chorus2 or the master chorus [code].
- **Slot lists**: the OP-Z offers FX1 delay, reverb, dist, crush, fdnreverb, chorus2 and FX2 the same without delay (delay's 2 MB request only fits FX1's pool). Picking a plug recalls the pattern's stored sound for it, else applies its preset slot 0 index 0 but pan and level, from the OS's `plugPresets.dat` ([content.md](content.md)), whose dist, crush, delay and reverb carry the "no LFO" bytes 128/100/255/0 (`plugPresets.json`'s `0, 127, 255, 255` is their pre-7.31 encoding). TE's chorus2 has no preset and gets the OS's fallback bytes: on FX1 P1 127, P2 127, filter 127, resonance 0, level 255, **dry level 0**, LFO off, and on FX2 P1 179, P2 0 [code: table `0x81018F30`; code app `PlugManager::loadPresets`, `PatternContainer::applyPreset`]. The switch then sends note 255, which restarts no LFO.
- **FX timing** (sequencer keys 2 and 3, `index` = the track: 8, 9, 10 for tape): byte `+5` of the track's 12-byte record **in the current pattern** (`& 0x1f`, a write keeps bit `0x80`), so a value written there is saved with the pattern and follows pattern changes [code, read for the tape's index 10; for FX1/FX2 inferred]. Every project seen has **5** there (3/16: a dotted eighth) [proven: the user's ten projects]. Key 3 is a per-track runtime byte (sequencer `+0x39c0c3 + track`, not saved with the pattern, zeroed by the sequencer's resets): while it is set the OS **lights the key at index = FX timing** (`0x8011db0a`, LED table `0x8111312c`), so an engine that stores its key there gets it lit, one that stores another value lights that key instead [code]. TE's delay and fdnreverb set both in `onNoteOn` (notes 53–76: key 2 = `note − 53`, every note key 3), and the delay's table turns the index into a length: white keys 1/128 … 4 bars, black keys 1–10 sixteenths [code].

- **delay** (FX1, plug 34) [code, emulated]: one mono line (2 MB, 11.9 s), integer read. The tap goes through a one-pole low-pass (**P2**: `k_lp_table[34 + (P2 >> 25) + (P2 >> 26)]`, 117 Hz at 0 … flat at 255). That filtered tap is the output and, × **P1/2**, the feedback, written through `1.5y − 0.5y³` (repeats ×0.75·P1, −2.5 dB at P1 255). **No time knob**: the delay is the track's FX timing (above) at the tempo (key 4), and bend adds `bend >> 25` BPM (−64…+63) before the 40–220 clamp (3/16 at 120 BPM: 375 ms, 246 ms full up, 804 ms full down). Changes glide over ~0.37 s. The buffer is never cleared: the output stays muted until the line was written once, but stale audio leaks through the feedback.
- **reverb** (FX2, plug 35) [code, emulated]: nine two-tap feedback combs in three groups (9–156 ms), each damped by a one-pole (~6 kHz) and fed back × **P1²** (RT60 ≈ 0.5 s at byte 179, 1.6 s at 240, near freeze at 255). **P2** sets an input high-pass (16 Hz at 0, 99 Hz at 127, 720 Hz at 255) and the level of a mono early-tap sum added to both channels. Slow low-frequency cancellation loops and a fixed ±1 stereo matrix follow. Bend is a tone control: down darkens the damping, `k_lp_table[101 + min(bend >> 26, −1)]` (6 kHz → 0.94 kHz), up raises the loops' corner, `k_lp_table[10 + max(bend >> 25, 0)]` (28 Hz → 1.2 kHz) [code `0x81beb142`]. `memRequest` 114 KB, cleared in `init`.
- **fdnreverb** (plug 43, "the second reverb", FX2 slot 4 and FX1 slot 5 on the user's unit, FX2 in most of their projects) [code, emulated: a bit-exact model of `renderFX` matched the interpreter on 47,000 random samples]:
  - **Input**: `x = (L + R) × 0.1/g`, then a one-pole high-pass `y = c·(y₁ + x − x₁)` whose pole and gain are `c = 0.993 − 0.15·P2²` (corner 50 Hz at P2 0, 337 Hz at 128, 1.45 kHz at 255), then the **pre-delay**: the FX timing `t` (key 2, above) as `32t² + 128t` samples, integer, in a 19,880-sample ring (5 → 32.7 ms, 23 → 450.6 ms, `t` ≥ 24 reads outside the ring: clamp it). No input diffusion.
  - **Network**: six delay lines (6,144-sample rings) of **1370, 2177, 3165, 4204, 5067 and 5941 samples** (31–135 ms), each followed **inside its loop** by a Schroeder allpass of **119, 216, 262, 301, 393 and 459 samples** with coefficient 0.618. Each line `k` gets `s_k·(S/3 − y_k)`, with `y_k` its allpass's output, `S` the sum of all six and signs `s` = `+ + − + − −` (a negated Householder mix: lossless), × `g = 0.6 + 0.37·P1`, through a one-pole low-pass with unity DC gain and `d = 0.2 + 0.8·P2` (corner 1.6 kHz at P2 0, flat at 255), plus the pre-delayed input (gain 1, the same into every line). No modulation, no interpolation. The lengths come from an LCG seeded by `init`'s `arg2` (0 for effects → 416), stratified in sevenths of 6144 and 512 samples: the same network on every boot and on both FX tracks (CYCLES only seeds dead fields).
  - **Decay** (RT60, broadband, P1/P2 bytes): 0.89 s at 0/0, 1.41 s at 0/255, 2.08 s at 128/0, 2.27 s at 128/128, 4.26 s at 192/128, 23.1 s at 255/255. Undamped (P2 255) `RT60 ≈ 0.705 s / −ln g`. Per band `0.705 s / −ln(g·|H_d(f)|)`: **P1 = decay, P2 = brightness** (and a thinner low end: the input high-pass rises with it).
  - **Output**, wet only: `L = S − y₄`, `R = S − y₅` (four of five lines shared: L/R correlation 0.80 at every setting, a narrow image), × a gain control `0.1/(env + 0.1)` where `env` follows `|S|` (0.01 up, 0.001 down per sample): roughly 3:1 to 4:1 compression, −20 dBFS noise in → −29 to −30 dBFS out, never above about −25 dBFS RMS, the tail held up for 50–150 ms after loud input. Then TE's balance (pan) × `gain` × level, ramped ¼ per block. The first sound comes `pre-delay + 1370` samples after the input, as the loudest single reflection.
  - Reads P1, P2, pan and level each block (no smoothing: P1/P2 moves zipper on automation). Not bend, not params 2–9 or 12–17. `onNoteOn` sets keys 3 and 2 like delay. `memRequest` 239,300 B (allpasses, lines, ring), all cleared in `init` with the 180-byte state. The allpass lengths and the scratch pointer sit in **globals** shared by the FX1 and FX2 instances (harmless only because both draw the same network).
- **dist** (plug 99, flags `0x01`, "overdrive distortion": amount, cutoff) [code, emulated: a model matched the interpreter bit for bit]:
  - **2× oversampled** by using each input sample twice (no interpolation), then **four identical stages in series** at 88.2 kHz, then the first of every two results is kept (no decimation filter). A stage, per channel: an asymmetric shaper `x + d·|x|·min(1, 1 − x)` with `d = P1²/2` (positive half ×(1 + d(1 − x)), negative half ×(1 − d): even harmonics), a one-pole low-pass `k_lp_table[min(36 + ⌊128·P2⌋, 100)]` (DC gain 1), the gain `1 + P1` plus the bend terms, the odd clipper `v + v|v| − v³` on `v` clipped to ±1 (slope 1 at 0, **expands** small signals: `u(0.25)` = 0.297), then a DC blocker `c(y + u − u₁)` (the inner sum saturated) with `c = 0.99902 − max(P2 − ½, 0)/64`.
  - **P1 = drive**: per-stage gain ×1 … ×2, asymmetry 0 … 0.5, the output trimmed by `1 − 0.75·P1` (−12 dB at 255). Small-signal gain at 1 kHz: +0.1 dB (P1 0), +10.9 dB (128), +16.7 dB (255). **P1 0 is not clean**: a −12 dBFS sine comes out at −9.3 dBFS rms with 8.5 % THD (odd).
  - **P2 = a two-part tone knob**: 0–128 opens the four stages' low-passes (their small-signal −3 dB band, with the DC blockers: 25–145 Hz at 0, 30–800 Hz at 64, 31 Hz–4.7 kHz at 127, 32 Hz–5.0 kHz at 128). Above 128 it stays open and the DC blockers rise into a low cut, 94 Hz at 160, 154 Hz at 192, 268 Hz at 255. TE's preset sits at 127 [num].
  - **Bend**: up adds `bend·x'` (this channel's shaped signal, brighter). Down subtracts `|bend|·x'` of the **other** channel (with L = R it cancels: −31 dB at full bend down).
  - Reads P1, P2, pan, level, bend and `gain` each block, no smoothing (P1/P2 jumps zipper). No `memRequest` write (it needs none), 112-byte state cleared in `init`. TE's preset: P1 0, P2 127, **dry level 0** (an insert).
- **crush** (plug 109, flags `0x01`, "vector semilinear crusher": amount, cutoff) [code, emulated]:
  - A **sample-and-hold rate reducer, no bit-depth reduction**: each channel grabs the current input sample and holds it for `1 + 128·P1²` samples (44.1 kHz at P1 0, 4.9 kHz at 64, 1.33 kHz at 128, 342 Hz at 255) **plus `64·P1³·|y|`** (a louder output holds longer: the "semilinear" part) **plus `32·|bend|`** on one channel (down: L, up: R), accumulated in a 16.16 phase, so the hold dithers between whole samples.
  - Then a one-pole smoother `y += a·(h − y)`, `a = 3k`, `k = 0.6581·P2² + 0.00195` (bend moves `k` towards ½): **P2 = cutoff** from 41 Hz (0) through 5.1 kHz (128) to **flat at 181**, then **resonant at Nyquist** (+40 dB at 255: a spike on every hold step). `a` falls to `k` when the held sample is below 2⁻¹⁶ (silence decays 3× slower). The output is **one sample late** and keeps the rms (unity gain at P2 ≥ 128).
  - Bend also subtracts `|bend|` × the other channel's output (up from L, down from R): the image decorrelates (−0.66 at full bend).
  - Reads P1, P2, pan, level, bend and `gain`. No trim. No `memRequest` write, 32-byte state. TE's preset: P1 90, P2 136, **dry level 0**.
- **chorus2** (plug 13, "chorus-80, oldschool chorus": speed, depth) [code, emulated]:
  - Two lines of 4,096 samples, **L into line A, R into line B**, each input high-passed (pole and gain 0.8941: −3 dB at 784 Hz), ×1.4 and `1.5v − 0.5v³` on the way in. Each line is read with linear interpolation at `D0·(1 ± s·tri)`, **D0 = 1493.8 samples (33.87 ms)**, A with `+`, B with `−` (opposite directions).
  - `tri` is one **triangle LFO**, +1 at the start, phase step `4000 + ⌊60000·P1⌋ / 2³²` per sample: **P1 = speed**, 0.041 Hz (24 s) … 0.657 Hz (1.5 s). **P2 = depth** `s = 0.05 + 0.95·P2` (±1.7 ms … ±33.9 ms), gliding to a new value within one block. From the middle up it is a heavy, vibrato-like doubler (±43 cents at 128/128).
  - Outputs **cross-mixed and inverted**: `L = −(0.126·A + 0.874·B)`, `R = −(0.874·A + 0.126·B)` (each output is mostly the other input). Wet only, no feedback. +4 dB on the cross path at 2–5 kHz, −20 dBFS noise in → −17.4 dBFS out, L/R correlation 0.28 for any input. At depth ≈ 1 (P2 255, 254 still keeps 5.6 samples) the delay touches 0 and the read blends into the line's oldest sample, 93 ms old: for ~165 samples at the bottom of each line's sweep, twice per LFO cycle (zoon's model does the same).
  - Reads P1, P2, pan, level and `gain`. Not bend. `memRequest` 32 KB (both lines), cleared in `init` with the 48-byte state. **No TE preset** (the OS's fallback bytes above). The user's one use is P1 20, P2 255, dry level 255.
- **Flag `0x01`** (dist, crush, tapetwo) [code]: read only by the project upgrade to 73.4 (`0x80112340`): every older project gets FX1/FX2 byte 12 (dry level) in all 16 patterns set to 0 if that FX's plug has the flag, else 255. Nothing else reads it (not the mixer, the engine switch, note-on or the UI): dist and crush arrive as inserts at run time only because their presets carry dry level 0.
- Project values on FX1/FX2: dry level 255, level 255, pan 127 in every project seen (TE's plug presets ship level 128, dry level 0) [proven: the user's ten projects].

### The FX pools

The four effect tracks' pools are one fixed block of 4.27 MB at `0x8112B21C`: FX1 2 MB, FX2 256 KB (`+0x200000`), tape 2 MB (`+0x240000`), master 16 KB (`+0x440000`). `init`'s `mem` is the track's ([engines.md](engines.md#effects-renderfx)) [code]. TE's reverbs clear theirs in `init`. The OS also **zeroes all of them without calling `init`** [code]:

- STOP while playing sets a count (sequencer `+0x62`) to 1, each STOP while stopped adds 1. At 3, two presses after the stop, the stop handler (`0x8010c228`) calls `0x8010af30`: `Synth+0x577e` = 1, which fades every FX return to 0 in the parameter smoother (`0x801183d8`), and a timer (sequencer `+0x64`) = 0.
- The sequencer tick (`0x8010d5c8`) adds 20 to the timer. Past 50, about three ticks on, it calls `0x8012d088`: `memset(0x8112B21C, 0, 0x444000)` (the ROM's memset), then `0x577e` = 0 and the timer off (`0xFFFF`). A bounce's start also clears `0x577e`.
- The memset runs in the sequencer task, interrupts not masked: effects go on rendering while it zeroes their pools front to back (FX1 first, FX2 2 MB in), over many blocks. No `init`, no `onNoteOn`. TE's effects keep their control state in the ≤ 200-byte state and mostly audio in the pool (fdnreverb keeps its pre-delay index and filter states at the pool's end: harmless at 0): it kills their tails, nothing else.
- `space` v10 kept its line pointers at the start of its pool: on the render after it restarted from the zeroed record, it stored to address 0 (`ADI_EXC_DATA_CPLB_MISS`, `DCPLB_FAULT_ADDR` 0, RETX in slot 11, a reboot after a double STOP press, 2026-11-24) [proven].

An effect must survive its pool turning to zeros between any two renders ([engines.md](engines.md#rules) rule 9). `opz crashcheck` zeroes it under every effect (over 13 blocks from the start, then at once).

## Tape track

Track 10 runs its plug (TE's `tapetwo`, plug 38, or any effect put in a tape slot) through the same `renderFX` as FX1/FX2, on a bus of its own. Read from 1.2.45 and TE's `tapetwo` [code unless noted]. An effect in a tape slot runs and sounds right on a device [proven, 2026-12-02, H-R2: `gater`]: each new one gets the [tape effect hardware check](../../.agents/skills/opz-engine/references/kinds.md#tape-effect-hardware-check).

- **Input**: every instrument track marked for tape (bit *t* of the u16 tape mask, `Synth+0x5298`, set from the pattern's tape routing mask by `setTargetParameters`) sends `y` (after its filter, DC blocker and gains, the same signal as its FX sends) × `(1 − module send)` at **full level** into the tape bus. Unmarked tracks send nothing. The external input (track 13) has its own tape send. The tape input itself is never ducked.
- **Call** (`0x80119536`, after the timed instrument stage, before FX1 and FX2): `renderFX(params, bend, state, in, out, gain)` with track 10's **smoothed** words (`0x11900904 + 10·0x48`, no LFO, no pinning), the FX record's bend (`+0xd8`), its state (`+0x10`, 200 B), the tape bus, a separate `out` and `gain` = track 10's gain × mute. The FX wrapper (`0x8012ce7a`) skips the call when the record has no plug. Cost: like FX1/FX2, untimed (never killed), inside the 580,499-cycle block ([cpu.md](cpu.md#the-audio-path)).
- **After it**: the tape filter (bytes 8/9) and DC blocker, then `main += (1 − s2)·out`, `FX1 in += s1·out`, `FX2 in += s2·out` with the tape's own sends `s1, s2` (bytes 6/7). FX1 and FX2 render later in the same block, so they hear the tape this block, and a tape FX2 send crossfades the return out of the main mix.
- **Ducker** (`sequencerSetValue(1, v)`, Q31, stored at `Synth+0x56a0`, next to FX1/FX2's `+0x5698`/`+0x569c`, their own `1 − dry level` the mixer writes): every marked track's **dry bus and FX1/FX2 sends** are scaled by `1 − v` (saturating: `v ≤ 0` ducks nothing, it never boosts). It is read at the start of each block's track loop, before the tape renders: **a value set in block N acts from block N + 1** [code `0x80118a02`]: on the FX sends as a constant for that block, on the dry bus inside the bus gain's ramp, which reaches `keep1·keep2·(1 − v)·mute` linearly across block N + 1 [code `0x80118b16`; code app `Synth::render`]. So a "replace" effect outputs `in × e × g(t)` with `e` the ducker it set one block earlier: the marked tracks then sound `in·(1 − e + e·g)`, except in a block where `e` changes, where the dry part still ramps from the old value (a jump from 0 to 1 sums to `in·(2 − i/64)`, up to +6 dB for 64 frames, if the output follows at once: keep the ducker's steps small, or ramp the output across that block as the OS ramps the dry).
  - **Key 1 is the tape's ducker whatever track writes it** (`0x8010990c` passes track 10): an effect on FX1, FX2 or master that writes it ducks the tape-marked tracks too, and wins over the tape's write (it renders later in the block) [code].
  - **Reset only at boot**, by the boot-time `Synth` reset (`0x80117ce4`, from `0x8002de54`): not on a plug switch, a pattern change or stop. An engine that ducks and is then replaced by one that never writes the ducker leaves the marked tracks ducked until the OP-Z restarts. **Every tape engine writes it every block** (0 if it only adds).
- **Pages** (the knob UI's per-track page list, `0x811131cc`) [code]: tape has **two pages**: P1, P2, filter, resonance (centre-detent LED cue on P2 and filter, whatever the plug's flags) and FX1 send, FX2 send, pan, level, seen with `gater` and `orbit` [proven 2026-12-07]. No envelope or LFO page: bytes 2–5 and 13–16 only change through a preset (or a project write). For reference: drums have sound (cue P1, filter), envelope, LFO and mix pages, synths sound, envelope, LFO (arp: arpeggiator) and mix, FX1/FX2 sound and LFO, master **one page**, its sound (bytes 2–5 have no page there) [proven 2026-12-16, the owner's unit].
  - **The centre cue** (`0x8011f030`–`0x8011f080`): each dial's cue comes from a table indexed by the page's id (`0x8111318c`). The plug flags `0x08` (P1) and `0x10` (P2) are added **only on page id 0**, the sound page of synths, FX1/FX2 and master. The tape's sound page is id 7 (cue on P2 and filter) and the drums' id 5 (P1 and filter): **on the tape P2 is always cued and P1 never**, whatever the flags (on drums the reverse) [code].
- **Hold track + a dial** sets track-wide bytes on the tape too: the red dial **byte 12, the dry level** [manual]. The blue dial the **note style**, byte 17, which on the tape offers three of the drums' four: retrig, mono, gate, **no loop**, its LED in **thirds** (0–85, 86–170, 171–255, the synths' note-style zones), the drums' quarters not matching the LED [proven, 2026-12-05]. The dial turns through the bytes (no detents) and the OS lights its LED with `(n × byte 17) >> 8`: n = 4 on the drum tracks (0–3), 3 on every other track, the tape included [code: the hold-track page's dials, `FUN_801251d4`, `0x801252c8`]. Neither the OS (byte 17 only allocates instrument voices) nor TE's tape reads byte 17 there, so it is a free 3-way switch, saved with the pattern and set by the preset. It reaches `renderFX` in `params[17]` (the tape gets all 18 smoothed words) [code]. TE's drum sampler reads its play mode as `params[17] >> 29`: 0 retrig, 1 mono, 2 gate, 3 loop [code]: on the tape, read the byte (`params[17] >> 23`) in thirds instead.
- **Notes**: keys on the tape track and its recorded steps reach `onNoteOn`/`onNoteOff` as on FX tracks. TE's keys send MIDI 53–76 (`key = (note − 53) mod 24`, 14 white and 10 black keys). **Selecting a plug** on an FX or tape track calls its `init` (interrupts masked) and then **`onNoteOn(0xff, velocity, state, params)`**: note 255 is the switch, not a key. Ignore notes above 127 [code `0x8012ced0`]. The plug, and so `init`, changes only when the pattern's tape plug does: patterns that share the plug share its state, and patterns with different tape plugs switch it at each pattern change, the sequencer running [emulator]. A tape note can be shorter than a step: the sequencer's default step duration sets it [proven, 2026-11-23].
- **FX timing**: keys 2 and 3 with `index` 10, as on FX1/FX2 ([§ FX tracks](#fx-tracks)). The freeze byte (key 0) is a sequencer field whose reader is still unknown (Q-32).
- **`tapetwo`** (plug 38, slot 9, flags `0x01`, 2 MB): a 2 × 1 MB recorder that loops the marked tracks.
  - Reads P1 (speed coarse), P2 (speed fine) + bend/16, pan, level, **byte 12** and `gain`. No other byte. Sequencer keys: 4 (tempo, at loop start), 5 (playing), 2 and 3 of index 10. Every block it writes **key 0 = !playing** and the **ducker = ramp × (1 − byte 12)**: `ramp` is one global moving ±`0x17C0000` per block (a full swing in 86 blocks, ≈ 125 ms) towards +1 while a loop plays and towards −1 otherwise (saturating, negative ducks nothing). Byte 12 is thus the tape's **dry level** while looping. TE's preset has 0 (full replace) and no page edits it.
  - Notes 53–76 only (others, 255 included, are ignored), every note sets key 3 of index 10. A **white key** starts a loop at one of 14 positions. A **black key** writes its key into track 10's **FX timing** (the loop length, through the delay's table: [§ FX tracks](#fx-tracks)) without restarting. The held key's note-off ends the loop at its boundary.
  - `init` clears its whole 2 MB pool with interrupts masked (about 0.5 M instructions in the emulator: several blocks on a unit) and writes only part of its 200-byte state: bytes 0–7, `0x14`, `0x1d`–`0x20`, `0x24`–`0xa3`, `0xc0`–`0xc1`. The rest keeps the last tape plug's bytes. Its place in the step, the word at `0x18`, is added to the head of a loop a white key starts before the first step change, and past half a step that loop never ends: a stuck loop ([KB-8](known-bugs.md#kb-8-tes-tape-starts-on-the-last-tape-plugs-state)) [code, emulator 2026-12-21]. On a stock OP-Z it is the only tape plug, so its `init` runs once. `initModule` keeps `cb` and asks for 2 MB.
  - Preset: `0, 127, 0, 127, 127, 127, 0, 0, 127, 0, 127, 255, 0, 0, 127, 255, 255, 0` (byte 12 = 0).
  - `apetape` and `recplaytape` (in `engines/`, not in TE's plug list) are older tape players built as instruments (`render`), not effects.

## Master

- **Plug** in place (`out` = NULL, `gain` = 1), then the OS filters and DC-blocks that same buffer [code, both builds]. TE's `chorus` (plug 39) reads P1 only and writes `in` [code, emulated]. `engines/master.engine` has a private ABI and is not loaded by `plugs.json` [code].
  - **Any FX plug can sit there** [code]: master's call (`0x801198b0`) goes through the same dispatcher as tape, FX1 and FX2 (`0x8012ce7a`: the FX record of track 11, called when its plug id is non-zero) with `params` = master's smoothed words, `in` = the main mix, `out` = 0, `gain` = `0x7fffffff`. The FX plug switch (`0x8012ced0`) takes any registered plug id on tracks 8–11: with interrupts masked it copies the plug's entry points and calls `init(state, 11, 0, master pool, scratch)`, then `onNoteOn(0xff, …)`. TE's chorus exports the standard five entry points (empty `onNoteOn`/`onNoteOff`, `memRequest` 16 KB). An engine that writes `out` writes address 0. zoon offers master slots 2–10 to `"master": true` effects ([engines/push](../../engines/push/README.md)): one played on an OP-Z's master as intended [proven, 2026-11-24, H-R1], and each new one gets the [master effect hardware check](../../.agents/skills/opz-engine/references/kinds.md#master-effect-hardware-check).
  - **Cost**: the chorus's `renderFX` has no branch, 116.2 cycles per sample in every block, P1 0 included [code, num]. The OS's master stage after it and the breakdown: [cpu.md § Master](cpu.md#master-11).
  - **The chorus** is a stereo widener: the high-passed (pole and gain 0.9058, 693 Hz) **mono sum** goes into a 2,048-sample line. **Four taps** `1024 + 256·y_k` samples late (23.2 ± 5.8 ms, linear interpolation) on four coupled-form sine LFOs at **0.114, 0.159, 0.137 and 0.183 Hz**, started at 0 (each tap first moves longer). `wetL = t₀ − t₁/2 + t₃/2 − t₂/4`, `wetR = t₂ + t₁/2 − t₃/2 − t₀/4` (wet L/R correlation −0.64). Then `x ← (1 − P1/4)·x + P1·wet` in place. **P1 0 is a bypass** (TE's preset and 147 of the user's 160 pattern slots). 16 is TE's demo flavour (−0.15 dB, correlation 0.99). At 255 a mono mix comes out decorrelated and peaks can reach full scale before the master stage.
  - `memRequest` 16 KB (8 KB used and cleared in `init`). The four LFOs live in **globals** (shared by any second instance), re-seeded by every `init`.
- **Filter** (master bytes 8/9, no LFO) and **DC blocker** on the main mix. The **bounce tap** (recordings) is here.
- **Compressor** (`FUN_11a01254`): a moving average of the peak excess over 255 frames, attack/release one-pole (release ≈ 13.03 s / BPM, clamped at 180 BPM), gain `1 − 4·amt·env`, no make-up. Its threshold follows itself (no floor) so that the held gain reduction settles at the mixer's **punch** level (byte 514 of the project). `amt` and attack are the master's bytes 14 and 15, read from **layer 1's** words (the pattern's stored sound, not the sequencer's step-locked copy the master plug and filter get) [code `0x11900904 + 0x480 + 0x7d0`, `0x7d4`]. Every project seen has 182 and 232 there [proven: the user's ten projects]: which control writes them is open (Q-Z7).
- **Master level and drive**: `y = (1 + 3v²)·x` with `v` the mixer's master level (×1 … ×4, +12 dB), then `(1 − d)·y + d·(1.5y − 0.5y³)` with `d` = master P2, layer 1's too (`+0x79c`) [code]. The `Synth` constructor zeroes the smoothed mixer levels, which glide up from 0 [code app] (a new project's levels: Q-Z7).
- **Volume knob** (interrupt): linear, ramped. The output stays 32-bit Q31 (SPORT slot 32 bits) [code].
- **Notes on master** are not audio: they transpose the tracks marked on master (`magicChordUpdate`) [code, manual p.44], [below](#the-master-chord).

### The master chord

The OP-Z doesn't send it: TE's app runs its own copy of the sequencer on the synced pattern and computes it, and zoon's live screen does the same (`packages/core/src/live/chord.ts`, TE's clock in `packages/screen`). Read from TE's Android app 1.3.3's native sequencer and its macOS app 1.3.1's chord panel [code app], not yet compared with a unit ([checklist](checklist.md#live-state)).

- **Base**, every sixteenth, playing or stopped: the notes of the bass (×4), lead, arp and chord tracks marked on master, over the pattern's 16 steps, weighted by step (step 1: 5, step 9: 4, steps 5 and 13: 3, the other odd steps: 2, the rest: 1). The heaviest pitch class is the **root** (ties to the lowest). Master notes on step 1 whose lowest is the root add their pitch classes (5 each). The **key** is the first that holds every counted pitch class, searched around the circle of fifths from the major key whose fifth is the root: that key, a fifth down, their harmonic forms, a fifth up, two down, and so on. A key is a major scale or the **harmonic minor of its relative minor** (its degree 5 raised). A plain C–E–G bass gives F major on C (mixolydian), a B in it C major. No marked bass, lead, arp or chord track, or no key that fits: no key (TE's panel shows "undef").
- **Master chord**: up to 3 master notes. Their key is the nearest to the base's that holds them (the same search from the base key), their **note** the lowest's pitch class, the **offset** `lowest − 60 − root` (a master note on the root's pitch class in C4–B4 moves nothing, an octave lower everything an octave down).
  - **Latch** (master byte 17 below 86): the notes on the master track's current step, kept through its empty steps, cleared when the master loops to its first step and on play, stop and pattern changes. A muted master freezes the chord. The master's notes don't play.
  - **Free** (86 and up): the master notes sounding, oldest first, played with their own lengths.
  - Live master keys and held notes come first. TE's app splits latch and free at 86, the thirds of the byte as the master's LED reads them.
- **Transposition**, when a marked track's note is triggered (live keyboard notes never): its degree in the base key, minus the root's, plus the chord note's degree in the chord's key, in the octave of `note + offset`. A note outside the base scale moves even under a chord that changes nothing. With no key, notes move by `offset` semitones, the arp and chord tracks folded back near the root. The tonality step component (bit 11) snaps, bypasses, moves chromatically or by scale steps before it.
- **TE's clock**: a key face (the circle of fifths, c at the top, g a fifth clockwise) turned so the chord's key comes to the top under a blue marker, a fixed mode face (i at the top, v, ii, vi, iii, vii clockwise, iv anticlockwise) and a red hand on the chord note's numeral. Beside it the base key and mode boxes, and when the chord changes them an arrow and the target's. Names: majors flat (c, d♭ … b), minors by their relative minor, notes sharp in the sharp keys, the modes major, dorian, phrygian, lydian, mixo, minor, loco (the harmonic's with a `*`, its fifth `dim`).

## Lights track

Track 14 drives up to 16 DMX light units. The OP-Z doesn't send their colours: TE's app computes them in its copy of the sequencer and lights engine (`DmxController::tick`, once a sequencer tick, `SequencerState.leds`, 48 bytes) and colours its lights panel's 16 spots with them, the values the OP-Z draws on its step keys too. zoon's port: `packages/core/src/live/lights.ts`. Read from TE's Android app 1.3.3 [code app], not compared with a unit ([checklist](checklist.md#live-state)).

- **Clocks**: the sequencer's ticks (96 a quarter note, 24 a step) run playing or not, and a 50 Hz update. The engine's counter counts ticks from the last play start and drives the scroll.
- **Bytes**: 0 the main colour (a hue), 1 the alternate colour, 8 the pattern's scroll, 9 the intensity. Bytes 6, 7, 10, 11 only reach the DMX channels. Track 14's record byte +5 picks the light pattern (0–9).
- **Patterns** (unit 0 left): all, 0–7, 0–3 and 8–11, pairs, every other one, every fourth, 0 and 8, the middle two, 6 and 9, none. Byte 8 scrolls them toward unit 0 below 117 and toward unit 15 from 140, from a place every 768 ticks near the middle to every 3 at the ends, standing still between.
- **Hues** in eight sectors of 32: red to yellow, to green, to cyan, to blue, to magenta, to red, to pale pink, then white.
- **Keys**: the 14 white keys (F3 to E5) are animations while their note is down: mirror, invert, alternate colour, colour cycle, flash (a fast attack and a slow release, a tick at a time), random, **note follow** (each unit lit by the notes of the other tracks, unit = note mod 16, drums in the main colour, the rest in the alternate, fading over 3 s), none, sweep left, sweep right (a unit every 40 ms, run to the end), strobe (80 ms), fast strobe (40 ms), none, fog (DMX only). The 10 black keys select the light pattern and write it into the pattern.
- **Output** per unit: its hue's RGB × its intensity × byte 9, at most 254.


## The engine contract

What an instrument must do so every OP-Z page works (the [SDK template](../sdk/templates/synth/engine.c) does all of it, `opzsim` checks it):

1. `render`: return at once if `env->stage == 0`. Otherwise call `cb->updateParametersADSR(env, params[2], params[3], params[4], params[5])` **every block**, with the raw words.
2. Step `env->level` per sample (`opz_env_tick`), multiply the output by it, store it back. To end a voice early (a one-shot sample is over), set the stage to 0.
3. Read **P1 and P2 in `render` every block** (smooth inside the block if a jump would click). Latching them in `onNoteOn` kills knob moves on held notes, the LFO on P1/P2, step locks between notes and legato notes.
4. Apply **level (`params[11]`) and pan (`params[10]`) in `render` every block**, with velocity at note-on, TE's law above (`opz_voice_gains` in `opz_dsp.h`). Ignoring them kills the level and pan knobs and their LFO.
5. Read `pitch` every block and add `pitchSlope` per sample. Never latch a frequency (portamento, bend, vibrato, legato all arrive there).
6. Never read params 6, 7, 12–17. Read 8/9 only with plug flag `0x04`, and then filter (the OS filter is skipped).
7. Add into `out` with saturation. Keep per-voice data in `state`. Accept any word.

Effects: write all of `out`, **wet only**, `pan` as balance, `level × gain` as level (on FX1/FX2 pinned by the OS to centre and full, moved only by the LFO, on tape the track's bytes). Leave the dry signal to the OS (byte 12 of the FX track). A send-style preset keeps byte 12 at 255. On tape, write the ducker every block (0 for an effect that adds, [§ Tape track](#tape-track)) and ignore note 255 (a plug switch).

### Why engines lose pages

| The engine… | What the user hears |
|---|---|
| ignores `params[10]`/`[11]` (an earlier SDK rule: "engines own only P1 and P2") | pan and level knobs, their LFO and preset levels do nothing, and the engine is louder than TE's on lead and chord |
| latches P1/P2 at note-on | knob turns on held notes, LFO → P1/P2 and legato notes change nothing |
| never calls `updateParametersADSR` | note-off ignored, voices never freed (stuck notes, lost polyphony), green page dead |
| calls it with bytes or scaled values | every rate at its fastest, sustain wrong |
| filters itself without flag `0x04` | filtered twice: steeper, double resonance (with `0x04` and no filter: dead filter page) |
| latches `pitch` | no portamento, bend, vibrato or legato |
| an effect mixes its own dry with pan as dry/wet | double dry with byte 12 at 255, and pan does not balance the return |
