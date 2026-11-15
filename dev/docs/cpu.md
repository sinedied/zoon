# CPU costs

What the OP-Z's audio path and its engines cost per block, to size an engine against what already runs. Firmware
1.2.45, November 2026. **Unit: cycles per sample** = cycles of one call for a 64-frame block / 64 (one stereo frame:
both channels). Every number here is a **floor**: the simulator and the static count both take one cycle per
instruction and model no stalls, and engines that walk large buffers in SDRAM (delay lines, reverbs, the tape's 2 MB)
cost more on the device. Filled for the tape track first; the rest of the built-in engines are listed, not measured
yet.

## The audio path

| Part | Cost | Notes |
|---|---|---|
| **Block wall** | 580,499 cycles per block = **9,070 per sample** (1.45 ms at 400 MHz) | everything: the OS, the instrument voices, the four effect calls, the tasks (UI, USB). Over it: glitches and starved tasks; a call that never returns freezes the unit ([engines.md](engines.md#cpu-budget)) [code] |
| **Instrument stage** (tracks 1–8: renders, the OS's filter and mix) | **timed**: over 290,000 in one block (4,531 per sample) the OS kills a voice at once; over 265,000 three blocks running (4,141 per sample), one per block | its own share ~61,500 per block (961 per sample) with 8 tracks and 19 voices; that leaves ≈ 167 per sample per voice (target 150) [code, estimate] |
| **Tape, FX1, FX2, master** (`renderFX`) | **untimed, never killed** | after the instrument stage: tape first (`0x80119536`), then FX1 and FX2 (they hear the tape's sends in the same block) [code]; master works in place on the main mix. Whatever they take comes out of the same wall, after the instruments: with the instruments at their sustained limit, ~4,900 per sample are left for the four calls and the OS's other work, whose share is not measured |
| **Selecting a plug** on an FX or the tape track | `init`, with **interrupts masked** | TE's tape clears its 2 MB there: ~524,000 cycles, about 90 % of a block (four one-store-per-cycle `memset` calls) [code, estimate]. op-zoo's effects clear nothing in `init` |

## How the numbers are made

- **`opz cycles <engine>`** (op-zoo's engines, and `--binary FILE` for any classic-Blackfin `.engine`): the device
  build run in the GNU Blackfin simulator ([dev/sim/README.md](../sim/README.md#the-device-bench)); per case the steady
  mean and the worst block. op-zoo's tables give **steady** (the knobs still, the effect settled) and **max** (a knob
  moving, a key fading).
- **`opz estimate FILE`** (TE's engines, which use Blackfin+ instructions the simulator lacks): Ghidra (headless,
  Blackfin+ extension) disassembles the file; `render`/`renderFX`'s hardware loops are counted in **issue slots** (one
  per instruction or parallel bundle), multiplied by their counts (nested loops included). The per-call total adds
  every loop, so engines with alternative paths (tapetwo) are read loop by loop below. TE's loops hold no branches:
  the count is close to the instruction stream, still without stalls. The files stay in a temporary directory: no TE
  code or listing enters the repository [code].

## Tape track (10)

| Engine | Owner | Cycles per sample | How | Notes |
|---|---|---|---|---|
| `tapetwo` (the tape) | TE | **~25** without a loop playing (one of two short loops, 13 or 17, plus ~8 outside); **~185** while a loop plays (175 per frame: two interpolated reads per channel at the speed of P1/P2, plus ~8); 213 if every path ran | estimate | the reference: what the OP-Z already runs on track 10. `init`: ~524,000 cycles (see above) |
| `delay` on tape | TE | ~35 | estimate | the same `renderFX` as on FX1 (2 MB pool on tape too) |
| `reverb` on tape | TE | ~374 | estimate | one 64-frame loop of 372 slots |
| `fdnreverb` on tape | TE | ~207 | estimate | six lines (two passes of 6 × 64), then a 64-frame mix |
| `dist` on tape | TE | **~464** | estimate | four stages × 2× oversampling: 4 × 127 iterations of 56 slots |
| `crush` on tape | TE | ~64 | estimate | |
| `chorus2` on tape | TE | ~74 | estimate | |
| [`gater`](../../engines/gater/README.md) | op-zoo | 14 closed, ~50 open, ~105 on its edges; 172 max | `opz cycles` | |
| [`grit`](../../engines/grit/README.md) | op-zoo | ~210–290 by type (fuzz the most), 32 off | `opz cycles` | measured before this review; not yet optimised for tape |
| [`orbit`](../../engines/orbit/README.md) v3 | op-zoo | steady / max: chorus and vibratos 90 / 92, flangers 89 / 122, through-zero 96 / 131, wide chorus 129 / 133, ensemble 176 / 181, phaser 2, 4 at 122 / 171, 154 / 203; off 18; a key change ≤ 249 in the stock cases | `opz cycles`, each key forced | v1 was 233 (flanger), 348 (ensemble), 323 / 443 (phaser 6 / 12); v2 98 / 142 (flanger), 185 / 191 (ensemble), 229 / 275 (phaser 6). v3: 4 stages at most, a 32 × 16 multiply per stage, the return's clamps as saturating shifts |

**Reading** [inferred]: TE's own tape costs ~25 per sample, ~185 while it loops. Its `dist` (~464) and `reverb`
(~374) on the tape add two to two and a half times that on top of FX1 and FX2, which fits the instabilities seen when
TE's effects were put on the tape (not measured on a device: the stalls and the OS's other work are unknown). So the
600 per sample op-zoo allows an effect (`opz cycles`' budget) is no safe figure for the tape: an effect that stays near
the tape's own ~200 adds nothing the OP-Z doesn't already carry when it loops. To confirm on a device (checklist #6 of
[open-questions.md](open-questions.md), H-R2) before it becomes a rule; `opz cycles`' budget is unchanged until then.

## FX1, FX2 and master

| Engine | Owner | Cycles per sample | How | Notes |
|---|---|---|---|---|
| `delay`, `reverb`, `fdnreverb`, `dist`, `crush`, `chorus2` | TE | as on the tape above | estimate | the same `renderFX` on every track |
| `chorus` (master) | TE | ≤ 116 | estimate | in place; four loops, some on alternative paths |
| [`pingpong`](../../engines/pingpong/README.md) | op-zoo | ~292 | `opz cycles` | |

## Instruments

Not measured yet: TE's synths and drums (`analoga`, `chord`, `cluster`, `digital`, `electric`, `ep`, `fm003b`,
`ministringshort`, `organ`, `sampleplayergain`, `saw013a`, `synthsampler`, `volt`, …) can be estimated the same way
(`opz estimate`: `render` per voice); op-zoo's are in each engine's README (`opz cycles`).
