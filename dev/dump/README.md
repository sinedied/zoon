# dev/dump (git-ignored)

Local copies of **your own** OP-Z firmware and TE's apps, for reference only. Everything in this folder except this README is ignored by git: it is teenage engineering's code and must never be committed or shared ([../docs/firmware.md](../docs/firmware.md)).

| Folder | Written by |
|---|---|
| `<version>/zfw/` | `npm run opz -- firmware decrypt`: your decrypted `.zfw` |
| `<version>/device/<UTC time>/` | `npm run opz -- firmware read`: the OS read off your unit in update mode |
| `console/<UTC time>/` | `npm run opz -- firmware list\|stats\|ping`: the unit's file listing and statistics |
| `unknown/` | the same for a version zoon doesn't know |
| `android-1.3.3/` | by hand: TE's Android app's native library and the harness that runs TE's audio chain on an emulator ([../docs/firmware.md](../docs/firmware.md#tes-android-app-host-side-reference)) |
| anything else | your own reverse-engineering work (Ghidra projects, scripts, logs) |
