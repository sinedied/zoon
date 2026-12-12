# zoon developer docs

What zoon developers (humans and agents) must know about the teenage engineering OP-Z to build the backup and restore app, engines and, later, a custom firmware (CFW). Everything describes **firmware 1.2.45**, the only version researched. It comes from the firmware dump, zoon's own code and hardware checks, and initial third-party research ([THIRD_PARTY_NOTICES.md](../../docs/THIRD_PARTY_NOTICES.md)).

## Index

| Doc | Read it before you… |
|---|---|
| [device.md](device.md) | touch anything: processors, tracks, storage, boot modes, hidden text commands, the live log over USB (`opz log`), the recovery ladder |
| [protocol.md](protocol.md) | send a byte over MIDI: SysEx framing, Bluetooth, the file service (read, write, sync jobs, `patch.json`), StateSync, TE's internal `$66` channel |
| [content.md](content.md) | read or write device data: plugs, slots, flags, presets, samples, the content-mode disk, the project file format |
| [engines.md](engines.md) | write or install an engine: the ABI (file format and loader, entry points, callbacks, rules), memory slots |
| [cpu.md](cpu.md) | size an engine's CPU: every budget, how costs are measured, what TE's engines cost (tape, effects, master, instruments) |
| [host.md](host.md) | write an engine's DSP or model the OP-Z: zoon's reading of what the OS does with the 18 parameters (envelope, LFO, filter, mixer, FX, tape, master) and the engine contract |
| [extra-params.md](../../.agents/skills/opz-engine/references/extra-params.md) (opz-engine skill) | want more than P1 and P2: every route to an extra parameter on stock firmware, per engine kind, and its evidence |
| [firmware.md](firmware.md) | open a `.zfw`, the update-mode console or a CFW idea, or dump **your own** firmware (`opz firmware`) |
| [known-bugs.md](known-bugs.md) | hit odd OS behaviour: the bugs found so far, their cause and the stock workaround |
| [open-questions.md](open-questions.md) | build on an unknown: what isn't known yet, the evidence so far, the longer hardware procedures |
| [checklist.md](checklist.md) | test on a real OP-Z: what is still to check, one line each |

Terms (the OP-Z's own): **track** 1–16 (zero-based 0–15 in every file and message), **slot** = one of the 10 black keys per track, holding one plug, **plug** = an engine, a sample or a drum kit (id, engine, samples, presets), **engine** = loadable DSP code, **memory slot** = the fixed RAM window an engine is linked for, **project** 1–10, **pattern** 1–16 per project.

## Evidence labels

Every non-obvious claim carries one. Never upgrade a label without new evidence: when a hardware check passes, update the doc the fact belongs to, label it [proven] with the date and tick it in [checklist.md](checklist.md).

| Label | Meaning |
|---|---|
| **[proven]** | Observed on a real OP-Z (hardware-tested, usually with the date) or measured by a test |
| **[code]** | Read from firmware analysis (device `opz.ldr`/`bootloader.ldr`). Addresses are 1.2.45 device addresses |
| **[code app]** | Read from TE's desktop or Android app, built from the same source with symbols ([firmware.md](firmware.md#tes-android-app-host-side-reference)), usually with the function name |
| **[notes]** | From the third-party research credited in [THIRD_PARTY_NOTICES.md](../../docs/THIRD_PARTY_NOTICES.md#opz-firmware-notes), some of it proven on hardware by its authors, not by zoon |
| **[manual]** | TE's OP-Z user guide for 1.2.45, page given as *p.N* |
| **[num]** | From zoon's simulator or a numerical model (a measurement in the simulator, an estimate) |
| **[inferred]** | A reasoned conclusion, not tested |
| **[idea]** | A proposal, not a fact |

These docs contain no TE code, decompiled listings, keys or firmware. Addresses (`FUN_8012bb00`, `0x80127a24`) let you check a claim in your own disassembler against your own firmware copy.

## Golden safety rules

Engines run with no memory protection and some device paths have no undo. zoon code must enforce these. They also bind anyone testing by hand.

### Never

1. **Never send unknown SysEx or update-mode console commands** ([AGENTS.md hard rules](../../AGENTS.md#hard-rules)). The update-mode console is a root shell: type `0x15` formats the NAND on its header alone, others write SPI flash, files, or run code ([firmware.md](firmware.md#update-mode-console)). The only file writes zoon sends are `0x37` (rename) and `0x29` (delete), built from the engine cleanup's plan or the rename test, for a few fixed path shapes ([firmware.md § engine cleanup](firmware.md#the-engine-check-and-cleanup)).
2. **Never send `debug-crash`**, nor `restart-into-bootloader` from a script ([device.md](device.md#hidden-sysex-text-commands)).
3. **Never write into the factory sample-pack folders** of the content-mode disk (`samplepacks/<track>-<name>/…`): files written there cannot be removed from the computer again.
4. **Never set a plug's `samples` to a pack that is not installed** (breaks content mode) [notes].
5. **Never remove or overwrite the user's own samples** (flag `2` plugs, or any pack zoon did not write), **and never unassign one unasked**: removing a plug deletes its sample file, and **content mode deletes user samples that sit in no slot** ([content.md](content.md#samples)). The user may replace a sample in its last slot only after a warning that says so (the slot picker), and the write releases only that sample (`releasedSamples`). zoon itself never enters content mode with a user sample in no slot.
6. **Never overwrite or reuse a TE engine path or memory slot. Never put two engines in one memory slot** ([engines.md](engines.md#memory-slots)). Never name an engine `fmedit` (TE plug 66 points to it) or after one of TE's unreleased engines (`bode`, `dxfm`, `fmedit2`, `lead`, `swirl`: [memory-slots.md](../sdk/memory-slots.md#tes-unreleased-engines)). Never write to an OP-Z with an engine zoon doesn't know (another tool's, `unknownEngines`): its real size can't be read back, so it may overlap a zoon engine's memory. TE's unreleased engines registered in their own slots are TE's, not unknown. Backups only, until the unit is factory reset, or cleaned by the recovery page's engine cleanup when the engines sit in `system/content/` (a factory reset copies those back).
7. **Never assign an untested engine in the project the unit starts with.** Test in a spare, disposable project.
8. **Never talk to the OP-Z while TE's OP-Z app is connected.** Two clients fight over the session and break both.
9. **Never put anything but zoon plugs' `plugs[]` entries in the boot file `settings/plugs_patch.json`** (imported at every start: a file that crashes the import crashes every start). Never write `settings/plugPresets.dat`, and write `config/userPresets.dat` only through the strict bake flow ([content.md](content.md#presets)).
10. **Never write a project file the OS could not have written itself**, never one built on a never-used pattern (Q-50), never a name other than `project01.opz` … `project10.opz` ([content.md](content.md#project-files)).
11. **Never use a two-folder-deep upload path** (`samplepacks/user/x.aif`): the device drops it silently and still reports success ([protocol.md](protocol.md#write-rules)).
12. **Never commit or share TE material** ([AGENTS.md hard rules](../../AGENTS.md#hard-rules)): `.gitignore` keeps firmware, keys and `dev/dump/` out ([firmware.md](firmware.md)).
13. **Never write a TE plug**, except to put back TE's downloadable packs a factory reset removes (`TE_DOWNLOADS` in `packages/core`: rdmt, plugs 150–153) when a restore needs them: from the owner's own download of TE's files, each checked against TE's size and SHA-256, the `.aif` in the same sync job before the `patch.json` that names it ([content.md § Samples](content.md#samples)). zoon never holds, hosts or relays TE's files.

### Always

1. **Read before writing** (at least `settings/plugs.json` + `settings/slotConfiguration.json`, plan from what was just read and refuse if the device changed since), **show what will change, verify by reading back** (never by what was sent), **roll back on mismatch**. The app makes no automatic backup before a change: the owner backs up with one tap (the last 10 are kept), the first run asks for a full content-mode copy, and a restore puts back every project picked without comparing first. A restored project is the one exception: the backup is its copy, so it is not read first and not rolled back, and it is checked with the [skip probe](protocol.md#write-rules) (the same push again, skipped when the OP-Z's file has its CRC), then read back only when the probe is not skipped.
2. Run the engine checks (simulator goldens, `verify`, `crashcheck`, `cycles`) before an engine leaves the computer.
3. Offer a dry run for every write. Change one thing per test and log it.
4. **Keep every installed engine binary on the host**: installed engines and samples cannot be read back.
5. Remember: an installed engine stays registered for good, and replacing a loaded engine needs an OP-Z restart ([known bugs](known-bugs.md) KB-4, KB-5).

### If something goes wrong

Follow the [recovery ladder](device.md#recovery-ladder): symptoms, then the least invasive fix first.
