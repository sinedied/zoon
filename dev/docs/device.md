# The device

Hardware, storage, boot modes, hidden commands, signal flow and recovery. Labels: [README](README.md#evidence-labels).

## Processors

| Chip | Firmware (1.2.45 package) | Job | Relevance |
|---|---|---|---|
| ADI **Blackfin+ BF70x** @ **400 MHz**, single core, **no FPU** | `bootloader.ldr`, `opz.ldr` (the OS, codename *snake*) | Sequencer, synthesis, effects, USB, files | Everything: engines run here in fixed point (Q31) [code] |
| Nordic **nRF52832** | `nrf52832_opz.bin` (+ signed `.dat`) | Bluetooth LE MIDI, app link | Second transport for the same SysEx protocol ([protocol.md](protocol.md#over-bluetooth-ble-midi)) |
| Cypress **PSoC 5LP** (Cortex-M0) | `SnakeKeyboardModule_*.cyacd` | Power, USB-PD, charger, key matrix, LEDs | Power knob is a PSoC request the OS must answer (Q-33) |

OS: uC/OS-III tasks (`main_task`, `sequencer_task`, `filemanager_task`, …), SMX USB stack, hot code in L1. TE's
desktop app (`SnakePlugin`) is the same C++ source with symbols: the best reference for host behaviour [code]. So is
the Android app's `libSnakePlugin.so` (1.3.3, Unity; its BLE-MIDI layer is Java): TE's own file-service host (pacing,
retries, the state-CRC cache) and its Bluetooth packet size ([protocol.md](protocol.md)).
CPU: 64-frame blocks at 44.1 kHz = **580,499 cycles per block** for everything [code].

## Tracks

| # (0-based) | Track | Kind | Voices | Trackmask bit |
|---|---|---|---|---|
| 0–3 | kick, snare, perc, sample | drum (samples) | 2 each | `0x1` `0x2` `0x4` `0x8` |
| 4–7 | bass, lead, arp, chord | synth | 2, 3, 2, 4 (6 with `generous_chords`) | `0x10` … `0x80` |
| 8, 9 | FX1, FX2 | effect (send/return) | — | `0x100`, `0x200` |
| 10 | tape | effect (records the marked tracks) | — | `0x400` |
| 11 | master | effect **in place** on the mix | — | `0x800` |
| 12–15 | perform, module (external input), lights, motion | control, no slots | — | — |

Voice counts are fixed per track (19 per layer; a second layer for live-played notes) [code]. Tracks 0–11 have the
10 slots.

## Storage

NAND (yaffs2, 2,048-byte chunks, 64 per block, 512 MB) [proven, H-U1 stats] plus SPI flash. File-service and
content-mode paths are relative to `/yaffs2/user/`.

| Path | Contents |
|---|---|
| SPI `0x00000` / `0x0D000` / `0x10000` | first-stage loader (41 KB) / 2-byte boot record / main bootloader (A/B) [code] |
| `/yaffs2/os.ldr`, `/yaffs2/os.crc32` | the OS image (unencrypted; 828,136 B in 1.2.45) and its CRC-32 in decimal [proven] |
| `/yaffs2/contentmode.plz` | flag file: boot into content mode (written by `restart-into-content`) [code `0x8002d244`] |
| `/yaffs2/opz.dev` | flag file (TE's development units): at boot, debug flag, verbose log and the USB log port on [code `0x8002d1ea`]. Outside `user/`: zoon can't write it and doesn't need to (`enable-debug` does the same until a restart) |
| `/yaffs2/tmp/` | logs `system.log`, `upgrade.log`, `import.log`, `battery.log` [proven listing]; `crash01…05.log` [code] |
| `/yaffs2/upgrade/…`, `/yaffs2/firmware_auto.zip` | update staging; a ZIP the updater honours at boot [notes] |
| `/yaffs2/system/content/` | factory copies (13 engines, settings, presets, a pack) used to seed `user/` |
| `user/engines/` | engine binaries, factory and user alike |
| `user/settings/` | `plugs.json`, `slotConfiguration.json`, `plugDefinitions.dat`, `plugPresets.dat` (factory presets), `patch.json` (last import, kept), `plugs_patch.json` (boot file, deleted at boot) |
| `user/samplepacks/` | TE factory packs flat (`<Name>.aif`); `user/` = the user's samples |
| `user/projects/` | `project01.opz` … `project10.opz` |
| `user/config/` | `general.json`, `midi.json`, `dmx.json`, `userPresets.dat` (once a preset was stored by hand) |
| `user/inbox/` | file-service staging; copies may stay after a sync (Q-51) |
| `user/bounces/` | recordings |

`general.json` keys (some hidden from TE's UI): `backlit_keys`, `disable_start_sound`, `disable_microphone_mode`,
`disable_track_preview`, `disable_param_page_reset`, `latch_notes_with_shift`, `temp_param_add_fx_a`,
`disable_headphone_db_reduction`, `generous_chords`, `legacy_input_select` [code, manual p.73].

## Boot modes

| Enter | Mode | Exposes | Notes |
|---|---|---|---|
| Plain power-on | **Synth (normal)** | USB/BLE MIDI, SysEx file service, StateSync, USB audio. USB `2367:000c`, audio and MIDI only (3 configurations differing in current: 500, 100, 2 mA) [proven]; in debug mode a serial port too: the [live log](#live-log-over-usb-debug-mode) | All zoon MIDI work. "Manual save mode": hold PROJECT at power-on [manual p.32] |
| Hold **TRACK** at power-on, or `restart-into-content` | **Content** ("OP-Z Disk") | USB mass storage of a fresh FAT RAM disk: `projects/`, `config/`, `bounces/`, `samplepacks/` slot view, `rejected/` | Eject or press PLAY → import → restart. **No `settings/`, no `engines/`.** Deletes unassigned user samples. All track LEDs green ([content.md](content.md#content-mode-disk)) |
| Hold **SCREEN** at power-on, or `restart-into-bootloader` | **Update** ("OP-Z Boot"; named "OP-Z" on a 1.1.35 bootloader, 2026-11-12) | Disk for the `.zfw` and `systeminfo/` (crash logs, `system.log`, versions); CDC serial **root console**, USB `2367:000c` like the OS [proven] | Bootloader only, always reachable. Kick LED blinks white [manual p.63]. Factory reset: SCREEN + STOP for 1 s (removes all user content) ([firmware.md](firmware.md)) |

Boot order [code, `main_task` `0x8002ce54`]: bootloader (SCREEN? → update mode) → OS boot init (`plugs.json`, slot
map, boot-file import, every engine's `initModule`) → TRACK held or `contentmode.plz`? → content mode → else audio
starts (FX `renderFX` every block) → normal mode. So a crash in the boot-file import or an `initModule` also blocks
content mode.

## Hidden SysEx text commands

`F0 00 20 76 01 62 <check> <ascii> F7`, handled in `Midi.cpp` (`0x80040924`). The check byte counts the bytes after
`62`: itself, the text and `F7`, so it is `~(text length + 2) & 0x7F`: `restart-into-content` (20) → `0x69`
[code `0x800409ec`, proven 2026-11-29]. A wrong check byte is dropped, with `NOPE! a != b` in the verbose log only:
the notes' `~len & 0x7F` (the text alone) made the OP-Z ignore every command zoon sent until then. Texts over 30
bytes are cut. `packages/core` builds only the whitelisted commands below and refuses every other string.

| Command | Effect [code unless noted] | zoon use |
|---|---|---|
| `restart-into-content` | Sets the `contentmode.plz` flag, restarts into content mode | **Allowed after the hardware check** ([open-questions #1](open-questions.md#1-restart-into-content-switches-to-content-mode)), and only after every user sample is in a slot |
| `restart-into-synth` | Restart into normal mode | Allowed after a check |
| `enable-verbose-log` / `disable-verbose-log` | Verbose log (`B[0x815c8724]`, RAM): engine load errors, the overload killer's `cpu overload: kill notes`, `NOPE!` [proven: `midi: enable verbose log`] | Allowed (dev): `opz verbose-log on\|off`, `opz log --verbose` |
| `enable-debug` / `disable-debug` | Debug flag (`B[0x81113a60]`, RAM, cleared at restart). The USB handler (`0x8002771c`, main loop) then restarts the USB driver as device type 2, a composite with a serial port: the [live log](#live-log-over-usb-debug-mode); `disable-debug` brings back type 1 [proven]. It also opens a hidden debug screen (`ScoreContext.cpp`: a signal generator, BLE test commands, PSoC debug flags) through specific keys only | Allowed (dev): `opz log --debug`, `--debug-off`. Open MIDI and audio connections drop once |
| `enable-uart-log` / `disable-uart-log` | Moves the live log from USB to the PSoC's UART (`[0x81003e7c]` = `0x0801fb94`) and back | **Never**: the log leaves USB |
| `enable-controller-mode`, `enable-battery-log` (+ `disable-…`) | Controller-mode flag; battery logging to the PSoC | Not needed; don't send |
| `restart-into-bootloader` | Restart into update mode (root console exposed) | **Never from a script** |
| `debug-save` | Sets the save-current-project flag (`0x80040d1a` → byte `0x8101831b`) [inferred] | **Never** (see Q-41) |
| `debug-crash` | Fault injection ("User instigated debug crash!") | **Never** |

## Live log over USB (debug mode)

The OS's logger (`0x8012ef80`) writes every line to the `system.log` ring and sends it to its log sink
(`[0x81003e7c]`), the USB serial handler `main_task` sets up [code]. The USB device has that serial port in debug mode
only (`enable-debug`, or `/yaffs2/opz.dev` at boot): the device type selects the USB functions (`0x80030414`: type 1
audio and MIDI, 2 the same plus serial, 3 the content-mode disk) [proven 2026-11-29]. **`opz log --debug`** turns it
on and prints the lines live; the frame format is in `packages/cli/src/oslog/line.ts`.

- Reading sends nothing to the port: its input is ignored by the OS (`0x800298fc`). When the port is opened, the
  lines queued since the last read come first (the whole boot after a power-on) [proven].
- What it shows: boot and USB events, engine load errors (`dlm: …`), `Track %d has invalid plug`, `max notes
  reached`, the overload killer (verbose), file-sync and MIDI events. **Playing notes and changing plugs logged
  nothing** in a 40-second session [proven]. No CPU load, memory or per-engine timing: an engine's own diagnostics
  stay beeps ([dev/sdk/README.md § Diagnostic builds](../sdk/README.md#diagnostic-builds)).
- A crash dump (`exception caught`, `exc reason`, fault address, `RETX`, callstack) is written by the exception
  handler, which copies the port's outgoing ring into the crash record (`crash0N.log`) and restarts [code
  `0x8002c472`]: it most likely never reaches the port [inferred]. `opz log --symbolize crash01.log` names the engine,
  function and instruction of `RETX` from the engine's build. A hang's last lines should reach it [inferred].

## Signal flow

One mix function per 64-frame block (`FUN_801184c0`, from the audio interrupt `0x8002325c`) [code]:

1. Tracks 0–7: each voice's engine `render` **adds** into the track buffer → OS track filter (params 8/9) + DC
   blocker → mixer level → drum/synth bus (soft clip) and sends. Timed for the CPU overload rule
   ([engines.md](engines.md#cpu-budget)).
2. External input (mic, headset, line module, USB) = module track 13: own filter, LFO, pan, level, FX sends; summed
   into the same FX inputs as the tracks [code].
3. **Tape** (10): `renderFX` on the sum of tape-marked tracks at full level; return → main × (1 − tape FX2 send)
   and into FX1/FX2 by tape's own sends.
4. **FX1**, then **FX2**: `in` = Σ track, input and tape sends, separate `out`; OS filter (params 8/9) + DC
   blocker, added to the main mix. The OS applies **no pan or level** to an FX return. Sends **crossfade**: at
   100 % send a track is heard only through the effect [proven].
5. **Master** (11): the plug (TE's chorus, plug 39) runs **in place** (`out = NULL`) on the main mix → OS master
   filter → bounce tap → mixer compressor → drive (master P2) → volume.

Master notes transpose the tracks marked on master (`magicChordUpdate`); they are not audio [code, manual p.44].

## Recovery ladder

From op-free `research/crash-recovery.md`. Go down only as far as needed.

| You see | It is |
|---|---|
| Restarts by itself | CPU exception in an engine or the OS: TE's handler logs it, reboots via the watchdog; the bootloader saves `crash01.log` (5 kept) [code]. But one hardware crash left no log at all (Q-24) [proven]. `opz log --symbolize crash01.log` maps `RETX` to the engine's code |
| Freezes (no sound, LEDs stuck) | A hang: an engine call that never returns, an assertion, an NMI. **No watchdog runs**: frozen until power-off; whether the knob always works is Q-33. A hang leaves no log [proven, 2026-11-01]: watch it live with `opz log --debug --verbose --out FILE` |
| One note stops | CPU overload killer (`cpu overload: kill notes` in `system.log`), not a crash |

| Crash in | Normal mode reachable | Content mode | Update mode |
|---|---|---|---|
| instrument `render`/`onNoteOn` (only when its track plays) | yes, if nothing plays that track | yes | yes |
| effect `renderFX` (every block) or `init` at project load | briefly or not at all | yes | yes |
| boot-file import or an engine's `initModule` | no | **no** | yes |

1. **Crash when a track plays.** Power-cycle, don't play. Over MIDI: `remove` the plug (or move the track to another
   slot by hand: track + black key) and restore the slot map. If a boot file was just written, write `{"plugs":[]}`
   to it.
2. **Crash seconds after every start** (an FX, or a plug the start-up project selects). Try step 1 right after
   power-on. Else content mode: back up `projects/` and `config/` first, replace the start-up project with an older
   backup or an empty one (the per-pattern plug choice lives in the project [inferred]), eject; then step 1.
3. **Crash at every start, content mode included.** (a) Update mode: hold SCREEN; in a crash loop **keep holding it
   across restarts** (after a crash the bootloader saves the log and restarts once without reading the keys)
   [code, control flow partly unclear]. Copy `systeminfo/`, change nothing. (b) Reinstall TE's `.zfw` (copy to "OP-Z
   Boot", eject, don't power off). It copies `system/content/` over `user/`: TE's 13 engines, **TE's
   `settings/plugs_patch.json`** (replacing a bad one), `plugPresets.dat`, readmes, a pack; it leaves user engine
   files, `plugs.json` and the slot map [code `0x828240e0`; deletes nothing else: inferred]. (c) Last resort, factory
   reset (SCREEN + STOP in update mode): **all custom content removed**; restore projects from the content-mode
   backup, reinstall engines.

Never during recovery: console commands, `debug-crash`, scripted `restart-into-bootloader`, a firmware file that is
not TE's.
