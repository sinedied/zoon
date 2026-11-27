# vinyl

One-knob record wear for the whole mix, including the FX returns. **P1 Wear** adds three layers:

- **0–128:** Ramp up compression and darkening. No wow, flutter, or crackle.
- **129–192:** Ramp up wow and flutter. Compression and tone stay at their set maximums; no crackle.
- **193–255:** Ramp up crackle while the sequencer plays (the loop in the Workbench). Compression, tone, wow, and
  flutter stay at their set maximums even when stopped.

The [303 VinylSim](https://static.roland.com/manuals/sp-404mk2_reference_v550/en-US/7984244378561675.html)
treats compression, wow/flutter, and noise as separate controls. Here a hit pulls both channels down and the
mix rises back behind it. Wow follows the record's rotation at 33 1/3 RPM, while flutter is faster. Randomly
sized ticks and pops have short, filtered tails. This is a synthetic record surface, not a copy of Roland's
algorithm.

The Workbench exposes **Threshold** (−20.9 dBFS), **Ratio** (6.25:1 just above threshold, gentler at higher
levels), **Attack** (6.7 ms), **Release** (164.4 ms), and **Makeup** (+3.9 dB). **Compression** scales the
whole gain change, including make-up. **Tone** controls how much of the 1.9 kHz low-pass is blended in:
50% Tone cuts about 3.5 dB at 8 kHz at Wear 128 or above.

Try Wear 128 on a drum break with P2 and punch off to hear just compression and tone. Above 192, set the separate
**Wow** and **Flutter** tweaks to zero to hear **Crackle** and **Density** without pitch wobble.

Workbench listening prototype, not qualified for hardware. P1 zero is a bit-exact bypass after settling.
