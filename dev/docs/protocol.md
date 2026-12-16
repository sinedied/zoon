# The MIDI protocol

SysEx framing, the normal-mode file service (TE's app uses the same), StateSync and TE's internal `$66` channel. Facts without a label come from initial third-party research [notes] and were checked by zoon's implementation against the device (`packages/core/src/session.ts`). Labels: [README](README.md#evidence-labels).

**One client at a time: close TE's OP-Z app** ([golden rule](README.md#never) Never 8).

## Framing

`F0 00 20 76 01 <msg-id> <pack7(payload)> F7` over USB or BLE MIDI. Integers inside payloads are **little-endian** unless noted (the StateSync hello's client id is big-endian).

**pack7**: per group of up to 7 payload bytes, emit one mask byte (bit *i* = bit 7 of byte *i*), then the 7 bytes with bit 7 cleared. Unpack: 8-byte groups, `byte | ((mask >> i) & 1) << 7`. Every SysEx data byte must be ≤ `0x7F`.

## Over Bluetooth (BLE MIDI)

The OS registers a Bluetooth central as one more MIDI entity ("BLE midi") and hands its SysEx to the same handler as USB's [code `0x801308d4`]. zoon connects with Web Bluetooth (`core/src/blemidi.ts`, `app/src/services/bluetooth.ts`), and the fake OP-Z behind the packet rules below backs up and installs [proven by test]. Backups (with projects), engine installs and the skip probe work on a real OP-Z from Chrome on a computer [proven 2026-11-29] and from a phone [proven 2026-12-07], and so does a restore with projects (written, then checked by the skip probe) [proven 2026-12-09]. What is left to check: [checklist](checklist.md).

| | |
|---|---|
| GATT | Standard BLE MIDI: service `03b80e5a-ede8-4b33-a751-6ce34ec4c700`, characteristic `7772e5db-3868-4112-a1a9-f2669d106bf3` (write without response, notify) |
| Pairing | **Press** the Bluetooth button under the OP-Z: it advertises (light flashes blue) unless a central is connected. **Hold** it: it drops the connected central, then advertises [code `0x801308d4`]. One central at a time: a Mac connected in Audio MIDI Setup, or TE's app, keeps it |
| Host → OP-Z | The OS appends each packet's bytes and, when a packet **ends** with `F7`, drops the byte before it (the timestamp) and handles the message [code `0x801308d4`]. So **every SysEx starts its own packet, and `timestamp F7` close it in the same packet**. A SysEx start while one is open logs "sysexpos should be 0". Its buffer is 4 KB with no bounds check: zoon's largest message is ~260 B |
| OP-Z → host | Each message as `header timestamp message`, **no timestamp before `F7`**. Messages over 510 B are dropped ("Ble message too big"). MIDI clock only when its setting is on [code `0x801300bc`]. How the radio cuts long messages to the MTU is [inferred] (a header on each continuation) |
| Packet size | **Up to 240 B**, what TE's own app writes [code, Android app 1.3.3]. The ATT MTU is one value for both directions, so zoon writes packets as large as the largest notification received (the OP-Z's file parts arrive in notifications of at least 240 B on Chrome desktop [proven 2026-12-02]), or as Chrome 160's `BluetoothRemoteGATTServer.maxWriteWithoutResponseSize` says, capped at 240. 20 B (default ATT MTU 23 less 3) until either is known: the characteristic doesn't carry it in any browser |
| Pacing | One write at a time. A push holds the next `$53` while more than ~one part is still queued (`SEND_BACKLOG`, 320 B), so a keep-alive never waits long (the session ends ~6 s after the last one, and without the hold a 2 KB/s link delayed them ~5 s in the tests). The gap between parts follows the OP-Z's lag ([push pacing](#file-service-session)). A pull's "stream paused" limit grows to 4× the usual gap between parts |
| Speed | A backup with the 10 projects: a bit under 5 minutes over Bluetooth [proven 2026-11-29], ~3.8 minutes over USB in one session [proven 2026-12-02]. A project pull takes 22 s over USB [proven 2026-12-02]. A project push takes 16.5 s over USB, a push the OP-Z skips (an identical project, the skip probe) 2.3 s, 2 s of it zoon's grace after `$33` 127 [proven 2026-12-09]. At 240-byte packets a 19 KB engine pushed in 1.65 s, and an install placed in a slot (tonic, 9.4 KB) took ~6.6 s from the first read to the last, its push 0.8 s at 7 ms per part [proven 2026-12-02] |

## Message ids

| Id | Dir | Payload (after unpack) | Meaning |
|---|---|---|---|
| `$00` | host→ | `u16 BE client id, u8 6` | StateSync hello (protocol 6), also part of the file-service keep-alive |
| `$01` | →host | — | Hello ack |
| `$51` | host→ | `u16 server id` | Advertise a file server. Answered (`$34`) **only while no server is bound** ([binding](#file-service-session)) [code `0x80126e4c`] |
| `$34` | →host | `u16 client id, u32 state CRC` | Server accepted, with the [state CRC](#file-service-session) [code `FUN_8012bd30`] |
| `$52` | host→ | `u16 server id, u8 sync-active` | 1 = start a sync job (push), 0 = idle/pull, and ends a sync in progress (nothing written). Re-sent as keep-alive. **Binds an unbound OP-Z to the sender** [code `0x80127230`] |
| `$35` | both | `u16 id, u32 file id, u16 first part` | Request a file from part *n* (host→ for pulls with its server id, OP-Z→ during a push with its client id) |
| `$53` | both | `u16 sender id, u32 file id, u16 part, u8 last (1/0), zlib stream of ≤ 200 raw bytes` | One file part |
| `$33` | →host | `u16 client id, u8 status, u32 value` | Push progress, **every 200 ms** while syncing: status `1 + bytes received × 127 / bytes listed` (can read 127 just before the last part lands), value = **the part of the current file it expects next** (back to 0 at each file). **127 = done** (queue empty). 255 = state CRC, every 1 s while bound and not syncing [code `0x8012702c`, `0x8012712c`, `0x8012bb00`, `0x8012c4bc`] |
| `$55` | host→ | `u16 server id` | Close: a sync in progress ends with nothing written, **the binding stays** [code `0x80127338`] |
| `$62` | host→ | check byte, ASCII | Hidden text command ([device.md](device.md#hidden-sysex-text-commands)) |
| `$02`–`$1B` | both | | StateSync, [below](#statesync). zoon reads `$11` (serial and OS version) and `$07` (the active project) |
| `$61` | | [notes] | Gate step: not used by zoon |
| `$66` | both | TE's serial protocol | Internal command channel: **never sent** ([below](#66-tes-internal-channel-never-sent)) |

## File-service session

```text
open : $00 hello + $51 advertise                    → $34 (client id, state CRC)
       (or, bound to this host: $52 0               → idle $33 255 (client id, state CRC))
pull : $52 (active 0), $35 (file id, part n)        → $53 parts, auto-advancing to the last
push : $52 (active 1)                               → $35 for syncjob.json (id 2), then for each file it wants
       host $53 parts                               ← $33 progress every 200 ms, $35 again for a part missing
                                                      after 1 s, $33 127 done
close: $52 (active 0), $55                            (the OP-Z stays bound for 6 s)
```

| Step | Behaviour (pacing and completion checked by zoon against the firmware) |
|---|---|
| Server id | `0x4242` (any u16) |
| **Binding** | The OP-Z serves one server at a time. The first `$52` binds it to the sender, `$51` gets a `$34` only while unbound, `$55` ends a sync but not the binding, a `$52` from another server is ignored, and the binding ends **6 s after the bound server's last `$52`** [code `0x80126e4c`, `0x80127230`, `0x80127338`, `0x80127168`; TE's Android app 1.3.3 has the same client]. A session opened right after another so waits 6.1–6.5 s (5 adverts) for the old binding to lapse [proven 2026-12-02]. zoon resumes instead: within 5 s of closing a session, the next open sends one `$52` with its advert and takes the client's idle `$33` (status 255, same client id) as open, in ≤ 1 s (0.00–0.92 s over USB and Bluetooth [proven 2026-12-02]). Only one `$52`, and only for a binding this host made: repeated, it would keep alive a binding that is not its own (another host on the same id, a page reloaded within 6 s) |
| Open | send hello + `$51`, **re-advertise `$51` every 1.5 s**, poll 0.25 s, give up after 10 s ("normal mode? TE app closed?"). Drop messages queued since the last session first (old idle `$33`s) |
| **Keep-alive** | every **1.0 s**: `$00` hello + `$52` (current sync-active). Both sessions expire after ~6 s without it |
| **One session per operation** | An install, a slot map write with its read-back and rollback, a project write with its skip probe (and read-back when the probe is not skipped), and the ten projects of a backup each run in one session |
| **Settings cache** | The state CRC (`$34`, or the idle `$33` 255) is crc32 of `plugs.json` then `slotConfiguration.json` [code `FUN_8012bd30`, app `calcClientStateCRC`]. zoon does not pull them again while it equals the CRC of the files it read last on this connection, as TE's app does (it asks for both only when the CRC differs, app `FileServer::requestClientState`). Read-backs after a write always pull. The OP-Z recomputes it at each binding, after each sync job, and after the on-device plug changes it flags (a sampler recording, a plug removed with its sample) [code: flag set at `0x80129f28`, `0x8012a136`, recomputed at `0x80127208`, `0x801272f2`, `0x80127cd8`]. It is that CRC of the files as served, before and after an install and a slot write [proven 2026-12-02: the cache hit each time]. Whether the on-device changes refresh it: [checklist](checklist.md). A restart drops the connection and the cache with it |
| Pull | wait ≤ **2.5 s** per round. If the stream **pauses > 0.3 s** (or 4× the usual gap between parts, on a slow link) after progress, re-send `$35` from the first missing part. 3 rounds without progress → fail. No part at all → "not served" (unserved ids get no reply [inferred]), or for a served id (0, 1, 3–12) a timeout ("stopped answering"). Cap 12 MB |
| **Push pacing** | TE's host controller [code, Android app 1.3.3 `FileServer::onClientHeartbeat`, `FileSync::update`]: start 10 ms between `$53`. On each `$33` while a file is being sent, lag = parts sent − the `$33` value: under 10 → 1 ms less (zoon floor 5 ms, TE's file thread tick), 10–20 hold, 21–50 → 10 ms more (cap 200 ms), over 50 → back to the part the OP-Z expects, 1 s pause, 10 ms more. No `$33` for 2 s while sending → hold. Max 64 in flight, **counted per file**: in flight = next part to send − the `$33` value, and a `$35` sets both to its part (counted over the whole job instead, the window fills from the second file on and never empties: a job with two engines and a `patch.json` hangs). Over Bluetooth, also wait while more than ~one part is still queued ([above](#over-bluetooth-ble-midi)). The device takes parts in order only and asks again (`$35`, same file and part) when one is missing after 1 s, forever [code `0x8012c304`] |
| **Completion** | `$33` 127 is also the share of bytes received (`1 + received × 127 / listed`), so it can come with the last parts on their way or lost. The OP-Z stays in sync mode after the job, repeating 127, until the host sets sync-active 0, which ends a sync still missing a part with nothing written ("Sync job was aborted"). A sync-active 1 starts nothing meanwhile [code `0x8012702c`, `0x80127230`]. So zoon keeps sync-active 1 after 127 and finishes once every requested part is out and no part was asked for again in the **1.5 s** after the last one (the OP-Z asks a second after the last part it got), or after a **2 s grace** when it skipped files. Only then sync-active 0 (an engine update over Bluetooth: push 2.4 s with the settle, verified [proven 2026-12-02]). Setting 0 at the first 127, as TE's app does, ends the sync unwritten when the last part is lost. **15 s without forward progress** (a new file or a later part asked for, a higher `$33` value or status, the first 127) means a stalled device that keeps re-asking and reporting the same progress: the job is ended (`$52` 0: nothing written) and served again a second later, **3 tries** in all, as TE's app does (`FileSyncTask`: 3 retries). Files a finished try wrote are skipped by their CRC |

Part size **200 bytes** of raw data, each part its own zlib stream. Part index u16 → max 13,106,800 B per file. Empty files are not supported. A project (342,848 B) is ~1,715 parts.

## File ids and the read whitelist

| Id | File | Direction |
|---|---|---|
| `0` | `settings/slotConfiguration.json` | download |
| `1` | `settings/plugs.json` | download |
| `2` | `syncjob.json` (the manifest the host serves) | requested by the OP-Z during a push |
| `3`–`12` | `projects/project01.opz` … `project10.opz` (id = project + 2): the **last saved** file, not unsaved RAM [code `0x8012bde8`, proven] | download |
| `crc32(lowercase(path))` | every uploaded file (settings files too) | upload |

Only the ids above (and "a few virtual ids", undocumented) are served. **Not readable over MIDI:** engines, samples, `config/*` (incl. `userPresets.dat`), `plugPresets.dat`, `plugs_patch.json`, logs. A quick backup over MIDI is therefore ids 0, 1 and 3–12 only.

## Write rules

What the OP-Z does with a pulled `syncjob.json` [code, device FileSync; Q-49]:

1. **Queue** every `files[]` entry with no `operation`, or `write`/`import` (`fileId`, `path`, `crc`, CRCs read as unsigned).
2. **Skip rule** (`FUN_8012bb00`): request the file **unless** manifest `crc` ≠ 0 **and** crc32 of `/yaffs2/user/<path>` (computed from flash now) equals it. No stored CRCs, no tracked list: same for every path. `crc` 0 = always requested. So **an identical re-push being skipped proves the bytes are there** (the only way to verify packs and engines, which can't be read back over MIDI). Afterwards, `system.log` (update mode, `systeminfo/`) names each downloaded file with its CRC-32 (`Download complete: [/yaffs2/user/inbox/engines/x.engine]` then `file complete. crc: 14882e94 == 14882e94?`): the zlib CRC-32 of the file, so it tells which build an install wrote [proven 2026-11-12]. Its boots (`task: create task main_task`) then tell which code a session ran: an update to a loaded engine runs from the next boot (below).
3. **Stage** in `user/inbox/<path>`, folder made with **one `mkdir`** (`FUN_80129454`). **Paths must be one folder deep** (`engines/x.engine`, `settings/x.json`, `projects/projectNN.opz`, `samplepacks/x.aif`). For `a/b/x` the parts are accepted and thrown away unless `inbox/a/` already exists ([known bug KB-6](known-bugs.md#kb-6-a-two-folder-upload-is-dropped-and-reported-done)).
4. **Report** `$33` 127 when the queue is empty, **whether or not anything could be written** (`FUN_8012702c`).
5. **Finalise** (`FUN_80127a24`), only once the last queued file arrived (a closed session writes nothing [code]), per write entry **in manifest order**: crc32(inbox file) must equal `crc` ("invalid file crc, can't finalize" otherwise), copy in place (makes folders). A path containing **`projects/project`** reloads that project into RAM at once. A path containing **`patch.json`** is imported (`importPatch`, any such path, `plugs_patch.json` too). Then `remove` ops, then `import` ops, then the new state CRC and a **slot-map reload** (`FUN_800ff1cc`). One run contradicts "only once the last file arrived": a two-engine update that hung on `patch.json` (zoon's old upload window) left the **first engine's new plug version** after a power cycle [proven 2026-11-18, one run; `$55` aborts at `0x80127338`, files finalised at `0x80128324`]. zoon's 3 tries with the CRC skip are safe either way.

Consequences: verify every write by reading back (ids 0/1/3–12) or by the skip probe, never by `$33` 127. The file service checks nothing else (no 24 MB sample limit, no format check). There is **no general delete** in normal mode: only the `remove` op (deletes a plug and its sample). The device **keeps `settings/patch.json`** after the import, so an identical re-push is skipped and **not re-imported**: add a changing field (e.g. `"nonce"`) [code].

## `syncjob.json`

```json
{"files":[
  {"crc":2914587334,"fileId":3952430220,"path":"engines/example.engine","size":4812},
  {"crc":81723544,"fileId":2809139765,"path":"settings/patch.json","size":611},
  {"operation":"remove","plugId":62001}
]}
```

`fileId` = crc32(lowercase path) (real values above), `crc` = crc32 of the bytes, `size` in bytes (example values). Order matters (finalise runs in this order): engine before `patch.json` before the slot map.

| Op | Effect |
|---|---|
| (none) / `write` | Download, then finalise as above |
| `remove` + `plugId` | Unload its pack (silently fails while a voice holds it), **delete its sample file wherever it is**, remove the plug, save. The engine file and engine definition stay (orphans) [code `FUN_800fe700`, proven] |
| `import` + `track` (default 3) | Download, convert/validate a WAV/AIFF to `samplepacks/user/<name>.aif` (**overwrites**), `addUserPlug(crc32(dest))` with **flag 2** in the track's first free slot **or none** if full [code, Q-28] |

**Don't use `import`**: it makes a flag-2 user sample (indistinguishable from the user's, deleted by content mode once unassigned), no slot control, overwrites same-named user samples, and an existing id keeps its old definition. TE's desktop app never sends it (probably the mobile app does [inferred]).

## `settings/patch.json` (import)

Writing it runs `PlugManager::importPatch` [code, app + device]:

```json
{"auto_import":[{
  "engine": {"path":"engines/example.engine","memoryslot":26,"version":1},
  "plug":   {"id":62001,"version":1,"name":"example","engine":"engines/example.engine","samples":"",
             "trackmask":768,"flags":0,"parameter_names":["rate","depth"],"presets":[]},
  "tracks": []}]}
```

1. `auto_import[]`: needs `plug.id` + `plug.version`, **skipped unless the version is higher** than installed (or new). Registers the engine (`(memoryslot << 8) | version`, one byte each: an engine already registered under that path gets the new slot and version, `0x800ff348`, used from the next restart [proven 2026-12-12, `buffer` v18]), imports the plug with presets, then for each **zero-based** track in `tracks`: the **first free slot** of 10, unless the plug is already on that track. Full track → not assigned ("No free slots"). zoon sends `tracks: []` and places the plug with the slot map.
2. Top-level `engines[]`: engine definitions.
3. `loadRequestedEngines`: loads **new** engine paths only.
4. Top-level `plugs[]`: imported with **no version check**, no track assignment. `engine`, `samples`, `flags`, `version` are overwritten from the entry, so repeat the installed values (presets-only refresh). zoon also registers TE's downloadable packs this way, the `.aif` earlier in the same job ([content.md § Samples](content.md#samples)).
5. Re-exports `plugs.json` (no presets).

The device reads only `id`, `version`, `engine` (lower-cased), `samples`, `flags`, `presets` from a plug. `name`, `trackmask`, `parameter_names` are for companion apps and **`trackmask` is not enforced**. Max 256 KB file. Preset keys and rules: [content.md](content.md#presets).

**Pick a specific slot**: leave `tracks` empty and upload an edited `slotConfiguration.json` in the same job. **Replacing a loaded engine needs an OP-Z restart**: the import updates the plug and file, but the old code runs until boot, while a brand-new engine path loads at once [proven] ([known bug KB-4](known-bugs.md#kb-4-a-replaced-engine-runs-its-old-code-until-a-restart)). Bump both versions on every binary change.

**Boot file `settings/plugs_patch.json`**: imported at boot (after `plugs.json` and the slot map, before the preset caches), then **deleted even if it fails to parse**. Also imported at once when written (path contains `patch.json`). It restores RAM-only presets for one restart. Only zoon `plugs[]` entries, since a crash inside its import repeats at every start. Not served, so it can't be read back [code; never tried on a unit (H-7), zoon doesn't write it].

## Recipes

| Task | Sync job / steps |
|---|---|
| Install an engine | back up ids 0/1 → `[engines/<n>.engine, settings/patch.json, (settings/slotConfiguration.json)]` → read 0/1 back, check plug, engine definition, slots → on mismatch push the backed-up slot map |
| Assign / move / restore slots | push only `settings/slotConfiguration.json`, read back id 0, compare. Never write `plugs.json` directly |
| Remove a plug | `{"operation":"remove","plugId":N}` (+ a slot map without it). Refuse flag-2 plugs and packs zoon did not write |
| Prove an unreadable file landed | push it, then push the identical file again: it must be **skipped** |
| Write a project | see [content.md § Project files](content.md#project-files) |

## zlib

- The device **checks only the CRC of the inflated data**: any valid zlib/deflate stream installs (browser `CompressionStream('deflate')` is fine for uploads).
- Received parts may carry **trailing bytes after the zlib stream**: Python ignores them, `DecompressionStream` rejects them. Use an inflater that stops at the stream end.
- Frames need not be byte-identical to another zlib's (Chromium's differs from Python's on most 200-byte parts): the device doesn't need it.

## StateSync

The OP-Z is the master, apps are replicas [notes]. Read-only use (`$00`, `$0B`, `$08`, `$15`, `$17`) is safe, writes change the open project. The names below are TE's (`StateSync::processMessage` and the `Sequencer::copy…/apply…State` pairs in TE's Android app 1.3.3, which carries both the master and the replica side [code app], and `Sequencer::externalCopyState`, which hands the replica's state to the app's UI as TE's desktop app 1.3.1 reads it, `OPZ.SequencerState`). Sizes are payload bytes after unpacking, checked by the receiver. zoon is a replica: it sends `$00`, `$0B`, `$08`, `$15` and `$17` only ([below](#the-replica-zoon), `packages/core/src/live/`).

| Msg | TE's name | Size | Content |
|---|---|---|---|
| `$00` → `$01` | hello / connection reply | 3 | `u16 BE id, u8 protocol` (6). The master's heartbeat is the same message. Hello every 1 s, the session ends ~5–6.25 s after the last one (zoon waits 6.5 s, `STATE_EXPIRY`). The first hello of a session brings the opening burst |
| `$02` | state change | var. | Delta records the OP-Z sends on every pattern edit: `u16 timestamp, u16 offset, u8 pattern address (project × 16 + pattern), u8 length, u8 type`, then `length` bytes. Type 0 writes the bytes at `offset` of that pattern, 1–6 clear a track, clear a pattern, rotate trigs, copy a step, clear a step, copy a pattern. Timestamps count up by one: a replica that misses one sends `$08` [code app `applyPatternChanges`, `sendDelta`]. Ignored from a replica that isn't the master |
| `$03` | PlayState | 2 | Byte 0 the active track's octave (signed), byte 1 bits 0–3 the active track, bit 4 playing [code app `applyPlayState`, `externalCopyState`] |
| `$04` | SynthState | 4 | `u32`: bits 0–7 the battery (%), 8–15 the master volume, 16–19 the mic level − 1, 20–21 the mic into FX1/FX2, 22 input monitoring, 24–27 the input, 28 mic mode [code app `applySynthState`, `externalCopyState`] |
| `$05` | PositionState | 17 | Each track's position (its current step in the high nibble), then the global step (low nibble): a correction, the replica counts on between them [code app `applyPositionCorrection`, `externalCopyState`] |
| `$06` | UiState | 4 | `u32`: bits 0–5 a clear's progress, 6–7 **the dials' page**, 8–12 the held step (31: none), 13 shift held, 14 tempo held, 15 mixer held, 16–20 the last selected step (31: none), 21 screen held, 22 stop held, 23 record held, 24 track held, 25 project held (locks set some too: tempo, MIDI settings, solo, pattern select) [code app `copyUiState`, `applyUiState`, `externalCopyState`] |
| `$07` | **ChainState** | 20 | Bytes 0–15 the pattern chain, two 4-bit pattern numbers per byte (up to 32), 16 its length, **17 the active pattern address** low byte (project × 16 + pattern, 0-based), **18 the chain's next entry** (1-based, 0 when it wraps: the entry before it plays), **19 the current project** [code app `applyPatternChainState`; notes, proven]. A host `$07` selects chain/pattern/project [notes, proven] |
| `$08` | restart | – | Restart the bank from part 0 (payload ignored, TE sends `FF FF FF FF`) |
| `$09` / `$0A` | full pattern part | ≤ 184 | `u16 address, u16 transfer id, u16 part index` + ≤ 178 compressed bytes (`$0A` = last). The active project's **342,272-byte bank** (16 patterns), one zlib stream |
| `$0B` | ack | 8 | `09 00 00 00, u16 transfer, u16 part index`. **The next part comes only after the ack, nothing times out** [code, proven] |
| `$0C` | global data | ≤ 512 | The active project's 568-byte global block, zlib (sent in the burst, a host write sets it) [notes, proven; code app] |
| `$0D` | persistent data | 4 | A 4-byte sequencer value (not decoded) [code app] |
| `$0E` | track sound | 19 | `track (0–15) + 18 parameter bytes`: sets the **active pattern's** sound for that track (live and saved) [notes, proven; code app]. The master sends it to its replica for each track whose knob moved, at most every 30 ms [code app `updateSlaveDevice`] |
| `$0F` → `$10` | MIDI config | – / ≤ 512 | `$0F` asks for the MIDI settings, `$10` carries them (channels, CCs, flags: what TE's app edits). A `$10` from a replica writes them [code app]. zoon does not change MIDI settings |
| `$11` | version | 23 | **The serial** (NUL-terminated in 9 bytes) **then the OS version** (NUL-terminated in 14) [code `0x80114df4`, app `sendVersionAndSerial`]. A stock 1.2.45 sends `1.2.45+` (its `firmware.version` file: `1.2.45+0`) [proven], zoon drops the `+` suffix (`decodeIdentity`) |
| `$12` | MixerState | 18 | 16 per-track gains, then a 2-byte bit field [code app `updateTrackGain`, `externalCopyState`] |
| `$13` | PatternState | 4 | Byte 0 the pattern copied, byte 1 the project copied, byte 2 bits 0–3 the lift mode, bit 4 chain mode, bit 5 autosave project, bit 6 song-render screen [code app] |
| `$14` | ModuleInfo | 24 | The expansion module: `u32` caps, `u32` status (bits 20 and 22 line out and in plugged, 24–25 and 27 its switches), its type in 10 bytes (NUL-terminated: `fistkick`, `rumble`, `in-out`, `line` or its own), then connected, rumble-kind and line-kind bytes, 3 unused. Several come as a module is plugged in (connected first, then its name). **A `$14` sent to the OP-Z overwrites its own** [code `FUN_80116138`, `FUN_8002a0c4`; code app `UIModulePanel.cs`] |
| `$15`–`$18` | sample viz | 4 / 181 / 1 / ≤ 181 | The sampler screen's **waveform picture**, not audio: the active track's sample pack's amplitude at 8192 points (one byte each, the sample's absolute value >> 7) over 12 s on tracks 1–4, 6 s on the others, zlib. `$15` (4 bytes, ignored, TE sends zeros) asks for it, `$16` parts carry `u8 index` + 180 bytes of the stream, each acked by a `$17` with its index (the next comes only after it, nothing times out), `$18` is the last (`u8 index` + the rest, not acked). The OP-Z pushes a new picture by itself while a client is connected when the active track's pack changes or a sampling ends. A `$15` re-sends the picture as it is: `0x1F` everywhere before any since boot [code `FUN_801148f8`, `FUN_80116074`, `FUN_801171e8`; code app `receiveSampleVizPart`] |
| `$19` | SamplerState | 21 | `u32` start, end, loop in, loop out (samples into the whole sample pack, 44.1 kHz), `s16` pitch (cents), `s8` gain (a step, 0 unity, ±24), reverse (≥ 128), play mode (`× 3 >> 8`: gate, trigger, loop) [code `0x80121806`; code app `UISamplerPanel.cs`, `UISampleView.cs`] |
| `$1A` | SamplerUIState | 5 | The selected slice (0xFF none), the create (or delete) progress (0–16), the record progress (0 idle, then 1–17), the sampler's dial page (0 start, end, pitch, gain, 1 loop in, loop out, direction, play mode), flags (bit 0 in the sampler, bit 1 test tone) [code `FUN_80108df0`; code app `SamplerContext`] |
| `$1B` | AudioVisState | 4 | Byte 0: the low nibble the sampler's input meter (or on master's dial page 2 the compressor's side-chain level), the high nibble the sampler's input gain (3 is 0 dB). Bytes 1–3 are 0 [code `FUN_80108ec0`; code app `copyAudioVisState`] |

`$06`, `$19`, `$1A` and `$1B` come when they differ from the last one the master sent, a copy it doesn't reset for a new client: a client that connects while the sampler is open gets no `$19`/`$1A` until one changes [code `FUN_80116138`]. Never send `$19` or `$1A`: the master applies them to its sampler.

The opening burst on 1.2.45 is `$11 $14 $03 $04 $07 $0C` + bank part 0: version, module, play, synth and chain states, the global block and the bank. **No `$0E`** per track (the third-party description of the burst does not match 1.2.45) [proven]. The master sends each state again when it changes. States a replica sends are applied the same way (the path TE's app edits through) [code app].

Current sound of a track = inflated bank at `(address & 15) × 21,392 + 21,056 + 18 × track`. Host `$09` uploads (patterns 1…N of project `address >> 4`, RAM only) are risky: no dirty flag is set, so they persist only after a `debug-save` and a reload [notes; code: Q-41], a compressed bank > 65,504 B wraps onto itself, an address ≥ `0xA0` writes past the ten projects (no bounds check), and a failed inflate leaves a half-written bank [code]. zoon writes projects through the file service instead.

### The replica (zoon)

What a client sees, from TE's replica code [code app `StateSync::processMessage`, `updateSlaveDevice`, `receiveFullPatternPart`] and zoon's fake master (`packages/core/src/fake/opz.ts`), not yet watched on a unit ([checklist](checklist.md#live-state)):

1. **Hello** `$00` (`u16 BE id, 6`) every second. The OP-Z answers `$01` (its id, then ours) and, to a new client only, its burst: `$11`, `$14`, `$03`, `$04`, `$07`, `$0C` ([above](#statesync)). `$06` comes when the UI state differs from the last one the master sent, so a new client may get none until a page or a button changes: zoon takes page 1 and nothing held until then. A hello with another id while a client is connected gets nothing, so the OP-Z serves **one client**; one with the same id within the session's ~6 s gets only `$01` (no burst): zoon waits the session out (6.5 s) and says hello again.
2. **The bank**: the open project's 16 patterns, 342,272 bytes, one zlib stream in `$09` parts (`u16 address, u16 transfer, u16 part` + 178 bytes) and a last `$0A` (≤ 178). **Each `$09` waits for its `$0B` ack** (`09 00 00 00, u16 transfer, u16 part`), nothing times out. The transfer number is the master's change counter: deltas go on from it. Deltas that come during the transfer are newer than it: zoon keeps them and applies them over the bank.
3. **Live**: `$0E` for every knob turned, `$02` deltas for pattern edits (steps, notes, locks, track records), `$03`, `$06`, `$04`, `$12`, `$13` and `$05` when they change, `$0C` and `$07` when the project's global block or the chain changes.
4. **The sampler's picture**: once the first bank is in (the OP-Z compresses it and the picture with one compressor), zoon sends one `$15`, acks each `$16` with `$17` and inflates at `$18`, and asks once more when `$1A` says a sampling ended. It never asks while a picture is on its way (the acks of the old one would ask for parts of the new). The OP-Z pushes the others by itself.
5. **Out of step**: a delta out of order, a type zoon doesn't replay (1–6), a part out of order or a bank that doesn't inflate: zoon sends `$08` (at most every 2 s) and the OP-Z sends the whole bank again from its current counter. It asks too when no bank came 3 s after the reply, or 2 s after another project opened.

Besides StateSync, with MIDI out on (the default, MIDI settings `0x97`) the OP-Z plays its notes out as MIDI, each track on its channel (track *n* on channel *n*, the perform track on 13). The punch-in effects are perform-track notes: `5 + 12 × target + key`, target 0–7 a track, 8 the drum group, 9 the synth group, the key one of the 12 effects (on the groups' 7th, 8th and 10th keys echo, fill A and fill B) [code app `Sequencer::noteOn`, `UIPunchinPanel.cs`]. The live screen reads them to show the performance panel (`packages/core/src/play/punchin.ts`).

A track's current sound is its 18 bytes in the active pattern (`$07` byte 17), a held step's locked bytes over them (TE's app shows those: `Synth.GetTrackOrActiveStepParameter`). The pattern's layout: `packages/core/src/formats/pattern.ts`. zoon shows it with `opz live` and the live screen (`packages/screen`).

## `$66`: TE's internal channel (never sent)

TE's command protocol between the OP-Z's chips also runs over MIDI: `F0 00 20 76 01 66 <pack7(frame)> F7`, up to 4 KB packed [code app `CommMidi::Send`]. The OS hands SysEx from USB and Bluetooth to the same handler [code `0x801308d4`], and replies go to the MIDI source that spoke last [code app `g_lastTeSerialMidiSource`]. **zoon never sends it**: no whitelist has it, and three of its types are dangerous.

The frame is TE's serial framing [code app `SerialMessageHandler`]: `C0`, a header (sender in the high nibble, receiver in the low, endpoint 1 = the Blackfin, TE's app 6), the type, an 8-bit table CRC seeded with 1 (checked once type `0x26` or a frame carrying one turns CRC on), a message counter, a `u16` BE data length (≤ 512), the data. Every byte after `C0` that is `C0` or `7D` is sent as `7D` then the byte XOR `20`, as on the [update console](firmware.md#update-mode-console). A frame for another receiver is ignored.

The OS's command handler [code `FUN_8012f9e4`; app `CommandHandler::HandleMessage`, the same switch minus `0x11` and `0x93`–`0x96`] logs anything else as "unhandled message":

| Type | Reply | What the OP-Z does | Risk |
|---|---|---|---|
| `0x00` ping | `0x01`, same payload | echoes | none |
| `0x04`, `0x0D` | – | writes the text to the OS log (log, error) | none |
| `0x0B` greeting / `0x0C` reply | `0x0C`, `07` (accepted) | completes the MIDI command handler's handshake (greeted again, it resets) | low |
| `0x11` profile control | – | `0x77` on, `0x79` off: sets the profiler's flag and reply target (below) | none on 1.2.45 |
| `0x26` CRC | – | `01` turns CRC on, else off | breaks the channel if mismatched |
| **`0x29` DFU** | – | logs "got request to enter DFU mode" and sets the restart flags `0x81003e80/81` that `restart-into-bootloader` sets (`0x80040924`) and `main_task` acts on | **restarts into update mode** |
| `0x93` unlock | – | payload ≠ 0 enables `0x94`/`0x96` | gate for the next two |
| **`0x94` codec write** | `0x95`, status | `04, u16 register, u16 value`: writes the audio codec's register over I2C (device `0x1a`) [code `0x80023540`, "CODEC register write failed"] | **can mute or break audio until a restart** |
| `0x96` codec read | `0x97`, `04, register, value` | reads a codec register [code `0x8002360c`] | none, but needs `0x93` |

TE's app also names power-mode, factory-mode and metadata messages (`TeSerial`: `SER_MSG_ENABLE_FACTORY_MODE_REQUEST` 9, `SER_MSG_READ_METADATA_REQUEST` 7, power-mode acknowledges 16–24) [code app]. They belong to the links with the PSoC and the radio: the OS's MIDI handler has no case for them [code `FUN_8012f9e4`].

**The CPU profiler is gone from release builds.** Engines write the code region they are in (`currentProfilerIndex`, `Lead::render` sets 14) and type `0x11` switches profile data on (`TeSerial`: `SER_MSG_PROFILE_DATA` 16, `SER_MSG_CONTROL_PROFILE_DATA` 17, enable 119) [code app]. But on 1.2.45 `0x11` writes the enable flag `0x81059750` and the reply target `0x81059754` [code `FUN_801008f8`] and **no code reads either** (Ghidra finds only that write), and TE's app's `profile_data_enabled` and `g_profiler_message_handler` are never read either [code app]: no `0x10` profile message ever comes. zoon sizes CPU with `opz cycles` and the verbose log's overload lines ([cpu.md](cpu.md)). Bringing the profiler back is a [CFW idea](firmware.md#cfw-ideas).
