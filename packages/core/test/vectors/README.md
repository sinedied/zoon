# Recorded test vectors

These JSON files are third-party recordings, copied unchanged and covered by their MIT license ([THIRD_PARTY_NOTICES.md](../../../../docs/THIRD_PARTY_NOTICES.md)). They were recorded against a fake OP-Z whose protocol behaviour is proven on hardware.

zoon uses them as conformance fixtures:

- `session-pull`, `install*`, `assign`, `remove`, `restore*`, `presets-*`: every recorded frame decodes; the device side is replayed against zoon's own `FileSession`, which must send the same requests and file parts (compared after inflating: zoon compresses with fflate, so compressed bytes differ) and end with the same files.
- `watch`: the recorded `$07` play state decodes to the project and pattern the recorder's fake reported.
- `project`: the OS default global block and pattern hash the same as zoon's defaults.
- `userpresets`: the files the recorder's checks refused are refused here, the others parse.
