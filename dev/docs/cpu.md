# CPU costs

What the OP-Z's audio path allows an engine and what TE's engines cost per block, to size an engine against what already runs. Firmware 1.2.45, November 2026. **Unit: cycles per sample** = cycles of one call for a 64-frame block / 64 (one stereo frame: both channels). Every number here is a **floor**: the simulator and the static count take one cycle per instruction (the simulator adds fixed cycles for branches, jumps, multi-register pushes and pops, LINK and 32-bit multiplies) and model no stalls, and engines that walk large buffers in SDRAM (delay lines, reverbs, the tape's 2 MB) cost more on the device. zoon's engines: the headline in the [status table](../../engines/README.md#status), the breakdown (each mode, each key, the pool) in each engine's `.c` header.

## The audio path

| Part | Cost | Notes |
|---|---|---|
| **Block wall** | 580,499 cycles per block = **9,070 per sample** (1.45 ms at 400 MHz) | everything: the OS, the instrument voices, the four effect calls, the tasks (UI, USB). One block over it clicks, a load that stays over it freezes the unit, as does a call that never returns ([When a block runs late](#when-a-block-runs-late)) [code] |
| **Instrument stage** (tracks 1–8: renders, the OS's filter and mix) | **timed**: over 290,000 in one block (4,531 per sample) the OS kills a voice at once, over 265,000 three blocks running (4,141 per sample) one per block (u64 constants at `0x8110f5fc` and `0x8110f604`, [firmware.md](firmware.md#firmware-map-os-1245-for-cfw-work)) | the victim: the quietest voice in its release, fade or drum tail (a ~7 ms fade: [host.md § Envelope](host.md#envelope)). Attacks, held notes and FX are never killed [code]. The OS's own share of the stage: ~61,500 per block (961 per sample) with 8 tracks and 19 voices [code, num] |
| **Tape, FX1, FX2, master** (`renderFX`) | **untimed, never killed** | after the instrument stage: tape first (`0x80119536`), then FX1 and FX2 (they hear the tape's sends in the same block) [code], master in place on the main mix. Whatever they take comes out of the same wall, after the instruments: with the instruments at their sustained limit, ~4,900 per sample are left for the four calls and the OS's other work, whose share is not measured |
| **Selecting a plug** on an FX or the tape track | `init`, with **interrupts masked** | TE's tape clears its 2 MB there: ~524,000 cycles, about 90 % of a block (four one-store-per-cycle `memset` calls) [code, num]. An effect may clear its pool there, up to an FX2 pool (256 KB), as TE's FX2 reverbs do (fdnreverb 239 KB) and `space` does since v10 |

### When a block runs late

OS 1.2.45 [code, the timing inferred]:

- **The audio interrupt** (SEC source 29, SPORT0's transmit DMA, handler `0x80030FB8`, the lowest priority) stores the cycle counter at its entry (u64 at `0x81004CA4`), clears the DMA's status, runs the mix and only then ends the interrupt (`SEC0_END`, `0x11a037aa`): it never re-enters itself. The DMA plays one of two buffers while the mix fills the other, one block of slack.
- **One block over the wall** makes the codec play the last block again (a click), and the next interrupt runs right after it (a third one meanwhile is lost). Nothing watches lateness: no skipped block, no watchdog, the effect calls always run. One late block can't hang the unit.
- **A load that stays over the wall** starves every task: first the sequencer task (it pends on the `audioCallback` semaphore the interrupt posts every block, its backlog at `0x819CC898`), then the keys and the screen. No note-off comes, held notes never end, the killer never takes a held note or an effect: the overload carries itself on, a freeze. The interrupt plus one sequencer iteration over a block already starves the screen while the audio plays.
- **A buzz of one block repeated exactly** means no mix completes any more: a stuck core or a call that never returns, not an overload.
- **The killer's clock** runs from right before track 1 to right after track 8 (`0x80118670`, `0x80118dbe`), wall time (interrupts nested in it count): it leaves out the interrupt's entry, the USB input, the tape, FX1, FX2, master and the output.
- **Muted tracks still render**: the voice loop (`0x8012d204`) has no mute test, mute is a bus gain. Muting saves no CPU.

[`load_meter`](../engines/test/load_meter/README.md) reads the entry time and the sequencer's backlog on a unit: the block's work at master's turn, late blocks, a starving sequencer, and a burn on P1 for the headroom.

**Budgets**, per sample, as `opz cycles` judges them (`BUDGET`, `POOL_WRITE_MAX` and `POOL_PROVEN` in [cycles.ts](../../packages/cli/src/commands/cycles.ts)): within the target ok, within the limit tight, over it the command fails. A budget exception the owner grants is written in the engine's `.c` header (`bonze`'s worst block, `vinyl`'s 120).

| Budget | Target | Limit | Why |
|---|---|---|---|
| Instrument (synth, drum), per voice | 150 | 167 sustained (a case's steady mean), 188 in any one block | the stage's kill lines less the OS's share, over 19 voices: (265,000 − 61,500) / 19 / 64 = 167, (290,000 − 61,500) / 19 / 64 = 188 [code, num]. TE's instruments run ~66 (`digital`) to ~315 (`fm003b`) ([Instruments](#instruments)) |
| Effect on FX1 or FX2 | 150 | 200 in any block | the ballpark of a voice: untimed and never killed, but the four calls share the wall after the instruments |
| Effect on the tape | as low as you can | 200 in every key's worst block **with the cold code cache counted**: simulated + 0.75 per distinct 32-byte code line the block runs ([How the numbers are made](#how-the-numbers-are-made)) | TE's own tape costs ~25, ~185 while it loops, and TE's heavier effects put on the tape misbehaved ([Tape track (10)](#tape-track-10)). `opz cycles` judges the simulated cycles alone (150, 200): it doesn't count code lines yet |
| Effect on master | 116 | 116 in every block, P1 0 and a full-scale input included | what TE's chorus costs there in every project ([Master (11)](#master-11)) |
| An effect's pool writes | | 16 KB of distinct 32-byte lines in one block, the first blocks after `init` and those after the OS zeroed the pool included | a bulk clear in `renderFX` hung a unit: clear in `init` (above) or read lines as silence until written ([Effects' memory](#effects-memory)) |
| An effect's pool traffic | | a warning past 1,500 accesses or 32 distinct lines a block | a mark, not a measured limit ([Effects' memory](#effects-memory)) |

## How the numbers are made

- **`opz cycles <engine>`** (zoon's engines, and `--binary FILE` for any classic-Blackfin `.engine`): the device build run in the GNU Blackfin simulator ([dev/sim/README.md](../sim/README.md#the-device-bench)). Per case the steady mean and the worst block. zoon's figures give **steady** (the knobs still, the effect settled) and the **worst block** (a knob moving, a key fading). Effects play every FX key with the knobs moving, a long random walk of P1, P2 and keys, the input going silent long enough to sleep and coming back, and the OS's LFO and word streams. `--define` times a diagnostic build (a mode or a key forced). With these cases `rebound`'s worst block reads 122 (104 before them).
- **Device estimate** (the code cache): the simulator runs every block on a warm cache, the OP-Z doesn't: the instruments and the OS evict an effect's code between its blocks. `buffer` v11 timed one block on a unit cold (~200 cycles per sample) and warm (~100): **~0.73 cycles per sample per distinct 32-byte line of code** the block runs [proven on a unit, 2026-12-06]. So a block costs about its simulated cycles + 0.75 × its distinct code lines (traced in the device bench: `bfin-elf-run --trace-insn`, the lines each `renderFX` call runs), read on each key's worst block over its cases. A line of straight per-block code costs what an instruction in the per-sample loop does: keep a block's code short, rare paths out of line (`cold`), an effect's start apart from its note's handling. `opz cycles` doesn't count lines yet. Why it matters: `buffer` v8 met the budget on simulated cycles alone (54–149 steady, 175 at the worst) but its costliest blocks ran 150–200 code lines, up to 321 a sample counted so (the distortion, 309 the reverser), and v6–v8 froze units ([Q-buffer](open-questions.md)). The figure is a cost, not a freeze line: v13 still froze at 174–199, while `orbit` runs 306 on the tape and `space` 532 on FX1/FX2 (225 code lines and 355 pool lines a block) without a freeze [num, 2026-12-08].
- **Pool traffic** (effects, in `opz cycles`): the simulator times no memory, and an effect's `memRequest` pool is in the OP-Z's external memory. The engine's C, built natively with every load and store counted, gives the accesses and distinct 32-byte lines in the pool per block at its costliest key ([Effects' memory](#effects-memory)).
- **`opz estimate FILE`** (TE's engines, which use Blackfin+ instructions the simulator lacks): Ghidra (headless, Blackfin+ extension) disassembles the file. `render`/`renderFX`'s hardware loops are counted in **issue slots** (one per instruction or parallel bundle), multiplied by their counts (nested loops included). The per-call total adds every loop, so engines with alternative paths (tapetwo) are read loop by loop below. It doesn't follow calls: a helper called inside a loop is missed (fdnreverb's per-frame division, below, is half its cost), so an effect whose loops call out is read by path count instead. The files stay in a temporary directory: no TE code or listing enters the repository [code].
- **Path count** (TE's instruments, whose `render` branches, and the master chorus's `renderFX`): the unit's own copies (read off it in update mode, kept in the git-ignored `dev/dump/`) analysed in Ghidra, switch tables resolved (`ep`'s second one read from the binary), then the paths through `render` counted in the same issue slots: a hardware loop is its count × its iteration (branches out of the loop and back included), a call adds its callee (the compiler's division and `memset` helpers: quotient loops at 16 bits for steady, 32 for max) and each call of the OS's ADSR callback (`updateParametersADSR`, 27–51 slots) is added. **Steady** = the longest path with every per-frame loop on its common path (no edge correction taken). **Max** = the longest path with every branch taken. Mode ranges are the arms of the engine's switch. `opz estimate` alone under-counts these engines: it never reaches `ep`'s and `organ`'s switch arms, leaves loops counted by a register and helper calls out, and adds up loops on separate paths. The listings and scripts stay in the dump [code].

## Tape track (10)

| Engine | Owner | Cycles per sample | How | Notes |
|---|---|---|---|---|
| `tapetwo` (the tape) | TE | **~25** without a loop playing (one of two short loops, 13 or 17, plus ~8 outside), **~185** while a loop plays (175 per frame: two interpolated reads per channel at the speed of P1/P2, plus ~8), 213 if every path ran | estimate | the reference: what the OP-Z already runs on track 10. `init`: ~524,000 cycles (see above) |
| `delay` on tape | TE | ~35 | estimate | the same `renderFX` as on FX1 (2 MB pool on tape too) |
| `reverb` on tape | TE | **~374**, every block | path count | one 64-frame loop of 372 slots, no call, no branch: the same cost always (silence included) |
| `fdnreverb` on tape | TE | **~398** while its limiter's level is low (below ~0.025, silence included), **~383** at 0.4 and over | path count | six lines (two passes of 6 × 64), then a 64-frame mix whose limiter (gain 0.1 / (level + 0.1)) divides every frame: a 64-bit division by the compiler's helper, 28–31 quotient bits by the level (175–190 slots, ~180 per sample), a 256-byte `memset` per block. No other branch. `opz estimate` reads ~207: it doesn't follow the division |
| `dist` on tape | TE | **~464** | estimate | four stages × 2× oversampling: 4 × 127 iterations of 56 slots |
| `crush` on tape | TE | ~64 | estimate | |
| `chorus2` on tape | TE | ~74 | estimate | |

zoon's tape effects (`gater`, `orbit`, `buffer`): the [status table](../../engines/README.md#status) and each engine's `.c` header.

**Reading** [inferred]: TE's own tape costs ~25 per sample, ~185 while it loops. Its `dist` (~464), `fdnreverb` (~398) and `reverb` (~374) on the tape add two to two and a half times that on top of FX1 and FX2, which fits the instabilities seen when TE's effects were put on the tape (not measured on a device: the stalls and the OS's other work are unknown). An effect within the tape's [budget](#the-audio-path), the ballpark of an instrument voice, stays under the tape's own ~200 and adds nothing the OP-Z doesn't already carry when it loops: `gater`, up to ~105 at the worst, runs there on a device [proven, 2026-12-02, H-R2]. A heavier effect still gets the [tape effect's hardware check](../../.agents/skills/opz-engine/references/kinds.md#tape-effect-hardware-check).

## FX1, FX2 and master

TE's `delay`, `reverb`, `fdnreverb`, `dist`, `crush` and `chorus2` cost on FX1 and FX2 what they cost on the tape: the same `renderFX` on every track ([Tape track (10)](#tape-track-10)). The master's `chorus`: [Master (11)](#master-11). zoon's effects: the [status table](../../engines/README.md#status) and each engine's `.c` header.

## Master (11)

The master plug runs last of the four `renderFX` calls, in place on the main mix (`out` NULL), then the OS's own master stage follows it in the same block. TE's `chorus` (plug 39) sits there in every project, and the GNU simulator can't run it (Blackfin+): both are path counts on the unit's own copies, as for the instruments [code, num].

| Part | Cycles per sample | Notes |
|---|---|---|
| TE's `chorus` `renderFX` | **116.2**, P1 0 included | 7,437 per block: four hardware loops and **no branch** (`opz estimate`'s per-call sum is exact here). The high-passed mono sum into its line (13 × 64 frames), four LFOs and tap positions (42 × 64), four interpolated taps (22 × 128), the mix back into `in` (16 × 64), 170 outside. P1 0 is a bypass of the sound, not of the work: the OP-Z pays it in every project whose master plays the chorus |
| its memory | — | per block 64 writes and 512 reads of its 8 KB line in the 16 KB pool (four taps, two points each), ~45 distinct 32-byte lines (the taps sweep ±5.8 ms around 23 ms), 512 writes and 512 reads of the OS's 2 KB scratch (positions and taps). Both in external memory: not in the figure |
| OS master stage, after the plug | **106–132** | filter 37–50 (the bytes 8/9, `0x11a00e18`), DC blocker 10, compressor 30 (`0x11a01254`), master level × drive with the peak meter 26 (128 × 13), a 16-bit stream mixed in 7 when a flag is set (64 × 7), bounce tap 0–4, the rest ~5 |

**Reading** [inferred]: a master plug that replaces the chorus and costs under **116** adds nothing to what every project runs today. That is `opz cycles`' limit for an effect made for master alone ([budgets](#the-audio-path)), in every block (the chorus has no slower block), a full-scale input included. A plug that returns early at its bypass gives the chorus's 116 back. Master is no tighter than FX1/FX2 in the block wall (the four effect calls share the ~4,900 per sample the instruments leave, with TE's heaviest set, tape looping 185 + `dist` 464 + `fdnreverb` 398 + chorus 116 + the master stage 132, at ~1,300), but it is the one effect every project runs: its cost is paid always, not when a user picks it.

## Effects' memory

`opz cycles`' pool line: accesses and distinct 32-byte lines in the effect's pool per block (64 frames), the median of 64 blocks at the costliest FX key with the knobs moving (the worst block after the slash), counted on the host on the C build, not vectorised (the sanitizer that counts doesn't see NEON's interleaving stores: the Blackfin has none) [code]. Its **pool writes** line: the distinct lines one block writes, over every block from the first after `init` and those after the pool is zeroed without `init` (as a third STOP press does: [host.md](host.md#the-fx-pools)), and those `init` writes. Over 16 KB in a block fails the command.

**Reading**: `space`'s steady traffic (6,023 accesses to 386 lines, 12 KB, per block at key 10) runs on the OP-Z at 400–499 cycles per sample against ~360 simulated (a meter build timing `renderFX` with `CYCLES`) [proven]: reads and rewrites are cheap enough. Bulk writes are not: clearing 64 KB of the pool in one block took over 1,000 cycles per sample on the device, 312 simulated (a tripwire build), and `space` hung the unit while it did that in `renderFX` (until v10). `rebound` v2, clearing 8 KB a block, hung it too [proven]. Hence the pool writes limit (16 KB of lines in a block: `space` writes up to 8.6 KB, its old clear 65 KB): clear in `init` as TE's FX2 reverbs do (fdnreverb 239 KB) and `space` does since v10, or read lines as silence until written (`rebound`, `orbit`, `buffer`). `opz cycles` still warns past 1,500 accesses or 32 lines per block, a mark of what `orbit` (1,408 / 18) and `rebound` (384 / 17) make, not a measured limit.

## Instruments

Per voice: one `render` call per sounding voice and block, / 64. The OS's ADSR callback is included (~0.8 per sample per call). `analoga` drives its own envelope and makes none. Every figure is TE's 1.2.45 engine, by path count [code, num].

| Engine | Owner | Cycles per sample, per voice | How | Notes |
|---|---|---|---|---|
| `analoga` | TE | **~146** between oscillator edges, each edge adds ~185 (≤ 296): +~1.8 per sample per edge kind at A4, ~17 at C8, ~52 at G9 | path count | a 64-frame loop of 76 slots, four more 64-frame loops (30, 16, 3, 1) and a 63-frame one (6). Six edge corrections leave the main loop: ~30 slots and a 64-bit division each [inferred: they fire on the oscillators' wraps and edges] |
| `chord` | TE | **~70**, 72 max | path count | one 64-frame loop of 65 slots |
| `cluster` | TE | **~149**, 153 max | path count | five passes of a 63-frame loop (22 slots, ~30 around each pass), a 63-frame loop of 24, a 64-frame one of 1 |
| `digital` | TE | **~66**, 68 max | path count | one 64-frame loop of 60 slots |
| `electric` | TE | **~129**, 130 max | path count | one 64-frame loop of 123 slots |
| `ep` | TE | **~195–237** by mode, 211–253 max | path count | P1's zone (its top 3 bits) picks one of seven 64-frame loops (105–136 slots). By zone, before the tail: 0–1 177, 2 181, 3 190, **4 174**, 5 180, 6 193, **7 205**. A second 12-way selector then picks one of five tails (63/64-frame loops) for 21–31 more. `opz estimate` reaches only zone 7's loop |
| `fm003b` | TE | **~315**, 321 max | path count | one 64-frame loop: 244 slots and three small helper calls per frame (~40), the ADSR callback three times per block. The heaviest, ~1.9× the per-voice budget |
| `ministringshort` | TE | **~200**, 202 max | path count | three 64-frame loops (135, 55, 3 slots) |
| `organ` | TE | **~153–187** by mode, 174–208 max | path count | P1's zone picks one of six 64-frame loops (84–118 slots), then four 63-frame loops (~49 per sample). By zone: **0, 3, 4 153**, 1 180, **2 187**, 5 160, 6 174, 7 183 |
| `sampleplayergain` | TE | **~131**, 136 max | path count | every drum pack and the user samples on tracks 1–4: a 64-frame loop of 95 slots and a 63-frame one of 18, per-octave shift loops once per block. It reads its sample in SDRAM every frame: those stalls aren't counted |
| `saw013a` | TE | **~166** between wraps, each wrap adds ~185 (≤ 296, a 64-bit division): ~+17 at C8, ~+52 at G9 | path count | one 64-frame loop of 156 slots whose wrap branch [inferred] divides, the ADSR callback twice per block |
| `synthsampler` | TE | **~134** (its per-frame division on the fast path), ~165 on the slow one, 217 max | path count | the sampler plugs and the user's sampler recordings: one of two resampling loops over the block's frames (44–48 slots plus an unsigned division per frame), then a 63-frame loop of 43 |
| `volt` | TE | **~134**, 140 max | path count | one 64-frame loop of 128 slots (+5 on a rare branch) |

**Reading** [inferred]: zoon's per-voice figure (167, target 150) is an average for the worst case, 19 voices at once. Under it: `chord`, `digital`, `electric`, `volt`, `sampleplayergain`, `cluster`, `analoga` below the top octaves and `synthsampler` on its fast division. `saw013a` sits on it (~166). Over it: `fm003b` (~315), `ep` (195–237), `ministringshort` (~200), half of `organ`'s zones (174–187) and, at the top of the keyboard, `analoga` and `saw013a`, whose edge corrections grow with pitch. TE leans on the shared pool instead: the stage leaves ~3,180 per sample for every voice together (265,000 − 61,500 per block), which holds ~10 voices of `fm003b`, ~13 of `ep` at its heaviest and 19 of anything at 167 or less. The OS kills a voice past it. zoon's 150 stays the target: an engine at TE's heaviest costs other tracks their voices.

A cost that grows with pitch is the classic trap: a band-limited oscillator that branches on every wrap costs several times more at the top of the keyboard, where held notes and attacks (never killed) can push the stage over the line. `opz cycles` plays synths up to G9, past Nyquist and with the LFO on pitch for this reason. Find the wraps per block (`engines/supasaw`) and fade or drop partials the top notes can't afford.

zoon's instruments: the [status table](../../engines/README.md#status) and each engine's `.c` header.
