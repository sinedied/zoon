# rnd_probe

A test instrument for one question, [Q-Z19](../../../docs/open-questions.md#host-fidelity-questions-zoon-hostmd): how
does the OP-Z round a result that lands exactly halfway, while it runs an engine? The Blackfin's rounding instructions
(a multiply into a half register, an accumulator's 16-bit extraction, `S2RND`) round such a tie to even, or up when
`ASTAT`'s `RND_MOD` bit is set. The GNU simulator behind `opz cycles` and `opz crashcheck` always rounds to even; the
OS could set the bit. Not a musical engine: a test engine in `dev/engines/test` with the shared probe identity (plug
id 62901, slot 58, version 7: [../README.md](../README.md)), never in the app's release catalog.

| | |
|---|---|
| Identity | `host_probe` for both engine and plug name, plug 62901, slot 58, version 7; shown as `host_probe` on the OP-Z |
| Tracks | bass, lead, arp, chord (`trackmask` 240) |
| A note | its first block reads `ASTAT` and multiplies 0.5 by one LSB (`0x4000 × 1`, exactly half an LSB of the result) with the default rounding; then beeps at 880 Hz, 120 ms each, 300 ms apart, while the key is held |
| P1, P2, pitch | nothing |

| Beeps | `RND_MOD` | The tie | Means |
|---|---|---|---|
| 1 | clear | to even (0) | the simulator rounds as the OP-Z: nothing to change |
| 2 | set | up (1) | the OS rounds ties up: the simulator and the goldens differ from the OP-Z at ties |
| 3 | clear | up | the bit doesn't say it: the multiply rounds up anyway |
| 4 | set | to even | the bit is set but ignored |

In the simulator and the lab it beeps once. Test: [open-questions.md](../../../docs/open-questions.md),
checklist #10.

**Hardware result [proven 2026-12-01]:** the user reported **1 beep** with v7 on lead and bass, including with other
engines and FX playing: `RND_MOD` clear and the tested tie rounded to even, matching the simulator in every tested
condition. Q-Z19 is settled for these contexts. This does not independently test other rounding instructions.

Build this folder to make it the dev app's current `host_probe` test build (labelled `test engine rnd_probe`).
Install the update and restart the OP-Z before testing; the source folder's name is not a separate plug identity.
