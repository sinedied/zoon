# Engines

The contract between OS 1.2.45 and a `.engine`, the memory slots, the CPU budget, the toolchain and zoon's build
pipeline. Initial research references included op-free's `sdk/docs/engine-abi.md`, `memory-slots.md`,
`research/cpu-budget.md`, and `research/toolchain-setup.md`; the implementation below is zoon's own reading of the
OS and TE's engines ([host.md](host.md): what the OS does with each parameter, and the engine contract). zoon's own
SDK (`dev/sdk`: headers, templates,
linker script, memory-slot table), simulator (`dev/sim`, native + WASM) and CLI (`packages/cli`) implement this. Labels:
[README](README.md#evidence-labels).

## Pipeline

```text
new ──► sim ──► golden ──► build ──► verify ──► crashcheck ──► cycles ──► install (app, demo device first)
```

| Step | Command (see `npm run opz -- --help`) | Gate |
|---|---|---|
| Scaffold | `npm run opz -- new <name> --kind synth\|drum\|fx` | picks a free zoon plug id and memory slot, records them |
| Simulate | `npm run opz -- sim …` | hear it (`--chain` or `chain on`: through the OS's filter, mixer, FX and master); host checks (state budget, adds-into-`out`, voice freeing) and the [engine contract](host.md#the-engine-contract) |
| Golden | `npm run opz -- golden <name>` | render hashes committed; re-render only for intended sound changes |
| Build | `npm run opz -- build <name>` | `bfin-elf-gcc` into the slot window, LDR pack; linker refuses overflow |
| Verify | `npm run opz -- verify <name>` | the device loader's checks (below) |
| Crash check | `npm run opz -- crashcheck <name>` | device build in `bfin-elf-run`: stack, registers, guards, NULL page, every preset, half-written states, worst parameter/pitch streams; 0 errors |
| Cycles | `npm run opz -- cycles <name>` | worst block within budget ([CPU](#cpu-budget)) |
| Install | the app (backup → plan → push → read back) | spare project, never the start-up one |

**Definition of done**: verify passes and the slot is recorded; crash check 0 errors; goldens pass; CPU measured and
documented (worst block); presets (index 0 of every slot the tracks read; FX: one) and a README (knobs, presets,
CPU, slot, credits); ported DSP only MIT/BSD/ISC/public domain, credited; the plug id it was tested with; installed,
played, removed and reinstalled on hardware without errors. Bump `plug.version` **and** `engine_version` on every
binary change.

## File format and loader

An engine is an ADI **LDR boot stream** of 16-byte headers, each optionally followed by data [code]:

```text
u16 flags (0x5000 FIRST|IGNORE, 0x0100 FILL, 0x8000 FINAL) · u8 header XOR (all 16 bytes XOR to 0) · u8 0xAD
u32 target address · u32 count · u32 argument (first block: offset of the FINAL header = file length − 16; FILL: 0)
```

Blocks: FIRST (target `0x11a00000`, no payload) → **export table at the slot base** → `.text`/`.rodata`/`.data` →
FILL (`.bss`, value 0) → FINAL (`0x11a00000`). Export table: `0xfeed0ad1, 0xad1facef`, then `{u32 name_ptr, u32
target}` pairs, then `0, 0`; names are NUL-terminated ASCII inside the slot.

Loader (`dlm`: `FUN_8002ae50`, `FUN_8002ac00`, `FUN_8002b02c`; symbols `FUN_801419a8`) [code]:

1. Reads `/yaffs2/user/<path>` whole into a heap buffer.
2. Each block: byte 3 = `0xAD` ("Bad header"), header XOR = 0 ("Bad header checksum"), **entirely inside the slot
   window** ("Bad address"); FILL value must be 0. Copies, zero-fills, flushes the I-cache.
3. Looks up and calls `initModule(0, &callbacks, &memRequest)`: must return **non-zero**.
4. Looks up `init`, `onNoteOn`, `onNoteOff` and `render` (instrument) **or** `renderFX` (effect): all required.

No signature, hash or version gate. Every engine listed in `plugs.json` loads **at boot** (alphabetical by path); a
patch import loads only **new** paths, so a replaced engine runs its old code until a restart [proven].

**Calling convention** (Blackfin C ABI; GCC matches TE [proven, Q-01]): args in R0–R2, then stack (`SP+0x0C`…);
return in R0; callee-saved R4–R7, P3–P5, FP; plain C names (GCC adds `_`, irrelevant: lookup is by string).

## Entry points

| Export | Signature | Called |
|---|---|---|
| `initModule` | `uint32_t (uint32_t version, const Callbacks *cb, uint32_t *memRequest)` | once at load; keep `cb`; set `*memRequest` (FX buffer bytes, else 0); return non-zero |
| `init` | `void (void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)` | instruments: at a voice's first note on the plug; FX: when the plug is selected (**interrupts masked**: keep it short) |
| `onNoteOn` | `void (int note, uint8_t velocity, void *state, const uint32_t *params)` | note start; FX may get `params == NULL` (velocity 0) |
| `onNoteOff` | `void (int note, void *state)` | note end; also from the overload killer **inside the audio interrupt, repeatedly** |
| `render` | `void (fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)` | instruments, per voice per block |
| `renderFX` | `void (const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)` | effects, per FX track per block |

`init`: `state` = voice state (**≤ 280 B**, voice record `+0x48`; bytes past it are the OS's portamento fields) or
FX state (**≤ 200 B**, FX record `+0x10`; then the OS's pitch bend and plug id). `track` 0–15 (effects: 8 FX1, 9 FX2,
10 tape, 11 master). Instruments: `arg2` = the plug's **sample-pack id** (crc32 of `samples`, 0 if none) and `mem`
= a **per-voice 8 KB buffer** (`0x8156FAB8 + voice·0x2000`, not cleared between plugs) [code `0x8012d3e4`; untested,
Q-Z4: until then keep using a static pool]. Effects: `arg2` = 0, `mem` = the track's pool (size = `memRequest`).
`scratch`: a 2 KB host scratch buffer (TE's `crush` uses 256 B of it, `organ` and `ep` 8 × 256 B); never keep
state there across blocks. Clear `state` in `init` (a voice that keeps its plug gets the next note on the previous
note's state); TE's instruments clear it in every `onNoteOn` too.

## Instruments: `render`

- **64 frames of interleaved stereo (128 values) at 44.1 kHz.** All voices of a track render into the same buffer:
  **add with saturation, never overwrite**, write both channels [proven].
- `pitch`: Q32 phase increment per sample (`f = pitch × 44100 / 2³²`; C0 = `0x184CBB`), portamento/bend/vibrato/
  detune applied. `pitchSlope = (pitchEnd − pitch) >> 6`, add per sample. **Read both every block**: legato notes
  glide without `onNoteOn`. `pitch` can exceed `0x7FFFFFFF` (to ~`0xB66E2BE5`); compute in `uint32_t`.
- **Drum tracks**: `pitch` is a fixed unity rate (**1024** at standard tuning, 408–2,565) [proven]; the key comes
  from `onNoteOn`: keys send MIDI 53–76, each octave press ±24: `key = (note − 53) mod 24`, `octave = floor((note −
  53) / 24)`.
- **Envelope** (host-owned, engine-advanced; exact model in [host.md](host.md#envelope)): if `env->stage == 0`
  return; **every block** `cb->updateParametersADSR(env, params[2], params[3], params[4], params[5])` (raw words; it
  is also the only place the note-off's release flag is consumed); per sample multiply by `env->level` (Q31), step
  it (`r = c·level; level = r + (1 − r³)·s`). Stages: 0 idle (**voice freed**), 1 attack, 2 decay, 3 sustain, 4
  release, 5 host fade (voice steal, kill, overload), 7 hold (drums); `+0x14` is the gate (key held), `+0x15` the
  release request. Drums: `updateParametersAHD(env, pos, attack_end, hold_end, decay_end, coef, shape)` with
  positions in frames, linear step, note-off ignored. Own envelopes must still reach stage 0 and fade within ms in
  stage 5.
- **Level, pan and velocity are the engine's** [code, 14 of 14 TE instruments; the OS never applies `params[10]`,
  `[11]` on instrument tracks]: gain = level × velocity × a per-track gain × a key-tracked gain, panned with
  `L = min(2(1 − p), 1)`, `R = min(2p, 1)`, ramped a quarter per block ([host.md](host.md#pan-and-level-the-engines-job)).
  TE's gains give a full-scale oscillator level 255 × velocity 127 × 0.5 (bass, arp) × 0.8 = **−8 dBFS**;
  `OPZ_VOICE_PEAK` (−12 dBFS) is the oscillator peak zoon's helpers assume [proven against TE's saw]. TE's own chains
  run from 8 dB under a full-scale oscillator (`analoga`) to 12 dB over it (`volt`), their presets at level ~128:
  a zoon synth aims at TE's median loudness on its track at level 128, by its own output gain
  ([measured](host.md#tes-synths-levels-measured)).
- Bigger per-voice buffers: a static pool in the slot (shared by all tracks using the engine).

## Effects: `renderFX`

`in`/`out` = 64 interleaved stereo frames. Write **all 128 values of `out`** (untouched = silence) [proven]. `gain`
= the FX track's gain byte × mute (Q31). After `renderFX` the OS runs the track's filter (params 8/9) and a DC
blocker and adds the result to the main mix at unity; it applies no pan, level or dry/wet [code]. **TE convention**
(delay, reverb, fdnreverb, dist, crush) [code, emulated]: output the **wet signal only**; `params[10]` (pan) is the
**left/right balance of the return** (`L = min(2(1 − p), 1)`, `R = min(2p, 1)`), not dry/wet; `params[11]` × `gain`
= output level; both ramped a quarter per block. On FX1/FX2 the OS pins pan to centre and level to full (no mix
page): only the track's LFO moves them; on tape they are the track's bytes ([host.md](host.md#fx-tracks)). The dry
signal is the OS's, set by the FX track's byte 12 (dry
level, [host.md](host.md#the-instrument-track-after-the-engine)). No TE effect reads params 2–9 or 13–17. Notes on
an FX track are control input (`onNoteOn`; chords = several calls); TE's `delay` and `fdnreverb` store the note as
the track's FX timing (`sequencerSetValue` keys 3 = 1 and 2 = note − 53).

| Track | `in` | `out` | Pool (`memRequest` cap) | Params | Notes |
|---|---|---|---|---|---|
| FX1 (8) | Σ track + input sends + tape's send | separate | **2 MB** | LFO-modulated | |
| FX2 (9) | Σ track + input sends + tape's send | separate | **256 KB** | LFO-modulated | |
| **Tape (10)** | the **tape-marked tracks at full level** (mask in the pattern, +module bit 13 = input), never ducked | separate | **2 MB** | plain (no LFO, not pinned); pages P1, P2, filter, res and FX1, FX2, pan, level only | notes = control (TE: white keys loop start, black keys loop length into the FX timing); `sequencerSetValue(1)` = **ducker**: marked tracks' dry and sends × (1 − v) from the **next** block, reset only at boot, so **write it every block**; plug select = `init` + `onNoteOn(0xff, …)`. Any FX1-style engine runs unchanged ([host.md § Tape track](host.md#tape-track)) [code; on a device with `gater`: proven, 2026-12-02, H-R2] |
| **Master (11)** | the **main mix** | **NULL**: process `in` in place | **16 KB** | plain (smoothed, no LFO) | one page: P1, P2 (the OS's drive, after the engine: never read it), filter, resonance; no pan, level or notes; `gain` = `0x7fffffff`. **An engine that writes `out` there writes address 0 → crash, at every load of a project that selects it.** zoon offers only `"master": true` effects there (master slots 2–10; [`opz new --master`](../sdk/templates/master/engine.c)); `push` played there [proven] |

Pools sit at `0x8112B21C` + `0x000000` / `0x200000` / `0x240000` / `0x440000` [code]. TE requests: chorus 16 KB,
chorus2 32 KB, reverb 114 KB, fdnreverb 239 KB, delay/tapetwo 2 MB. TE's reverb, fdnreverb and tapetwo clear their
whole pool in `init` (interrupts masked; tapetwo 2 MB); TE's delay never clears it and mutes its output until the
line was written once. Clearing in `renderFX` costs more than the simulator counts: 64 KB a block took over 1,000
cycles per sample on the OP-Z (312 simulated; `space` v6). zoon: clear in `init` as TE's FX2 reverbs do (up to an FX2
pool; `opz sim` warns past it), or don't clear and read a line as silence until written (`rebound`, the FX template);
never big pieces per block. The OS also **zeroes every pool without `init`** on a third STOP press, while the effects
keep rendering ([host.md § The FX pools](host.md#the-fx-pools)): nothing an effect needs to stay valid (pointers,
positions, modes) may live only in its pool (rule 9).

## Parameters

`params[0..17]` are Q31 words from bytes `b·0x808080 + (b >> 1)`; params 0–11 smoothed 1/64 per block, 12–17 jump;
note-on latches all 18; the LFO may rewrite one of P1, P2, filter, resonance, attack, pan, level per block (fastest
8 blocks/cycle). **Every word is 0…`0x7FFFFFFF`, any value, may jump the whole range in one block** [code, proven].
Order = the preset byte order ([content.md](content.md#presets)). **Who handles which byte** ([host.md](host.md#who-handles-each-byte)):
the engine reads **P1 and P2 every block**, passes **attack–release** to `updateParametersADSR` every block and
applies **level and pan** (with velocity) itself; filter/resonance drive the OS track filter (unless flag `0x04`,
then they are the engine's); sends, portamento, LFO and note style are the host's (never read them). On the arp
track bytes 13–16 drive the OS's [arpeggiator](host.md#arpeggiator) (the engine just gets its notes) and
`params[14..17]` are the previous track's words. Read `params` only during the call. FX `pitchBend` can be
`INT32_MIN`.

## Callbacks (`cb`, 13 entries)

| Off | Entry | Off | Entry |
|---|---|---|---|
| `+0x00` | `sequencerSetValue(key, value)` | `+0x1C` | `updateParametersADSR(ADSR*, a, d, s, r)` |
| `+0x04` | `sequencerGetValue(key)` | `+0x20` | `updateParametersAHD(ADSR*, pos, a_end, h_end, d_end, coef, shape)` |
| `+0x08` | `k_lp_table`: 129 × Q31 one-pole coefficients | `+0x24` | `getSample(packId, note)` → 32-B slice or NULL (call in `onNoteOn`) |
| `+0x0C` | `g_sine`: 8,193 × Q31 (`phase >> 19`) | `+0x28` | `getPresetData(int, int, void*)`: reads ≤ 4 KB of `engines/fmedit.preset` (unused by TE) |
| `+0x10` | `g_sineTable`: 256 × int16 | `+0x2C` | `IIRFilter_updateCoefficientsPeak` |
| `+0x14` | `rFilterCoeffs`: 5 pointers to `[9][65]` Q31 biquad tables | `+0x30` | `IIRFilter_filter` |
| `+0x18` | `releaseTable`: 128 × Q31 | | |

Reach tables only through `cb` (addresses are version-specific). **Sequencer keys** (`key = (index << 16) | id`):

| Call | id | Value |
|---|---|---|
| get | 2 / 3 | FX timing of track `index` (0..23, a note value) / its "has timing" flag |
| get | 4 | tempo, **whole BPM 40..200** (excludes nudge) |
| get | 5 | playing (0/1) |
| get | 6 / 7 | global step (0..pattern length − 1) / tick 0..23 (24 per step, 96 PPQN; one tick ahead; runs while stopped) |
| get | 8 | sample-edit flag (**not** "samples ready") |
| set | 0 | tape freeze byte (`tapetwo` writes `!playing` each block; reader unknown, Q-32) |
| set | 1 | **tape ducker** (Q31): always the tape's (`index` ignored), whichever track's effect writes it: it ducks the tape-marked tracks; acts from the next block (the dry ramped across it), reset only at boot ([host.md](host.md#tape-track)) |
| set | 2 / 3 | FX timing of track `index` (byte `+5` of its record in the current pattern: saved with the pattern) / its flag. A **changed** timing also goes to the pattern's change log (`0x80113790`), which, when enabled, appends under a mutex pended without a timeout [code]: write it only from `onNoteOn`, as TE's delay does, never per block from `render`/`renderFX` (space's meter build did and hung the OP-Z [inferred]). The flag is a plain byte, not saved with the pattern, cleared by the OS's sequencer resets; while it is set the OS lights the key at index = FX timing (`0x8011db0a`), so store the key pressed to keep it lit. TE's delay sets it on every note, plug selection's 255 included [code] |

Not exposed: swing, per-track step/length/position.

## Rules

1. Everything (code, constants, globals, export table, strings) inside the slot window. One code image serves every
   voice and track: per-voice data in `state`, globals only for truly global data.
2. **No FPU, no libc, no heap, no division in the sample loop** (`-nostdlib -ffreestanding`), no 64-bit maths in hot
   loops (`___muldi3`); use Q31/Q15 and the Blackfin fractional builtins; precompute per block.
3. No blocking, no I/O, no `CLI/STI/RAISE/IDLE/RTI`, cache flushes, MMR or L1 accesses.
4. **Never raise an exception** (misaligned access, NULL/unmapped address, illegal instruction, `EXCPT`): it reboots
   the OP-Z. Division by zero doesn't trap but returns garbage: guard divisors.
5. L0–L3 = 0 at every return and call; stack ≤ 1 KB per call (8 KB shared interrupt stack, no guard: see below), no recursion,
   no VLAs.
6. `render` can run while `onNoteOn` is half done (task vs interrupt): compute into locals, store indices/pointers
   last, clamp table indices in `render`; or mark the voice busy with `onNoteOn`'s first store (a compiler barrier
   after it and before the last) and skip a busy voice in `render` (`ph3` v14). **An instrument's `onNoteOn` calls
   no OS callback but `getSample`**: read the sequencer and drive the envelope in `render`. `ph3` v1 read the
   sequencer (and divided) in `onNoteOn` and froze the OP-Z in two sessions; the same code with the reads in `render`
   (at nearly every note) played 20 minutes, and v3 played the pattern that froze v1 [inferred, 2026-11-12; Q-ph3].
   Keep an instrument's `onNoteOn` to its own voice too: `bonze` v9 built the coefficients and rises its track's
   voices share there (hardware loops, no OS call) and froze the OP-Z the same way at the first keys of a bass track;
   v10, that work in the track's next `render`, plays [inferred, 2026-12-01; Q-ph3]. Effects may call the sequencer
   from `onNoteOn` (TE's delay and reverbs set the FX timing there). `opz sim` and `opz crashcheck` fail an
   instrument that does.
7. `onNoteOff` short and idempotent. Saturate, never wrap. Clamp everything derived from `pitch`.
8. `_Static_assert(sizeof(State) <= 280)` (or 200 for FX).
9. **An effect's pool can turn to zeros between any two renders, without `init`** (a third STOP press, the OS's
   memset of every FX pool: [host.md § The FX pools](host.md#the-fx-pools)). Keep pointers, positions and modes in
   `state` and only audio in the pool (TE's effects), or mark the pool at both ends of what it uses and, while a mark
   is gone, touch nothing in it; once both are, rebuild without a bulk clear (`space` v11; v10 kept its line pointers
   there and stored to address 0: a reboot) [proven]. `opz crashcheck` zeroes the pool under every effect.

**The interrupt stack** [code]: every system interrupt reaches the core's IVG11 (`0x11a03768`, the SEC's dispatcher)
and runs through ADI's uC/OS-III wrapper (`0x11a02790`): at the first nesting level it saves the task's SP and
switches to the ISR stack, `0x11801FF8` down to `0x11800000` (8 KB of L1 data, set at `0x8002d4e8`; the OS's own L1
data starts at `0x11802000`, below `0x11800000` nothing is mapped). The wrapper pushes RETI, so higher-priority
interrupts (USB, display, controls) nest on the same stack while the audio callback (`0x8002325c` → the mix
`FUN_801184c0` → the engines) runs; the mix path takes about 0.7 KB before an engine's frame. Every wrapper saves and
clears L0–L3 before its C handler, so a circular buffer an engine leaves set can't reach the OS (rule 5 stands: hand
them back at 0). An overflow would fault with no stack for the handler: a freeze with no log [inferred]. TE's engines
take up to ~550 B (`ep`'s `render`), the chorus ~100 B. `OPZ_DIAG_STACK` measures what is left on a unit
([dev/sdk/README.md § Diagnostic builds](../sdk/README.md#diagnostic-builds)).

## Memory slots

`memoryslot` picks the fixed window the engine is linked for (`FUN_800fb556`), kept as **one byte** (256+ wraps;
missing → 0) [code]:

| Slots | Size | Base of slot *n* |
|---|---|---|
| 0–7 | **50 KB** (`0xC800`) | `0x81B00000 + n·0xC800` |
| 8–57 | **10 KB** (`0x2800`) | `0x81B64000 + (n−8)·0x2800` |
| 58–89 | **5 KB** (`0x1400`) | `0x81BE1000 + (n−58)·0x1400` |
| 90–255 | 5 KB, same formula | closed until hardware test H-16 (Q-16) |

| | Slots |
|---|---|
| **TE (never use)** | 4 ep · 9 tapetwo, 10 sampleplayergain, 13 fm003b, 16 saw013a, 18 organ, 27 analoga · 59 chord, 60 chorus, 61 delay, 62 digital, 66 reverb, 68 synthsampler, 70 volt, 77 electric, 78 dist, 79 crush, 82 ministringshort, 83 cluster, 88 chorus2, 89 fdnreverb |
| **zoon** (every proven non-TE slot, allocated top down; authority `dev/sdk/memory-slots.md`, `packages/core` `ZOON_SLOTS`) | 50 KB **7, 6, 5, 3, 2, 1** · 10 KB **57→8 excluding TE** · 5 KB **87→58 excluding TE**. Slot 0 is the missing-slot fallback: avoid |

Rules: **one installed engine per slot, forever on that unit** (all `plugs.json` engines load at boot; the later path
overwrites the earlier, whose pointers then jump into foreign code). **Removing a plug never frees its slot on the
unit** (orphan definitions still load). A never-installed source in `dev/engines/inactive/` reserves nothing in the
repository. Never reuse a TE engine path or name. A binary is valid for one slot only (no relocation).

## CPU budget

| Number | Value |
|---|---|
| Block | 64 frames = 1.45 ms = **580,499 cycles** at 400 MHz: everything (OS, voices, FX, tasks) |
| Overload rule | the OS times only the **instrument stage** (tracks 0–7 render + its own filter/mix): > **290,000** → kill one voice now; > **265,000** three blocks running → kill one per block. Victim: quietest voice in release/fade/drum tail (~10 ms fade); attacks, held notes and FX are never killed [code] |
| OS share | ~61,500 cycles of the stage (8 tracks, 19 voices) [code, estimate] |
| **Instrument budget** | **≈ 167 cycles/sample/voice** with 19 voices (188 for one block); **target ≤ 150**, check the worst block. TE's own instruments run ~66 (`digital`) to ~315 (`fm003b`) ([cpu.md](cpu.md#instruments)) |
| **Effect budget** | **target ≤ 150 cycles/sample, ≤ 200 at the worst** per FX, the ballpark of an instrument voice (not timed, never killed, but the tape, FX1, FX2 and master share the block wall after the instruments); **tape**: TE's own tape costs ~25, ~185 while it loops, and TE's effects put there misbehaved: as low as you can, and within 200 in every block with the device's cold code cache counted (+0.75 a sample per distinct 32-byte code line the block runs, [cpu.md](cpu.md#how-the-numbers-are-made)): `buffer` v6–v8 reached 320 so and froze units; **master**: ≤ 116 in every block, what TE's chorus costs there, P1 0 and a full-scale input included ([cpu.md](cpu.md#master-11)) |

Above the wall: glitches and starved tasks (UI, USB). A hang (a call that never returns) freezes the unit.

A cost that grows with pitch is the classic trap: a band-limited oscillator that branches on every wrap costs several
times more at the top of the keyboard, where held notes and attacks (never killed) can push the stage over the line.
`opz cycles` plays synths up to G9, past Nyquist and with the LFO on pitch for this reason. Find the wraps per block
(`engines/supasaw`) and fade or drop partials the top notes can't afford.

## Toolchain

GNU, built from the ftp.gnu.org release tarballs into `~/opt/bfin-elf` (≈ 10 min on an M-series Mac) with Homebrew
`gmp mpfr libmpc isl`: **binutils 2.47**, **GCC 15.3.0** (C + libgcc only), **GDB 18.1** (only `sim/`, for
`bfin-elf-run`). Build each in an empty directory next to the unpacked sources:

```bash
../binutils-2.47/configure --target=bfin-elf --prefix=$HOME/opt/bfin-elf --disable-nls --disable-werror --disable-gdb --disable-sim --with-system-zlib
make -j8 MAKEINFO=true && make install MAKEINFO=true

../gcc-15.3.0/configure --target=bfin-elf --prefix=$HOME/opt/bfin-elf --enable-languages=c --without-headers --with-newlib --disable-nls --disable-shared --disable-threads --disable-libssp --disable-libquadmath --disable-libgomp --disable-libatomic --disable-multilib --with-system-zlib --with-gmp=$(brew --prefix gmp) --with-mpfr=$(brew --prefix mpfr) --with-mpc=$(brew --prefix libmpc) --with-isl=$(brew --prefix isl)
make -j8 all-gcc all-target-libgcc MAKEINFO=true && make install-gcc install-target-libgcc MAKEINFO=true

../gdb-18.1/configure --target=bfin-elf --prefix=$HOME/opt/bfin-elf --disable-nls --disable-werror --disable-gdb --disable-gdbserver --disable-binutils --disable-ld --disable-gas --disable-gprof --disable-libctf --disable-gprofng --enable-sim --with-system-zlib
sed -i '' 's|\\1/;p}|\\1/;p;}|' sim/Makefile        # macOS fix 2, after configure
make -j8 all-sim MAKEINFO=true && make install-sim MAKEINFO=true
```

- **macOS fix 1** (before building the sim), `sim/bfin/bfin-sim.c`: `SIGNEXTEND` shifts by `sizeof(long)*8 − n`,
  undefined on 64-bit hosts; on arm64 every signed immediate decodes wrong and programs never exit. Replace it with
  `((bs32) ((bu32) (v) << (32 - (n))) >> (32 - (n)))`.
- **macOS fix 2**: BSD `sed` rejects the `stamp-modules` rule, leaving `sim/bfin/modules.c` empty (no devices, no
  trace options, crash in `--environment operating`): the `sed` line above.
- Check: `bfin-elf-gcc --version`, `bfin-elf-run --version` ("GNU simulator (SIM) 18.1"); the sim's Blackfin
  testsuite gives 617 pass, 0 fail. `CYCLES` counts only with `SYSCFG.CCEN` set; programs exit through libgloss
  `EXCPT 0` (`P0` = call: 1 exit, 5 write).
- Compile with `-mcpu=bf592-none -O2 -ffreestanding -fno-builtin`, link `-nostdlib` + libgcc. GCC has no BF70x
  entry; the classic ISA runs on Blackfin+. Prefer `__builtin_bfin_*` fractional ops: a plain `(int64_t)a*b >> 31`
  calls `___muldi3` (tens of cycles); 64-bit division pulls ~1.2 KB of `___divdi3` into the slot.
- Optional second sim in `~/opt/bfin-elf-bfp` patched for the Blackfin+ 32×32 multiply (`Rd = Ra * Rb (T)`, TE uses
  it) for engines that opt in: −7…35 % cycles in the simulator, never run on a device yet (Q-47).
