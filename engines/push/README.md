# push

One-knob "OTT"-style compression for the master track: the mix is split into three bands, and each band is squashed
from above and lifted from below at once, so quiet detail, tails and room come up while peaks come down. P1 sets how
much, from untouched at 0 to the full squeeze at 255.

| | |
|---|---|
| Kind | master effect (`"master": true`, `trackmask` 2048 = 0x800), flags 0. Released at version 11. Version 1 played on an OP-Z's master, as intended (2026-11-24); version 2 retuned in the lab (thresholds 2 dB higher, high band make-up 1 dB lower); version 3 fixes the distortion heard on v2: each band's detector holds its peak for a bass period (the gain rode every bass cycle: ~1.3 % THD on a 55 Hz tone, now none measurable) and rises at once (no overshoot after a quiet stretch); version 4 returns to version 1's thresholds and high band make-up, tuned in the lab; version 5 fixes the bass "clipping" heard on v4, clicks: a falling gain no longer drops at once at each half block (~20 clicks a second on a busy pattern at P1 255) but ramps as fast as the band allows without one, and takes the lab's thresholds back (`above` −22, `below` −26); version 6 adds per-band `attack` and `release`, a downward ratio up to ∞:1, `above` down to −70 dB and a soft knee, with the lab's per-band values (higher thresholds, ∞:1 on the low band and 66:1 above it, 13 to 48 ms attacks, soft knee, no lift, a 2 ms hold); version 7 adds a soft clip at the output (push's overs round off instead of clipping hard: 1,009 hard-clipped samples on a busy bounce at P1 255 before, 154 rounded onto its flat top after) and brings the lift back (`boost` 18), the thresholds 2 dB lower and a 4 ms hold; version 8 runs under the chorus's 116 cycles per sample in every block, with the same bits as version 7 (its worst block 141 → 112), and takes the lab's lower make-up (+4, +1, +4 dB) and lift (`boost` 6); version 9 sets the thresholds for a mix peaking around −6 dBFS (`above` 5 to 7 dB lower, `below` −29 in every band) with more make-up (+9, +6, +9 dB); version 10 tests the level push gets on a unit, which sounded much lower than the bounces: thresholds 11 dB lower (`above` −35, −30, −33, `below` −40) and the lift up to 12 dB (`boost`); version 11 sets them for the level push gets on a unit, measured from its USB audio (the mix peaking around −3 dBFS, −19 dBFS RMS): `above` −24, −19, −22, `below` −27 in every band, make-up +10, +5, +9 dB, `boost` 6; versions 12 and 13 rebuild version 11 (a diagnostic round on plug switches, then the normal build); version 14 takes the high band's make-up 1 dB lower (+8 dB), from the lab |
| Slot | 87 (5 KB) |
| Plug id | 62904 |
| P1 **amount** | 0 = the mix as it is, bit for bit (as TE's chorus at 0); up to 255 every band's gain in dB (compression, lift and make-up) scales from none to full |
| P2 **drive** | the OP-Z's own master drive, after the engine: push never reads it |
| Filter, resonance | the OP-Z's own master filter, after the engine |
| Memory | none (`memRequest` 0); 752 bytes of stack, 512 of them the band buffers |
| CPU | 96.4 cycles per sample steady, 103.7 at most in a block of the corners, 111.7 in its worst block (a full-scale input, the plug selected again while playing), 1.7 at P1 0 (`opz cycles`; master's limit: 116 in every block, what TE's chorus costs there, P1 0 included) |

Preset ([presets.json](presets.json)): `default`, P1 0 and the master bytes most projects hold (drive 0, filter open,
the OS compressor's bytes 14 and 15 at 182 and 232): choosing push changes nothing until P1 turns. Master applies only
slot 0, index 0, when the plug is chosen.

Tests ([tests/](tests/)): `bypass` (P1 0: noise passes bit for bit, P2 moving), `mix` (a supasaw lead through the
OP-Z's whole chain, loud chords and soft notes, P1 swept up: at 255 the chords stay at their level, the soft notes
come up ~11 dB RMS, the gap between them from 21 dB to ~10), `lift` (a −40 dBFS saw comes up ~14 dB, the lift and
the make-up), `squash` (−1 dBFS noise: the transients the attacks let through keep their make-up, peaks at −4.9,
under the soft clip's knee), `floor` (−90 dBFS hiss is not lifted, only made up: under −80), `extremes` (a
full-scale sweep with P1 jumping in and out of the bypass).

## How it works

On master the OS calls `renderFX` with `out` NULL: push works in place on the main mix, after FX1 and FX2 and before
the OS's master filter, compressor, level and drive. Master has one page and no LFO; its words are smoothed by the OS.

Each block runs as two halves of 32 frames (0.73 ms):

1. **Split** (pass 1), per channel, on the mix halved for headroom: `low` = two one-pole low-passes at `xlow`
   (12 dB/oct), `mid` = a one-pole low-pass of the rest at `xhigh`, `high` = the rest minus `mid`. The three always
   add back to the mix exactly. Each band's peak over both channels is taken on the way; `low` and `mid` go to the
   stack, `high` in place of the mix.
2. **Gain**, per band, each with its own values: the peak in log2 (dB); an envelope that rises at once, holds a peak
   for `hold` (renewed by any level within 1 dB of it) and then releases (`release`). The hold spans a bass period, so
   the gain stays still on a sustained note instead of riding each cycle, which would distort it (~1.6 % THD on a
   40 Hz tone at a 1 ms hold, none measurable at 30); every band holds, as the gentle crossovers leave some bass in the
   mid and high bands. Then down by `ratio_down` above `above` (100.0 = ∞:1, a limiter), up by `ratio_up` below
   `below`, the lift capped at `boost` and faded out under `floor` (12 dB) so silence and hiss stay down; with `knee`
   soft, both bends are parabolas across the 6 dB around their thresholds; plus the band's make-up (`gain`); all of
   it times P1. A falling gain then moves by `attack` (smoothed on the gain in dB, so a burst after silence is caught
   as fast as after a quiet passage; 0 = at once): a longer attack lets transients through before the band comes
   down. The half is measured before it is gained (a look-ahead of up to 32 frames). A rising gain ramps across the
   half. A falling one drops at once past ~2 dB above its new value (an onset, which masks the
   step), then ramps the rest as fast as the band's value at the half's first frame allows without a click (its
   output moving under 2⁻¹¹ of full scale a frame): at once on a quiet band, over 8 frames or over the half on a loud
   one. A hit after a quiet stretch passes at most ~2 dB over its level, for under 0.73 ms.
3. **Apply** (pass 2): the three bands times their ramped gains, summed and saturated; a half with an 8-frame ramp
   runs the loop twice (8 frames, then 24).
4. **Soft clip** (the apply loop's tail), only on a half that can reach the knee (`clip`, −3 dBFS): the bands' peaks
   times their gains bound the output before it is computed, so a half that can't get there skips it (on a busy
   bounce at P1 255, ~14 % of halves ran it with version 7's values). Pass 2 then keeps 6 dB of headroom, and each
   value over the knee T comes down by (|v| − T)² / 4(1 − T): untouched under T, a parabola above it that reaches
   full scale, flat, at 2 − T (+2.2 dB over at −3 dBFS); past that the value stays at full scale. A 0 dBFS sine
   comes out at −0.67 dBFS.

P1 0 returns before touching the mix once every gain is back at 1 (two halves after P1 reaches 0), so the plug costs
almost nothing there and the mix is bit for bit the input. The passes are Blackfin assembly leaf loops (both
channels in one call, 32 × 16 fractional products, the three band products summed in the accumulators, vector peaks,
the gain ramps and the soft clip inside the apply loop) and the per-band code between them has no branch (one costs
5 to 9 cycles), each with a C twin that renders the same bits: the simulator and the goldens run the C,
`opz cycles --define PUSH_NO_ASM` checks the asm against it (`outHash`). Per sample, the split costs ~49 cycles, the
apply ~17, ~33 with the soft clip.

## Tweaks

Hidden constants, tuned in the lab (`npm run lab`, `?engine=push`), baked into the device build: `xlow` 90 Hz, `xhigh`
2,500 Hz; per band (`_low`, `_mid`, `_high`, listed band by band) `above` −24, −19, −22 dB, `ratio_down` ∞:1, 66.6:1,
66.6:1, `below` −27, −27, −27 dB, `ratio_up` 4:1, `attack` 13, 22, 48 ms, `release` 130, 280, 280 ms and the make-up
`gain` +10, +5, +8 dB; `boost` 6 dB, `floor` −70 dB, `hold` 4 ms, `knee` soft, `clip` −3 dB (the soft clip's knee, −12
to −2). The levels are band peaks against full scale. Each band's values are worked out once, in `init` (every block
only in the lab). With attacks on, the gains move in small steps nearly every half block, so more halves run the 8-frame
ramp (two runs of the apply loop). The attacks also smooth the gain a short hold lets ride the bass: 0.16 % THD on a 40
Hz tone at P1 255 (1.6 % with a 1 ms hold and no attack). Version 11 had `gain_high` +9; version 10 had `above` −35,
−30, −33, `below` −40, `gain` +9, +6, +9 and `boost` 12; version 9 `above` −24, −19, −22, `below` −29 and `gain` +9, +6,
+9; version 8 had `above` −17, −12, −16, `below` −20, −6, −20 and `gain` +4, +1, +4; version 7 the make-up `gain` +6,
+5, +7 and `boost` 18; version 6 had `above` −15, −10, −14, `boost` 0 and `hold` 2; version 5 had `xlow` 100, `above`
−22, `ratio_down` 10:1, `below` −26, `gain_high` +7, `boost` 18 and `hold` 30 in every band; versions 1 and 4 `above`
−24 and `below` −28; versions 1 and 2 an `attack` on the level (0.5 ms) instead of the hold; versions 1 to 5 one value
of each for all three bands.

The OP-Z's audio is fixed point: nothing can be louder than full scale, and a value push clips is lost for good. The OS
multiplies push's output by its master level (×1 at 0, ×1.75 at 128, up to ×4: it never gives headroom back) and clips
hard at full scale after it; the bounce is taken before that, right after push. On the OS's master path push's output is
all that follows (`FUN_801184c0` keeps no dry copy: the plug, the master filter in place, the DC blocker, the bounce
tap, punch, level and drive), and at master level 0 the USB audio is that level: a USB recording of a unit's mix at
level 0 (peaks −3.4 dBFS, −18.6 dBFS RMS; band peaks per half: low −29, mid −19, high −37 dBFS at the median) is what
push gets, as push's model on it matches a recording through push within ~1.5 dB per band. Version 14's values sit on
those levels: at 255 that mix comes out 0.9 dB louder (−17.7 dBFS RMS), its quietest passages 2 dB up and its loudest
0.4 dB, the high band ~3.4 dB up, its peaks at full scale (5 samples on the soft clip's flat top, 26 with version 11's
high band; 0.3 % of the samples past it after ×1.75, where the OS clips them). Faster releases lift more (60, 80, 80 ms:
quiet passages ~4 dB up, 0.6 % past full scale). Version 10's values (thresholds 11 dB lower) brought that mix ~9 dB
down. Version 7's values (more make-up and lift) put 154 samples on the soft clip's flat top on a hotter mix and 1.8 %
past full scale after ×1.75.

## Trying it on an OP-Z

Install it from the app's device page (master, slot 2–10: slot 1 keeps TE's chorus), restart the OP-Z, then in a
**spare project** (never the one the OP-Z starts with: a plug that misbehaves on master does so at every load of the
project that picks it) press master + the slot's black key and turn P1. Master + black key 1 goes back to the chorus.
What to check: [dev/docs/open-questions.md](../../dev/docs/open-questions.md) checklist #9.
