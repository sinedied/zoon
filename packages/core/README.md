# @zoon/core

Everything zoon does with a teenage engineering OP-Z, with no DOM: the SysEx file service, a read-only StateSync
probe, the device's file formats, backup and restore, slot and tape-FX plans, and an in-memory fake OP-Z. The app
(`packages/app/`) and the dev CLI (`packages/cli/`) use it. TypeScript runs unbuilt (Node 24 type stripping, Vite).

The protocol logic, timings and safety rules are zoon's implementation, informed initially by research from
[op-free](https://github.com/mutlisensor/op-free) (MIT), the firmware, and zoon's own tests.

## Quick start

```ts
import { MessageQueue, Opz, quickBackup, backupToZip, readSnapshot, planRestore, runRestore } from "@zoon/core";

// Web MIDI: a push-style input becomes the pull-style transport the library wants.
const queue = new MessageQueue((m) => output.send(m));
input.onmidimessage = (e) => queue.push(e.data);
const opz = new Opz(queue, { log: console.log });

const backup = await quickBackup(opz, { app: "zoon 0.1.0", label: "before restore", engines: catalogLookup });
download(backupToZip(backup));

const plan = planRestore(await readSnapshot(opz), olderBackup);   // show plan.slotChanges, warnings, blocked
const result = await runRestore(opz, plan);                         // result.applied, result.error
```

Demo and tests: `const fake = new FakeOpz(demoState(), { clock: new VirtualClock() }); new Opz(fake.transport())`.
Without a clock the fake runs in real time (the app's demo); `latencyMs` sets its answer delay.

## API

### Transport and low level

| Export | What |
|---|---|
| `Transport`, `Clock` | `send(message)`, `receive(timeoutMs)`, optional `close()` and `clock`; `now()` in seconds, `sleep(ms)` |
| `MessageQueue` | Push-style MIDI (`push(message)` or raw bytes with `feed(bytes)`) → pull-style `receive` with timeout |
| `realClock`, `VirtualClock` | Real time; a clock that moves only when told (fakes, tests) |
| `frame`, `decodeFrame`, `pack7`, `unpack7`, `TE_HEADER`, `helloFrame`, `SysexStreamParser` | TE SysEx framing (`F0 00 20 76 01 <id> <packed payload> F7`) and stream reassembly |
| `deflate`, `inflate`, `adler32` | zlib via fflate; `inflate` checks header and Adler-32 and ignores trailing bytes |
| `crc32`, `sha256Hex`, bytes helpers (`concat`, `u16le`, `readU32le`, `toHex`, `utf8`, …), `deviceJson` | |
| `FileSession` | One file-service session: `open`, `pull(path)`, `push(files, { remove })`, `close`; progress in bytes |
| `downloadFileId`, `fileId`, `checkUploadPath`, `UploadState` | Ids (0 slot map, 1 plugs, 2 sync job, 3–12 projects, else crc32 of the lower-cased path); path rules |
| `readPlayState`, `decodePlayState` | StateSync `$07`: the active project and pattern (1-based) |
| `textCommandFrame`, `TEXT_COMMANDS` | Only `restart-into-content`, `restart-into-synth`, `enable-verbose-log`, `disable-verbose-log` |

### Device

`Opz` runs one operation at a time, each in its own file-service session:

| Method | What |
|---|---|
| `readSettings()` | `DeviceSettings`: both settings files raw and parsed |
| `readProject(n)` | Project 1–10 as last saved |
| `readActive()` | `{ project, pattern }` or null. Call it first: right after other operations the OP-Z's state session is still live and this waits ~6.5 s for it to end |
| `push(files, { remove })` | One raw sync job (paths at most one folder deep), no checks |
| `writeSlotMap(next, expected)` | Conflict check against `expected`, `slotMapProblems`, write, read back, roll back on a difference |
| `writeProject(n, data)` | `projectProblems`, write, read back byte for byte, previous file back on a difference |
| `install(bundles)` | `engines/<name>.engine` files + one `settings/patch.json` (with a nonce, so a kept identical patch can't block a re-import), verified in plugs.json; `added` names the engines whose plug was new on the OP-Z (not updates); `restartNeeded` when a registered engine changed |
| `textCommand(cmd)`, `close()` | |

Errors are `OpzError`s with a `code` (`timeout`, `conflict`, `verify`, `refused`, `protocol`, `format`), a
`deviceChange` (`none`, `rolled-back`, `partial`, `unknown`) and a message written for the user.

### Formats

| Module | Exports |
|---|---|
| settings | `SlotMap`, `PlugsFile`, `DevicePlug`, `parseSlotMap`/`parsePlugs`/`serialize*`, `slotGrid` (`SlotCell` with name and origin `te`/`user-sample`/`zoon`/`other`/`empty`), `setCell`, `getCell`, `diffSlotMaps`, `sameSlots`, `assignments`, `unassignedUserSamples`, `slotMapProblems`, `unknownEngines`, `unknownEnginesProblem` |
| project | `parseProject` (version, tempo, per pattern track plugs, note count, `used`), `projectProblems`, `getTrackPlug`, `setTrackPlug` (copy), `usedPatterns`, `projectPath`, `projectDownloadId`, `emptyProjectLike`, `makeDemoProject`, `defaultPattern`, `defaultGlobal` |
| patch | `buildPatch` (auto_import, empty `tracks`, device preset keys), `buildPresetsPush` (top-level `plugs[]`), `bundleProblems`, `deviceInstallProblems`, `presetProblems` |
| userpresets | `parseUserPresets` (strict), `userPresetsProblems`, `emptyUserPresets`, `storedUserPresets` (what a start loads, by plug id), `bakeUserPresets(current, entries)` (a new record per zoon plug the file doesn't list yet; a listed plug is skipped, its record untouched) |
| trackrules | Content-mode folders (`sampleSlotFolder`, `parseSampleSlotPath`), `lockedSlot`, `engineSlotProblem`, `plugSlotProblem` |

### Backup and restore

| Export | What |
|---|---|
| `quickBackup(opz, { app, label, engines, projects })` | Active project, settings, ten projects, zoon engines installed (from the catalog: they can't be read back; only what a restore needs: the build, the plug record, unnamed preset values); `projects: false` keeps the settings and engines only (seconds instead of minutes) |
| `addDiskToBackup(backup, disk)` | Full backup: user samples from the content-mode slot folders (matched to flag-2 plugs by `crc32("samplepacks/user/<name>")`), config files, newer disk copies of projects; factory packs listed, not copied |
| `backupToZip`, `backupFromZip` | Zip with `zoon.json` (`BackupManifest`: files with size and SHA-256, a summary); all ten projects or none; reading checks everything and throws `BackupError` |
| `readSnapshot`, `snapshotFromBackup` | `DeviceSnapshot` from the device, or from a backup |
| `planRestore`, `runRestore` | `RestorePlan` (cell changes, projects with the open one last, engines, warnings, blocked) → engines, slot map, projects (the project open at run time written last); stops at the first failure and reports what was applied |
| `planDiskRestore(disk, backup, current)`, `runDiskRestore` | The content-mode part of a full restore: user samples into their slot folders, config files, projects; each write read back. `current` must be the settings read from the OP-Z just before content mode (not the backup's): a sample file the plan would push out of every slot is refused unless it is a factory pack those settings name |
| `planDiskBake(disk, entries)`, `runDiskBake` | Presets that stay after a restart: `bakeUserPresets` on the content-mode disk's `config/userPresets.dat` (none: an empty store), written only if unchanged since the plan, read back, the previous file put back on a difference; removes macOS `config/._userPresets.dat` |
| `DiskDir`, `DiskFile` | Structural subsets of `FileSystemDirectoryHandle`/`FileSystemFileHandle` (pass a picked folder as is); `readDiskFile`, `writeDiskFile`, `listDir`, … |

### Install

| Export | What |
|---|---|
| `planInstall(snapshot, edits)`, `runInstall` | Per cell: an engine (installed if missing or older), an installed plug, or empty → `InstallPlan` with problems; engines first, then one verified slot-map write |

### Fake OP-Z

`FakeOpz` (`fake.transport()`, `files`, `slotMap()`, `plugs()`, `mode`, `active`, `presets`: patch presets until a
restart, then the user presets of `config/userPresets.dat`, `inject(fault)`), `demoState()` (a
factory-like unit: three of TE's kits on each drum track, every synth slot full, a user sample kit in sample slot 4
and a user sample in lead slot 10, ten projects, six with used patterns; `isDemoBackup(backup)` recognises a backup of it, so it is never taken for a real OP-Z's) and `FakeDisk` (`new FakeDisk(fake)` enters content mode and shows its disk; `eject()` imports it back
like the OP-Z: projects, config (only files the device has, `userPresets.dat` always), slot folders, then deletes user
samples in no slot). Faults: lost parts both ways,
corrupt read-backs, refused writes, ignored adverts, silence; disk write faults.

## Safety model

- Nothing unknown is sent: only the file service, a StateSync hello, and the four whitelisted text commands.
- Every write is checked before anything is sent (`slotMapProblems`, `projectProblems`, `bundleProblems`,
  `deviceInstallProblems`, plan problems) and read back from the device afterwards; the slot map and projects are put
  back on a difference.
- Nothing is written to an OP-Z with an engine zoon doesn't know (`unknownEngines`: neither TE's engine in TE's
  memory slot nor played only by zoon plug ids in zoon's slots, such as op-free's): installs, slot changes and both
  restores are refused; backups still run.
- User samples (flag 2) are never left in no slot (content mode would delete them) unless the user replaces one after
  a warning, and a restore keeps or moves them. Disk restores write only the user's own samples into slot folders.
- TE engine names, memory slots in use, plug ids outside zoon's range, plug versions ≥ 128 and paths more than one
  folder deep are refused; only `projects/project01.opz` … `project10.opz` can be written.
- The open project is restored last.
- `config/userPresets.dat` only ever gains a record for a zoon plug it doesn't list yet, after strict checks
  (size, version, no plug twice, no mask bit past 13, clean round trip); no existing record changes.

## What is proven on hardware, and what is not

Documented by op-free's real OP-Z tests (firmware 1.2.45) and reproduced by zoon's independent implementation: the
file service (open, pulls, sync jobs, 200-byte parts, pacing, completion rules, CRC skip, one-folder rule), downloads
0, 1 and 3–12, project writes and reload, patch.json import, the `$07` play state burst. zoon's `FileSession` replays
op-free's recorded transcripts in the tests (`test/vectors/`).

Not proven: the text-command length byte (`~len & 0x7F` with `len` = command length, from the firmware notes),
restoring through content mode (slot folders, eject import; `FakeDisk` incorporates op-free's initial research), the
device re-requesting a lost upload part (the fake does), and anything about engines beyond install.

## Tests

`npx vitest run --project opz` (about 2 s, all on a virtual clock). `test/vectors/` holds op-free's recorded
transcripts and format vectors (see the README there).
