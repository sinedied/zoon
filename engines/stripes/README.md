# stripes

A side band filter for the whole mix, after the structure Roland published for its SBF. **P1 Spacing** is clean at zero;
any other value turns the filter on, with a short fade either way. From 1 to 255 the dial sweeps the band spacing from
Low to High (about four octaves with the defaults), so fewer, sparser bands pass and the mix turns hollow, metallic and
pitched.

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
- **Low** and **High** (44 Hz–8 kHz, default 48 Hz and 880 Hz) set the band spacing where P1's sweep starts and
  ends, like Roland's SBF types with their ranges. High below Low sweeps down.
- **Width:** higher is narrower bands that ring longer, as Roland's WIDTH. **Resonance** adds peaks at the band edges,
  from flat to Q 5.
- **Original** (default 75 %): adds the dry mix back in, like Roland's SBF1–3 "with original sound". The sum goes
  through the output's knee (4:1 above −6 dBFS), so a loud mix's peaks bend instead of clipping.
- **Fade** (default 2 ms): the crossfade between the dry mix and the filter when P1 switches between 0 and any other
  value, so a step lock to or from 0 doesn't click (longer is softer: a faint tick remains at 1 ms on a pure tone).
  The OS glides P1 over about 93 ms; the engine reads the knob's target through the glide, so a switch acts at once.
  The bands keep their spacing while they fade out, and fade in at the new spacing; while they sound, the spacing
  follows the OS's glide.
- **Level:** auto (default) matches the dry mix's long-term level over about 0.4 s, from −6 to +18 dB, and holds while
  the mix is quiet. Fixed uses a makeup computed from width and resonance. With fixed makeup, wide spacing passes the
  kick's sub-bass through the band at 0 Hz and gets louder.

Lab listening prototype, not qualified for hardware. P1 zero is a bit-exact bypass after settling.

CPU (`opz cycles`): 100 cycles per sample steady, 112 at the worst block (a block of the on/off fade, P1 moving), every
tweak value and a full-scale input included; 2.6 at P1 0. That is under TE's chorus's 116. Each block runs
Blackfin assembly passes, each with a C reference that renders the same bits:
- the filter, one channel at a time, on its lines in circular addressing;
- the auto level's detector, on every other frame (the first one alternating each block);
- the output: the filter plus Original, added in the same accumulators, through the knee; during the on/off fade, then the
  crossfade from the dry mix at 16-bit gains.

The filter's tweak-derived values are worked out in `init` (and again in the lab when a tweak moves). Lines read
as silence until written, from 16 bytes of zeros: nothing is ever cleared.
