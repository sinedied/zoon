# sideband

A side band filter for the whole mix, after the structure Roland published for its SBF. **P1 Spacing** is clean at zero
and fades the filter in over the first sixteenth of the dial at the closest band spacing. The rest of the dial widens
the spacing over four octaves, so fewer, sparser bands pass and the mix turns hollow, metallic and pitched.

Roland's patents describe the SBF as a two-pole state-variable filter whose one-sample delays are N-sample delay lines
([JPH064076A](https://patents.google.com/patent/JPH064076A/en); [JP2003167579A](https://patents.google.com/patent/JP2003167579A/en),
which names it "side band filter (SBF)"). The filter's response then repeats around every multiple of 44.1 kHz / N:
- The low-pass output passes a band at each harmonic.
- The band-pass output passes a pair of bands beside each harmonic and notches the harmonic itself.
- One coefficient sets the width of every band at once.

A hit becomes a train of clicks at the band spacing that swell and decay, rather than a single echo. That gives the
gritty, robotic texture on drums. The 2001 patent adds a one-pole low-pass inside both feedback loops to tame harsh
upper bands. Here that's **Darken**, which also pulls the upper bands slightly flat. This is an implementation of the
published structure, not Roland's code.

Workbench tweaks:
- **Range:** the spacing P1 sweeps. Low is 44–706 Hz, mid (default) 100 Hz–1.6 kHz, high 300 Hz–4.8 kHz, like
  Roland's SBF types.
- **Sweep:** stepped (default) uses whole-sample delays, so the spacing jumps between values as on the patent's
  integer delay lines. Smooth interpolates the delay so the spacing glides.
- **Tap:** harmonic (default) or side bands.
- **Width:** higher is narrower bands that ring longer, as Roland's WIDTH. **Resonance** adds peaks at the band edges,
  from flat to Q 5.
- **Original:** adds the dry mix back in, like Roland's SBF1–3 "with original sound".
- **Level:** auto (default) matches the dry mix's long-term level over about 0.4 s, from −6 to +18 dB, and holds while
  the mix is quiet. Fixed uses a makeup computed from width and resonance. With fixed makeup, wide spacing passes the
  kick's sub-bass through the band at 0 Hz and gets louder. **Gain** trims either.

Workbench listening prototype, not qualified for hardware. P1 zero is a bit-exact bypass after settling.
