# Firmware

The update package, update mode and its console, how to dump **your own** firmware, TE's Android app as a reference, the map of the OS for CFW work, and CFW ideas. Labels: [README](README.md#evidence-labels).

**Hard rule** ([AGENTS.md](../../AGENTS.md#hard-rules)): zoon never hosts, commits or shares TE firmware, OS images, keys or dumps, nor says where a key can be found. `.gitignore` keeps them out of git.

## The `.zfw` update package

AES-256-CBC around an ordinary ZIP. **The only install-time integrity check is each ZIP entry's CRC-32: no signature** [code].

| Bytes | Content |
|---|---|
| `0x070`–`0x07F` | IV |
| `0x080`–`0x083` | ZIP length, u32 LE (1,490,575 in 1.2.45) |
| `0x300`–`0x3FF` | file-name field (256 B, NUL-padded, 1.2.45: `firmware_bin_only_with_bootloader.zip`): **the CBC stream starts here** |
| `0x400`–end | the ZIP, same CBC stream, padded to 16 B (PKCS#7, 1 byte in 1.2.45) |

Decrypt from `0x300` with the IV at `0x70`, drop the 256-byte name, keep `length` bytes. It must start with `PK\3\4` [proven].

| ZIP entry | What |
|---|---|
| `firmware/blackfin/bin/opz.ldr` | the OS, installed as `/yaffs2/os.ldr` |
| `firmware/blackfin/bin/opz.crc32` | CRC-32 of `opz.ldr` in decimal [proven: recomputed] |
| `firmware/blackfin/bin/bootloader.ldr` | main bootloader (1.1.35, Jan 2021, in 1.2.45) |
| `firmware/blackfin/system/content/` | factory content: 13 engines, `settings/plugs_patch.json` (TE's `auto_import`), `settings/plugPresets.dat`, readmes, a pack |
| `firmware/psoc_keyboard/bin/` | PSoC firmware (two hardware revisions) |
| `firmware/nordic/bin/` | nRF52832 firmware (+ signed `.dat`) |
| `firmware/versions.txt`, `*.version` | version strings |

**Known version** (the only one researched):

| 1.2.45 | Value |
|---|---|
| Package `z_firmware_1_2_45.zfw` | **1,491,600 B**, SHA-256 `ae76c1f3d7a3eb666dc7c29bdfee6dfa49150175929cfff28a57ca9c6f209fd5` |
| `opz.ldr` / `os.ldr` | **828,136 B**, SHA-256 `5be99760c8797bdd4797ed20cfb9a92b6588889d3a81109bae5a45646a9bde07`, CRC-32 `0x8F472BBD` (2403806141) |

Get it **only** from TE's download page (https://teenage.engineering/downloads/op-z, 1.2.45 listed on 2026-11-02). A file from elsewhere may be modified. Keep it unchanged: it is also the undo.

**Install** (TE's procedure, manual p.63): hold SCREEN at power-on → copy the `.zfw` onto "OP-Z Boot" → eject → don't power off until it restarts. The upgrade copies `opz.ldr` to `/yaffs2/os.ldr` (+ `os.crc32`) [inferred] and every file of `system/content/` to `/yaffs2/system/content/` **and** `/yaffs2/user/`, overwriting [code `0x828240e0`]: TE's 13 engines, **TE's `settings/plugs_patch.json`** (so it replaces a bad boot file), `plugPresets.dat`, readmes, a pack. It leaves user engine files, `plugs.json` and the slot map, and deletes nothing else [inferred]. It did not replace the user's March-2020 bootloader [inferred from the dump's build date].

## Update mode and the bootloader

Hold SCREEN at power-on (always reachable: the bootloader runs before the OS). It exposes the "OP-Z Boot" disk (`systeminfo/`: `crash0N.log`, `system.log`, `import.log`, `upgrade.log`, `battery.log`, `version.txt`, `serial.txt`) and a **CDC serial console that is a root shell** [code]. The disk's logs are `/yaffs2/tmp/`'s and its `how_to_upgrade.txt` is `user/readme/`'s, byte for byte [proven 2026-12-11]: the console reads all of them, only `version.txt` and `serial.txt` are the bootloader's own (`0x02`, `0x35`, `0x07`). Two bootloader builds are known: the March 2020 build read off the researched unit's SPI flash, and 1.1.35 (Jan 2021) in the 1.2.45 package. Their consoles are identical apart from relocations [code]. That unit's `version.txt` says bootloader 1.1.35 and OS 1.2.43, while its `os.ldr` hashes as 1.2.45's `opz.ldr` and its SPI bootloader is the March 2020 build [proven, both]: **identify versions by hash, never by `version.txt`**.

### Update-mode console

**Host → OP-Z**: `C0, routing, type, u32 BE length, payload`. Every byte after the first `C0` that is `C0` or `7D` is sent as `7D, byte ^ 0x20`. Routing `0x01` = the Blackfin console (2, 3 forward to the keyboard/BLE chips). **OP-Z → host**: `C0 1E <type+1> <u32 BE len> <payload>`, **header escaped too**. Log lines arrive as type `0x04` frames in between. 115200 baud (CDC). No checksum: verify by size and hash.

| Type | Reply | Effect | Safe? |
|---|---|---|---|
| `0x00` | `0x01` | ping (echoes `length` payload bytes) | ✅ |
| `0x02`, `0x35` | `0x03`, `0x36` | version text | read-only, whitelisted (`opz firmware info`, the recovery page), not yet tried on a unit |
| `0x07` | `0x08` | serial number, hardware revision | read-only, whitelisted, not yet tried on a unit |
| `0x17` | `0x18` | read SPI flash (`u32 BE offset, u32 BE length`) | read-only |
| `0x19` | `0x20` | **read `/yaffs2/<name>` whole** (name + `00`), missing file → **no reply** | ✅ |
| `0x21` | `0x22` | recursive listing of `/yaffs2/`, ≤ 32 KB text, arg bit 1 = sizes, bit 0 = CRC of every file (slow) | ✅ arg `0x02` |
| `0x27` | `0x28` | yaffs2 statistics + NAND geometry (text) | ✅ |
| `0x39` | `0x3a` | word at `0x8283dfa0` | read-only |
| `0x15` | `0x16` | **unmount and FORMAT THE NAND, on the header alone** | ☠ never |
| `0x10`, `0x14` | `0x13`, `0x16` | write / format SPI flash | ☠ |
| `0x29` | `0x30` | **delete `/yaffs2/<name>`** (name + `00`) | NAND write: only the [engine cleanup](#the-engine-check-and-cleanup) and the rename test, not proven yet (H-U2) |
| `0x37` | `0x38` | **rename `/yaffs2/<from>` to `/yaffs2/<to>`** (two names, each + `00`), yaffs2 replacing an existing target in one step [yaffs2 source, `yaffs_rename_obj`] | NAND write: same |
| `0x11` | `0x13` | upload a file (`w+b`: truncates first). Payload layout ambiguous in the reading zoon has (size, then name or data) | ☠ never |
| `0x23` | `0x24` | firmware upgrade from a named file | ☠ |
| `0x31` | `0x13` | load data to RAM and run it | ☠ |
| `0x06`, `0x34` | | unmount + power off / reset | avoid |
| `0x32`, `0x3b` | | sends to another chip / unknown | ☠ treat as unsafe |

Names are stored **with no length check**: > 63 bytes overruns the following fields. Keep names short (≤ 48). The layouts above come from a third-party reading of the bootloader [code, op-free's `update-console.md`]: zoon has no bootloader binary of its own (it is inside the encrypted `.zfw`).

**Reading `os.ldr` needs no key** [proven, H-U1 2026-11-02]: `0x19 "os.ldr"` returned 828,136 B in ~2 s, byte-identical to 1.2.45's `opz.ldr`. `n_page_writes` unchanged across the reads. A read does what every boot does (mount, open read-only, read, close, sync without checkpoint) [code]. Quirks: read errors aren't checked (a failed read sends 2 KB of stale buffer): compare size and hash. The header length is ignored (send name length + 1). No command reads raw NAND pages.

## Dumping your firmware (`opz firmware`)

zoon's dev CLI (`packages/cli/src/commands/firmware.ts`): `npm run opz -- firmware --help` has the usage and what each subcommand writes. Output goes only to the git-ignored `dev/dump/` (any other `--out` must be outside a git checkout or git-ignored). **Never commit or share anything it writes, nor your key.**

- **`decrypt`** (offline, your own key: 32 raw bytes or 64 hex digits, **never printed** or logged): checks the package size and SHA-256 against the known versions (above) and stops otherwise unless `--allow-unknown`, then every ZIP entry's CRC-32 and, for a known version, the SHA-256 of `opz.ldr`. `--info` prints the header without a key.
- **`read`, `list`, `stats`, `info`, `ping`** (update mode, no key): talk to the bootloader's serial console (`--port`, else the only serial port with teenage engineering's USB vendor id `0x2367`). The OS's own serial port in debug mode is `2367:000c` like the console [proven], so a port next to the OP-Z's MIDI ports (the bootloader has none) is refused. They send **only a fixed whitelist of read-only frames: ping (`0x00`), version texts (`0x02`, `0x35`), serial number (`0x07`), stats (`0x27`), list (`0x21` arg `0x02`), read (`0x19`)** and refuse any other byte string by construction. `info` reads the versions and serial number between two statistics reads (exit 1 if `n_page_writes` moved). `firmware frames` prints every frame they can send, `--dry-run` prints them and opens no port.
- Practice (H-U1): a warm-up ping (the first frame after opening the port may be lost), then a ping that must be answered before anything else, stats before and after (the page-write counter must not move), the listing to check names and sizes first. Reads check size, CRC-32 and SHA-256 against the known version. No reply in 5 s = a missing file, 3 s of silence mid-file = a short read, nothing saved.
- **`check`, `stage`, `clean`, `rename-test`**: the [engine check and cleanup](#the-engine-check-and-cleanup), the only subcommands that write to the OP-Z (`0x29` and `0x37` from the cleanup's plan or the rename test, the file service for the staged files).
- **The recovery page** (`/recovery/` of the app, [packages/recovery](../../packages/recovery/README.md), Chrome or Edge on a computer) makes the full dump from the browser, over Web Serial: the bootloader's versions and serial number, the statistics, the listing, every listed file, `os.crc32` and `os.ldr` read again and compared, the statistics again, saved as one .zip with `dump.json` and the run's `log.txt`. A file cut short is read again after a pause (up to 5 tries, the last after 10 s), and a dump that stopped goes on from where it stopped. The console code (frames, whitelist, `ConsoleDevice`, the listing, the OS check, the full dump) is `packages/core/src/firmware/`, shared with `opz firmware`: one whitelist for both.
- `--experimental-all` reads every **file** named in the device's own listing (names ≤ 48 bytes, plain ASCII, so no byte needs escaping) and checks each size against the listing. On a 1.2.45 unit: 284 of 285 files (66.3 MB in ~100 s, all but the 70-byte name of the keyboard firmware under `last_upgrade/`), every size matching, `os.ldr` and `os.crc32` re-read identical, `n_page_writes` unchanged, no log line [proven 2026-12-11]. Files in `lost+found/` are skipped: the bootloader won't open them (`EACCES` in its log, no reply), which stopped a full dump [proven 2026-12-11].

## The engine check and cleanup

Engines installed with the file service land in `user/`, which a factory reset rebuilds from `/yaffs2/system/content/`. Files another tool wrote into `system/content/` (engines, its `settings/plugs.json`) survive every factory reset and every `.zfw` install (the package rewrites only its own files there) [proven 2026-12-11: unit X3CLATAG kept four engine registrations in slots 1, 2, 3, 17 on TE's unused plug ids 15, 16, 42, 67 after a factory reset and two 1.2.45 installs, TE's unreleased engines by every sign: [memory-slots.md § TE's unreleased engines](../sdk/memory-slots.md#tes-unreleased-engines)]. zoon's unknown-engines guard refused every write to such a unit until it counted them as TE's.

- **Official** = an engine file name in `system/content/engines/` of a unit that only ever ran TE's content (the reference unit's 1.2.45 dump, 35 files: `packages/core/src/firmware/official.ts`, names, sizes and SHA-256). Builds of the same name differ between units (ministringshort, tapetwo, saw013a): reported, never touched. TE's unreleased engines registered in their own slots only, and an unregistered `swirl`, are official too ([memory-slots.md](../sdk/memory-slots.md#tes-unreleased-engines)): listed as unreleased, never touched. **zoon's** = the catalog's names, or registered in zoon's slots with only zoon plugs. Everything else is unofficial.
- **Check** (update mode, read-only, `opz firmware check`, the recovery page's engines tab in local builds): the versions, the OS against the known builds, the listing, both registries, the slot maps (`slotConfiguration.json`, and `slotConfiguration.dat`: u16 1, then 16 tracks × 10 slots of u32 LE plug ids [data]), every engine file. When `system/content/` holds no unofficial engine, a plain factory reset (after a backup) is the safer fix. The page-write counter must not move.
- **Cleanup**, three steps because zoon uses no `0x11`:
  1. The plan edits each registry by cutting the flagged `engines[]` and `plugs[]` entries out of the unit's own bytes (the system file's 4-space JSON and the OS's jsoncpp style both survive byte for byte, checked by parsing), never by writing another unit's file (golden rule 13). Refused when a plug to remove sits in a slot.
  2. **Stage** (normal mode, `opz firmware stage`): the file service writes the two edited registries as `settings/zoon-clean-system.json` and `settings/zoon-clean-user.json` (names the OS ignores), proven by the skip probe.
  3. **Clean** (update mode, `opz firmware clean`): the unit (serial), the OS, both staged files (SHA-256) and every file to delete are checked against the plan and saved first. Then `0x37` renames each staged file over its `plugs.json` (system first), confirmed by the listing and a read-back, and `0x29` deletes each unofficial engine file and the staged inbox copies, confirmed by the listing. Any other listing change is reported. The CLI needs `--experimental` until H-U2. The recovery page runs it without: it is the recovery for units that need it now.
- **H-U2** (`opz firmware stage --test`, then `opz firmware rename-test`): two test files staged, one renamed over the other and read back, both deleted with their inbox copies, the statistics around it. It proves both frames and whether `0x37` replaces an existing file. Then `CONSOLE_WRITES_PROVEN` in `protocol.ts` turns the CLI's gate off.

## TE's Android app (host-side reference)

TE's OP-Z app for Android (1.3.3, `com.teenageengineering.te012`) is a Unity build whose native plugin `libSnakePlugin.so` (ARM64) is the OS's own C++ source built for the phone, with **exported, demangled-able symbols**: the file-service host, StateSync, the MIDI/serial command handlers, the sequencer state structs, the audio chain (`Synth`, `Voice`, `Lfo`, track filter, `Compressor`, `FxManager`, `TapeTwo`) and 25 of TE's engines. Its Java side (`classes.dex`) holds the BLE-MIDI layer. It is the reference for host behaviour where the device code has no names. The device code stays the reference for exact numbers (the phone build emulates Blackfin fractional arithmetic in C). Findings from it are labelled `[code app …]`.

Work on it only from **your own copy** of the app (an `.xapk`/`.apk`), in the git-ignored `dev/dump/android-1.3.3/`:

| Path | What |
|---|---|
| `lib/libSnakePlugin.so` | from `config.arm64_v8a.apk` → `lib/arm64-v8a/` (SHA-256 `c0bb8bff…9049679` for 1.3.3) |
| `lib/libil2cpp.so`, `lib/global-metadata.dat` | the C# side (Unity 2022.3, IL2CPP metadata v31), for Cpp2IL |
| `lib/classes.dex` | the Java side, for jadx |
| `ghidra/` | Ghidra project `app` with the library imported and analysed |
| `scripts/decomp.sh REGEX FILE` | decompile every function whose name matches into `FILE` (e.g. `out/x.c`, Homebrew Ghidra or `$OPZ_GHIDRA`) |
| `out/` | decompiled C, Cpp2IL's C# signatures (`cs/`), jadx's Java (`java/`) |

```bash
cd dev/dump/android-1.3.3
unzip -j <xapk> config.arm64_v8a.apk com.teenageengineering.te012.apk
unzip -j config.arm64_v8a.apk lib/arm64-v8a/libSnakePlugin.so lib/arm64-v8a/libil2cpp.so -d lib
unzip -j com.teenageengineering.te012.apk classes.dex assets/bin/Data/Managed/Metadata/global-metadata.dat -d lib
analyzeHeadless "$PWD/ghidra" app -import lib/libSnakePlugin.so
```

### Running TE's chain on an emulator (reference renders)

The library runs: on an arm64 Android emulator (API 33, native speed on Apple Silicon) a small driver of ours `dlopen`s it, boots the OS with `lib_init(dataPath, userPath)` and renders the way the OS's own `RenderSongContext::updateRenderSong` does: one `Sequencer::tick` (96 PPQN), then `Synth::render` (64 stereo frames, Q31) until the tick's share of samples is out. Keys go in with `Sequencer::noteOn(track, key, velocity, MidiInfo, false)` (live keys: layer 1). TE's own bounce can't be used: its WAV header writes a 9-byte string into 8 bytes and bionic's FORTIFY aborts. [code app]

What the app leaves out, and the driver supplies (exported functions are called through the PLT, so the driver's own definitions replace them):

- **No engine is ever bound.** `InstrumentManager::noteOn`, `noteOff` and `killNote` are empty and nothing references any engine function, so the app never plays an instrument or an effect. The driver answers `PlugManager::getPlugEngine` with a table built from the exported `<Engine>::initModule/init/render|renderFX/ onNoteOn/onNoteOff` (`initModule(0, callbacks, …)`, the callback table is `opz_engine.h`'s, 13 entries of 8 bytes, from the exported `sequencerGetValue`, `k_lp_table`, `g_sine`, `updateParametersADSR` …): the OS's own `FxManager` then binds FX1, FX2, tape and master. For instruments it allocates voices itself (the first free voice in `getVoiceStartIndex/EndIndex(track, layer)`, else the oldest), binds the engine into the 400-byte `Voice` (+0x08 render, +0x10 onNoteOn, +0x18 onNoteOff, +0x40 ADSR, +0x58 the 280-byte state) and calls `Voice::noteOn`.
- **No threads**: `sequencerStart` is stubbed, so the driver is the only clock and renders are bit-identical from run to run.
- **Data**: `settings/plugs.json` and `slotConfiguration.json` from a backup of your own OP-Z (plug ids map to engines by the engine path, record `+0x6c` of the 200 × 0x7ac `g_plugs`). With no project loaded the global block's mixer is drum 128, synth 128, punch 0, master 0 (`opzsim` assumes 128/128/48/128). The volume and the group levels are smoothed per block (τ = 64 blocks), so a render needs a pre-roll.
- **zoon's engines** build for arm64 Android as `dev/sim` builds them for the host (freestanding, shared) and take a plug's place through the same hook.

Results (December 2026, zoon's `supasaw` on lead, the same 18 bytes in both, mixer 128/128/48/128, FX/master as the OS's defaults: delay, fdnreverb, chorus, tape unbound, ±1.45 ms = one block):

| Check | TE's OS vs `opzsim` |
|---|---|
| Engine output, held note | **bit-identical** (pitch, parameter words, `updateParametersADSR`), differences only in the first blocks (−86 dB) and from note-off, which the driver quantises to sequencer ticks |
| After the chain (track filter, DC blocker, gains, master chorus, master stage, volume), sends 0 | residual **−128 dB** |
| FX1 send 160: TE's `delay` against zoon's model | residual −98 dB |
| FX2 send 160: TE's `fdnreverb` against zoon's model | residual −105 dB |
| Envelope (a probe engine stepping `updateParametersADSR`, attack 0, decay 40, sustain 200, release 30) | attack equal, decay and sustain within ~200 LSB (the ARM build's float-rounded constants) |
| LFO on P1 (depth 0, speed 0) | same period (31.4 ms) and range, the OS's live-key LFO one block behind the sim's (live layer against the sim's sequencer layer: unverified) |
| TE's `analoga`, C3 on lead, level 128, velocity 100, P1 0, filter 128 | peak −27.0 dBFS (the Blackfin bench: −26.8, [§ TE's synths' levels](host.md)) |

**Go**: it is a working local reference for the OS's chain and TE's engines, near bit-exact where the ARM build's constants match the device's (they are float-rounded in places: LSB-level). Not a substitute for the device code or hardware on exact numbers. Not compared yet: [open-questions.md](open-questions.md#open).

The harness lives in the git-ignored `dev/dump/android-1.3.3/spike/`: the driver (`src/`), `build.sh`, `build-engine.sh ENGINE_DIR OUT.so`, `run.sh` (render on the emulator: `V`, `OPZ_ENGINE`/`OPZ_PLUG`, `OPZ_SOUND`, `OPZ_MIXER`, `OPZ_PREROLL`, `OPZ_UNBIND`, `OPZ_NOFX`), `cmp.sh` (the same scenario in both, compared) and two probe engines (parameter words, envelope).

Nothing from it is committed or shared: no library, no decompiled code, no renders made with it.

## TE's desktop app (macOS 1.3.1)

TE's OP-Z app for macOS (1.3.1, from the Mac App Store) is a Unity **Mono** build: its `Contents/Resources/Data/Managed/Assembly-CSharp.dll` decompiles to the whole C# UI with method bodies, not only signatures as the Android build's IL2CPP does. It is the reference for **what the app shows** and when: each panel (`UISynthMainPanel`, `UIOverviewPanel`, `UIFxPanel`, `UITapePanel`, `UIMasterPanel`, `UIMixerPanel2`, `UITempoPanel`, `UIProjectPanel`…), the navigation (`UISynthNavigator`: a held tempo, mixer or project button shows its panel, else the active track's), the labels (`UIStatusBarParameterInfo`) and the replica state the native plugin hands it (`OPZ.SequencerState`, 22,820 bytes, filled by `Sequencer::externalCopyState` in the Android library). Its native `SnakePlugin.bundle` is the same C++ as the Android `libSnakePlugin.so`. zoon's live screen follows it ([protocol.md § StateSync](protocol.md#statesync)). Findings from it are labelled `[code app …]` too.

Work on it only from **your own copy**, in the git-ignored `dev/dump/macos-1.3.1/`:

```bash
dotnet tool install -g ilspycmd
ilspycmd -p -o dev/dump/macos-1.3.1/cs /Applications/OP-Z.app/Contents/Resources/Data/Managed/Assembly-CSharp.dll
```

Two things it doesn't know: zoon's engines (P1 and P2 come from TE's plug metadata, bundled in `StreamingAssets/factory-plug-cache/` or downloaded), and anything but TE's own tape and master (their labels are hardcoded: speed and fine on the tape, chorus and drive on the master). Nothing from it is committed or shared.

**What it draws where** is in its scene, not its code: `Contents/Resources/Data/level0` holds the UI's RectTransforms (a 3,700 × 1,500-unit canvas, 300-unit cells, a 100-unit dial), `sharedassets0.assets` its two `SnakeColorScheme` assets (`ColorSchemeNormal`, `ColorShemeContrast`, the dark one). UnityPy reads them (`pip install UnityPy`): the transforms through its type trees, the MonoBehaviours without them, so their script comes from the raw bytes (the `m_Script` PPtr at offset 16, the `MonoScript` names in `globalgamemanagers.assets`). The overview (`UIOverviewPanel`, every frame) draws **all 16 dials of the active track at once**, the page the dials are on in the encoders' colours and the others in the title grey, the envelope's geometry in `PUIEnvelopeADSR` and `PUIEnvelopeSAHD`, the LFO preview's shapes in `UILfoPreview`. zoon's screen follows that layout: keep the measurements and scripts with your dump (`dev/dump/macos-1.3.1/layout.md`).

## Firmware map (OS 1.2.45, for CFW work)

All [code] unless noted.

| Region | Range |
|---|---|
| L1 instruction (OS code, **full**) | `0x11a00000`–`0x11a0bfff` |
| L1 data: the interrupt stack (8 KB, `0x11800000`–`0x11801FF8`, below it nothing), the OS's L1 data from `0x11802000`, mix buses and FX in/out buffers (`0x119016xx`–`0x119020xx`) | bank A to `0x11803ffc`, bank B to `0x11907ff8` |
| L2 SRAM 1 MB | OS uses up to `0x08040000`, `0x08040000`–`0x080EFFFF` unreferenced (Q-45), last 64 KB uncached |
| DDR 64 MB | `0x80000000`–`0x83FFFFFF` |
| OS code + data / heap | `0x80000000`–`0x8014206B` / `0x8014206C`–`0x80BFFFFB` |
| OS data (`plugs.json` buffer `0x81019260`, FX pools from `0x8112B21C`, 4.27 MB) | `0x81000000`–`0x815CAE9F` |
| Engine slots 0–255 (all proven) | `0x81B00000`–`0x81CD87FF` |
| Sample cache (14 × 1,058,400 B) | `0x82700000`–`0x8352193F` |
| Content-mode RAM disk (content mode only) | `0x81B00000`–`0x83BFFFFF` |
| Core MMRs / system MMRs | `0x1FC0xxxx` / `0x20000000`+ (WDOG0 `0x20046000`, SPORT0 `0x2004d000`) |

| Topic | Addresses |
|---|---|
| Audio block | callback `0x8002325c` → mix `FUN_801184c0`, `renderFX` calls tape `0x80119536`, FX1 `0x801196ee`, FX2 `0x801197f2`, master `0x801198b0`, FX plug switch `FUN_8012ced0`, pool offsets `0x8156f21c` |
| **Overload line** | timed stage `CYCLES` `0x80118670` → `0x80118dbe`, u64 **290,000 at `0x8110f5fc`**, u64 **265,000 at `0x8110f604`** (plain data, file offset `0xc1054`), read at `0x80118e0a`/`0x80119bdc`, `handleOverload` `0x8012d142` |
| Tape | mask `Synth+0x5298` (u16), ducker `Synth+0x56a0` (set `0x8011799c`, read `0x80118a02`, reset only by `0x80117ce4` at boot), FX note/plug switch `0x8012ced0`, knob pages per track `0x811131cc`, page → byte `0x81112f3c`, centre cue `0x8111318c`, sequencer get/set `0x80109978`/`0x801098ce` |
| Voice counts | 8 × u32 at `0x815C7ACC` (default), `0x815C7AEC` (`generous_chords`), read by `0x8012d1e0` |
| Engines | loader `FUN_8002ae50(path, lo, hi, mem)` (read, load, `initModule`), block loader `FUN_8002ac00(buf, len, lo, hi)` (any window: marker, XOR, bounds, copy, FILL, D-cache flush, 0 on success), engine entry points `FUN_8002b02c`, export lookup `FUN_8002abe4(name, base)` → `FUN_801419a8`, slot window `FUN_800fb556`, `loadRequestedEngines` `FUN_800fff1c`. yaffs2 direct calls: open `0x8000ff18`, close `0x8000f2b0`, read `0x8000f4d0`, write `0x8000f690`, lseek `0x8000dd10`, unlink `0x8000df34`, rename `0x8000e1d2`, opendir `0x8000f062`, readdir `0x8000f158` (name at +11), closedir `0x8000ff34` |
| Plugs | `importPatch` `0x801001d6`, boot plug init `0x801007c2` (boot-file import `0x8010086c`, delete `0x80100894`), `loadPresets` `0x800fce20` |
| File service | skip rule `FUN_8012bb00`, staging `FUN_80129454`, finalise `FUN_80127a24`, project ids `0x8012bde8`, project-index bug `0x8012824a` |
| Projects | sequencer object `[0x81059d1c]` (banks `+0xb90`, current project `+0x344590`), `loadProject` `0x80112508`, `saveProject` `0x801117bc`, `loadAllProjects` `0x801126e4`, main loop `0x80129c24` |
| StateSync receive | `0x8011445c` / `0x801141a8` |
| Faults / modes | exception handler `0x8002c2ec`, reboot `0x80028076`, `main_task` `0x8002ce54`, content mode `0x8003760c` (flag check `0x8002d244`), `/yaffs2/opz.dev` check `0x8002d1ea` |
| Log and USB | logger `0x8012ef80` (`LOG` `0x8012f1e4`, verbose `0x8012f258`, error `0x8012f29c`), sink `[0x81003e7c]` (USB serial `0x080234e8`, PSoC UART `0x0801fb94`), frame send `0x11a01d24`, text commands `0x80040924`, debug flag `0x81113a60`, verbose flag `0x815c8724`, USB device type: set `0x800276dc`, debug switch `0x8002771c`, functions `0x80030414` (1 audio, 2 + serial, 3 disk), crash dump `0x800283d0`, ring to crash record `0x80028448` |
| Bootloader | second stage `0x11a00fe2`, console parser `0x11a025b0`, handler `0x11a02932`, crash-log writer `0x8281f436`, upgrade copy `0x828240e0`, factory reset `0x828247d0` |
| Heap and CPLBs | `heap_table` `0x815c9888` (`base` `0x8014206c`, `length` `0x00abdf90` = 11.26 MB, read by `FUN_80137d1c`, peak use 0.25 MB in the emulator through boot and playback), malloc `0x80138134`, free `0x80138858`. DCPLB `0x815c9778`, ICPLB `0x815c97f8`: DDR `0x80000000`–`0x83FFFFFF` one 64 MB page, cached executable and writable write-back (DCPLB data `0x0008109d`), L2 in 256 KB and 64 KB pages. D-cache flush of a range `FUN_11a035b4(lo, hi, inv)` |
| Boot order and keys | `main_task` `0x8002ce54`: drivers, file system mount, a 100 ms poll of the PSoC's keys, `opz.dev`, USB, plugs and engines (`FUN_80112ca0`), the content-mode branch (`FUN_8003760c` export, `FUN_80037b34` disk loop, `FUN_80038cd8` import, then it goes on booting), then `general.json` load (`CALL 0x80113110` at `0x8002d3bc`), Synth init, Sequencer init (`loadProject`), MIDI, codec start, LEDs, tasks (`CALL 0x80112b80` at `0x8002d494`), main loop. Key flags `0x815c8570 + key` (held at power-on: PROJECT manual save, MIXER controller mode on dev units, TRACK content mode, PLAY ends content mode, SCREEN is the bootloader's), cleared by `FUN_8012ea34`. Content mode flag `0x81003e85`. The sequencer task posts the filemanager semaphore (`0x819cc8a0`) every iteration: the filemanager tick (`0x80129c24`, its first call `0x801290c8` at `0x80129c36`) runs about once per audio block |
| Time and RTOS | `CYCLES` stamp `FUN_8011b468(&u32[2])`, ms since it `FUN_8011b3ec(lo, hi)` (u64), delay `FUN_8012e4ac(sec, ms)` (`OSTimeDlyHMSM`) |
| Sequencer speed (`stepLength`) | `TrackContext::onNotePressed` `0x80125c50`, `TrackContext::updateLeds` `0x80125ee0` (`setLedBlink` `0x8003d352`, key LEDs `0x81114110`), `loadProject` `0x80112508` (max `10` at `0x8011266a`), `Sequencer::tick` `0x80110550`, `stepTrack` `0x8010a5a4`, `playNotes` `0x8010d140`, `GetAbsoluteTick` `0x8011b364`, `ApplyQuantAndSwing` `0x8011b304`, `getTriggerTickAbs` `0x801077e0`, `alignTrackPosition` `0x80109e34`, `setTrackStepLength` `0x80109ef8`, `resetTrackPositions` `0x80109f2c`, `nextPattern` `0x8010b3f8`, `getTrackStepAndTick` `0x8010af78`, `getTrackTickAbs` `0x8010b04a`, `finalizeRecordingNote` `0x8010b0e4`, `triggerNote` `0x8010ccfc`, `playNote` `0x8010c894`, `updateActiveNotes` `0x8010e2a8`, `ParameterSweep::modifyNote` `0x8011ba00`, `RenderSongContext::getMaxStepCountFromTracks` `0x80120e92` |

## CFW approach

- **Patches, never images.** OS edits are declarative (device address, file offset mapped through the LDR DATA blocks, **expected bytes**, replacement bytes) and Blackfin C/assembly sources, applied locally to the user's own unmodified `os.ldr` (read off the unit with `0x19` or from their own decrypted `.zfw`). Refuses unless the stock image matches size, SHA-256 and CRC-32, every LDR header checksum passes, and every expected byte matches. Appended code loads from one DATA block inserted before `FINAL` (block 0's `FINAL` offset argument and header XOR checksum updated) into DDR carved from the top of the heap (`0x815c988c`), within ±16 MB `CALL`/`JUMP.L` range of all OS DDR code. Recomputes decimal `os.crc32` (no trailing newline).
- **One OS change, mods as files.** The `os.ldr` change is a mod loader, flashed once: a 128 KB carve (`0x80be0000`–`0x80bfffff`), a call to it after the content-mode branch (in place of `main_task`'s `CALL 0x80113110` at `0x8002d3bc`: one thread runs there, before Synth and Sequencer init, the codec and the tasks) and one in the filemanager tick. Each mod is a file in `user/mods/`, installed and removed over the stock file service (`mods/<name>.zmod` is one folder deep). The loader loads it with the OS's own `dlm` block loader into a 16 KB slot, checks every patch's expected bytes in RAM and refuses overlaps before writing any (DDR is writable, write-back: then `FLUSH` and `IFLUSH` per line). Content mode, update mode and the `.zfw` hold no CFW code. A crash or hang can be undone without a computer-side flash: STOP held at power-on skips mods, two boots in a row that don't run 20 s disable them.
- **Bootloader untouched, recovery first:** SPI flash is never modified so holding SCREEN at power-on always reaches update mode ("OP-Z Boot") to reinstall TE's official `z_firmware_1_2_45.zfw`.
- **Keyless install route:** Rebuilding a `.zfw` requires an AES-256 key zoon does not ship. The keyless route stages patched `os.ldr` and `os.crc32` to `user/settings/zoon-cfw-os.{ldr,crc32}` via the normal-mode SysEx file service (verified by skip probe), with a copy of stock, then in update mode backs up current `/yaffs2/os.{ldr,crc32}`, verifies the staged files by SHA-256 read-back, renames the stock copy to `/yaffs2/os-stock.{ldr,crc32}` and the patched pair over `os.{ldr,crc32}` with `0x37` (never a moment without a bootable `os.ldr`), verifies read-back again, and deletes the inbox copies with `0x29`. Renaming the stock copy back undoes it without the `.zfw`.
- **Open (Q-48, needs a spare OP-Z):** Does the bootloader accept a modified `os.ldr` whose `os.crc32` matches, and does official `.zfw` cleanly revert it? The "BF arm CRC" lines in `system.log` are the PSoC/Blackfin serial handler, not the boot loader [proven from `system.log`].

## CFW ideas

OS bugs a CFW could fix, with today's workarounds: [known-bugs.md](known-bugs.md).

| Idea | State of research |
|---|---|
| **KB-1 filter bypass fix** | Hook the voice note-ons (`0x8012d45c`, `0x8012d50e`) to refresh the track's filter byte before `Voice::noteOn`: a plain branch redirect is unsafe ([known-bugs.md](known-bugs.md#kb-1-the-track-filter-sticks-after-a-pattern-change)) [code]. Untested on hardware (Q-48, Q-Z18) |
| **2x track speed** | A `stepLength` of 11: 12 ticks a step (1/32nd), Track+Shift+`0` toggles `10 ↔ 11` with a blinking LED, `loadProject` takes up to 11 (its max of 10 at `0x8011266a`). The functions it touches: the map's sequencer speed row [code]. Untested on hardware (Q-48) |
| **More CPU for instruments** | Best lever: raise the overload line (16-byte data patch, first candidate 265,000 → 330,000 and 290,000 → 355,000, ≈ 221 cycles/sample/voice). Waits for the tasks' idle time (Q-46: an idle counter read 0, maybe the wrong address [proven]) and recovery |
| **64-step sequencer** | Patterns hold 16 steps per track (step records 16 × 16), but a track's next patterns can hold its pages: steps 17–64 are its steps in patterns P+1 to P+3, the length goes in the track record's unused `+8` ([content.md](content.md#project-files)), so the project format and size don't change. The position byte keeps a page-local step: no 16-step array of the OS gets a larger index. Step and note reads go to the page that plays (sequencer) or the page shown (UI), track records and sounds stay on P. Pages on Track + `-`/`+`, the stock trigs shift moves to Track + Play + `-`/`+` [code]. Untested on hardware (Q-48). Without firmware: 4 chained patterns |
| **Button debounce** | Keys are scanned by the PSoC (`SnakeKeyboardModule_*.cyacd`, Cortex-M0, app at `0x1900`): a fix may live there [inferred], not researched |
| **Bluetooth audio** | The radio is an nRF52832 running BLE MIDI. What it and its firmware could do for audio is not researched |
| **Arpeggiator / player note styles** | Mapped ([host.md § Arpeggiator](host.md#arpeggiator)): `Arpeggio.cpp` from `0x800318B0` (driver `0x80032A38`, per-tick handler `0x8010F0CC`). Its six styles are scripts in `system/content/arpeggiators/` compiled at boot (`0x80031FB8`), so new styles could be a content change rather than an OS patch [code, untested] |
| **CPU profiler** | Bring back TE's sampling profiler ([protocol.md § `$66`](protocol.md#66-tes-internal-channel-never-sent)): a timer interrupt sampling the region marker and the running plug, sent as `0x10` to the endpoint `0x11` registered. Then `opz profile` would be worth a whitelist entry (`0x11` on/off only) |
| **Module updates** | Line module (module port carries I2S audio) and DMX out (USB host, FTDI), not researched |
