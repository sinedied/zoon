# The device

Hardware, storage, boot modes, hidden commands, the live log and recovery. Labels: [README](README.md#evidence-labels).

## Processors

| Chip | Firmware (1.2.45 package) | Job | Relevance |
|---|---|---|---|
| ADI **Blackfin+ BF70x** @ **400 MHz**, single core, **no FPU** | `bootloader.ldr`, `opz.ldr` (the OS, codename *snake*) | Sequencer, synthesis, effects, USB, files | Everything: engines run here in fixed point (Q31) [code]. CPU budget: [cpu.md](cpu.md) |
| Nordic **nRF52832** | `nrf52832_opz.bin` (+ signed `.dat`) | Bluetooth LE MIDI, app link | Second transport for the same SysEx protocol ([protocol.md](protocol.md#over-bluetooth-ble-midi)) |
| Cypress **PSoC 5LP** (Cortex-M0) | `SnakeKeyboardModule_*.cyacd` | Power, USB-PD, charger, key matrix, LEDs | The power knob is a PSoC request the OS must answer. In a hang the OS never answers [code], yet the knob has switched the OP-Z off after every freeze so far [proven 2026-12-07] |

OS: uC/OS-III tasks (`main_task`, `sequencer_task`, `filemanager_task`, …), SMX USB stack, hot code in L1. TE's desktop and Android apps are built from the same C++ source, with symbols: the reference for host behaviour where the device code has no names ([firmware.md](firmware.md#tes-android-app-host-side-reference)) [code].

## Tracks

| # (0-based) | Track | Kind | Voices | Trackmask bit |
|---|---|---|---|---|
| 0–3 | kick, snare, perc, sample | drum (samples) | 2 each | `0x1` `0x2` `0x4` `0x8` |
| 4–7 | bass, lead, arp, chord | synth | 2, 3, 2, 4 (6 with `generous_chords`) | `0x10` … `0x80` |
| 8, 9 | FX1, FX2 | effect (send/return) | — | `0x100`, `0x200` |
| 10 | tape | effect (records the marked tracks) | — | `0x400` |
| 11 | master | effect **in place** on the mix | — | `0x800` |
| 12–15 | perform, module (external input), lights, motion | control, no slots | — | — |

Voice counts are fixed per track (19 per layer, a second layer for live-played notes: [host.md § Voices](host.md#voices-and-note-styles)) [code]. Tracks 0–11 have the 10 slots. What the OS does per block: [host.md § The chain in one block](host.md#the-chain-in-one-block).

## LEDs

The OS sets an LED with one colour byte, `palette << 4 | level` (`0x8003d56e`), from a palette of 16 RGBW entries: `0x81015fec` at full level, `0x81016014` below a quarter, blended between (`0x8003d48a`) [code]. The channel order is R, G, B, W [inferred: the envelope page lights green, the LFO page purple, the play modes as a unit shows them]. Entries in use: 1 green (0, 255, 0), 2 blue (0, 0, 255), 3 lime (58, 240, 0), 4 white (the W channel alone, `0x4f`), 5 (140, 245, 0), 6 (0, 217, 255), 7 purple (127, 0, 255). The four encoders are LEDs `0x28`–`0x2b`, green to red [code].

- **Pages:** `0x811130cc` gives sound 4, envelope 1, lfo 7, mix 5 [code; app `DefaultContext::updateParameterLeds`, which also pulses the red encoder with the LFO on the lfo page].
- **Sample mode:** the shift page's encoders glow palette 3. Turning the play mode (red dial) shows it for 500 ms: the red encoder gate green, trigger blue, loop lime, and step key 1–3 white (LED overlay 13, `0x8003cc58`, colours `0x81015ec0`) [code, proven on a unit 2026-12-10]. Direction (yellow dial) shows the same way: forward green, reversed blue [code].

## Storage

NAND (yaffs2, 2,048-byte chunks, 64 per block, 512 MB) [proven, H-U1 stats] plus SPI flash. File-service and content-mode paths are relative to `/yaffs2/user/`.

| Path | Contents |
|---|---|
| SPI `0x00000` / `0x0D000` / `0x10000` | first-stage loader (41 KB) / 2-byte boot record / main bootloader (A/B) [code] |
| `/yaffs2/os.ldr`, `/yaffs2/os.crc32` | the OS image (unencrypted, 828,136 B in 1.2.45) and its CRC-32 in decimal [proven] |
| `/yaffs2/contentmode.plz` | flag file: boot into content mode (written by `restart-into-content`) [code `0x8002d244`] |
| `/yaffs2/opz.dev` | flag file (TE's development units): at boot, debug flag, verbose log and the USB log port on [code `0x8002d1ea`]. Outside `user/`: zoon can't write it and doesn't need to (`enable-debug` does the same until a restart) |
| `/yaffs2/tmp/` | logs `system.log`, `upgrade.log`, `import.log`, `battery.log` [proven listing], `crash01…05.log` [code]. The update-mode disk's `systeminfo/` shows them, byte for byte [proven 2026-12-11] |
| `/yaffs2/upgrade/…`, `/yaffs2/firmware_auto.zip` | update staging, a ZIP the updater honours at boot [notes] |
| `/yaffs2/system/content/` | factory copies (engines, settings, presets, packs) used to seed `user/`: a factory reset copies them back, so unofficial engines another tool wrote there survive it ([firmware.md § engine cleanup](firmware.md#the-engine-check-and-cleanup)) |
| `user/engines/` | engine binaries, factory and user alike |
| `user/settings/` | `plugs.json`, `slotConfiguration.json`, `plugDefinitions.dat`, `plugPresets.dat` (factory presets), `patch.json` (last import, kept), `plugs_patch.json` (boot file, deleted at boot) |
| `user/samplepacks/` | TE factory packs flat (`<Name>.aif`), `user/` = the user's samples |
| `user/projects/` | `project01.opz` … `project10.opz` |
| `user/config/` | `general.json`, `midi.json`, `dmx.json`, `userPresets.dat` (once a preset was stored by hand) |
| `user/inbox/` | file-service staging. Finalise copies a file out, then makes two yaffs calls that are not unlink, so the staged copies stay: 37 files, 7.4 MB on a unit synced for a month (every engine installed, the projects, sample packs uploaded weeks before) [proven 2026-12-11] |
| `user/bounces/` | recordings |

`general.json` keys (some hidden from TE's UI): `backlit_keys`, `disable_start_sound`, `disable_microphone_mode`, `disable_track_preview`, `disable_param_page_reset`, `latch_notes_with_shift`, `temp_param_add_fx_a`, `disable_headphone_db_reduction`, `generous_chords`, `legacy_input_select` [code, manual p.73].

## Boot modes

| Enter | Mode | Exposes | Notes |
|---|---|---|---|
| Plain power-on | **Synth (normal)** | USB/BLE MIDI, SysEx file service, StateSync, USB audio. USB `2367:000c`, audio and MIDI only (3 configurations differing in current: 500, 100, 2 mA) [proven]. In debug mode a serial port too: the [live log](#live-log-over-usb-debug-mode) | All zoon MIDI work. "Manual save mode": hold PROJECT at power-on [manual p.32] |
| Hold **TRACK** at power-on, or `restart-into-content` | **Content** ("OP-Z Disk") | USB mass storage of a fresh FAT RAM disk: `projects/`, `config/`, `bounces/`, `samplepacks/` slot view, `rejected/` | Eject or press PLAY → import → restart. **No `settings/`, no `engines/`.** Deletes unassigned user samples. All track LEDs green ([content.md](content.md#content-mode-disk)) |
| Hold **SCREEN** at power-on, or `restart-into-bootloader` | **Update** ("OP-Z Boot", "OP-Z" on the researched unit, 2026-11-12) | Disk for the `.zfw` and `systeminfo/` (crash logs, `system.log`, versions). CDC serial **root console**, USB `2367:000c` like the OS [proven] | Bootloader only, always reachable. Kick LED blinks white [manual p.63]. Factory reset: SCREEN + STOP for 1 s, removes all user content ([firmware.md](firmware.md)) |

Boot order [code, `main_task` `0x8002ce54`]: bootloader (SCREEN? → update mode) → OS boot init (`plugs.json`, slot map, boot-file import, every engine's `initModule`) → TRACK held or `contentmode.plz`? → content mode → else audio starts (FX `renderFX` every block) → normal mode. So a crash in the boot-file import or an `initModule` also blocks content mode.

## Hidden SysEx text commands

`F0 00 20 76 01 62 <check> <ascii> F7`, handled in `Midi.cpp` (`0x80040924`). The check byte counts the bytes after `62` (itself, the text and `F7`): `~(text length + 2) & 0x7F`, so `restart-into-content` (20 bytes) → `0x69` [code `0x800409ec`, proven 2026-11-29]. A wrong check byte is dropped, with `NOPE! a != b` in the verbose log only. Texts over 30 bytes are cut. `packages/core` builds only the whitelisted commands below and refuses every other string.

| Command | Effect [code unless noted] | zoon use |
|---|---|---|
| `restart-into-content` | Sets the `contentmode.plz` flag, restarts into content mode | **Allowed after the hardware check** ([checklist](checklist.md)), and only after every user sample is in a slot |
| `restart-into-synth` | Restart into normal mode | Allowed after a check |
| `enable-verbose-log` / `disable-verbose-log` | Verbose log (`B[0x815c8724]`, RAM): engine load errors, the overload killer's `cpu overload: kill notes`, `NOPE!` [proven: `midi: enable verbose log`] | Allowed (dev): `opz verbose-log on\|off`, `opz log --verbose` |
| `enable-debug` / `disable-debug` | Debug flag (`B[0x81113a60]`, RAM, cleared at restart). The USB handler (`0x8002771c`, main loop) then restarts the USB driver as device type 2, a composite with a serial port: the [live log](#live-log-over-usb-debug-mode). `disable-debug` brings back type 1 [proven]. It also opens a hidden debug screen (`ScoreContext.cpp`: a signal generator, BLE test commands, PSoC debug flags) through specific keys only | Allowed (dev): `opz log --debug`, `--debug-off`. Open MIDI and audio connections drop once |
| `enable-uart-log` / `disable-uart-log` | Moves the live log from USB to the PSoC's UART (`[0x81003e7c]` = `0x0801fb94`) and back | **Never**: the log leaves USB |
| `enable-controller-mode`, `enable-battery-log` (+ `disable-…`) | Controller-mode flag, battery logging to the PSoC | Not needed, don't send |
| `restart-into-bootloader` | Restart into update mode (root console exposed) | **Never from a script** |
| `debug-save` | Sets the save-current-project flag (`0x80040d1a` → byte `0x8101831b`) [inferred] | **Never** |
| `debug-crash` | Fault injection ("User instigated debug crash!") | **Never** |

## Live log over USB (debug mode)

The OS's logger (`0x8012ef80`) writes every line to the `system.log` ring and sends it to its log sink (`[0x81003e7c]`), the USB serial handler `main_task` sets up [code]. The USB device has that serial port in debug mode only (`enable-debug`, or `/yaffs2/opz.dev` at boot): the device type selects the USB functions (`0x80030414`: type 1 audio and MIDI, 2 the same plus serial, 3 the content-mode disk) [proven 2026-11-29]. **`opz log --debug`** turns it on and prints the lines live. The frame format is in `packages/cli/src/oslog/line.ts`.

- Reading sends nothing to the port: the OS ignores its input (`0x800298fc`). When the port is opened, the lines queued since the last read come first (the whole boot after a power-on) [proven].
- What it shows: boot and USB events, engine load errors (`dlm: …`), `Track %d has invalid plug`, `max notes reached`, the overload killer (verbose), file-sync and MIDI events. **Playing notes and changing plugs logged nothing** in a 40-second session [proven]. No CPU load, memory or per-engine timing: an engine's own diagnostics stay beeps ([dev/sdk/README.md § Diagnostic builds](../sdk/README.md#diagnostic-builds)).
- A crash dump (`exception caught`, `exc reason`, fault address, `RETX`, callstack) goes into the crash record: the exception handler copies the port's outgoing ring there and restarts [code `0x8002c472`], so it most likely never reaches the port [inferred]. `opz log --symbolize crash01.log` names the engine, function and instruction of `RETX` from the engine's build. A hang's last lines should reach the port [inferred].

## Recovery ladder

Go down only as far as needed. Report crashes with the engine, track, action and crash log.

| You see | It is |
|---|---|
| Restarts by itself | CPU exception in an engine or the OS: TE's handler logs it, reboots via the watchdog, the bootloader saves `crash01.log` (5 kept) [code]. One hardware crash left no log at all (Q-24) [proven]. `opz log --symbolize crash01.log` maps `RETX` to the engine's code |
| Freezes (no sound, LEDs stuck) | A hang: an engine call that never returns, an assertion, an NMI. **No watchdog runs**: frozen until power-off (the knob has worked every time so far, [above](#processors)). A hang leaves no log [proven, 2026-11-01]: watch it live with `opz log --debug --verbose --out FILE` |
| One note stops | CPU overload killer (`cpu overload: kill notes` in `system.log`), not a crash |
| A track is silent after an install | Pick another sound in that slot (track + black key), then restore the slot map |
| Content mode will not mount | A plug's `samples` names a pack that isn't installed: check every plug's `samples` field ([golden rule](README.md#never) Never 4) |
| zoon refuses an OP-Z with engines it doesn't know, even after a factory reset | They sit in `system/content/`, which the reset copies back: the recovery page's engines tab (local builds only for now) or `opz firmware check` finds them and its cleanup removes them ([firmware.md § engine cleanup](firmware.md#the-engine-check-and-cleanup)) |

| Crash in | Normal mode reachable | Content mode | Update mode |
|---|---|---|---|
| instrument `render`/`onNoteOn` (only when its track plays) | yes, if nothing plays that track | yes | yes |
| effect `renderFX` (every block) or `init` at project load | briefly or not at all | yes | yes |
| boot-file import or an engine's `initModule` | no | **no** | yes |

1. **Crash when a track plays.** Power-cycle, don't play. Over MIDI: `remove` the plug (or move the track to another slot by hand: track + black key) and restore the slot map. If a boot file was just written and the unit boots, write `{"plugs":[]}` to `settings/plugs_patch.json` at once.
2. **Crash seconds after every start** (an FX, or a plug the start-up project selects). Try step 1 right after power-on. Else content mode: back up `projects/` and `config/` first, replace the start-up project with an older backup or an empty one (the per-pattern plug choice lives in the project [inferred]), eject, then step 1. Content mode **cannot** reach `settings/` or `engines/`.
3. **Crash at every start, content mode included.** (a) Update mode: hold SCREEN. In a crash loop **keep holding it across restarts** (after a crash the bootloader saves the log and restarts once without reading the keys) [code, control flow partly unclear]. Copy `systeminfo/`, change nothing. (b) Reinstall TE's `.zfw` (copy to "OP-Z Boot", eject, don't power off). It replaces TE's engines and a bad boot file ([firmware.md § `.zfw`](firmware.md#the-zfw-update-package)). (c) Last resort, factory reset (SCREEN + STOP in update mode): **all custom content removed**. Restore projects from the content-mode backup, reinstall engines.

Never during recovery: console commands other than zoon's (the full dump, the engine check and cleanup), `debug-crash`, scripted `restart-into-bootloader`, a firmware file that is not TE's.
