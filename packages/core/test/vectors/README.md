# Test vectors from op-free

These JSON files are copied unchanged from [op-free](https://github.com/mutlisensor/op-free) `core/test-vectors/`
(MIT License, Copyright (c) 2026 Lourens Smit and the op-z-engines contributors). They were recorded by op-free's
Python tools (`tools/record_vectors.py`) against its fake OP-Z, whose protocol behaviour is proven on hardware.

zoon uses them as conformance fixtures:

- `session-pull`, `install*`, `assign`, `remove`, `restore*`, `presets-*`: every recorded frame decodes; the device
  side is replayed against zoon's own `FileSession`, which must send the same requests and file parts (compared
  after inflating: zoon compresses with fflate, so compressed bytes differ) and end with the same files.
- `watch`: the recorded `$07` play state decodes to the project and pattern the recorder's fake reported.
- `project`: the OS default global block and pattern hash the same as zoon's defaults.
- `userpresets`: the files op-free's checks refused are refused here, the others parse.
