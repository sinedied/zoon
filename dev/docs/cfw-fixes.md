# CFW fixes

OS bugs found while building op-zoo that a custom firmware should fix, collected as they turn up. Each entry: what
users hit, the cause in OS 1.2.45, a fix idea, what works on stock firmware meanwhile. A fix becomes a mod only
through the [CFW approach](firmware.md#cfw-approach) (patches to the user's own `os.ldr`, recovery proven first).
Addresses are 1.2.45 device addresses. Labels: [README](README.md#evidence-labels).

| Id | Bug | Fix idea | Stock workaround |
|---|---|---|---|
| CF-1 | The track filter's skip flag follows the last plug switch on the track, not the plug playing | write it on every note-on | a `0x04` plug on a track of its own |
| CF-2 | The tape ducker is reset only at boot | clear it on a tape plug switch | every tape engine writes it every block |

## CF-1: the track filter's skip flag sticks after a pattern change

- **Symptom**: a plug with flag `0x04` (it filters itself: TE's `analoga`, op-zoo's `ph3`) gets the OS track filter on
  top of its own after some pattern changes, when another engine plays on its track in another pattern: a doubled
  resonance, clicks as the cutoff moves. It sticks until a restart or a lucky voice allocation. The other way, the
  other engine can play unfiltered. Heard with `ph3` [proven 2026-11-14, by ear]; reproduced in the simulator [num].
- **Cause** [code]: the mixer runs the filter when the track's byte `0x1190576c + track` is set (and a voice rendered).
  The byte is set to 1 at boot (`0x80117f2c`) and written only in the voice note-on, after `init`, when the voice
  changes plug (`0x8012d39c` skips both when the voice already holds the note's plug; `0x8012d42e`: 0 with flag
  `0x04`, else 1). The voice allocator prefers a voice already holding the plug, so after a pattern change back,
  its notes often skip the write. Details: [host.md](host.md#the-instrument-track-after-the-engine).
- **Fix** [idea]: write the byte on every note-on, from the note's plug (the equal-plug path skips `init` only), so it
  follows the last note played on the track. Check in the disassembly whether the equal-plug branch can land on the
  `getPlugFlags` call with the plug in a register (a same-length branch edit) or needs more. Alternatively, set it
  where the track's plug is selected (pattern change, sound slot). Either way one filter runs on the track's summed
  voices: tails of the other plug still sounding at a pattern change get the new setting.
- **Stock workaround**: keep a `0x04` plug on a track no other plug uses in any pattern of the project. To recover:
  pick another engine on that track, play a note, pick the plug again and play, or restart [inferred, Q-Z18].
- **Verify**: [open-questions.md](open-questions.md) Q-Z18 (two patterns, a `0x04` plug and a TE synth on one track,
  resonance high, switch patterns back and forth).

## CF-2: the tape ducker is reset only at boot

- **Symptom**: a tape effect that ducks the marked tracks, replaced by one that never writes the ducker, leaves those
  tracks ducked (quieter or silent dry and FX sends) until the OP-Z restarts [code; unheard, H-R2].
- **Cause** [code]: the ducker (`sequencerSetValue(1, v)`, `Synth+0x56a0`) is cleared only by the boot-time reset
  (`0x80117ce4`, from `0x8002de54`): not on a plug switch, a pattern change or stop. Details:
  [host.md](host.md#tape-track).
- **Fix** [idea]: clear it in the FX plug switch (`0x8012ced0`) when the tape track's plug changes, and on stop.
- **Stock workaround**: every tape engine writes the ducker every block (0 if it only adds), as TE's `tapetwo` does;
  a plug that never writes it (an effect not made for tape) keeps the last engine's duck until a restart.
- **Verify**: [open-questions.md](open-questions.md) Q-Z16 (checklist #6 items 4–6).
