# sideband

A stereo comb filter that turns the mix into a row of passbands. **P1 Spacing** is clean at zero, fades into
closely spaced bands over the first sixteenth of the dial, then sweeps the bands apart at full wet.

A resonant comb makes percussion ring in several narrow bands instead of just colouring the mix. The spacing
glides from about 345 Hz to 2.76 kHz with the default settings. In the workbench, **narrowness** sets how sharply
each band rings and **span** sets how far the peaks spread. Roland documents separate spacing and bandwidth
controls for [SBF](https://static.roland.com/manuals/sp-404mk2_reference_v300/eng/62589094.html), and six variations
on the [TR-6S](https://static.roland.com/assets/media/pdf/TR-6S_Parameter_eng02_W.pdf). This is an approximation,
not a model of Roland's algorithm.

Workbench listening prototype, not qualified for hardware. P1 zero is a bit-exact bypass after settling.
