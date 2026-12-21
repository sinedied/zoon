# rebound changelog

- **17**: no sound change: hardened against a rare freeze on the OP-Z, a sync after the loops that write its delay lines (`opz crashcheck --trace`). Restart the OP-Z after the update.
- **16**: echo volume matches TE's delay (TE's +3.5 dB soft-clip return curve on the wet output, and OP-Z 0 dB pan law left of P2's centre so P2 0 mono sums both sides instead of halving them).
- **15**: device file renamed from `pingpong` to `rebound`; released.
- **14**: the timing key's LED stays lit after the sequencer's resets (every note on the track relights it).
- **13**: gentler P2 modulation at the top (~±16 cents peak detune instead of ±48, keeping stereo chorus without sounding out of tune).
- **12**: ~32 % lower CPU (Blackfin assembly loops, identical sound).
- **11**: the LFO on pan moves the delay time both ways in every pattern (replacing attack, which stayed pinned at 0 in older patterns); echoes stay centred.
- **10**: left of the filter's centre, the loop's low-pass tracks the OS filter's real −3 dB (and its resonance) down to a warm floor instead of lagging octaves behind.
- **8–9**: truly flat loop at the filter's centre; the loop's low cut tracks the OS high-pass label right of centre.
- **7**: the filter knob steers the loop's tone and low cut; wow removed (flutter + chorus only); exact hold with LFO time modulation.
- **6**: flutter split from wow.
- **5**: P1 254 runaway and 255 hold; P2 bipolar (width left of centre, modulation right of it); LFO time modulation.
- **4**: a low cut in the loop so long trails thin out instead of piling up mud.
- **2–3**: renamed from `pingpong` to `rebound`; ~3× lower CPU.
- **1**: stereo ping pong delay for FX1 and FX2, synced to the track's FX timing and project tempo.
