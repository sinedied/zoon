# Gains, dynamics and precision

Open this before writing or changing a compressor, limiter, drive or make-up gain, any gain that moves from block to
block (fades, glides, ducking, a per-block normalisation), or a sound with long quiet tails. Each rule below was a bug
heard in the lab or on the OP-Z, the same in `otoh` (808) and `nioh` (909); their versions are the evidence.

## The output stage

- **A moving gain's ramp lands exactly on the next block's start.** A per-sample step of `(g1 − g0) / 64` truncates:
  the block ends up to 63 LSB short and the next one starts at g1, a step every 64 frames: a 689 Hz buzz under anything
  a compressor touches (otoh v10: −50 dBFS, block edges 10–19× the wave's own curvature; nioh v5). Ramp from a Q16
  accumulator (`out_ramp`: `g0 << 16`, plus `(g1 − g0) << 11` every two frames) and keep the cheap step only when 64
  divides the move, so still gains keep their bits.
- **A gain after a 16-bit stage raises its steps.** A 16 × 16 product (the signal's high half × a Q15 gain) keeps
  only the high half's bits, a few in a tail 60 dB down. Make-up (+19 dB on otoh's kick), push on master and the
  OP-Z's own compressor lift them into a "bit reducer" grit (otoh v5: noise 26–35 dB under the tail). Keep a
  long-ringing voice at 32 bits up to the output stage and normalise quiet blocks there: the signal n octaves up at 32
  bits (n from its exact peak: nothing clips), the gain n down.
- **Share n between the signal and a moving gain.** Each octave given to the signal is a bit taken from the gain. A
  still gain may give all but 7 bits: its error is a constant level. A moving gain can't: its LSB steps become steps
  of the sound (8-bit gains easing 1–3 LSB a block: steps of 1/150 of it). For moving gains share the headroom,
  `n = (signal headroom − gain headroom + 2) / 2`, and round the shifted gains, never truncate (otoh v10: the stage's
  error against a double-precision render 5–22 dB lower).
- **Never take a scale from one block's peak on a low sound.** A 25–50 Hz kick spans 14–28 blocks a period: a block's
  peak is the wave, not its level. A shift picked per block flips with the wave, and each flip changes the truncated
  gain (595 × 16, 297 × 32, 148 × 64: 0.3–0.5 % steps, otoh v10). Take it, like a detector, from a window of at least
  a period.
- **A gain as a 16-bit word × 2^shift: the word normalised (2^14…2^15) and unclamped.** A minimum shift threw 5–6 bits
  away before the drive's clip at small raises (nioh v4: tail noise −24 → −43 dB with the shift from 0; otoh v6).
  Octaves moved from the shift into the word stop before it would pass 32767 (otoh v8).
- **Never scale by 1/level when that level can cancel.** otoh's kick harmonics were set relative to the hit's swing
  (× 1/swing): on a ring the new swing cancelled, they reached ×8 on 16-bit squares of 0–2 LSB, a bit reducer's
  staircase (otoh v11). Bound such a gain by the level a lone hit would have.
- **Every part of a voice at the same precision.** otoh v5 made its kick's fundamental 32-bit but computed its 2nd and
  3rd harmonics from the resonator's 16-bit halves: in a tail they stopped decaying, a constant staircase 45–55 dB
  under the fundamental that the compressor raised (still heard in the lab after v10). Compute such a part from the
  state raised to its headroom (k octaves) and add it back shifted down (2k, 3k): otoh v12.
- **Many 16-bit states, one exponent: a block floating point.** A bank of resonators on 16-bit states (one Blackfin
  complex multiply a resonator sample) keeps a long tail's bits if the states share one exponent: each block, take
  the fewest halvings that bring every state (with the block's new pulses) and every sum it feeds under a limit (half
  scale), else all the doublings that keep them under a quarter of that limit, but one (hysteresis); shift every
  state by the change and scale the output by 2^−ex, bounded (`bonze`: limits 2^14, ex 0–24). A complex state's |re|,
  |im| follow its ring's envelope, not its wave, so this per-block scale doesn't flip with the wave as a real signal's
  block peak does.

## Compressors and limiters

- **Detect the envelope, not the wave.** Fed each block's peak, a detector follows a slow kick's cycle: the gain
  wobbles at twice its pitch, a 3rd harmonic (otoh v6: H3 −34 dB under the fundamental, the clean kick −55; nioh v4:
  0.77 dB peak to peak on its 26 Hz kick). Feed it the peak over a window of at least a period of the lowest partial
  (the max of this bucket's and the last one's: buckets of 32 blocks for kicks, 20 for toms, 8 for the rest), then
  attack and release.
- **32 bits, and an empty value no reading reaches.** A 16-bit detector rounded a dying tail to 0, which meant "no
  reading yet": unity gain, the next reading, make-up again, a +19 ↔ 0 dB chatter after the tail (otoh v5, the
  "second bump"). Once it has read, hold it at 1 or more (otoh v8).
- **A floor under the make-up.** Full make-up down to a voice's last bits raises its noise and stops at its silence
  cut, abruptly. Under a floor (otoh: −60 dB, a tweak) give the make-up back a dB per dB: the tail fades into its
  clean self (otoh v5).
- **Caps from a running maximum.** A punch limiter capped from each block's own peak gave crests a low cap and zero
  crossings a high one: the gain swung 3 ↔ 6 dB through the kick's first half-cycle, a slow clipper (otoh v7). Cap
  on the max of the window's peak and the block's; measure each block's peak before its gain (it is rendered first:
  a block of lookahead for free).
- **Decide a hit's first block.** No detector has read yet: unity there, then a ramp up to the make-up, is a swell
  inside the click (otoh v7). Start at the capped make-up.
- **Leaving the compressor mid-note** (a knob turned, a step latch): glide its gain out from whichever block it is in
  (otoh v8).
- **A retrigger added to a ringing state lands at a random phase.** otoh's ring-on (a kick hit again swinging its
  ring) gave one quick hit in ten a body ≥ 6 dB thinner, the worst −31 dB: a click and a gritty tail; each hit
  restarts since (otoh v11). In phase, the bodies come out hotter and expose what a single hit hides (otoh v10's
  buzz). Test retriggers 50–500 ms apart at random gaps: a phase-dependent bug shows on some hits only.

## Measuring

- **Reproduce the user's case before planning:** the lab's exact values (read them from the page) and every variant
  they name (gaps, keys, modes).
- **Measure where it is heard:** a hit's front (its first ~15 ms), body and tail, and every edge: block boundaries, a
  note's first and last blocks, retriggers 100–500 ms apart, mode switches. otoh v6 checked the peaks and the body's
  H3, and the hit itself was distorted (v7).
- What found each bug, on `opz sim` renders or the engine driven block by block (`dev/sim/wasm/websim.c` built for
  the host: `ws_setup`, `ws_param`, `ws_note`, `ws_block`; its output is the host's mix, not the engine's `out`:
  otoh's came out at exactly 1/3, so check the scale first):
  - **block-rate steps:** the 2nd difference at block edges against inside blocks: ×1–1.5 clean, ×10 a step;
  - **gain wobble:** H2/H3 of a low kick compressed against clean, and a per-block gain trace through the hit;
  - **quantisation:** the output stage computed in double beside the fixed-point one (the same signal, unquantised
    gains): the error's rms and its edge jumps; max/median of the |2nd difference| per window for spikes;
  - two modes compared on identical voices only: anything seeded from the frame clock differs between renders
    (otoh's noise transient: Attack 0).
- **Judge in absolute dBFS, at the level the chain can lift it:** otoh v5's tail grit, hard to hear in the lab, was
  plain on the OP-Z, more so with push on master at full. Under about −80 dBFS, per-block ratios are rounding noise.
- **Measure a tail's harmonics, not only its roughness:** a fit residual (cubic over 9 samples) misses a staircase
  interpolated from a quarter rate; a spectrum does (Blackman-Harris over 0.5 s: the 2nd, 3rd and everything above,
  under the fundamental, against a build with that part off).
- **Listening files at one gain, never clipped:** normalise the set to its loudest at −1 dBFS. otoh's were the host's
  output × 3 clipped at full scale: every hit distorted, and two decisions were made on them.
- **Prototype variants side by side** (a define each), choose by the numbers, then ask for an **independent review**
  of the dynamics code (otoh v8: three real edge cases).
