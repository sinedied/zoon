# zoon developer docs

What zoon developers (humans and agents) must know about the teenage engineering OP-Z to build the backup/restore
app, engines and, later, the curated custom firmware (CFW). Everything describes **firmware 1.2.45**, the only
version researched. Initial references include the evidence-labelled research of
[op-free](https://github.com/mutlisensor/op-free) (MIT), the firmware dump, and zoon's own code and hardware checks;
follow its paths (e.g. `research/samples.md`) for deep dives into that research.
[host.md](host.md) is zoon's own reading of the OS's audio chain and of TE's engines (pan and level are the engine's).

## Index

| Doc | Read it before you… |
|---|---|
| [device.md](device.md) | touch anything: processors, storage, boot modes, hidden text commands, the live log over USB (`opz log`), signal flow, recovery ladder |
| [protocol.md](protocol.md) | send a byte over MIDI: SysEx framing, the file service (read, write, sync jobs, `patch.json`), StateSync |
| [serial.md](serial.md) | think about SysEx `$66` (TE's internal command channel: DFU, codec registers) or a CPU profile from the device |
| [content.md](content.md) | read or write device data: plugs, slots, presets, samples, the content-mode disk, the project file format |
| [engines.md](engines.md) | write or install an engine: ABI, memory slots, loader, CPU budget, toolchain, build pipeline |
| [cpu.md](cpu.md) | size an engine's CPU: the audio path's budget and what TE's and zoon's engines cost (tape, effects, instruments) |
| [host.md](host.md) | write an engine's DSP or model the OP-Z: what the OS does with the 18 parameters (envelope, LFO, filter, mixer, FX, tape, master) and the engine contract |
| [extra-params.md](../../.agents/skills/opz-engine/references/extra-params.md) (opz-engine skill) | want more than P1 and P2: every route to an extra parameter on stock firmware, per engine kind, and its evidence |
| [firmware.md](firmware.md) | open a `.zfw`, the update-mode console or a CFW idea; how to dump **your own** firmware (`opz firmware`) |
| [cfw-fixes.md](cfw-fixes.md) | hit an OS bug a custom firmware should fix (the list grows as they turn up): its cause, a fix idea, the stock workaround |
| [open-questions.md](open-questions.md) | build a feature that depends on an unknown; the hardware checklist for zoon's experimental features |

Terms (the OP-Z's own): **track** 1–16 (zero-based 0–15 in every file and message), **slot** = one of the 10 black
keys per track, holding one plug, **plug** = an engine, a sample or a drum kit (id, engine, samples, presets),
**engine** = loadable DSP code, **memory slot** = the fixed RAM window an engine is linked for, **project** 1–10,
**pattern** 1–16 per project.

## Evidence labels

Every non-obvious claim carries one. Never upgrade a label without new evidence.

| Label | Meaning |
|---|---|
| **[proven]** | Observed on a real OP-Z (hardware-tested) or measured by a test |
| **[code]** | Read from firmware analysis (device `opz.ldr`/`bootloader.ldr`, or TE's desktop or Android app, which share the source); addresses are 1.2.45 device addresses unless marked *app* |
| **[notes]** | From the [opz-firmware-notes](https://github.com/ioma8/opz-firmware-notes) project (some device-proven by them, not by us) |
| **[manual]** | TE's OP-Z user guide for 1.2.45, page given as *p.N* |
| **[inferred]** | A reasoned conclusion, not tested |
| **[idea]** | A proposal, not a fact |

These docs contain no TE code, decompiled listings, keys or firmware. Addresses (`FUN_8012bb00`, `0x80127a24`) let
you check a claim in your own disassembler against your own firmware copy.

## Golden safety rules

Engines run with no memory protection and some device paths have no undo. zoon code must enforce these; they
also bind anyone testing by hand.

### Never

1. **Never send unknown SysEx or update-mode console commands.** The update-mode console is a root shell: type
   `0x15` formats the NAND on its header alone; others write SPI flash, files, or run code. Only the whitelisted
   frames in `packages/core` and `packages/cli` may reach a device ([firmware.md](firmware.md#update-mode-console)).
2. **Never send `debug-crash`**, nor `restart-into-bootloader` from a script ([device.md](device.md#hidden-sysex-text-commands)).
3. **Never write into the factory sample-pack folders** of the content-mode disk (`samplepacks/<track>-<name>/…`):
   files written there cannot be removed from the computer again.
4. **Never set a plug's `samples` to a pack that is not installed** (breaks content mode) [notes].
5. **Never remove or overwrite the user's own samples** (flag `2` plugs, or any pack zoon did not write), **and
   never unassign one unasked**: removing a plug deletes its sample file, and **content mode deletes user samples
   that sit in no slot** ([content.md](content.md#samples)). The user may replace a sample in its last slot only
   after a warning that says so (the slot picker), and the write releases only that sample (`releasedSamples`).
   zoon itself never enters content mode with a user sample in no slot.
6. **Never overwrite or reuse a TE engine path or memory slot; never put two engines in one memory slot**
   ([engines.md](engines.md#memory-slots)). Never name an engine `fmedit` (TE plug 66 points to it). Never write to an
   OP-Z with an engine zoon doesn't know (op-free's or another tool's, `unknownEngines`): its real size can't be read
   back, so it may overlap a zoon engine's memory. Backups only, until the unit is factory reset.
7. **Never assign an untested engine in the project the unit starts with.** Test in a spare, disposable project.
8. **Never talk to the OP-Z while TE's OP-Z app is connected.** Two clients fight over the session and break both.
9. **Never put anything but zoon plugs' `plugs[]` entries in the boot file `settings/plugs_patch.json`** (imported
   at every start: a file that crashes the import crashes every start). Never write `settings/plugPresets.dat`, and
   write `config/userPresets.dat` only through the strict bake flow ([content.md](content.md#presets)).
10. **Never write a project file the OS could not have written itself**, never one built on a never-used pattern
    (Q-50), never the project open on the device, never a name other than `project01.opz` … `project10.opz`
    ([content.md](content.md#project-files)).
11. **Never use a two-folder-deep upload path** (`samplepacks/user/x.aif`): the device drops it silently and still
    reports success ([protocol.md](protocol.md#write-rules)).
12. **Never commit or share TE material**: firmware (`*.zfw`, `*.ldr`), keys, TE engines, dumps, decompiled code.
    `.gitignore` keeps them out: `dev/firmware-dump/`, `*.zfw`, `*.ldr`, `*.key`, `keys/` ([firmware.md](firmware.md)).

### Always

1. **Read before writing** (at least `settings/plugs.json` + `settings/slotConfiguration.json`, plan from what was
   just read and refuse if the device changed since), **show what will change, verify by reading back** (never by
   what was sent), **roll back on mismatch**. The app makes no automatic backup before a change: the owner backs up
   with one tap (the last 10 are kept), the first run asks for a full content-mode copy, and a restore puts back
   every project picked without comparing first.
2. Run the engine checks (simulator goldens, `verify`, `crashcheck`, `cycles`) before an engine leaves the computer.
3. Offer a dry run for every write; change one thing per test and log it.
4. **Keep every installed engine binary on the host**: installed engines and samples cannot be read back.
5. Remember: an installed engine stays registered for good (removing its plug does not free its memory slot), and
   replacing a loaded engine needs an OP-Z restart.

### If something goes wrong

Full ladder: [device.md § Recovery](device.md#recovery-ladder).

| Symptom | First step |
|---|---|
| Track silent after install | Pick another sound in that slot (track + black key), then restore the slot map |
| OP-Z restarts by itself | A CPU exception: TE's handler logs it and reboots. Log: `systeminfo/crash01.log` on the update-mode disk; `opz log --symbolize` names the engine function |
| Crash when a track plays | Power-cycle; remove the plug or restore the slot map **before playing** |
| Crash a few seconds after every start | Restore right after power-on; else content mode (hold TRACK) to back up and replace the start-up project (it **cannot** reach `settings/` or `engines/`) |
| Crash at every start, content mode too | Update mode (hold SCREEN), copy `systeminfo/`, reinstall TE's official `.zfw` (replaces a bad boot file and TE's engines) |
| Freeze, no restart | A hang (no watchdog in normal mode): power-cycle, then as for a crash. Reproduce with `opz log --debug --verbose --out FILE` running: the last lines before the hang |
| Content mode will not mount | Check every plug's `samples` field (Never rule 4) |
| Crash right after writing the boot file | Power-cycle; if it boots, write `{"plugs":[]}` to `settings/plugs_patch.json` at once; else the official firmware |

Report crashes with the engine, track, action and crash log.
