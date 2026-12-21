# Known bugs

OS 1.2.45 bugs that zoon's users or engines run into, with what works on stock firmware. Each entry: what you hit, the cause (details in the linked doc), the workaround, and a fix idea for a custom firmware some day ([CFW approach](firmware.md#cfw-approach)). Addresses are 1.2.45 device addresses. Labels: [README](README.md#evidence-labels).

| Id | Bug | Workaround |
|---|---|---|
| KB-1 (CF-1) | The track filter follows the last plug switch on the track, not the plug playing | a `0x04` plug on a track of its own |
| KB-2 (CF-2) | The tape ducker is reset only at boot | every tape engine writes it every block |
| KB-3 | A third STOP press zeroes every FX pool while effects render | effects survive a zeroed pool |
| KB-4 | A replaced engine runs its old code until a restart | restart the OP-Z after an engine update |
| KB-5 | Removing a plug never frees its engine's memory slot | one engine per slot, forever |
| KB-6 | A two-folder upload is dropped and reported done | uploads one folder deep, verify by reading back |
| KB-7 | A crash can leave no crash log | watch the live log while testing |
| KB-8 | TE's tape starts on the last tape plug's state after a switch | a tape engine keeps its state word at `0x18` at 0 |

## KB-1: the track filter sticks after a pattern change

- **Symptom**: a plug with flag `0x04` (it filters itself: TE's `analoga`, zoon's `ph3`) gets the OS track filter on top of its own after some pattern changes, when another engine plays on its track in another pattern: a doubled resonance, clicks as the cutoff moves. It sticks until a restart or a lucky voice allocation. The other way, the other engine can play unfiltered. Heard with `ph3` [proven 2026-11-14, by ear], reproduced in the simulator [num].
- **Cause** [code]: the track's filter byte `0x1190576c + track` is set to 1 at boot (`0x80117f2c`) and written only in the voice note-on when the voice changes plug (`0x8012d39c`, `0x8012d42e`). The voice allocator prefers a voice already holding the plug, so after a pattern change back its notes often skip the write. Details: [host.md](host.md#the-instrument-track-after-the-engine).
- **Workaround**: keep a `0x04` plug on a track no other plug uses in any pattern of the project. To recover: pick another engine on that track, play a note, pick the plug again and play, or restart [inferred, Q-Z18].
- **Fix** ([code, untested on hardware]): a simple branch redirect at `0x8012d39e` is unsafe because `R4` (track), `R5` (plugId) and `R7` (0) are uninitialized on the skip path. Instead, hook `0x8012d45c` (all non-legato note-ons, equal-plug reuse included) and `0x8012d50e` (legato reuse) to refresh the track's filter byte from the plug's flags (`getPlugFlags` `0x800fc198`, preserving GrantFX plug 145) before `Voice::noteOn`, which keeps ringing tails across pattern switches until the next note plays.
- **Verify**: Q-Z18 ([checklist](checklist.md)): two patterns, a `0x04` plug (`analoga` or `ph3`) and a TE synth on one track, resonance high, switch patterns back and forth.

## KB-2: the tape ducker is reset only at boot

- **Symptom**: a tape effect that ducks the marked tracks, replaced by one that never writes the ducker, leaves those tracks ducked (quieter or silent dry and FX sends) until the OP-Z restarts [code, not heard yet: Q-Z16].
- **Cause** [code]: the ducker (`sequencerSetValue(1, v)`, `Synth+0x56a0`) is cleared only by the boot-time reset (`0x80117ce4`, from `0x8002de54`): not on a plug switch, a pattern change or stop. Details: [host.md](host.md#tape-track).
- **Workaround**: every tape engine writes the ducker every block (0 if it only adds), as TE's `tapetwo` does. A plug that never writes it (an effect not made for tape) keeps the last engine's duck until a restart.
- **Fix idea** [idea]: clear it in the FX plug switch (`0x8012ced0`) when the tape track's plug changes, and on stop.
- **Verify**: Q-Z16 ([checklist](checklist.md)).

## KB-3: a third STOP press zeroes every FX pool

- **Symptom**: an effect that keeps pointers, positions or modes in its pool reads zeros on its next render, without `init`: `space` v10 stored to address 0 and rebooted the OP-Z after a double STOP press [proven 2026-11-24].
- **Cause** [code]: two presses after a stop, the OS fades the FX returns and `memset`s all four pools (4.27 MB from `0x8112B21C`) in the sequencer task, while effects go on rendering. Details: [host.md § The FX pools](host.md#the-fx-pools).
- **Workaround**: keep pointers and modes in the ≤ 200-byte state, or check a mark in the pool and touch nothing there while it is gone ([engines.md](engines.md#rules) rule 9). `opz crashcheck` zeroes the pool under every effect.

## KB-4: a replaced engine runs its old code until a restart

- **Symptom**: an engine update installs and verifies, but the OP-Z plays the old build: a test on it proves nothing (ph3's "v2" test ran v1). When the update changed the engine's kind (test engines do), the plug is played as the new kind on the old code: it hung a unit [proven 2026-12-18: `load_meter` v10, a master effect, then `slot_probe` v11, a synth, played on the lead track before the restart. After it, v11 played].
- **Cause** [proven]: every engine in `plugs.json` loads at boot, and a patch import loads only **new** paths ([engines.md](engines.md#file-format-and-loader), [protocol.md](protocol.md#settingspatchjson-import)).
- **Workaround**: restart the OP-Z after updating an engine, before playing it. `system.log`'s install CRCs and boots tell which build a session ran ([protocol.md § Write rules](protocol.md#write-rules)).

## KB-5: removing a plug never frees its engine's memory slot

- **Symptom**: an engine definition stays registered after its plug is removed, and every registered engine still loads at boot. A second engine linked into the same memory slot overwrites the first, whose pointers then jump into foreign code.
- **Cause** [code]: the `remove` op deletes the plug, not the engine file or definition ([protocol.md](protocol.md#syncjobjson)).
- **Workaround**: one installed engine per memory slot, forever on a unit ([golden rule](README.md#never) Never 6, [dev/sdk/memory-slots.md](../sdk/memory-slots.md)). Test engines share one probe identity for this reason.

## KB-6: a two-folder upload is dropped and reported done

- **Symptom**: a file pushed to `a/b/x` never lands, yet the push reports done (`$33` 127).
- **Cause** [code]: staging makes one folder with one `mkdir` (`FUN_80129454`), and progress reports done when the queue is empty whatever was written ([protocol.md § Write rules](protocol.md#write-rules)).
- **Workaround**: paths one folder deep only (`packages/core` refuses deeper ones), and verify every write by reading back or by the skip probe, never by `$33` 127.

## KB-7: a crash can leave no crash log

- **Symptom**: the OP-Z reboots, `system.log` stops, and no `crash0N.log` or exception line is written (once so far, Q-24) [proven]. A hang never leaves a log.
- **Workaround**: while testing an engine, keep `opz log --debug --verbose --out FILE` running: its last lines survive ([device.md § Live log](device.md#live-log-over-usb-debug-mode)).

## KB-8: TE's tape starts on the last tape plug's state

- **Symptom**: with a zoon tape effect on one pattern and TE's tape on another (or picked live), TE's tape can stick in a loop after the switch while the sequencer plays: the tracks marked for tape are replaced by a short loop that never ends (the ducker held at full) until the tape's plug changes again [proven in the emulator, 2026-12-21: `orbit` v7 after almost every switch with a white key in TE's tape's first step, `gater` v18 and `buffer` v18 after a note or an effect held about a minute]. A user reported freezes when changing tape effects while playing ([Q-tape-switch](open-questions.md#q-tape-switch-switching-tape-effects-while-playing)).
- **Cause** [code, emulator]: `tapetwo`'s `init` writes only part of its 200-byte state (bytes 0–7, `0x14`, `0x1d`–`0x20`, `0x24`–`0xa3`, `0xc0`–`0xc1`). Its place in the step, the word at `0x18`, keeps the last plug's value until its first step change, and a white key in that step adds it to the new loop's head: past half a step, the loop never reaches its end. The other bytes it leaves are harmless, each set to extreme values in the emulator. On a stock OP-Z the tape has one plug and the state is always its own. Details: [host.md](host.md#tape-track).
- **Workaround**: zoon's tape engines keep the state word at `0x18` at 0 (`buffer` v19, `gater` v19, `orbit` v8, the FX template's `te_tape_step`), and `opz crashcheck` fails a tape effect that writes it. Another tool's tape effect may not: don't switch between it and TE's tape while playing.
- **Fix idea** [idea]: clear the whole 200-byte state in the FX plug switch (`0x8012ced0`) before `init`.
- **Verify**: the [tape effect hardware check](../../.agents/skills/opz-engine/references/kinds.md#tape-effect-hardware-check), step 5.
