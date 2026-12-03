# stripes

A side band filter for the whole mix, after the structure Roland published for its SBF. **P1 Spacing** is clean at zero;
any other value turns the filter on. From 1 to 255 the dial sweeps the band spacing from
Low to High (about four octaves with the defaults), so fewer, sparser bands pass and the mix turns hollow, metallic and
pitched.

A switch between 0 and any other value acts in the next block (the engine reads the knob's target through the OS's
93 ms glide) and crossfades with the dry mix over that block (1.5 ms): no click, no wait. At P1 0 the filter and the
auto level keep running, unheard, at the last spacing, so a step lock X, 0, X comes back as the always-on sound. At
another spacing the lines start again from silence (the old bands, read at a new delay, would circle the loop as
clicks) and the bands ring up as at any spacing change; while they sound, the spacing follows the OS's glide.

Roland's patents describe the SBF as a two-pole state-variable filter whose one-sample delays are N-sample delay lines
([JPH064076A](https://patents.google.com/patent/JPH064076A/en); [JP2003167579A](https://patents.google.com/patent/JP2003167579A/en),
which names it "side band filter (SBF)"). The filter's response then repeats around every multiple of 44.1 kHz / N:
- The low-pass output, heard here, passes a band at each harmonic.
- One coefficient sets the width of every band at once.
- The delays are whole samples, so the spacing steps between values as P1 turns.

A hit becomes a train of clicks at the band spacing that swell and decay, rather than a single echo. That gives the
gritty, robotic texture on drums. The 2001 patent adds a one-pole low-pass inside both feedback loops to tame harsh
upper bands. Here that's **Darken**, which also pulls the upper bands slightly flat. This is an implementation of the
published structure, not Roland's code.

Lab tweaks:
- **Low** and **High** (44 Hz–8 kHz, default 44 Hz and 880 Hz) set the band spacing where P1's sweep starts and
  ends, like Roland's SBF types with their ranges. High below Low sweeps down.
- **Width:** higher is narrower bands that ring longer, as Roland's WIDTH. **Resonance** adds peaks at the band edges,
  from flat to Q 5.
- **Original** (default 100 %): adds the dry mix back in, like Roland's SBF1–3 "with original sound". The sum goes
  through the output's knee (4:1 above −6 dBFS), so a loud mix's peaks bend instead of clipping.
- **Wet** (default 50 %): the filtered sound's level, after the auto level. With Original at 100 %, the defaults keep
  the dry mix and add the bands 6 dB below it: about 1 dB louder than the bypass on a noisy mix, up to 3.5 dB where the
  mix's notes sit on the bands.
- **Level:** auto (default) matches the dry mix's long-term level over about 0.4 s, from −6 to +18 dB, and holds while
  the mix is quiet. Fixed uses a makeup computed from width and resonance. With fixed makeup, wide spacing passes the
  kick's sub-bass through the band at 0 Hz and gets louder.

Released at version 5: version 4 played on an OP-Z's master; version 5 adds Wet and these defaults. P1 zero is a
bit-exact bypass after settling.

CPU (`opz cycles`): 99 cycles per sample steady, 113 at the worst block (a switch block, P1 moving), every
tweak value and a full-scale input included; 74 at P1 0 (the filter and the detector run on, the output pass not). That is under TE's chorus's 116. Each block runs
Blackfin assembly passes, each with a C reference that renders the same bits:
- the filter, one channel at a time, on its lines in circular addressing;
- the auto level's detector, on every other frame (the first one alternating each block);
- the output: the filter plus Original, added in the same accumulators, through the knee; during the on/off fade, then the
  crossfade from the dry mix at 16-bit gains.

The filter's tweak-derived values are worked out in `init` (and again in the lab when a tweak moves). Lines read
as silence until written, from 16 bytes of zeros: nothing is ever cleared.
