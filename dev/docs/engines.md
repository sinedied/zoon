# Engines

The engine ABI of OS 1.2.45: the `.engine` file and its loader, the entry points and when the OS calls them, what `render` and `renderFX` get, the callbacks and the rules an engine must keep. What the OS does with each parameter around the engine, and the contract that keeps every page working, is in [host.md](host.md). zoon's SDK implements this ABI in C ([dev/sdk](../sdk/README.md): headers, templates, linker script), its simulator models the host ([dev/sim](../sim/README.md)), and the [opz-engine skill](../../.agents/skills/opz-engine/SKILL.md) is the procedure from scaffold to release. Labels: [README](README.md#evidence-labels).

Whatever the procedure, two things come before a release: the engine was installed, played, removed and reinstalled on an OP-Z without errors, and any ported DSP is under the MIT, BSD or ISC license or in the public domain, and credited ([AGENTS.md § Hard rules](../../AGENTS.md#hard-rules) for naming third-party sources).

## File format and loader

An engine is an ADI **LDR boot stream** of 16-byte headers, each optionally followed by data [code]:

```text
u16 flags (0x5000 FIRST|IGNORE, 0x0100 FILL, 0x8000 FINAL) · u8 header XOR (all 16 bytes XOR to 0) · u8 0xAD
u32 target address · u32 count · u32 argument (first block: offset of the FINAL header = file length − 16; FILL: 0)
```

Blocks: FIRST (target `0x11a00000`, no payload) → **export table at the slot base** → `.text`/`.rodata`/`.data` → FILL (`.bss`, value 0) → FINAL (`0x11a00000`). Export table: `0xfeed0ad1, 0xad1facef`, then `{u32 name_ptr, u32 target}` pairs, then `0, 0`. Names are NUL-terminated ASCII inside the slot.

Loader (`dlm`: `FUN_8002ae50`, `FUN_8002ac00`, `FUN_8002b02c`, symbols `FUN_801419a8`) [code]:

1. Reads `/yaffs2/user/<path>` whole into a heap buffer.
2. Each block: byte 3 = `0xAD` ("Bad header"), header XOR = 0 ("Bad header checksum"), **entirely inside the slot window** ("Bad address"), FILL value 0. Copies, zero-fills, flushes the I-cache.
3. Looks up and calls `initModule(0, &callbacks, &memRequest)`: it must return **non-zero**.
4. Looks up `init`, `onNoteOn`, `onNoteOff` and `render` (instrument) **or** `renderFX` (effect): all required.

No signature, hash or version gate. Every engine listed in `plugs.json` loads **at boot** (alphabetical by path). A patch import loads only **new** paths, so a replaced engine runs its old code until a restart [proven].

zoon packs and checks the stream in [`packages/core/src/engine/ldr.ts`](../../packages/core/src/engine/ldr.ts): `verifyEngine(bytes, manifest)` runs the loader's checks plus zoon's slot rules before every install (`opz verify`, the app).

The OS calls the entry points with the Blackfin C ABI, and GCC's code matches TE's [proven, Q-01]: registers and stack in [dev/toolchain/README.md § Code generation](../toolchain/README.md#code-generation). Plain C names (GCC adds `_`, which doesn't matter: the lookup is by string).

## Entry points

| Export | Signature | Called |
|---|---|---|
| `initModule` | `uint32_t (uint32_t version, const Callbacks *cb, uint32_t *memRequest)` | once at load: keep `cb`, set `*memRequest` (the FX pool bytes, else 0), return non-zero |
| `init` | `void (void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)` | instruments: at a voice's first note on the plug. FX: when the plug is selected (**interrupts masked**: keep it short) |
| `onNoteOn` | `void (int note, uint8_t velocity, void *state, const uint32_t *params)` | note start. FX may get `params == NULL` (velocity 0) |
| `onNoteOff` | `void (int note, void *state)` | note end, maybe twice. Also from the overload killer **inside the audio interrupt, repeatedly** |
| `render` | `void (fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)` | instruments, per voice per block |
| `renderFX` | `void (const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)` | effects, per FX track per block |

`init`: `state` = voice state (**≤ 280 B**, voice record `+0x48`, the bytes past it are the OS's portamento fields) or FX state (**≤ 200 B**, FX record `+0x10`, then the OS's pitch bend and plug id). `track` 0–15 (effects: 8 FX1, 9 FX2, 10 tape, 11 master). Instruments: `arg2` = the plug's **sample-pack id** (crc32 of `samples`, 0 if none) and `mem` = a **per-voice 8 KB buffer**, not cleared between plugs ([host.md § Voices](host.md#voices-and-note-styles)) [code `0x8012d3e4`, untested: Q-Z4, until then keep using a static pool]. Effects: `arg2` = 0, `mem` = the track's pool ([below](#effects-renderfx)). `scratch`: a 2 KB host scratch buffer (TE's `crush` uses 256 B of it, `organ` and `ep` 8 × 256 B): never keep state there across blocks. Clear `state` in `init`: it holds the previous plug's bytes, and a voice that keeps its plug starts the next note on the previous note's state (no `init` then). TE's instruments clear it in every `onNoteOn` too.

## Instruments: `render`

- **64 frames of interleaved stereo (128 values) at 44.1 kHz.** All voices of a track render into the same buffer: **add with saturation, never overwrite**, write both channels [proven].
- `pitch`: Q32 phase increment per sample (`f = pitch × 44100 / 2³²`, C0 = `0x184CBB`), portamento, bend, vibrato and detune applied. `pitchSlope = (pitchEnd − pitch) >> 6`, add it per sample. **Read both every block**: legato notes glide without `onNoteOn`. `pitch` can pass Nyquist and exceed `0x7FFFFFFF` (to ~`0xB66E2BE5`): compute in `uint32_t`.
- **Drum tracks**: `pitch` is a fixed unity rate (**1024** at standard tuning, 408–2,565 with the global tuning and bend) [proven]. The key comes from `onNoteOn`: keys send MIDI 53–76, each octave press ±24, `key = (note − 53) mod 24`, `octave = floor((note − 53) / 24)`.
- **Envelope** (host-owned, engine-advanced, the model in [host.md § Envelope](host.md#envelope)): if `env->stage == 0`, return. **Every block** call `cb->updateParametersADSR(env, params[2], params[3], params[4], params[5])` with the raw words (the only place the note-off's release flag is consumed), then per sample multiply by `env->level` (Q31) and step it: `r = c·level`, `level = r + (1 − r³)·s` (`opz_env_tick`, as TE's `saw013a`), or `level = c·level + s` (`opz_ahd_tick`, as TE's `ep` and `analoga`: the same envelope but for a straight attack, a quarter of the cost). Stages: 0 idle (**voice freed**), 1 attack, 2 decay, 3 sustain, 4 release, 5 host fade (voice steal, kill, overload), 7 hold (drums). `+0x14` is the gate (key held), `+0x15` the release request. Drums: `updateParametersAHD(env, pos, attack_end, hold_end, decay_end, coef, shape)` with positions in frames, linear step, note-off ignored. An engine's own envelope must still reach stage 0, and fade within milliseconds in stage 5.
- **Level, pan and velocity are the engine's** (the OS never applies `params[10]`, `[11]` on instrument tracks) [code, 14 of 14 TE instruments]: gain = level × velocity × a per-track gain × a key-tracked gain, panned with `L = min(2(1 − p), 1)`, `R = min(2p, 1)`, ramped a quarter per block ([host.md § Pan and level](host.md#pan-and-level-the-engines-job)). A full-scale oscillator through TE's gains, level 255 × velocity 127 × 0.5 (bass, arp) × 0.8, peaks at **−8 dBFS**. `OPZ_VOICE_PEAK` (−12 dBFS) is the oscillator peak zoon's helpers assume [proven against TE's saw].
- Bigger per-voice buffers: a static pool in the slot (shared by all tracks using the engine).

## Effects: `renderFX`

`in` and `out` hold 64 interleaved stereo frames. **Write all 128 values of `out`**: an unwritten `out` isn't silence, FX1 and FX2 share one that nothing clears and the tape's is the instrument scratch buffer ([host.md § FX tracks](host.md#fx-tracks)) [code app `Synth::render`]. `gain` = the FX track's gain byte × mute (Q31). After `renderFX` the OS runs the track's filter (params 8/9) and a DC blocker and adds the result to the main mix at unity. It applies no pan, level or dry/wet [code]. **TE's convention** (delay, reverb, fdnreverb, dist, crush) [code, emulated]: output the **wet signal only**, take `params[10]` (pan) as the **left/right balance of the return** (`L = min(2(1 − p), 1)`, `R = min(2p, 1)`), not dry/wet, and `params[11]` × `gain` as the output level, both ramped a quarter per block. The dry signal is the OS's, set by the FX track's byte 12 (dry level). On FX1 and FX2 the OS pins pan to centre and level to full and only the track's LFO moves them, on tape they are the track's bytes ([host.md § FX tracks](host.md#fx-tracks)). Notes on an FX track are control input (`onNoteOn`, a chord = several calls): TE's `delay` and `fdnreverb` store the note as the track's FX timing (`sequencerSetValue` keys 3 = 1 and 2 = note − 53).

| Track | `in` | `out` | Pool (`memRequest` cap) | Params | Notes |
|---|---|---|---|---|---|
| FX1 (8) | Σ track + input sends + tape's send | separate | **2 MB** | LFO-modulated | |
| FX2 (9) | Σ track + input sends + tape's send | separate | **256 KB** | LFO-modulated | |
| **Tape (10)** | the **tape-marked tracks at full level** (mask in the pattern, + module bit 13 = input), never ducked | separate | **2 MB** | plain (smoothed, no LFO, not pinned) | notes = control. Key 1 of `sequencerSetValue` = **ducker**: the marked tracks' dry and sends × (1 − v) from the **next** block, reset only at boot, so **write it every block**. Plug select = `init` + `onNoteOn(0xff, …)`. Any FX1-style engine runs unchanged ([host.md § Tape track](host.md#tape-track)) [code, on a device with `gater`: proven, 2026-12-02, H-R2] |
| **Master (11)** | the **main mix** | **NULL**: process `in` in place | **16 KB** | plain (smoothed, no LFO) | P2 is the OS's drive, after the engine: never read it. No pan, level or notes, `gain` = `0x7fffffff`. **An engine that writes `out` there writes address 0: a crash at every load of a project that selects it.** zoon offers only `"master": true` effects there, on master slots 2–10 ([`opz new --master`](../sdk/templates/master/engine.c)). `push` played there [proven] |

`mem` is the track's fixed pool, at `0x8112B21C` + `0x000000` (FX1), `0x200000` (FX2), `0x240000` (tape), `0x440000` (master) [code], not cleared between plugs. The OS hands out these fixed pools: an effect requests what FX1 allows and clamps by `init`'s `track`. TE's effects' requests and which of them clear their pool: [host.md § FX tracks](host.md#fx-tracks). zoon's effects clear the pool in `init`, up to an FX2 pool (256 KB, as TE's FX2 reverbs do with interrupts masked: `opz sim` warns past it), or don't clear it and read a line as silence until written (`rebound`, the FX template). Never clear big pieces per block: 64 KB a block in `renderFX` hung a unit ([cpu.md § Effects' memory](cpu.md#effects-memory)). The OS also **zeroes every pool without `init`** on a third STOP press, while the effects keep rendering ([host.md § The FX pools](host.md#the-fx-pools)): nothing an effect needs to stay valid (pointers, positions, modes) may live only in its pool (rule 9).

## Parameters

`params[0..17]` are 18 Q31 words in the preset byte order ([content.md](content.md#presets)). **Every word is anywhere in 0…`0x7FFFFFFF` and may jump the whole range in one block** [code, proven]: accept any value. Read `params` only during the call. An effect's `onNoteOn` may get `params == NULL`, and its `pitchBend` can be `INT32_MIN`. Which bytes the engine reads every block, hands on or leaves to the OS (the word formula, smoothing, note latch, LFO, the arp track's words): [host.md § Who handles each byte](host.md#who-handles-each-byte) and [§ Parameter words](host.md#parameter-words).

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

Reach the tables only through `cb` (their addresses are version-specific, and they cost the engine no slot memory). **Sequencer keys** (`key = (index << 16) | id`):

| Call | id | Value |
|---|---|---|
| get | 2 / 3 | FX timing of track `index` (0..23, a note value) / its "has timing" flag |
| get | 4 | tempo, **whole BPM 40..200** (excludes nudge) |
| get | 5 | playing (0/1) |
| get | 6 / 7 | global step (0..pattern length − 1) / tick 0..23 (24 per step, 96 PPQN, one tick ahead, runs while stopped) |
| get | 8 | sample-edit flag (**not** "samples ready") |
| set | 0 | tape freeze byte (`tapetwo` writes `!playing` each block, reader unknown: Q-32) |
| set | 1 | **tape ducker** (Q31): always the tape's (`index` ignored), whichever track's effect writes it: it ducks the tape-marked tracks, acts from the next block (the dry ramped across it) and is reset only at boot ([host.md § Tape track](host.md#tape-track)) |
| set | 2 / 3 | FX timing of track `index` (byte `+5` of its record in the current pattern: saved with the pattern) / its flag. A **changed** timing also goes to the pattern's change log (`0x80113790`), which, when enabled, appends under a mutex pended without a timeout [code]: write it only from `onNoteOn`, as TE's delay does, never per block from `render`/`renderFX` (space's meter build did and hung the OP-Z [inferred]). The flag is a plain byte, not saved with the pattern, cleared by the OS's sequencer resets. While it is set the OS lights the key at index = FX timing (`0x8011db0a`), so store the key pressed to keep it lit. TE's delay sets it on every note, plug selection's 255 included [code] |

Not exposed: swing, per-track step/length/position.

## Rules

1. Everything (code, constants, globals, export table, strings) inside the slot window. One code image serves every voice and track: per-voice data in `state`, globals only for truly global data (the callback pointer, constant tables).
2. **No FPU, no libc, no heap, no division in the sample loop** (`-nostdlib -ffreestanding`), no 64-bit maths in hot loops (`___muldi3`): use Q31/Q15 and the Blackfin fractional builtins, precompute per block.
3. No blocking, no I/O, no `CLI/STI/RAISE/IDLE/RTI`, cache flushes, MMR or L1 accesses.
4. **Never raise an exception** (misaligned access, NULL/unmapped address, illegal instruction, `EXCPT`): it reboots the OP-Z. Division by zero doesn't trap but returns garbage: guard divisors.
5. L0–L3 = 0 at every return and call. Stack ≤ 1 KB per call (8 KB shared interrupt stack, no guard: see below), no recursion, no VLAs.
6. `render` can run while `onNoteOn` is half done (task vs interrupt): compute into locals, store indices and pointers last, clamp table indices in `render`, or mark the voice busy with `onNoteOn`'s first store (a compiler barrier after it and before the last) and skip a busy voice in `render` (`ph3` v14). **An instrument's `onNoteOn` calls no OS callback but `getSample`, and touches only its own voice**: read the sequencer, drive the envelope and build what the track's voices share in `render` [inferred, 2026-11-12 and 2026-12-01: `ph3` v1 and `bonze` v9 froze the OP-Z with that work in `onNoteOn` and play with it in `render`, Q-ph3 in [open-questions.md](open-questions.md#engine-questions)]. Effects may call the sequencer from `onNoteOn` (TE's delay and reverbs set the FX timing there). `opz sim` and `opz crashcheck` fail an instrument that does.
7. `onNoteOff` short and idempotent. Saturate, never wrap. Accept every parameter and pitch word: derive indices with shifts or clamps, and clamp everything derived from `pitch`.
8. `_Static_assert(sizeof(State) <= 280)` (or 200 for FX).
9. **An effect's pool can turn to zeros between any two renders, without `init`** (a third STOP press: [host.md § The FX pools](host.md#the-fx-pools)). Keep pointers, positions and modes in `state` and only audio in the pool (TE's effects), or mark the pool at both ends of what it uses, touch nothing in it while a mark is gone and, once both are back, rebuild without a bulk clear (`space` v11) [proven: `space` v10 kept its line pointers in its pool and rebooted the unit]. `opz crashcheck` zeroes the pool under every effect.
10. **No load in a branch's shadow through a register that may hold data** [proven once: `shön` v21 froze the OP-Z as its sustain knob turned, v22 with these measures alone didn't. Not what froze `buffer` (v14 still froze), [Q-buffer](open-questions.md#q-buffer-the-tape-effects-freezes)]: the OS leaves dynamic branch prediction on and caches the SPI2, SMC and OTP windows as ordinary memory, and on the BF707 a speculative load into them hangs the core. Q31 0.5 (`0x40000000`) and a P2 at its centre (`0x40404040`) are such addresses: keep states like that in Q15, or out of P registers across calls, switches and loops. plug.json `"cflags": ["-mspecld-anomaly"]` has GCC keep loads out of its branches' fall-through shadow (`buffer` from v14). Returns too, which the flag doesn't cover: the core predicts a return to its last target, so a function returning to several call sites can run another site's loads with this call's registers (`ph3` v16). `opz crashcheck --trace` checks both at run time: it walks each executed branch's other side and each return's previous target, and fails a load into the SPI2, SMC or MMR windows.
11. **No hang trap: no short loop that fills a local array from the engine's own tables with a multiply** [proven twice on a unit, [Q-buffer](open-questions.md#q-buffer-the-tape-effects-freezes)]: `fuse` v6–v11 (`fx_point`, 6 waypoints) and `nioh` v7–v12 (8 sample levels) hung the OP-Z on such a loop (a frozen unit, a constant beep), each cured by removing it alone, the same bits (fuse v12, nioh v13). As GCC builds it: a hardware loop of a few instructions (4–8 there) with a multiply (32-bit `R0 *= R1` or 16-bit `R0 = R0.L * R6.L`), a load through a pointer into the slot (its tables and statics, cached external memory) and a last instruction that stores alone, to the stack or another pointer outside the slot. Why the core stops is unknown: the same loops storing into the slot, in a parallel slot or loading only the stack play on (nioh's output stage, its snare) [num]. Compute each value where it's read (nioh v13) or write the statements out (fuse v12, otoh v15). `opz build` fails on a hardware loop of up to 16 instructions of that shape (`hangTraps`, `packages/cli/src/engine/static-checks.ts`): it finds the five loops written out for it (fuse v11's two, nioh v12's, otoh v14's `mt_hat` and `mt_cb`) and none in the 22 engines that play [num, 2026-12-12].
12. **No hardware loop stores to external memory without a CSYNC after it** [proven on a unit: `buffer` v15 stopped its frequent freezes so (its input loops into the tape ring, in the pool), and `helix` v8 didn't freeze where v7 froze as P1 and P2 turned (its strand blocks moved from statics in its slot to the stack, with a CSYNC after the loops and at render's end), [Q-buffer](open-questions.md#q-buffer-the-tape-effects-freezes)]: a BF707 core can hang when an interrupt returns into a hardware loop touching DDR, and a CSYNC or SSYNC between the loop's end and the next call into the code cures it, a NOP doesn't (EngineerZone q-a 607038). External memory is the engine's slot (its statics and tables), the FX pool and per-voice `mem`. The stack, `in`, `out` and the voice state are L1 or L2. Keep per-block scratch on the stack, never in statics. A loop that must write external memory (a delay line in the pool, a table built at load) is followed by a CSYNC before control returns to the OS: after the loop, or at the end of the entry point (`render`, `renderFX`, `initModule`) that called it, as `buffer` and `otoh` end their renders. `opz build` warns on a loop storing to a static whose address the listing shows (`ddrLoops`, which can't follow control flow). `opz crashcheck --trace` checks every loop's stores at the addresses they write, a pointer loaded from memory too (helix v7's, from a struct), and fails a loop whose CSYNC never comes before the engine returns to the OS. Engines written before this rule broke it without a freeze traced to them (the survey of 2026-12-21): the hazard is a rare one, which small statics the cache keeps may make rarer than `buffer`'s 1 MB ring [inferred]. Every one was hardened since, the same bits (`orbit` v9, `bonze` v17, `nioh` v14, `shon` v24, `rebound` v17, `supasaw` v9, `stage` v6, `stripes` v6, `fume` v2, `space` v13, `tonic` v2): every engine passes `--trace` with 0 errors. Watch for a tail call: an entry point ending on a jump into a function that returns to the OS skips a CSYNC placed before the jump (`space` v12's `silence()`).

**Hand-written assembly** (`helix`'s strand loops): `-mspecld-anomaly` and `-mcsync-anomaly` don't reach inside an `asm` block. Keep loads out of a conditional branch's shadow unless through a pointer that always holds an address, keep data out of P registers, follow a loop storing to external memory with a CSYNC (rule 12), keep a C twin of the code and check both give the same bits (the simulator plays the C, the device build the assembly), and run `opz crashcheck --trace`.

**Rounding** [proven 2026-12-01: `rnd_probe` v7 on lead and bass, with other engines and FX playing, Q-Z19]: `ASTAT.RND_MOD` is clear in an engine's calls, and a half-register multiply rounds a tie to even (`0x4000 × 1` → 0), as the GNU simulator behind `opz cycles` and `opz crashcheck` does. Other rounding instructions (an accumulator's 16-bit extraction, `S2RND`) weren't tested on their own, nor the Blackfin+ 32×32 multiply (Q-Z8).

**The interrupt stack** [code]: every system interrupt reaches the core's IVG11 (`0x11a03768`, the SEC's dispatcher) and runs through ADI's uC/OS-III wrapper (`0x11a02790`): at the first nesting level it saves the task's SP and switches to the ISR stack, `0x11801FF8` down to `0x11800000` (8 KB of L1 data, set at `0x8002d4e8`, the OS's own L1 data starts at `0x11802000`, below `0x11800000` nothing is mapped). The wrapper pushes RETI, so higher-priority interrupts (USB, display, controls) nest on the same stack while the audio callback (`0x8002325c` → the mix `FUN_801184c0` → the engines) runs. The mix path takes about 0.7 KB before an engine's frame. Every wrapper saves and clears L0–L3 before its C handler, so a circular buffer an engine leaves set can't reach the OS (rule 5 stands: hand them back at 0). An overflow would fault with no stack for the handler: a freeze with no log [inferred]. TE's engines take up to ~550 B (`ep`'s `render`), the chorus ~100 B. `OPZ_DIAG_STACK` measures what is left on a unit ([dev/sdk/README.md § Diagnostic builds](../sdk/README.md#diagnostic-builds)).

## Genome engines

An engine whose sound differs on every OP-Z (`helix`): plug.json `"genome": true` and [`opz_genome.h`](../sdk/include/opz_genome.h) in one of its `.c` files. Nothing on a unit tells an engine which unit it is (no serial number in the callbacks, no file it can write, the cycle counter and the OS's `rand()` start over at every boot, OTP and system registers are out of bounds: rule 10). The install tells it instead:

- **The genome:** 32 bytes, SHA-256 of `zoon-dna-v1:` and the OP-Z's serial number (StateSync's `$11`, `packages/core` `genomeFromSerial`). The same after a reinstall, a factory reset or a restore. Only the hash reaches the engine, and zoon works offline: the serial number goes nowhere.
- **The block:** the marker `ZDNA`, a format byte (1), 3 zero bytes, then the 32 bytes, the engine's own reference genome as built (`OPZ_GENOME_REFERENCE`). Exactly one, in a data block's payload: `opz build` fails otherwise (`genomeProblem`), and on an engine without the flag.
- **The install:** `Opz.install` rewrites the 32 bytes with the connected OP-Z's genome before sending (`withGenome`). The LDR checks only its headers, so the file stays valid (the device logs its own CRC). An OP-Z that didn't say its serial number gets the reference genome and a warning (`InstallResult.referenceGenome`). A restore installs the same way: the restored OP-Z gets its own genome, never the backed-up one's.
- **The engine** reads the block once, in `initModule` (the OS calls it at load, before any render), and grows its coefficients from it there or keeps a copy to read per block. The genes set coefficients and, at most, per-block choices that cost the same, never the per-sample path: every genome costs the same (`opz cycles --genomes N`).
- **Elsewhere:** the simulator writes a genome before `initModule` (opzsim `--genome HEX` or a scenario's `genome` line, websim's `ws_genome`), the device bench rewrites its slot image (`opz cycles` and `opz crashcheck --genome G` or `--genomes N`), `opz sim --genomes N` holds every scenario's `expect` lines over N specimens, `opz genome` prints the genome for a serial number or the connected OP-Z. The lab's genome section and the app's player (the connected OP-Z's own genome, else random specimens) play them in the browser.
- **The promise:** once an engine is released, its owners' sounds depend on the hash and on how the engine grows a genome. Neither changes: a new mapping is a new engine design, noted in its CHANGELOG. Goldens of fixed specimens (scenarios with a `genome` line) catch an accidental change.

## Memory slots

An engine is linked for the one fixed window its `memoryslot` picks and runs only there (no relocation). **One installed engine per slot, forever on that unit**: every engine in `plugs.json` loads at boot, so two in one slot overwrite each other, and removing a plug never frees its slot. The windows, TE's slots, zoon's range, the allocations and the evidence: [dev/sdk/memory-slots.md](../sdk/memory-slots.md).

## CPU budget

Every budget, the block wall and the OS's overload killer are in [cpu.md § The audio path](cpu.md#the-audio-path), what TE's engines cost in the rest of [cpu.md](cpu.md), zoon's in the [status table](../../engines/README.md#status) and each engine's `.c` header. The killer never takes an attack or a held note, so a cost that grows with pitch is the classic trap: a band-limited oscillator that branches on every wrap costs several times more at the top of the keyboard, where held notes and attacks can push the instrument stage over the line. `opz cycles` plays synths up to G9, past Nyquist and with the LFO on pitch for this reason. Find the wraps per block (`engines/supasaw`) and fade or drop the partials the top notes can't afford.

## Toolchain

The Blackfin cross toolchain, its build and the code generation notes (flags, fractional builtins, 64-bit helpers, calling convention): [dev/toolchain/README.md](../toolchain/README.md).
