# @zoon/core

Everything zoon does with a teenage engineering OP-Z, with no DOM: the SysEx file service, a read-only StateSync replica (the live state), the device's file formats, backup and restore, install plans, engine manifests, an in-memory fake OP-Z and the update-mode console. The app, the lab, the recovery page and the dev CLI use it. TypeScript runs unbuilt (Node 24 type stripping, Vite).

The protocol logic, timings and safety rules come from the firmware, zoon's own tests, and initial third-party research and code ([THIRD_PARTY_NOTICES.md](../../docs/THIRD_PARTY_NOTICES.md)). What is known about the device, and how well: [dev/docs](../../dev/docs/README.md).

## Quick start

```ts
import { MessageQueue, Opz, quickBackup, backupToZip, readSnapshot, planRestore, runRestore } from "@zoon/core";

// Web MIDI: a push-style input becomes the pull-style transport the library wants.
const queue = new MessageQueue((m) => output.send(m));
input.onmidimessage = (e) => queue.push(e.data);
const opz = new Opz(queue, { log: console.log });

const backup = await quickBackup(opz, { app: "zoon 0304b0a", label: "before restore", engines: catalogLookup });
download(backupToZip(backup));

const plan = planRestore(await readSnapshot(opz), olderBackup);   // show plan.slotChanges, warnings, blocked
const result = await runRestore(opz, plan);                         // result.applied, result.error
```

Without hardware: `new Opz(new FakeOpz(demoState(), { clock: new VirtualClock() }).transport())`. Without a clock the fake runs in real time (the app's demo).

## Modules

Everything is exported from `src/index.ts`, except `play/` and `firmware/` (`@zoon/core/play/*`, `@zoon/core/firmware/*`). Each file's header says what it does.

| Path | What |
|---|---|
| `transport.ts`, `sysex.ts`, `zlib.ts`, `crc32.ts`, `hash.ts`, `bytes.ts`, `json.ts` | The pull-style `Transport` and `MessageQueue`, clocks, TE SysEx framing, zlib, checksums, byte helpers, JSON as the OP-Z writes it |
| `blemidi.ts` | MIDI over Bluetooth LE: packets and a `Transport` over one characteristic |
| `session.ts` | `FileSession`: one file-service session (open, pull, push sync jobs, close), file ids, path rules |
| `statesync.ts` | `readPlayState`: the active project and pattern, the device's identity |
| `live/` | The StateSync replica: `LiveModel` (the open project's bank kept current from deltas and knob sounds, the play, UI, synth, chain, global and position states), `LiveSession` (hello, bank acks, bank again on a gap), `splitStateSync` (one link shared with the file service) |
| `textcommands.ts` | The whitelisted hidden text commands and their frames |
| `device.ts` | `Opz`: every operation on a device in normal mode, one at a time (read settings and projects, write the slot map and projects, install engines, put back TE's downloadable packs, text commands). Call `readActive()` first: after another operation it waits about 6.5 s for the state session to end |
| `errors.ts` | `OpzError`: a `code`, a `deviceChange` (none, rolled back, partial, unknown) and a message written for the user |
| `formats/` | Settings (slot map, plugs), project files, patterns and the global block (`pattern.ts`, readers), `patch.json`, `userPresets.dat`: parse, serialize, `*Problems` checks |
| `tracks.ts`, `trackrules.ts`, `tesounds.ts`, `tedownloads.ts` | The 16 tracks, content-mode sample folders, which plug may go in which slot, TE's plugs by name, TE's downloadable packs (sizes, SHA-256, TE's links) |
| `backup/` | `quickBackup`, `addDiskToBackup` (the content-mode disk), `backupToZip`, `backupFromZip` (`zoon.json` manifest, per-file SHA-256) |
| `restore.ts`, `install.ts`, `bake.ts` | Plans then runs: `planRestore`/`runRestore`, `planDiskRestore`, `planInstall`/`runInstall`, `planDiskBake` (presets kept after a restart) |
| `disk.ts` | The content-mode disk as structural subsets of the File System Access handles (a picked folder passes as is) |
| `engine/` | Engine manifest (`plug.json`) and presets types, their validation, `.engine` (LDR) pack and `verifyEngine`, memory slots, reserved names, the `engines/README.md` status table, an engine README's description |
| `fake/` | `FakeOpz` (the device side of the protocols, a StateSync master with `live…` controls, injectable faults), `demoState()` (a factory-like unit), `liveDemoState()` and `LiveDemo` (zoon engines on tracks, a scripted session), `FakeDisk` (content mode) |
| `play/` | The OP-Z's keys, knobs, parameter bytes, drawn layout, presets and tape grid, shared by the lab and the app's player. `naming.ts` names any track's plug and dials (zoon's manifests and docs, TE's names), for `opz live` and the screen |
| `firmware/` | The update-mode console (SCREEN held at power-on): its read-only frames and whitelist (`protocol.ts`), `ConsoleDevice` over any `SerialLink`, the listing and its read plan, the known OS builds and their check, `fullDump` and its zip (`dump-zip.ts`), the engine check and cleanup (`official.ts` the official engine files, `engines.ts` the classification, the registry edit and the plan, `check.ts`, `stage.ts` over the file service, `clean.ts` with the rename test, `engines-zip.ts`), a fake console for tests. Shared by `opz firmware` and the recovery page |

## Safety

The code enforces the [golden safety rules](../../dev/docs/README.md#golden-safety-rules):

- Nothing unknown is sent: only the file service, StateSync's hello, bank-part ack and request for the bank again (`live/messages.ts`: never a frame that writes) and the whitelisted text commands. In update mode, only the console's ping, version texts, serial number, statistics, listing and file reads, each frame checked byte for byte by `ConsoleDevice`.
- Every write is checked before anything is sent (`*Problems`, plan problems) and checked on the device afterwards (read back, or the skip probe for projects and packs). The slot map is put back on a difference.
- An OP-Z with an engine zoon doesn't know (`unknownEngines`: neither TE's, shipped or unreleased in its own slot, nor zoon's) gets no install, slot change or restore. Backups still run.
- User samples are never left in no slot without a warning, and disk restores write only the user's own samples.
- TE engine names and slots, foreign plug ids, versions ≥ 128 and paths more than one folder deep are refused. The one TE plug zoon writes is a downloadable pack a restore needs (`installTePacks`), from the owner's own download of TE's file, checked by size and SHA-256. Only `projects/project01.opz` … `project10.opz` can be written, the open one last (the OP-Z reloads it at once: Q-39 in [open-questions.md](../../dev/docs/open-questions.md#retired-ids)).
- `config/userPresets.dat` only gains records for zoon plugs it doesn't list yet, after strict checks.

## Tests

`npx vitest run --project core` (about 2 s, on a virtual clock). `test/vectors/` holds recorded transcripts and format vectors ([its README](test/vectors/README.md)).
