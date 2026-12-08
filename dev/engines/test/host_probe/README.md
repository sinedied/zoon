# host_probe

A test instrument for the hardware A/B between an OP-Z and zoon's simulator: a sine with TE's level, pan and velocity gains, the same sine ignoring level and pan, a per-voice memory canary, and white noise. Not a musical engine: a test engine in `dev/engines/test` with the shared probe identity (plug id 62901, slot 58: [../README.md](../README.md)), never in the app's release catalog. Install it only on a spare project, for `opz ab` ([dev/docs/open-questions.md § Hardware A/B checklist](../../../docs/open-questions.md#hardware-ab-checklist-host-fidelity)). Another test engine replaces it, and installing it again needs the next version ([../README.md](../README.md)).

| P1 (latched at note-on) | Mode | Sound |
|---|---|---|
| 0–63 | sdk | a sine at the note × envelope × level × velocity × track gain × key tracking, balanced by pan (`opz_voice_gains`) |
| 64–127 | ignore | the same sine at a fixed −12 dBFS × envelope; level, pan, velocity and track gain not applied: if those knobs change the sound, the OS applies them (Q-Z2) |
| 128–191 | canary | 250 Hz on a voice's first canary note (it writes a pattern into `init`'s `mem`), 1 kHz on later notes that read it back (Q-Z4), 125 Hz if `mem` is NULL or, on the OP-Z, not one of the OS's 44 per-voice 8 KB buffers (then nothing is written) |
| 192–255 | noise | white noise with the sdk gains: the track filter's response |

P2 does nothing. Presets: slot 0 sdk, 1 ignore, 2 canary, 3 noise.
