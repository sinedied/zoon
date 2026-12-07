# CPU costs

What the OP-Z's audio path and its engines cost per block, to size an engine against what already runs. Firmware
1.2.45, November 2026. **Unit: cycles per sample** = cycles of one call for a 64-frame block / 64 (one stereo frame:
both channels). Every number here is a **floor**: the simulator and the static count take one cycle per
instruction (the simulator adds fixed cycles for branches, jumps, multi-register pushes and pops, LINK and 32-bit
multiplies) and model no stalls, and engines that walk large buffers in SDRAM (delay lines, reverbs, the tape's 2 MB)
cost more on the device. Filled for the tape track, the effects, the master track and TE's instruments.

## The audio path

| Part | Cost | Notes |
|---|---|---|
| **Block wall** | 580,499 cycles per block = **9,070 per sample** (1.45 ms at 400 MHz) | everything: the OS, the instrument voices, the four effect calls, the tasks (UI, USB). Over it: glitches and starved tasks; a call that never returns freezes the unit ([engines.md](engines.md#cpu-budget)) [code] |
| **Instrument stage** (tracks 1–8: renders, the OS's filter and mix) | **timed**: over 290,000 in one block (4,531 per sample) the OS kills a voice at once; over 265,000 three blocks running (4,141 per sample), one per block | its own share ~61,500 per block (961 per sample) with 8 tracks and 19 voices; that leaves ≈ 167 per sample per voice (target 150) [code, estimate] |
| **Tape, FX1, FX2, master** (`renderFX`) | **untimed, never killed** | after the instrument stage: tape first (`0x80119536`), then FX1 and FX2 (they hear the tape's sends in the same block) [code]; master works in place on the main mix. Whatever they take comes out of the same wall, after the instruments: with the instruments at their sustained limit, ~4,900 per sample are left for the four calls and the OS's other work, whose share is not measured |
| **Selecting a plug** on an FX or the tape track | `init`, with **interrupts masked** | TE's tape clears its 2 MB there: ~524,000 cycles, about 90 % of a block (four one-store-per-cycle `memset` calls) [code, estimate]. zoon's effects clear nothing in `init` |

## How the numbers are made

- **`opz cycles <engine>`** (zoon's engines, and `--binary FILE` for any classic-Blackfin `.engine`): the device
  build run in the GNU Blackfin simulator ([dev/sim/README.md](../sim/README.md#the-device-bench)); per case the steady
  mean and the worst block. zoon's tables give **steady** (the knobs still, the effect settled) and **max** (a knob
  moving, a key fading). Effects play every FX key with the knobs moving, a long random walk of P1, P2 and keys,
  the input going silent long enough to sleep and coming back, and the OS's LFO and word streams; `--define` times a
  diagnostic build. With these cases `rebound`'s worst block reads 122 (104 before).
- **Device estimate** (the code cache): the simulator runs every block on a warm cache, the OP-Z doesn't: the
  instruments and the OS evict an effect's code between its blocks. `buffer` v11 timed one block on a unit cold
  (~200 cycles per sample) and warm (~100): **~0.73 cycles per sample per distinct 32-byte line of code** the block
  runs [proven on a unit, 2026-12-06]. So a block costs about its simulated cycles + 0.75 × its distinct code lines
  (traced in the device bench: `bfin-elf-run --trace-insn`, the lines each `renderFX` call runs), read on each key's
  worst block over its cases. A line of straight per-block code costs what an instruction in the per-sample loop
  does: keep a block's code short, rare paths out of line (`cold`), an effect's start apart from its note's
  handling. `opz cycles` doesn't count lines yet.
- **Pool traffic** (effects, in `opz cycles`): the simulator times no memory, and an effect's `memRequest` pool is in
  the OP-Z's external memory. The engine's C, built natively with every load and store counted, gives the accesses
  and distinct 32-byte lines in the pool per block at its costliest key ([Effects' memory](#effects-memory)).
- **`opz estimate FILE`** (TE's engines, which use Blackfin+ instructions the simulator lacks): Ghidra (headless,
  Blackfin+ extension) disassembles the file; `render`/`renderFX`'s hardware loops are counted in **issue slots** (one
  per instruction or parallel bundle), multiplied by their counts (nested loops included). The per-call total adds
  every loop, so engines with alternative paths (tapetwo) are read loop by loop below. It doesn't follow calls: a
  helper called inside a loop is missed (fdnreverb's per-frame division, below, is half its cost), so an effect whose
  loops call out is read by path count instead. The files stay in a temporary directory: no TE code or listing enters
  the repository [code].
- **Path count** (TE's instruments, whose `render` branches, and the master chorus's `renderFX`): the unit's own copies (read off it in update mode, kept
  in the git-ignored `dev/firmware-dump/`) analysed in Ghidra, switch tables resolved (`ep`'s second one read from
  the binary), then the paths through `render` counted in the same issue slots: a hardware loop is its count × its
  iteration (branches out of the loop and back included), a call adds its callee (the compiler's division and
  `memset` helpers: quotient loops at 16 bits for steady, 32 for max) and each call of the OS's ADSR callback
  (`updateParametersADSR`, 27–51 slots) is added. **Steady** = the longest path with every per-frame loop on its
  common path (no edge correction taken); **max** = the longest path with every branch taken. Mode ranges are the arms
  of the engine's switch. `opz estimate` alone under-counts these engines: it never reaches `ep`'s and `organ`'s
  switch arms, leaves loops counted by a register and helper calls out, and adds up loops on separate paths. The
  listings and scripts stay in the dump [code].

## Tape track (10)

| Engine | Owner | Cycles per sample | How | Notes |
|---|---|---|---|---|
| `tapetwo` (the tape) | TE | **~25** without a loop playing (one of two short loops, 13 or 17, plus ~8 outside); **~185** while a loop plays (175 per frame: two interpolated reads per channel at the speed of P1/P2, plus ~8); 213 if every path ran | estimate | the reference: what the OP-Z already runs on track 10. `init`: ~524,000 cycles (see above) |
| `delay` on tape | TE | ~35 | estimate | the same `renderFX` as on FX1 (2 MB pool on tape too) |
| `reverb` on tape | TE | **~374**, every block | path count | one 64-frame loop of 372 slots; no call, no branch: the same cost always (silence included) |
| `fdnreverb` on tape | TE | **~398** while its limiter's level is low (below ~0.025, silence included), **~383** at 0.4 and over | path count | six lines (two passes of 6 × 64), then a 64-frame mix whose limiter (gain 0.1 / (level + 0.1)) divides every frame: a 64-bit division by the compiler's helper, 28–31 quotient bits by the level (175–190 slots, ~180 per sample); a 256-byte `memset` per block. No other branch. `opz estimate` reads ~207: it doesn't follow the division |
| `dist` on tape | TE | **~464** | estimate | four stages × 2× oversampling: 4 × 127 iterations of 56 slots |
| `crush` on tape | TE | ~64 | estimate | |
| `chorus2` on tape | TE | ~74 | estimate | |
| [`gater`](../../engines/gater/README.md) v18 | zoon | ~31 passing, ducking or a gate open, ~20 resting closed; a few more on its edges and curves, 70 max (P1 and P2 at random, the keys changing); a 1/128 tremolo at 400 BPM ~96, 105 max | `opz cycles` (the tremolo: every note forced to it, a diagnostic define) | v6 was ~63 / 156: 32 × 32 multiplies (six instructions each) per sample, since v7 one 16-bit gain per sample in asm |
| [`grit`](../engines/inactive/grit/README.md) | zoon | ~210–290 by type (fuzz the most), 32 off | `opz cycles` | measured before this review; not yet optimised for tape |
| [`buffer`](../../engines/buffer/README.md) v13 | zoon | **simulated + the cold code cache: 156–199 in each key's worst block**, 138–196 in its median one (v8: up to 321, the distortion; 309 the reverser); simulated alone 9.9 with no effect, 61–96 a key's mean, 72–114 its worst block | `opz cycles` and the device estimate, each key (each distortion model) forced | v8 counted only simulated cycles (54–149 steady, 175 worst) and froze units ([Q-buffer](open-questions.md)): its costliest blocks ran 150–200 code lines. v13: the effects' loops in Blackfin assembly with C versions that render the same bits (two playheads in circular addressing with a smoothstep table, fused grain pairs, the echoes' taps, the filter's two channels in one loop, the freq shifter's Hilbert pair in 34 cycles, the distortion's models, lofi); rare paths `cold` and out of line; a block runs a note's handling or an effect's start, never both (an effect starts the block after its note); the return's mix coefficients as Q15 vectors, the fade one kernel; the trim cached per note; a hardware division (`DIVS`/`DIVQ`, one line) for the limiter and the filter. The RAT's filter in 16-bit lanes (32 bits: 234). 196-byte state, 972-byte stack |
| [`orbit`](../../engines/orbit/README.md) v7 | zoon | steady (with feedback) / worst block: chorus and vibrato 80 / 88, doubler and wide chorus 131 / 131, ensemble and chorale 162 / 181, flangers 78 (124) / 132, through-zero 90 (128) / 148, phaser 2 92 (144) / 154, phaser 4 150 (181) / 181; drifting 2–3 more (worst 184); off 17. Retrig and gate about the same | `opz cycles`, each key forced | v1 was 233 (flanger), 348 (ensemble), 323 / 443 (phaser 6 / 12); v2 98 / 142 (flanger), 185 / 191 (ensemble), 229 / 275 (phaser 6); v3 (4 stages at most, a 32 × 16 multiply per stage) 154 / 248 (phaser 4); v4, the same bits: unrolled 2- and 4-stage chains, accumulator mixes and a few asm multiplies; v5 the play modes (loop 12–14 more, gone in v6: the tape's dial has three modes); v6 the key map and drift (phaser 4 steady 128 → 150: GCC's registers, the variant whose worst block is lowest) |

**Reading** [inferred]: TE's own tape costs ~25 per sample, ~185 while it loops. Its `dist` (~464), `fdnreverb`
(~398) and `reverb` (~374) on the tape add two to two and a half times that on top of FX1 and FX2, which fits the
instabilities seen when TE's effects were put on the tape (not measured on a device: the stalls and the OS's other
work are unknown). zoon's effect budget (`opz cycles`) is a target of 150 per sample and 200 at the worst, the
ballpark of an instrument voice: an effect that stays under the tape's own ~200 adds nothing the OP-Z doesn't already
carry when it loops (on the tape: `gater`, up to ~105 at the worst, runs there on a device [proven, 2026-12-02,
H-R2]; a heavier effect still gets checklist #6 of [open-questions.md](open-questions.md)).

## FX1, FX2 and master

| Engine | Owner | Cycles per sample | How | Notes |
|---|---|---|---|---|
| `delay`, `reverb`, `fdnreverb`, `dist`, `crush`, `chorus2` | TE | as on the tape above | estimate | the same `renderFX` on every track |
| `chorus` (master) | TE | **116.2**, every block | path count | see [Master (11)](#master-11) |
| [`space`](../../engines/space/README.md) v11 | zoon | 236–314 steady by key and knobs, 391 at the worst block (the halo, knobs moving); 140 for the one block that rebuilds after the OS zeroed its pool | `opz cycles` | 400–499 on the OP-Z (a meter build); it hung the unit while it cleared its pool 64 KB a block in `renderFX` (over 1,000 per sample on the device), not since it clears it in `init` (v10): [Effects' memory](#effects-memory) |
| [`overdone`](../../engines/overdone/README.md) (master) | zoon | 101 steady, 102 at the worst block (every tweak value and a full-scale input included), 1.0 at P1 0 | `opz cycles` | the first version was 346 (P1's curves, the tilt, the drive and a 32-bit K-weighted loudness detector on both signals, every frame, in C). Now three Blackfin assembly passes with a C reference that renders the same bits: P1's gains exact every 8 frames and a line between, the tilt and the drive as one pair of 32 × 16 products, the cubic from 16-bit halves, the detector's shelf on both signals at once in 16 bits and its energies in the accumulators. −97 dBFS from the first version with a fixed level; the auto level within 0.08 dB. 904 bytes of stack |
| [`stripes`](../../engines/stripes/README.md) (master) | zoon | 99 steady, 113 at the worst block (a switch block with P1 moving; every tweak value and a full-scale input included), 74 at P1 0 (the filter runs on, unheard, so a switch back on is instant) | `opz cycles` | the first version was 430 (32 × 32 multiplies, a branch per tap read, a branchy knee, two bit-by-bit log2 and an isqrt per block). Now Blackfin assembly passes with a C reference that renders the same bits: the filter per channel (30 instructions a frame) on lines in circular addressing, silence read from 16 bytes of zeros instead of a check per tap; the detector on every other frame; the knee from a saturating shift, after Original: its products join the filter's scale multiply in the accumulators (its Q15 gain as gain / 128 by the dry mix plus the rest by its top half); 16-bit gains in the fade-in's crossfade only (at Original 0, −89 dBFS from the first version there at worst, ≤ −96 elsewhere); tweak-derived values in `init` |
| [`stage`](../../engines/stage/README.md) (master) | zoon | 98 steady, 108 at the worst block (a full-scale input and every tweak value included), 1.1 at P1 0 | `opz cycles` | the first version was 343 (32 × 32 multiplies, a masked line read per allpass behind a "filled" check, a branchy fit of the side signal); now three Blackfin assembly passes with a C reference that renders the same bits: 16 × 16 products less the low halves' (within a unit of the full product; −140 dBFS from the first version at most), lines exactly as long as their delays in circular addressing, gains ramped per frame, a branch-free fit. Pool: 256 reads and 256 writes a block, ~33 distinct 32-byte lines at Size 35 % |
| [`vinyl`](../../engines/vinyl/README.md) (master) | zoon | 101 steady, 116 at the worst block (Wear jumping; 117 with Wow at 1 % and Flutter at 0 or the crackle's extremes, the costliest tweak values; a full-scale input included), 1.2 at P1 0: over the chorus's 116, within the 120 agreed for it | `opz cycles` | the first version was 648 (every frame in C: a 16-bit line read at the delay, the tone, the compressor's peak, a 32-bit K-weighted loudness detector on both signals, the crackle). Now four Blackfin assembly passes with a C reference that renders the same bits: the record (the line of both channels' top halves in one word; the delay exact at the block's edges and a line between, one run of frames per kind of read; the top's one-pole and the mono bass's, at 16.16 bits on the side, in the same frame), the detector (the mid signal in 16-bit lanes, the high-pass's low-pass every other frame, skipped on a start's first block and at Wear 0; it drives the squash too), the crackle (stereo ticks and pops as noise bursts, both channels in 16-bit lanes, a step every two frames and the frame between their mean; its thump a parabola a block) and the output. The squash is worked out once a block in C from the detector's loudness (log2 table, knee and ratio in log2 of energy, `opz_exp2_q16`); the makeup matches through the same table. The per-block C built for size (`Os`, an out-of-line multiply) to fit 5 KB. 880 bytes of stack; pool: the 2 KB line and the crackle's 264-byte block, ~385 accesses to 18 distinct 32-byte lines a block |
| [`rebound`](../../engines/rebound/README.md) v15 | zoon | steady / max: 72 / 75 at P2's centre (78 full line), 78 / 102 modulated (87 full line), 83 / 86 with the stereo mix (89 full line); 64–74 holding, 104 in a hold's fade block; filter at either end +2–3 (worst real steady 90–94); worst block across all 24 keys and OS streams 122 (key 11, knobs moving) | `opz cycles` | v2 was 293 / 296 (32 × 32 multiplies, pool clearing, masked reads); v3 94 / 107 (Q15 with half-register 16 × 16 multiplies, no clearing, guard frames instead of masks, one hardware loop); v4 102 / 115 (a low cut in the loop). v5: the modulation folded into each tap's step (free per sample), one hardware loop per variant; v6 107 / 130; v7–v11 111 / 112 (130 fade). v12–v15: bit-identical Blackfin assembly leaf loops (same, adj for offset 100 % full line, dual, fade, hold × plain/cross; zero spills, paired loads/stores, dual-MAC interp, packed `[P2--]` writes), out-of-line cold per-block helpers and single-segment fast path (~32 % faster, 200 B fast-path / 312 B max stack, 0 LSB diff) |

## Master (11)

The master plug runs last of the four `renderFX` calls, in place on the main mix (`out` NULL), then the OS's own
master stage follows it in the same block. TE's `chorus` (plug 39) sits there in every project, and the GNU
simulator can't run it (Blackfin+): both are path counts on the unit's own copies, as for the instruments [code,
estimate].

| Part | Cycles per sample | Notes |
|---|---|---|
| TE's `chorus` `renderFX` | **116.2**, P1 0 included | 7,437 per block: four hardware loops and **no branch** (`opz estimate`'s per-call sum is exact here). The high-passed mono sum into its line (13 × 64 frames); four LFOs and tap positions (42 × 64); four interpolated taps (22 × 128); the mix back into `in` (16 × 64); 170 outside. P1 0 is a bypass of the sound, not of the work: the OP-Z pays it in every project whose master plays the chorus |
| its memory | — | per block 64 writes and 512 reads of its 8 KB line in the 16 KB pool (four taps, two points each), ~45 distinct 32-byte lines (the taps sweep ±5.8 ms around 23 ms); 512 writes and 512 reads of the OS's 2 KB scratch (positions and taps). Both in external memory: not in the figure |
| OS master stage, after the plug | **106–132** | filter 37–50 (the bytes 8/9, `0x11a00e18`), DC blocker 10, compressor 30 (`0x11a01254`), master level × drive with the peak meter 26 (128 × 13), a 16-bit stream mixed in 7 when a flag is set (64 × 7), bounce tap 0–4, the rest ~5 |

**Reading** [inferred]: a master plug that replaces the chorus and costs under **116** adds nothing to what every
project runs today; that is `opz cycles`' limit for an effect made for master alone, in every block (the chorus has
no slower block), a full-scale input included. A plug that returns early at its bypass gives the chorus's 116 back. Master is no tighter than FX1/FX2 in
the block wall (the four effect calls share the ~4,900 per sample the instruments leave, with TE's heaviest set,
tape looping 185 + `dist` 464 + `fdnreverb` 398 + chorus 116 + the master stage 132, at ~1,300), but it is the one
effect every project runs: its cost is paid always, not when a user picks it.

## Effects' memory

`opz cycles`' pool line: accesses and distinct 32-byte lines in the effect's pool per block (64 frames), the median
of 64 blocks at the costliest FX key with the knobs moving (the worst block after the slash), counted on the host on
the C build, not vectorised (the sanitizer that counts doesn't see NEON's interleaving stores; the Blackfin has
none) [code]. Its **pool writes** line: the distinct lines one block writes, over every block from the first after
`init` and those after the pool is zeroed without `init` (as a third STOP press does: [host.md](host.md#the-fx-pools)),
and those `init` writes; over 16 KB in a block fails the command.

| Engine | Accesses / lines per block | What sits in the pool |
|---|---|---|
| `gater` v7 | 0 / 0 | no pool |
| `buffer` | 70 / 9 | its tape ring and echo line (key 0: barely touched) |
| `rebound` v15 | 384 / 17 (0.5 KB), key 11 | its two delay lines |
| `orbit` v7 | 1,408 / 18 (0.6 KB), key 23 | its delay lines |
| `space` v11 | 6,023 / 386 (12.1 KB), key 10; 6,368 / 424 at most | its lines, plus its control record (932 B), per-block scratch (2,192 B) and tables (4,160 B): ~2,600 of the accesses |

**Reading**: space's steady traffic (~6,000 accesses, 12 KB of lines a block) runs on the OP-Z at 400–499 cycles per
sample against ~360 simulated (a meter build timing `renderFX` with `CYCLES`) [proven]: reads and rewrites are
cheap enough. Bulk writes are not: clearing 64 KB of the pool in one block took over 1,000 cycles per sample on the
device, 312 simulated (a tripwire build), and space hung the unit while it did that in `renderFX`; `rebound` v2,
clearing 8 KB a block, hung it too [proven]. Hence the pool writes limit (16 KB of lines in a block; space writes up
to 8.6 KB, its old clear 65 KB): clear in `init` as TE's FX2 reverbs do (fdnreverb 239 KB), or read lines as silence
until written (`rebound`, `orbit`, `buffer`). `opz cycles` still warns past 1,500 accesses or 32 lines per block, a
mark of what other effects make, not a measured limit. (Before the counter ran unvectorised, NEON stores went
uncounted: space read ~4,600 accesses, `orbit` 1,324, `buffer` 16.)

## Instruments

Per voice: one `render` call per sounding voice and block, / 64. The OS's ADSR callback is included (~0.8 per sample
per call); `analoga` drives its own envelope and makes none. Every figure is TE's 1.2.45 engine, by path count
[code, estimate].

| Engine | Owner | Cycles per sample, per voice | How | Notes |
|---|---|---|---|---|
| `analoga` | TE | **~146** between oscillator edges; each edge adds ~185 (≤ 296): +~1.8 per sample per edge kind at A4, ~17 at C8, ~52 at G9 | path count | a 64-frame loop of 76 slots, four more 64-frame loops (30, 16, 3, 1) and a 63-frame one (6). Six edge corrections leave the main loop: ~30 slots and a 64-bit division each [inferred: they fire on the oscillators' wraps and edges] |
| `chord` | TE | **~70**, 72 max | path count | one 64-frame loop of 65 slots |
| `cluster` | TE | **~149**, 153 max | path count | five passes of a 63-frame loop (22 slots, ~30 around each pass), a 63-frame loop of 24, a 64-frame one of 1 |
| `digital` | TE | **~66**, 68 max | path count | one 64-frame loop of 60 slots |
| `electric` | TE | **~129**, 130 max | path count | one 64-frame loop of 123 slots |
| `ep` | TE | **~195–237** by mode, 211–253 max | path count | P1's zone (its top 3 bits) picks one of seven 64-frame loops (105–136 slots); by zone, before the tail: 0–1 177, 2 181, 3 190, **4 174**, 5 180, 6 193, **7 205**. A second 12-way selector then picks one of five tails (63/64-frame loops) for 21–31 more. `opz estimate` reaches only zone 7's loop |
| `fm003b` | TE | **~315**, 321 max | path count | one 64-frame loop: 244 slots and three small helper calls per frame (~40); the ADSR callback three times per block. The heaviest, ~1.9× the per-voice budget |
| `ministringshort` | TE | **~200**, 202 max | path count | three 64-frame loops (135, 55, 3 slots) |
| `organ` | TE | **~153–187** by mode, 174–208 max | path count | P1's zone picks one of six 64-frame loops (84–118 slots), then four 63-frame loops (~49 per sample); by zone: **0, 3, 4 153**, 1 180, **2 187**, 5 160, 6 174, 7 183 |
| `sampleplayergain` | TE | **~131**, 136 max | path count | every drum pack and the user samples on tracks 1–4: a 64-frame loop of 95 slots and a 63-frame one of 18, per-octave shift loops once per block. It reads its sample in SDRAM every frame: those stalls aren't counted |
| `saw013a` | TE | **~166** between wraps; each wrap adds ~185 (≤ 296, a 64-bit division): ~+17 at C8, ~+52 at G9 | path count | one 64-frame loop of 156 slots whose wrap branch [inferred] divides; the ADSR callback twice per block |
| `synthsampler` | TE | **~134** (its per-frame division on the fast path), ~165 on the slow one, 217 max | path count | the sampler plugs and the user's sampler recordings: one of two resampling loops over the block's frames (44–48 slots plus an unsigned division per frame), then a 63-frame loop of 43 |
| `volt` | TE | **~134**, 140 max | path count | one 64-frame loop of 128 slots (+5 on a rare branch) |

**Reading** [inferred]: zoon's per-voice figure (167, target 150) is an average for the worst case, 19 voices at
once. Under it: `chord`, `digital`, `electric`, `volt`, `sampleplayergain`, `cluster`, `analoga` below the top
octaves and `synthsampler` on its fast division; `saw013a` sits on it (~166). Over it: `fm003b` (~315), `ep`
(195–237), `ministringshort` (~200), half of `organ`'s zones (174–187) and, at the top of the keyboard, `analoga` and
`saw013a`, whose edge corrections grow with pitch ([engines.md](engines.md#cpu-budget)). TE leans on the shared pool
instead: the stage leaves ~3,180 per sample for every voice together (265,000 − 61,500 per block), which holds ~10
voices of `fm003b`, ~13 of `ep` at its heaviest and 19 of anything at 167 or less; the OS kills a voice past it.
zoon's 150 stays the target: an engine at TE's heaviest costs other tracks their voices.

zoon's instruments are measured with `opz cycles`: the headline in their row of the status table
([engines/README.md](../../engines/README.md#status)), the breakdown in each engine's `.c` header.
