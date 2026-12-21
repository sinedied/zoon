# supasaw changelog

- **9**: no sound change: hardened against a rare freeze on the OP-Z, a sync after the loops that write its saws (`opz crashcheck --trace`). Restart the OP-Z after the update.
- **8**: no 12 dB jump at the start of a driven note that follows another on the same voice. Built with the BF707's speculative-load guards (the same sound). A pitch glide that would wrap past 0 or the top keeps the block's pitch.
- **7**: 3 dB louder, at TE's synths' loudness at level 128 (the presets' levels 3 dB lower: they sound as before).
- **6**: P1 and P2 bipolar, with a centre cue at each knob's switch.
- **5**: renamed from supersaw, released: a drive on P1's upper half, P2's mix and pan's width at one loudness, 16 presets.
- **1–3**: as supersaw, a test engine: detune, a mix with an octave-down centre, pan as width.
