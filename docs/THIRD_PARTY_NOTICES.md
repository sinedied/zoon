# Third-party notices

zoon is licensed under the GNU General Public License v3.0 or later ([LICENSE](../LICENSE)). It includes code and data from the projects below, under their own licenses.

## op-free

<https://github.com/mutlisensor/op-free>, MIT License. zoon's first device, protocol and engine work started from op-free's research, code and recorded test vectors. Code and data derived from it, adapted since, are in:

- `packages/core`: `src/bytes.ts`, `src/session.ts`, `src/fake/opz.ts`, `src/fake/demo.ts`, `src/formats/project.ts`, `src/formats/settings.ts`, and the recorded transcripts and format vectors in `test/vectors/` (copied unchanged, reformatted)
- `dev/sim`: the simulator (`src/host.c`, `src/host.h`, `src/scenario.c`, `src/callbacks.c`, `src/opzsim.c`, `src/engine.c`, `Makefile`), the device cycle driver (`device/driver.c`, `device/checks.S`) and the test fixtures in `tests/fixtures/`
- `dev/sdk`: `include/opz_engine.h`, `include/opz_dsp.h`, the engine templates in `templates/` and the engines built from them
- `packages/cli`: the firmware package, update-console, cycle and crash-check tools, ported from op-free's Python tools
- `dev/docs`: parts of the device, protocol, content, engine and firmware notes

```text
MIT License

Copyright (c) 2026 Lourens Smit and the op-z-engines contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## opz-firmware-notes

<https://github.com/ioma8/opz-firmware-notes>, MIT License. Jakub Kolcar's notes from reverse-engineering the OP-Z firmware, which he first decrypted. zoon's developer docs (`dev/docs`) cite its findings as `[notes]` evidence: facts it reports that zoon hasn't proven on hardware itself.

```text
MIT License

Copyright (c) 2026 Jakub Kolcar

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## ro-mono-101

<https://github.com/lemus-dev/lemus> (`machines/sh101/docs`), GNU Affero General Public License v3.0. Its documentation of the Roland SH-101's filter circuit is the reference for `engines/shon`'s filter (`shon.c`, from version 9): the IR3109 stages' limits, the resonance loop's gain and its diode limiter, the output's make-up from the resonance pot and the cutoff's compression near the top. zoon uses the circuit values it documents, not its code or text.

## Open303

Robin Schmidt's Open303 (<https://www.rs-met.com>), MIT License. `engines/ph3` (`ph3.c` and its builds) derives from Open303's TB-303 voice, adapted to fixed-point processing for the OP-Z and substantially modified and extended.

```text
Copyright (c) 2009 Robin Schmidt

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
